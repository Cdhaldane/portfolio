import { ascii, bytesOf, hex, hex2, hex3, u16 } from "./bytes.mjs";
import { UnitChange } from "./change.mjs";
import { parseRoute, routeKey, routeLabel, tp20, uds } from "./cars.mjs";
import { Elm327 } from "./elm.mjs";
import { FROZEN, frozenCode, parseChecks, parseNames, parseReadiness, parseResults } from "./emissions.mjs";
import { AdapterTimeout, BusError, CarMoving, IoError, LinkLost, NoAnswer, NotReady, Refused, SpeaksKwp1281 } from "./errors.mjs";
import { CLEAR, mayChange } from "./guard.mjs";
import { IsoTpLink, KlineLink, KwpClient } from "./kwp.mjs";
import { kwpStatus } from "./faultText.mjs";
import { exchanges } from "./log.mjs";
import { parseCodes, supported } from "./obd.mjs";
import { CODING } from "./services.mjs";
import { Mutex, time } from "./time.mjs";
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

/** How long an identifier a unit does not have is left alone. */
const ASK_AGAIN_MS = 60_000;
/** After this many failures in a row a unit is asked for one identifier at a time. */
const ONE_BY_ONE = 3;
/** Requests longer than one frame are beyond an ELM327: service 22 and three identifiers fit. */
const PER_REQUEST = 3;
/** Identifiers from F000 up name the car and its units: chassis number, serial numbers, keys. */
export const EXPLORE_END = 0xefff;
/** The mark of a chassis number, wherever a unit keeps it. */
const VIN = /[A-HJ-NPR-Z0-9]{17}/;

/** Lines of log kept with a unit that said something and still could not be read. */
const MAX_TRACE = 60;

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
    /** Length of the data behind each identifier read so far, and until when the missing ones are skipped. */
    this._sizes = new Map();
    this._missing = new Map();
    /** How often in a row each unit failed to answer several identifiers at once, though it has them all. */
    this._apart = new Map();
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
    const r = await this._engineValue(0x0d, 1);
    if (!r) throw new IoError("The engine computer does not say whether the car stands still. Is the ignition on?");
    if (r[0] > 0) throw new CarMoving(r[0]);
  }

  /** Refuses when the car is known to move. For when the engine computer may be out of reach. */
  async _refuseMoving() {
    try {
      await this._requireParked();
    } catch (e) {
      if (!(e instanceof IoError) || e instanceof CarMoving || e instanceof LinkLost || e instanceof AdapterTimeout) throw e;
      this.log.note("the engine computer is out of reach, so the driver's word counts that the car is parked");
    }
  }

  /** The data of one live value, asked for again when an answer gets lost, or null. */
  async _engineValue(pid, bytes) {
    for (let i = 0; i < 4; i++) {
      const r = await this.elm.fastObd(bytesOf(0x01, pid));
      if (r && r.length >= 2 + bytes) return r.slice(2);
    }
    return null;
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

  /**
   * Many live values, several per request where the unit goes along: that is what makes a page full of
   * them usable. How long each value is, is learned from reading it on its own first.
   *
   * @param signals  of one car; a derived one brings its inputs along
   * @param onValues gets { key: value or null } piece by piece
   */
  async readSignals(car, signals, onValues) {
    const inputs = (s) => (s.from ? s.from.map((key) => car.signals.find((x) => x.key === key)) : [s]);
    const idOf = (s) => `${hex3(s.tx)}:${s.did.toString(16)}`;
    const reads = new Map();
    for (const s of signals.flatMap(inputs)) reads.set(idOf(s), { id: idOf(s), tx: s.tx, rx: s.rx, did: s.did });

    const data = new Map();
    const waiting = new Set(signals);
    const settle = () => {
      const values = {};
      for (const s of waiting) {
        const from = inputs(s);
        if (!from.every((x) => data.has(idOf(x)))) continue;
        waiting.delete(s);
        const got = from.map((x) => (data.get(idOf(x)) ? x.decode(data.get(idOf(x))) : null));
        values[s.key] = got.some((v) => v === null) ? null : s.from ? s.compute(...got) : got[0];
      }
      if (Object.keys(values).length) onValues(values);
    };

    // A unit that keeps silent is left alone until the next round: each silence costs a second.
    const silences = new Map();
    const alone = [];
    const together = new Map();
    for (const r of reads.values()) {
      if ((this._missing.get(r.id) ?? 0) > time.now()) data.set(r.id, null);
      else if (this._sizes.has(r.id)) together.set(r.tx, [...(together.get(r.tx) || []), r]);
      else alone.push(r);
    }
    settle();
    for (const [tx, list] of together) {
      const n = this._apart.get(tx) >= ONE_BY_ONE ? 1 : PER_REQUEST;
      for (let at = 0; at < list.length; at += n) {
        const part = list.slice(at, at + n);
        const got = silences.get(tx) >= 2 ? null : await this._readTogether(part);
        if (got) part.forEach((r) => data.set(r.id, got.get(r.id)));
        else await this._readAlone(part, data, silences);
        settle();
      }
    }
    for (const r of alone) {
      await this._readAlone([r], data, silences);
      settle();
    }
  }

  /** Data by id, or null when the answer does not add up. */
  _readTogether(part) {
    return this._locked(async () => {
      const size = part.reduce((n, r) => n + 2 + this._sizes.get(r.id), 1);
      const request = bytesOf(0x22, ...part.flatMap((r) => [r.did >> 8, r.did & 0xff]));
      const m = await this._orRestart(() => this.elm.fastRead(part[0].tx, part[0].rx, request, size));
      if (!m || m[0] !== 0x62) return null;
      const got = new Map();
      let at = 1;
      for (const r of part) {
        const end = at + 2 + this._sizes.get(r.id);
        if (end > m.length || u16(m, at) !== r.did) continue;
        got.set(r.id, m.slice(at + 2, end));
        at = end;
      }
      if (at !== m.length || got.size !== part.length) return null;
      if (part.length > 1) this._apart.delete(part[0].tx);
      return got;
    });
  }

  async _readAlone(part, data, silences) {
    let complete = true;
    for (const r of part) {
      if (silences.get(r.tx) >= 2) {
        data.set(r.id, null);
        complete = false;
        continue;
      }
      let silent = false;
      const d = await this._locked(() =>
        this._orRestart(async () => {
          try {
            return await new UdsClient(this.elm, r.tx, r.rx).read(r.did);
          } catch (e) {
            silent = e instanceof NoAnswer;
            if (e instanceof Refused && e.code === 0x31) this._missing.set(r.id, time.now() + ASK_AGAIN_MS);
            if (e instanceof Refused || e instanceof NoAnswer) return null;
            throw e;
          }
        }),
      );
      silences.set(r.tx, silent ? (silences.get(r.tx) || 0) + 1 : 0);
      data.set(r.id, d);
      if (!d || d.length !== this._sizes.get(r.id)) complete = false;
      if (d) this._sizes.set(r.id, d.length);
    }
    // Each one is there and as long as expected, yet not together.
    if (complete && part.length > 1) this._apart.set(part[0].tx, (this._apart.get(part[0].tx) || 0) + 1);
  }

  // --- Exploring ----------------------------------------------------------------------------

  /**
   * Which identifiers of a unit answer, from `from` to `to`. Only reads, and only standing still: nobody
   * has written down what a unit does when it is asked for all of them.
   *
   * @param onFound (did, data) @param onStep (did)
   */
  explore(route, from, to, { onFound, onStep = () => {} }) {
    return this._locked(async () => {
      if (route.kind !== "uds") throw new IoError("This module does not have numbered values");
      let silent = 0;
      const { log } = this.elm;
      log.note(`explore ${hex3(route.tx)}: ${from.toString(16)} to ${to.toString(16)}`);
      // Thousands of lines would push everything else out of the log.
      this.elm.log = { tx() {}, rx() {}, note: (s) => log.note(s) };
      try {
        for (let did = from; did <= Math.min(to, EXPLORE_END); did++) {
          onStep(did);
          // Again and again: this takes minutes, and somebody may drive off.
          if ((did - from) % 128 === 0) await this._requireParked();
          const request = bytesOf(0x22, did >> 8, did);
          let m = null;
          try {
            m = await this.elm.fastRead(route.tx, route.rx, request, 7);
            // Longer than a frame, busy, or lost on the way: worth a proper look.
            if (!m) m = await this.elm.isoTp(route.tx, route.rx, request);
          } catch (e) {
            if (e instanceof AdapterTimeout) await this.elm.reset();
            else if (!(e instanceof NoAnswer)) throw e;
          }
          if (!m) {
            if (++silent >= 4) throw new IoError("The module stopped answering. Turn the ignition off and on, then try a smaller part.");
            continue;
          }
          silent = 0;
          if (m[0] === 0x7f) {
            if (m[2] === 0x11 || m[2] === 0x7f) throw new Refused(m[2]);
            continue;
          }
          if (m.length > 3 && u16(m, 1) === did && !VIN.test(ascii(m, 3))) onFound(did, m.slice(3));
        }
      } finally {
        this.elm.log = log;
      }
    });
  }

  /** What a unit says about itself and its faults, as lines of text: for a file, not for the screen. */
  details(route) {
    return this._locked(async () => {
      const client = new UdsClient(this.elm, route.tx, route.rx);
      const out = [];
      for (const [did, name, text] of [
        [0xf187, "part number", true],
        [0xf191, "hardware", true],
        [0xf189, "software", true],
        [0xf197, "name", true],
        [CODING, "coding", false],
      ]) {
        const d = await unless([Refused, NoAnswer], null, () => client.read(did));
        if (d) out.push(`${name}: ${text ? ascii(d) : hex(d)}`);
      }
      for (const f of await unless([Refused, NoAnswer], [], () => client.faults())) {
        const d = await unless([Refused, NoAnswer], null, () => client.extended(f.code));
        out.push(`fault ${f.code.toString(16).toUpperCase().padStart(6, "0")} status ${hex2(f.status)}: ${d ? hex(d.slice(2)) : "no details"}`);
      }
      return out;
    });
  }

  // --- Fault codes --------------------------------------------------------------------------

  /**
   * Reads every unit in `modules`.
   *
   * A unit whose route is known is asked that way first. For the rest all units are tried over one route
   * type before moving to the next, because changing the adapter's protocol is slow.
   *
   * @param thorough also try the slow K-line starts for units that never answered
   * @param lead     a lead takes pin 3 of the plug to the adapter's K-line. Many leave the CAN pins out, so only
   *                 the K-line is asked, and it is up to the driver that the car stands still.
   */
  async scan(car, modules, { thorough = false, lead = false, onResult = () => {}, onStep = () => {} } = {}) {
    const results = new Map();
    const tried = new Map();
    /** What silent units said all the same. */
    const said = new Map();
    const run = { deadBus: 0 };
    if (modules.some((m) => m.onlyParked)) await this._locked(() => (lead ? this._refuseMoving() : this._requireParked()));

    const attempt = async (m, route) => {
      onStep(`${m.name}: ${routeLabel(route)}`);
      const from = this.log.count;
      const r = await this._locked(() => this._tryRead(car, m, route, run));
      if (r.state === SILENT) {
        said.set(m.id, [...(said.get(m.id) || []), ...exchanges(this.log.since(from))]);
        tried.set(m.id, [...(tried.get(m.id) || []), r.message || routeLabel(route)]);
        return;
      }
      if (r.state !== PROBLEM) this.routes.putRoute(car.id, m.id, route);
      results.set(m.id, r);
      onResult(r);
    };

    for (const m of modules) {
      const known = this.routes.getRoute(car.id, m.id);
      if (known && (!lead || known.kind === "kline")) await attempt(m, known);
    }

    const stages = [
      (r) => r.kind === "obd",
      (r) => r.kind === "uds",
      (r) => r.kind === "kwp",
      (r) => r.kind === "tp20",
      (r) => r.kind === "kline" && !r.fast,
      (r) => r.kind === "kline" && r.fast,
    ];
    for (const inStage of lead ? stages.slice(4) : thorough ? stages : stages.slice(0, 4)) {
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
      const trace = (said.get(m.id) || []).slice(0, MAX_TRACE);
      const why = trace.length || lead ? m.hint : m.whySilent || m.hint;
      const r = { id: m.id, name: m.name, state: SILENT, route: null, ident: null, faults: [], message: [how, why].filter(Boolean).join(". ") || null, trace };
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
            ? await this._readUds(car, m, route)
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
        return problem([`Answers, but: ${e.message} (${hex2(e.code)})`, m.hint].filter(Boolean).join(". "));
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

  async _readUds(car, m, route) {
    const client = new UdsClient(this.elm, route.tx, route.rx);
    const faults = (await client.faults()).map((f) => {
      const status = [
        f.failingNow && "failing now",
        f.confirmed && "stored",
        f.pending && !f.confirmed && "pending",
        f.lamp && "warning light on",
      ].filter(Boolean);
      const raw = `${f.code.toString(16).toUpperCase().padStart(6, "0")} status ${hex2(f.status)}`;
      const [code, text] = this.texts.describeUds(f.code, m.id, car);
      return this.texts.fault(code, text, status.join(", ") || "logged", f.failingNow, raw, car);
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
      const [active, words] = kwpStatus(f.status, m.id, car);
      const raw = `${f.number.toString(16).toUpperCase().padStart(4, "0")} status ${hex2(f.status)}`;
      return this.texts.fault(code, text, words, active, raw, car);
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
        const r = await this.elm.isoTp(0x7e0, 0x7e8, bytesOf(0x04), 1000, CLEAR);
        if (r[0] === 0x7f) throw new Refused(r[2]);
      } else if (route.kind === "uds") {
        await new UdsClient(this.elm, route.tx, route.rx).clear();
      } else {
        await this._withKwp(route, (kwp) => kwp.clear());
      }
      return this._tryRead(car, m, route);
    });
  }

  // --- Changing things ----------------------------------------------------------------------

  /** Runs `fn` once the car is as it has to be. */
  async _whenReady(conditions, fn) {
    // The pretend driver does as the job says.
    if (this.simulated) this.transport.engine = conditions.engine || "off";
    try {
      await this._requireReady(conditions);
      return await fn();
    } finally {
      if (this.simulated) this.transport.engine = null;
    }
  }

  /** Standing still, the engine as the job needs it, and enough battery that nothing breaks off half way. */
  async _requireReady({ engine = "off", volts = 11.8 }) {
    await this._requireParked();
    const r = await this._engineValue(0x0c, 2);
    if (!r) throw new IoError("The engine computer does not say whether the engine runs");
    const rpm = u16(r, 0) / 4;
    if (engine === "off" && rpm > 0) throw new NotReady("Switch the engine off and leave the ignition on.");
    if (engine === "on" && rpm < 400) throw new NotReady("Start the engine first.");
    const now = await this.elm.voltage();
    if (now === null) throw new IoError("The adapter does not say how full the battery is");
    if (now < volts) throw new NotReady(`The battery is at ${now.toFixed(1)} V and this needs ${volts}. Connect a charger first.`);
  }

  /** @param fn gets a UnitChange for the unit behind `route` */
  _change(route, conditions, what, fn) {
    return this._locked(async () => {
      if (route?.kind !== "uds" || !mayChange(route)) throw new IoError("This page does not change this module");
      return this._whenReady(conditions, () => {
        this.log.note(`${what}: ${hex3(route.tx)}`);
        return fn(new UnitChange(this.elm, route.tx, route.rx));
      });
    });
  }

  /** Some identifiers of a unit; those it does not have are missing. */
  readData(route, dids) {
    return this._locked(async () => {
      const client = new UdsClient(this.elm, route.tx, route.rx);
      const out = {};
      for (const did of dids) {
        const d = await unless([Refused], null, () => client.read(did));
        if (d) out[did] = d;
      }
      return out;
    });
  }

  writeData(route, did, expected, next, options) {
    return this._change(route, {}, `write ${did.toString(16)}`, (unit) => unit.write(did, expected, next, options));
  }

  routine(route, r, onStatus) {
    return this._change(route, r, `routine ${r.id}`, (unit) => unit.routine(r.id, { ...r, onStatus }));
  }

  findOutputs(route, from, to, handlers) {
    return this._change(route, {}, "looking for outputs", (unit) => unit.findOutputs(from, to, { ...handlers, parked: () => this._requireParked() }));
  }

  tryOutput(route, did, state, seconds) {
    return this._change(route, {}, `output ${did.toString(16)}`, (unit) => unit.output(did, state, seconds));
  }

  /** Runs `fn` with a KWP2000 unit in one of its test modes, and always ends the mode. */
  _kwpMode(car, m, what, begin, end, fn) {
    return this._locked(async () => {
      const route = this.routes.getRoute(car.id, m.id);
      if (!route) throw new IoError(`Scan the car first, so the page knows how to reach ${m.name}`);
      if (route.kind === "obd" || route.kind === "uds" || !mayChange(route)) throw new IoError(`${m.name} answers over ${routeLabel(route)}, which has no such tests`);
      return this._whenReady({}, () => {
        this.log.note(`${what}: ${m.id} ${m.name}`);
        return this._withKwp(route, async (kwp) => {
          try {
            await begin(kwp);
            return await fn(kwp);
          } finally {
            await this.elm.shield(() => end(kwp)).catch((e) => this.log.note(`ending the test: ${e.message}`));
          }
        });
      });
    });
  }

  kwpOutputs(car, m, fn) {
    return this._kwpMode(car, m, "output tests", (kwp) => kwp.beginOutputs(), (kwp) => kwp.endOutputs(), fn);
  }

  kwpBasic(car, m, group, fn) {
    return this._kwpMode(car, m, `basic settings ${group}`, (kwp) => kwp.beginBasic(group), (kwp) => kwp.endBasic(group), fn);
  }

  // --- Emission tests -----------------------------------------------------------------------

  /** Self-tests, the frozen moment, measured results and software of the engine computer. Only reads. */
  emissions(onStep = () => {}) {
    return this._locked(async () => {
      const ask = async (...request) => {
        const r = await unless([NoAnswer], null, () => this.elm.isoTp(0x7e0, 0x7e8, bytesOf(...request), 300));
        return r && r[0] === request[0] + 0x40 ? r : null;
      };
      onStep("Self-tests");
      /** Everything the bits in the answers to 00, 20, 40 ... stand for. */
      const listed = async (request, from) => {
        const out = [];
        for (let base = 0; base <= 0xe0; base += 0x20) {
          const r = await ask(...request(base));
          const got = r ? supported(base, r.slice(from)) : [];
          out.push(...got.filter((id) => id % 0x20 !== 0));
          if (!got.includes(base + 0x20)) break;
        }
        return out;
      };
      const status = await ask(0x01, 0x01);
      if (!status || status.length < 6) throw new IoError("The engine computer does not report its self-tests. Is the ignition on?");
      const since = {};
      for (const [pid, key, bytes] of [[0x30, "warmups", 1], [0x31, "km", 2], [0x4e, "minutes", 2]]) {
        const r = await ask(0x01, pid);
        if (r && r.length >= 2 + bytes) since[key] = bytes === 1 ? r[2] : u16(r, 2);
      }
      const permanent = await ask(0x0a);

      onStep("Frozen values");
      const code = await ask(0x02, 0x02, 0x00);
      const frozen = { code: code && frozenCode(code), values: [] };
      if (frozen.code) {
        const kept = await listed((base) => [0x02, base, 0x00], 3);
        for (const p of FROZEN.filter((x) => kept.includes(x.id))) {
          const r = await ask(0x02, p.id, 0x00);
          if (r && r.length >= 3 + p.bytes) frozen.values.push({ name: p.name, unit: p.unit, value: p.decode(r.slice(3)) });
        }
      }

      onStep("Measured results");
      const results = [];
      for (const id of await listed((base) => [0x06, base], 2)) {
        const r = await ask(0x06, id);
        if (r) results.push(...parseResults(r));
      }

      onStep("Software");
      const names = await ask(0x09, 0x04);
      const checks = await ask(0x09, 0x06);
      return {
        readiness: parseReadiness(status.slice(2)),
        since,
        permanent: permanent ? parseCodes(permanent) : [],
        frozen,
        results,
        software: { names: names ? parseNames(names, 16) : [], checks: checks ? parseChecks(checks) : [] },
      };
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
