import { ascii, bytesOf, hex2, hex3, u16 } from "./bytes.mjs";
import { parseRoute, routeKey, routeLabel, tp20, uds } from "./cars.mjs";
import { Elm327 } from "./elm.mjs";
import { AdapterTimeout, BusError, CarMoving, IoError, LinkLost, NoAnswer, Refused, SpeaksKwp1281 } from "./errors.mjs";
import { IsoTpLink, KlineLink, KwpClient } from "./kwp.mjs";
import { parseCodes, supported } from "./obd.mjs";
import { Mutex } from "./time.mjs";
import { Tp20Channel } from "./tp20.mjs";
import { UdsClient } from "./uds.mjs";

/*
 * Everything the screens can ask of a connected car. One operation at a time.
 *
 * `withSignal` gives an operation its own view of the same link, so stopping
 * one never stops another.
 */

export const OK = "ok";
export const FAULTS = "faults";
export const SILENT = "silent";
export const PROBLEM = "problem";
/** The module said something that can be compared later. */
export const heard = (m) => m.state === OK || m.state === FAULTS;

/** Remembers which way each unit of a car answered. The real one is in store.mjs. */
export function routeMemory() {
  const map = new Map();
  return {
    getRoute: (carId, id) => (map.has(`${carId}/${id}`) ? parseRoute(map.get(`${carId}/${id}`)) : null),
    putRoute: (carId, id, route) => map.set(`${carId}/${id}`, routeKey(route)),
  };
}

/** 700 itself addresses all units at once, so the search starts after it. */
const UDS_IDS = Array.from({ length: 0x7f }, (_, i) => 0x701 + i);

const lowerFirst = (s) => s.charAt(0).toLowerCase() + s.slice(1);
const isPingAnswer = (d) => d.length >= 3 && (d[1] === 0x7e || (d[1] === 0x7f && d[2] === 0x3e));

/** The value of `fn`, or `fallback` when it fails in one of these ways. */
async function unless(kinds, fallback, fn) {
  try {
    return await fn();
  } catch (e) {
    if (kinds.some((k) => e instanceof k)) return fallback;
    throw e;
  }
}

export class CarLink {
  constructor(transport, log, texts, routes) {
    this.transport = transport;
    this.log = log;
    this.texts = texts;
    this.routes = routes;
    this.elm = new Elm327(transport, log);
    this.lock = new Mutex();
    this.signal = null;
  }

  get simulated() {
    return this.transport.simulated === true;
  }

  get label() {
    return this.transport.label;
  }

  withSignal(signal) {
    const view = Object.create(this);
    view.signal = signal;
    return view;
  }

  _locked(fn) {
    return this.lock.run(async () => {
      this.elm.signal = this.signal;
      try {
        return await fn();
      } finally {
        this.elm.signal = null;
      }
    }, this.signal);
  }

  open() {
    return this._locked(async () => {
      await this.transport.open(this.signal);
      await this.elm.reset();
    });
  }

  close() {
    this.transport.close();
  }

  /** Direct access to the adapter, for the watcher and the tests. */
  use(fn) {
    return this._locked(() => fn(this.elm));
  }

  voltage() {
    return this._locked(() => this.elm.voltage());
  }

  /** Refuses when the car moves, and also when the engine computer does not say. */
  async _requireParked() {
    for (let i = 0; i < 4; i++) {
      const r = await this.elm.fastObd(bytesOf(0x01, 0x0d));
      if (!r || r.length < 3) continue;
      if (r[2] > 0) throw new CarMoving(r[2]);
      return;
    }
    throw new IoError("The engine computer does not say whether the car stands still. Is the ignition on?");
  }

  /** The chassis number, to tell the cars apart. Never logged, stored or put into a report. */
  vin() {
    return this._locked(async () => {
      this.elm.hideAnswers = true;
      try {
        const r = await unless([NoAnswer, BusError], null, () => this.elm.isoTp(0x7e0, 0x7e8, bytesOf(0x09, 0x02), 400));
        return (r && /[A-HJ-NPR-Z0-9]{17}/.exec(ascii(r, 2))?.[0]) || null;
      } finally {
        this.elm.hideAnswers = false;
      }
    });
  }

  supportedPids() {
    return this._locked(async () => {
      const all = [];
      for (let base = 0; base <= 0x60; base += 0x20) {
        const r = await this.elm.fastObd(bytesOf(0x01, base));
        if (!r) break;
        const got = supported(base, r.slice(2));
        all.push(...got);
        if (!got.includes(base + 0x20)) break;
      }
      return all;
    });
  }

  /** After a restart of the adapter a value is simply missing once. */
  async _orRestart(fn) {
    try {
      return await fn();
    } catch (e) {
      if (!(e instanceof AdapterTimeout)) throw e;
      await this.elm.reset();
      return null;
    }
  }

  readPid(pid) {
    return this._locked(async () => {
      const r = await this._orRestart(() => this.elm.fastObd(bytesOf(0x01, pid.id)));
      if (!r || r[1] !== pid.id || r.length < 2 + pid.bytes) return null;
      return pid.decode(r.slice(2));
    });
  }

  readSignal(signal) {
    return this._locked(() =>
      this._orRestart(() =>
        unless([Refused, NoAnswer], null, async () => signal.decode(await new UdsClient(this.elm, signal.tx, signal.rx).read(signal.did))),
      ),
    );
  }

  // --- Fault codes --------------------------------------------------------------------------

  /**
   * Reads every unit in `modules`.
   *
   * A unit whose route is known is asked that way first. For the rest all units are tried over one route
   * type before moving to the next, because changing the adapter's protocol is slow.
   *
   * @param thorough also try the slow K-line starts for units that never answered
   */
  async scan(car, modules, { thorough = false, onResult = () => {}, onStep = () => {} } = {}) {
    const results = new Map();
    const tried = new Map();
    const run = { deadBus: 0 };
    if (modules.some((m) => m.onlyParked)) await this._locked(() => this._requireParked());

    const attempt = async (m, route) => {
      onStep(`${m.name}: ${routeLabel(route)}`);
      const r = await this._locked(() => this._tryRead(car, m, route, run));
      if (r.state === SILENT) {
        tried.set(m.id, [...(tried.get(m.id) || []), r.message || routeLabel(route)]);
        return;
      }
      if (r.state !== PROBLEM) this.routes.putRoute(car.id, m.id, route);
      results.set(m.id, r);
      onResult(r);
    };

    for (const m of modules) {
      const known = this.routes.getRoute(car.id, m.id);
      if (known) await attempt(m, known);
    }

    const stages = [
      (r) => r.kind === "obd",
      (r) => r.kind === "uds",
      (r) => r.kind === "kwp",
      (r) => r.kind === "tp20",
      (r) => r.kind === "kline" && !r.fast,
      (r) => r.kind === "kline" && r.fast,
    ];
    for (const inStage of thorough ? stages : stages.slice(0, 4)) {
      for (const m of modules) {
        if (results.has(m.id)) continue;
        const known = this.routes.getRoute(car.id, m.id);
        const route = m.routes.find((r) => inStage(r) && !(known && routeKey(r) === routeKey(known)));
        if (route) await attempt(m, route);
      }
    }
    for (const m of modules) {
      if (results.has(m.id)) continue;
      const how = [...new Set(tried.get(m.id) || [])].join("; ");
      const r = { id: m.id, name: m.name, state: SILENT, route: null, ident: null, faults: [], message: [how, m.hint].filter(Boolean).join(". ") || null };
      results.set(m.id, r);
      onResult(r);
    }
    return modules.map((m) => results.get(m.id));
  }

  async _tryRead(car, m, route, run = { deadBus: 0 }) {
    const label = routeLabel(route);
    const silent = (why) => ({ id: m.id, name: m.name, state: SILENT, route: null, ident: null, faults: [], message: why });
    const problem = (why) => ({ id: m.id, name: m.name, state: PROBLEM, route: label, ident: null, faults: [], message: why });
    try {
      const { ident, faults } =
        route.kind === "obd"
          ? await this._readObd(car)
          : route.kind === "uds"
            ? await this._readUds(car, route)
            : await this._withKwp(route, (kwp) => this._readKwp(car, m, kwp));
      run.deadBus = 0;
      faults.sort((a, b) => b.active - a.active);
      return { id: m.id, name: m.name, state: faults.length ? FAULTS : OK, route: label, ident, faults, message: null };
    } catch (e) {
      if (!(e instanceof IoError) || e instanceof LinkLost) throw e;
      if (e instanceof AdapterTimeout) {
        // One hiccup must not end a scan. If the adapter is really gone, the reset throws.
        await this.elm.reset();
        return silent(`${label}: the adapter got stuck`);
      }
      if (e instanceof BusError) {
        // On CAN this means nobody acknowledges at all. No point in asking twenty more units.
        if (route.kind !== "kline" && ++run.deadBus >= 3) throw e;
        return silent(`${label}: ${e.message}`);
      }
      if (e instanceof SpeaksKwp1281) return problem(e.message);
      if (e instanceof Refused) {
        // UDS services refused outright: something is there, but it wants another language.
        if (route.kind === "uds" && e.code === 0x11) return silent(`${label}: other protocol`);
        return problem([`Answers, but: ${e.message}`, m.hint].filter(Boolean).join(". "));
      }
      if (e instanceof NoAnswer) run.deadBus = 0;
      return silent(`${label}: ${e instanceof NoAnswer ? lowerFirst(e.message) : e.message}`);
    }
  }

  async _readObd(car) {
    const faults = new Map();
    let answered = false;
    for (const [service, status] of [
      [0x03, "stored"],
      [0x07, "pending"],
      [0x0a, "permanent"],
    ]) {
      const reply = await unless([NoAnswer], null, () => this.elm.isoTp(0x7e0, 0x7e8, bytesOf(service), 300));
      if (!reply || reply[0] !== service + 0x40) continue;
      answered = true;
      for (const code of parseCodes(reply)) {
        const old = faults.get(code);
        faults.set(
          code,
          this.texts.fault(
            code,
            this.texts.describe(code, car),
            old ? `${old.status}, ${status}` : status,
            Boolean(old?.active) || service === 0x07,
            `service ${hex2(service)}`,
            car,
          ),
        );
      }
    }
    if (!answered) throw new NoAnswer();
    return { ident: null, faults: [...faults.values()] };
  }

  async _readUds(car, route) {
    const client = new UdsClient(this.elm, route.tx, route.rx);
    const faults = (await client.faults()).map((f) => {
      const status = [
        f.failingNow && "failing now",
        f.confirmed && "stored",
        f.pending && !f.confirmed && "pending",
        f.lamp && "warning light on",
      ].filter(Boolean);
      const raw = `${f.code.toString(16).toUpperCase().padStart(6, "0")} status ${hex2(f.status)}`;
      return this.texts.fault(f.text, this.texts.describe(f.text, car), status.join(", ") || "logged", f.failingNow, raw, car);
    });
    const ident = [];
    for (const did of [0xf187, 0xf197, 0xf189]) {
      const text = await unless([Refused, NoAnswer], "", () => client.readText(did));
      if (text) ident.push(text);
    }
    return { ident: ident.join(" · ") || null, faults };
  }

  async _readKwp(car, m, kwp) {
    const ident = (await unless([Refused], "", () => kwp.identification())) || null;
    const faults = (await kwp.faults()).map((f) => {
      const [code, text] = this.texts.describeNumber(f.number, m.id, car);
      const active = (f.status & 0x80) !== 0;
      const raw = `${f.number.toString(16).toUpperCase().padStart(4, "0")} status ${hex2(f.status)}`;
      return this.texts.fault(code, text, active ? "failing now" : "intermittent", active, raw, car);
    });
    return { ident, faults };
  }

  /** Opens a KWP2000 session, and always closes it: some units hold back their function while one is open. */
  async _withKwp(route, fn) {
    const link =
      route.kind === "tp20"
        ? await Tp20Channel.open(this.elm, route.address)
        : route.kind === "kline"
          ? await KlineLink.open(this.elm, route.address, route.fast)
          : new IsoTpLink(this.elm, route.tx, route.rx);
    try {
      const kwp = new KwpClient(link);
      try {
        await kwp.startSession();
      } catch (e) {
        if (!(e instanceof Refused)) throw e;
        this.log.note(`session: ${e.message}`);
      }
      return await fn(kwp);
    } finally {
      await this.elm.shield(() => link.close()).catch((e) => this.log.note(`closing: ${e.message}`));
    }
  }

  /** Clears one unit and reads it again. Only while standing still. */
  clear(car, m) {
    return this._locked(async () => {
      const route = this.routes.getRoute(car.id, m.id) || m.routes[0];
      await this._requireParked();
      this.log.note(`clear codes: ${m.id} ${m.name}`);
      if (route.kind === "obd") {
        const r = await this.elm.isoTp(0x7e0, 0x7e8, bytesOf(0x04), 1000, true);
        if (r[0] === 0x7f) throw new Refused(r[2]);
      } else if (route.kind === "uds") {
        await new UdsClient(this.elm, route.tx, route.rx).clear();
      } else {
        await this._withKwp(route, (kwp) => kwp.clear());
      }
      return this._tryRead(car, m, route);
    });
  }

  // --- Measuring blocks ---------------------------------------------------------------------

  /** Keeps a KWP2000 session open and hands `fn` a way to read blocks. Checks first that the car stands still. */
  kwpSession(car, m, fn) {
    return this._locked(async () => {
      const route = this.routes.getRoute(car.id, m.id);
      if (!route) throw new IoError(`Scan the car first, so the page knows how to reach ${m.name}`);
      if (route.kind === "obd" || route.kind === "uds") throw new IoError(`${m.name} answers over ${routeLabel(route)}, which has no measuring blocks`);
      await this._requireParked();
      return this._withKwp(route, (kwp) => fn((group) => kwp.block(group)));
    });
  }

  // --- Finding units ------------------------------------------------------------------------

  /**
   * Who answers beyond the units already listed: first every TP 2.0 address if the car is of that era,
   * then the diagnostic CAN ids.
   */
  findUnits(car, onStep = () => {}) {
    return this._locked(async () => {
      await this._requireParked();
      const routes = car.modules.flatMap((m) => m.routes);
      const addresses = new Set(routes.filter((r) => r.kind === "tp20").map((r) => r.address));
      const spare = [];
      if (addresses.size && (await this.elm.useRaw())) for (let a = 0x01; a <= 0x7f; a++) if (!addresses.has(a)) spare.push(a);
      const total = spare.length + UDS_IDS.length;
      const old = [];
      for (const [i, address] of spare.entries()) {
        onStep(i + 1, total);
        try {
          const name = await this._withKwp(tp20(address), (kwp) => unless([Refused, NoAnswer], "", () => kwp.identification()));
          old.push({ id: hex2(address), name: name || `Unit ${hex2(address)}`, routes: [tp20(address)], onlyParked: false, hint: null });
        } catch (e) {
          if (!(e instanceof IoError) || e instanceof LinkLost || e instanceof BusError) throw e;
          if (e instanceof AdapterTimeout) await this.elm.reset(); // one hiccup must not end the search
        }
      }
      const known = new Set(routes.filter((r) => r.kind === "uds").map((r) => r.tx));
      return [...old, ...(await this._findUds(known, (i) => onStep(spare.length + i, total)))];
    });
  }

  async _findUds(known, onStep) {
    // Ids already in use on the bus are left alone: a request there could pass for a message of the car.
    const busy = new Set((await this.elm.listen(1200)).map((f) => f.id));
    await this.elm.preparePing(100);
    const found = new Map();
    const answers = new Set();
    for (const [i, tx] of UDS_IDS.entries()) {
      onStep(i + 1);
      if (busy.has(tx) || answers.has(tx) || known.has(tx)) continue;
      let replies;
      try {
        replies = await this.elm.pingAny(tx);
      } catch (e) {
        if (!(e instanceof AdapterTimeout)) throw e;
        await this.elm.reset();
        await this.elm.preparePing(100);
        replies = await this.elm.pingAny(tx);
      }
      const frame = replies.find((f) => f.id !== tx && isPingAnswer(f.data));
      if (!frame) continue;
      answers.add(frame.id);
      found.set(tx, frame.id);
    }
    const out = [];
    for (const [tx, rx] of found) {
      const name = await unless([NoAnswer, Refused, AdapterTimeout], "", () => new UdsClient(this.elm, tx, rx).readText(0xf197));
      out.push({ id: hex3(tx), name: name || `Unit ${hex3(tx)}`, routes: [uds(tx, rx)], onlyParked: false, hint: null });
    }
    return out;
  }

  /** What the car broadcasts at the OBD plug by itself, as [id, frames], lowest id first. Nothing is sent. */
  listen(ms) {
    return this._locked(async () => {
      const byId = new Map();
      for (const f of await this.elm.listen(ms)) byId.set(f.id, [...(byId.get(f.id) || []), f]);
      return [...byId].sort((a, b) => a[0] - b[0]);
    });
  }

  terminal(line) {
    return this._locked(() => this.elm.terminal(line));
  }

  // --- One round of the dropout watcher -----------------------------------------------------

  /** @param units [id, route] of the units to ask */
  watchRound(car, units, elapsedMs) {
    return this._locked(async () => {
      const elm = this.elm;
      const s = { elapsedMs, plugVolts: await elm.voltage(), gatewayVolts: null, gatewayAmps: null, speed: null, rpm: null, present: {} };
      try {
        const speed = await elm.fastObd(bytesOf(0x01, 0x0d));
        if (speed?.length >= 3) s.speed = speed[2];
        const rpm = await elm.fastObd(bytesOf(0x01, 0x0c));
        if (rpm?.length >= 4) s.rpm = Math.floor(u16(rpm, 2) / 4);
        for (const [key, field] of [
          ["batv", "gatewayVolts"],
          ["bata", "gatewayAmps"],
        ]) {
          const signal = car.signals.find((x) => x.key === key);
          if (!signal) continue;
          s[field] = await unless([NoAnswer, Refused], null, async () => signal.decode(await new UdsClient(elm, signal.tx, signal.rx).read(signal.did)));
        }
        await elm.preparePing();
        for (const [id, route] of units) s.present[id] = await elm.ping(route.tx, route.rx);
      } catch (e) {
        if (!(e instanceof BusError)) throw e;
        // The whole bus is unusable for the adapter: that is a finding too, every unit counts as silent.
        this.log.note(`bus: ${e.message}`);
        for (const [id] of units) if (!(id in s.present)) s.present[id] = false;
      }
      return s;
    });
  }
}
