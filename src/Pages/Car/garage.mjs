import { Bench } from "./core/bench.mjs";
import { ascii, hex, hex3, hexToBytes, u16 } from "./core/bytes.mjs";
import { CarLink, FAULTS, routeMemory } from "./core/carLink.mjs";
import { carById, carOfVin } from "./core/cars.mjs";
import { AdapterTimeout, BusError, Cancelled, CarMoving, IoError, LinkLost, Refused } from "./core/errors.mjs";
import { FaultText } from "./core/faultText.mjs";
import { mayChange, mayWrite } from "./core/guard.mjs";
import { SessionLog } from "./core/log.mjs";
import { PID_BY_KEY } from "./core/obd.mjs";
import { watchText } from "./core/report.mjs";
import { FOUND_NAMES } from "./core/golfNumbers.mjs";
import { BATTERY, CODING, INSPECTION, LOGINS, OUTPUT_UNITS, ROUTINES, SERVICE_COUNTERS, nextBattery } from "./core/services.mjs";
import { Store } from "./core/store.mjs";
import { checkCancelled, sleep, time } from "./core/time.mjs";
import { ENGINE_KEYS, HANDLE_CODE, hasHandleCode, handleVerdict, trimVerdict } from "./core/verdicts.mjs";
import { Watcher, csvHeader, csvLine } from "./core/watch.mjs";
import { keepAwake } from "./link/awake.mjs";
import { BleTransport } from "./link/ble.mjs";
import { SimTransport } from "./link/sim.mjs";

/*
 * The page's one engine: the connection, and whatever is running over it. The
 * screens only draw `state` and call the methods here.
 *
 * Only one thing runs at a time. Starting another stops the first.
 */

const TEXTS_URL = "/assets/car/dtc.txt";
/** Readings kept per gauge for its line. */
const HISTORY = 160;
/** Voltage readings kept for the line of a watched drive. */
const WATCH_VOLTS = 600;
/** How often to try to get the adapter back during a drive, 5 s apart. */
const COME_BACK_TRIES = 60;

/** The modules that matter while the Golf is losing some of them, most telling first. */
const FAULT_NOW = ["19", "16", "15", "17", "03", "44", "02", "01", "09", "13", "A5"];

const IDLE_SCAN = { running: false, label: "", step: "", total: 0, results: [], report: null, message: null };
const IDLE_LIVE = { running: false, values: {}, history: {}, recording: null, rows: 0, rounds: 0 };
const IDLE_WATCH = {
  running: false,
  simulated: false,
  elapsedMs: 0,
  names: {},
  /** true, false, or null for a unit that has never answered */
  present: {},
  down: {},
  events: [],
  last: null,
  volts: [],
  drops: [],
  verdict: null,
  file: null,
  note: null,
};
const IDLE_TEST = { job: null, running: false, logging: false, step: "", progress: null, readings: [], verdict: null, message: null };
const IDLE_WHEELS = { running: false, searching: null, group: null, speeds: [], peaks: [0, 0, 0, 0], spun: [], blocks: [], message: null };
const IDLE_TOOL = { working: null, result: null };
/** `found` is every identifier that answered: { did, hex, changes }. */
const IDLE_EXPLORE = { running: false, unit: null, step: "", progress: null, found: [], rounds: 0, message: null };
/** The parts an exploration is cut into, by first identifier. */
export const EXPLORE_PART = 0x1000;

/** Reading and writing one identifier of one module. `kind` is the screen it belongs to: coding or adapt. */
const IDLE_CHANGE = { running: false, kind: null, unit: null, did: null, data: null, info: null, next: null, step: "", message: null, done: null };
const IDLE_SERVICE = { running: false, job: null, step: "", message: null, done: null, counters: null, battery: null };
const IDLE_OUTPUTS = { running: false, unit: null, step: "", progress: null, message: null, current: null, on: false, trying: null, group: null, values: null, done: null };
const IDLE_EMISSIONS = { running: false, step: "", message: null, result: null };

/** Part number, software, name and family of a module. */
const ABOUT = { part: 0xf187, software: 0xf189, name: 0xf197, odx: 0xf19e };
const aboutText = (data) => Object.fromEntries(Object.entries(ABOUT).map(([key, did]) => [key, data[did] ? ascii(data[did]) : ""]));
/** The refusal of a module that wants a login first. */
const NEEDS_LOGIN = 0x33;
/** How long an output found by asking is switched on. */
const TRY_SECONDS = 3;
/** The number some units give when their list of output tests is over. */
const NO_MORE_OUTPUTS = 0x04ab;

const adapterTransport = (device, log) => new BleTransport(device, log);
const simulatorTransport = (carId) => new SimTransport(carId);
const fetchTexts = async () => {
  const r = await fetch(TEXTS_URL);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.text();
};

export class Garage {
  constructor({ store = new Store(), adapter = adapterTransport, simulator = simulatorTransport, loadTexts = fetchTexts, awake = keepAwake } = {}) {
    this.store = store;
    this.log = new SessionLog();
    this.texts = new FaultText();
    this._adapter = adapter;
    this._simulator = simulator;
    this._loadTexts = loadTexts;
    this._keepAwake = awake;

    this.link = null;
    /** The connection job and the running operation: { ctl, done }. */
    this._linkJob = null;
    this._op = null;
    this._device = null;
    this._simScans = [];
    this._trims = { idle: null, raised: null };
    this._wantRecording = false;
    /** Logins a module has refused. Trying one again could lock it. */
    this._refusedLogins = new Set();
    /** Lets the running output test go on. */
    this._goOn = null;

    this.listeners = new Set();
    this.subscribe = (fn) => {
      this.listeners.add(fn);
      return () => this.listeners.delete(fn);
    };
    this.state = { conn: { state: "off" }, volts: null, supported: new Set(), files: 0, toast: null, tool: IDLE_TOOL, known: null };
    this._loadCar(carById(store.carId));
    this._getTexts();
  }

  _set(patch) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((fn) => fn());
  }

  /** Changes some fields of one part of the state. */
  _patch(part, fields) {
    this._set({ [part]: { ...this.state[part], ...fields } });
  }

  get simulated() {
    return this.link?.simulated === true;
  }

  get connected() {
    return this.state.conn.state === "on";
  }

  /** What is running that starting something else would end, or null. */
  get running() {
    const { watch, test, scan, wheels, live, tool, explore, change, service, outputs, emissions } = this.state;
    if (watch.running) return "watch";
    if (test.running) return test.job;
    if (scan.running) return "scan";
    if (wheels.running) return "brakes";
    if (live.recording !== null) return "live";
    if (explore.running) return "explore";
    if (change.running) return change.kind;
    if (service.running) return service.job;
    if (outputs.running) return outputs.group === null ? "outputs" : "basic";
    if (emissions.running) return "emissions";
    return tool.working ? "tools" : null;
  }

  /** Closing the page now would cut a recording short, or a change to the car. */
  get busyRecording() {
    const { watch, live, test, explore, change, service, outputs } = this.state;
    return change.running || service.running || outputs.running || watch.running || explore.running || live.recording !== null || (test.running && test.logging);
  }

  say(toast) {
    this._set({ toast: toast && { text: toast, id: time.now() } });
  }

  /** The table of fault descriptions. A failed download is tried again before the next scan. */
  _getTexts() {
    if (this.texts.loaded) return Promise.resolve();
    this._textsLoading ??= this._loadTexts()
      .then((text) => {
        this.texts.load(text);
        this._set({ history: this._scansOf(this.state.car) });
      })
      .catch((e) => this.log.note(`fault texts: ${e.message}`))
      .finally(() => {
        this._textsLoading = null;
      });
    return this._textsLoading;
  }

  textsReady() {
    return this._getTexts();
  }

  /** Every code the page can explain for this car, by code or by words. */
  lookUp(query) {
    return this.texts.search(query, this.state.car);
  }

  // --- Cars ---------------------------------------------------------------------------------

  choose(car) {
    if (car.id === this.state.car.id) return;
    if (this.simulated) this.disconnect();
    else this.stop();
    this.store.carId = car.id;
    this._loadCar(car);
  }

  _loadCar(car) {
    this._trims = { idle: null, raised: null };
    /** What was saved and found on a simulated car. It goes away with it. */
    this._simBackups = [];
    this._simOutputs = {};
    this._set({
      car,
      gauges: this.store.gauges(car.id) || car.defaultGauges,
      extra: this.simulated ? [] : this.store.extraModules(car.id),
      scan: IDLE_SCAN,
      live: IDLE_LIVE,
      watch: IDLE_WATCH,
      wheels: IDLE_WHEELS,
      test: IDLE_TEST,
      explore: IDLE_EXPLORE,
      change: IDLE_CHANGE,
      service: IDLE_SERVICE,
      outputs: IDLE_OUTPUTS,
      emissions: IDLE_EMISSIONS,
      handleModules: [],
      history: this._scansOf(car),
    });
  }

  _scansOf(car) {
    return this.simulated ? this._simScans.filter((r) => r.carId === car.id) : this.store.scans(car.id).map((r) => this.texts.reread(r, car));
  }

  // --- Connection ---------------------------------------------------------------------------

  /** @param device what pickAdapter returned */
  connect(device) {
    this._device = device;
    this._set({ known: device.name || "the adapter" });
    this._open(() => this._adapter(device, this.log));
  }

  /** The adapter that was used last, without the browser's list. */
  reconnect() {
    if (this._device) this.connect(this._device);
  }

  connectSimulator() {
    this._open(() => this._simulator(this.state.car.id));
  }

  _open(transport) {
    const old = this._linkJob;
    const op = this._op;
    old?.ctl.abort();
    op?.ctl.abort();
    const job = { ctl: new AbortController() };
    this._linkJob = job;
    const { signal } = job.ctl;
    this._set({ conn: { state: "connecting", step: "Looking for the adapter" } });
    job.done = (async () => {
      await old?.done;
      await op?.done;
      try {
        checkCancelled(signal);
        const link = await this._establish(transport(), signal);
        await this._settle(link, signal);
        await this._idle(link, signal);
      } catch (e) {
        if (e instanceof Cancelled) return;
        this.log.note(`connect: ${e.message}`);
        this._hangUp();
        this._set({ volts: null, conn: { state: "failed", message: e.message || "Could not connect" } });
      }
    })();
  }

  _hangUp() {
    this.link?.close();
    this.link = null;
  }

  async _establish(transport, signal) {
    this._hangUp();
    this._set({ conn: { state: "connecting", step: `Connecting to ${transport.label}` } });
    const link = new CarLink(transport, this.log, this.texts, transport.simulated ? routeMemory() : this.store);
    this.link = link;
    await link.withSignal(signal).open();
    return link;
  }

  async _pids(link) {
    try {
      return new Set(await link.supportedPids());
    } catch (e) {
      if (e instanceof BusError) return new Set();
      throw e;
    }
  }

  /** Finds out what is on the other side of the plug. */
  async _settle(raw, signal) {
    const link = raw.withSignal(signal);
    this._set({ conn: { state: "connecting", step: "Asking the car" } });
    const volts = await link.voltage();
    const supported = await this._pids(link);
    this._set({ volts, supported });
    if (supported.size) {
      const vin = await link.vin();
      const car = vin && carOfVin(vin);
      if (car && car.id !== this.state.car.id) {
        this.store.carId = car.id;
        this._loadCar(car);
        this.say(`This is the ${car.name}, so I switched to it.`);
      }
    }
    const { car } = this.state;
    this._set({
      conn: { state: "on", label: link.label, adapter: link.elm.version, simulated: link.simulated, ignition: supported.size > 0 },
      extra: link.simulated ? [] : this.store.extraModules(car.id),
      history: this._scansOf(car),
    });
  }

  /** Keeps an eye on voltage and connection while nothing else runs. */
  async _idle(raw, signal) {
    const link = raw.withSignal(signal);
    for (;;) {
      await sleep(4000, signal);
      if (this._op) continue;
      try {
        this._set({ volts: await link.voltage() });
        if (!this.state.conn.ignition && (await this._pids(link)).size) await this._settle(raw, signal);
      } catch (e) {
        if (!(e instanceof AdapterTimeout)) throw e;
        this.log.note("idle: no reaction");
      }
    }
  }

  _lost(e) {
    this._linkJob?.ctl.abort();
    this._hangUp();
    this._set({ volts: null, conn: { state: "failed", message: e.message } });
  }

  async disconnect() {
    const { _op: op, _linkJob: job } = this;
    const wasSimulated = this.simulated;
    op?.ctl.abort();
    job?.ctl.abort();
    this._linkJob = null;
    await op?.done;
    await job?.done;
    if (this._linkJob) return; // connected again in the meantime
    this._hangUp();
    this._set({ volts: null, supported: new Set(), conn: { state: "off" } });
    // Nothing made up may stay on screen beside the real car.
    if (wasSimulated) this._loadCar(this.state.car);
  }

  // --- One thing at a time ------------------------------------------------------------------

  /**
   * @param begin shows that this has started
   * @param fail  shows why it ended early
   * @param end   always runs last, also after Stop
   * @param awake keep the screen on
   */
  _run({ begin, fail, end = () => {}, awake = false }, block) {
    const old = this._op;
    old?.ctl.abort();
    const op = { ctl: new AbortController() };
    this._op = op;
    begin();
    op.done = (async () => {
      if (old) {
        await old.done;
        begin(); // the old one's end may have written over it
      }
      let release = null;
      try {
        checkCancelled(op.ctl.signal);
        if (!this.link) throw new IoError("Connect to the adapter first.");
        if (awake) release = this._keepAwake();
        await block(this.link.withSignal(op.ctl.signal));
      } catch (e) {
        if (!(e instanceof Cancelled)) {
          this.log.note(`stopped: ${e.message}`);
          if (e instanceof LinkLost) this._lost(e);
          fail(e.message || "Something went wrong");
        }
      } finally {
        release?.();
        end();
        if (this._op === op) this._op = null;
      }
    })();
    return op.done;
  }

  stop() {
    this._op?.ctl.abort();
  }

  // --- Scanning -----------------------------------------------------------------------------

  allModules() {
    const { car, extra } = this.state;
    const named = (m) => (car.id === "golf" && FOUND_NAMES[m.id] ? { ...m, name: FOUND_NAMES[m.id] } : m);
    return [...car.modules, ...extra.map(named)];
  }

  _report(link, label, modules, voltage, lead = false) {
    const { car } = this.state;
    return { carId: car.id, carName: car.name, at: Date.now(), voltage, simulated: link.simulated, label, modules, ...(lead && { lead }) };
  }

  /** The units on the far pin, through a lead that takes it to the pin the adapter listens on. */
  scanLead() {
    const { modules, farPin } = this.state.car;
    return this.startScan(modules.filter((m) => !farPin.near.includes(m.id)), { label: "with the pin 3 lead", lead: true });
  }

  startScan(modules = this.allModules(), { label = "", thorough = true, lead = false } = {}) {
    const { car } = this.state;
    return this._run(
      {
        begin: () => this._set({ scan: { ...IDLE_SCAN, running: true, label, total: modules.length, step: "Starting" } }),
        fail: (message) => this._patch("scan", { message }),
        end: () => this._patch("scan", { running: false }),
        awake: true,
      },
      async (link) => {
        await Promise.race([this._getTexts(), sleep(5000, link.signal)]);
        const results = await link.scan(car, modules, {
          thorough,
          lead,
          onResult: (r) => this._patch("scan", { results: [...this.state.scan.results, r] }),
          onStep: (step) => this._patch("scan", { step }),
        });
        const report = this._report(link, label, results, await link.voltage(), lead);
        this._keep(report);
        this._patch("scan", { results, report });
      },
    );
  }

  _keep(report) {
    if (report.simulated) this._simScans = [report, ...this._simScans];
    else if (!this.store.saveScan(report)) this.say("This browser has no room to save the scan. Share it if you want to keep it.");
    this._set({ history: this._scansOf(this.state.car) });
  }

  showReport(report) {
    this._set({ scan: { ...IDLE_SCAN, label: report.label, total: report.modules.length, results: report.modules, report } });
  }

  closeReport() {
    if (!this.state.scan.running) this._set({ scan: IDLE_SCAN });
  }

  deleteReport(report) {
    if (report.simulated) this._simScans = this._simScans.filter((r) => r !== report);
    else this.store.deleteScan(report);
    this._set({ history: this._scansOf(this.state.car) });
    this.closeReport();
  }

  /** The full scan before this one, to compare with. One with a label covered only some modules. */
  before(report) {
    const older = this.state.history.filter((r) => r.at < report.at && r.modules.length > 1);
    return older.find((r) => !r.label) || older[0] || null;
  }

  /**
   * Clears the codes of these modules and reads each one again. The scan with the old codes stays saved. A
   * module that refuses does not stop the rest, and whatever was cleared is shown even if the connection
   * breaks half way.
   */
  clear(ids) {
    const { car } = this.state;
    const modules = this.allModules().filter((m) => ids.includes(m.id));
    const before = this.state.scan.results;
    return this._run(
      {
        begin: () => this._patch("scan", { running: true, step: "Clearing", message: null }),
        fail: (message) => this._patch("scan", { message }),
        end: () => this._patch("scan", { running: false }),
        awake: true,
      },
      async (link) => {
        const done = new Map();
        const refused = [];
        try {
          for (const m of modules) {
            this._patch("scan", { step: `Clearing ${m.name}` });
            try {
              done.set(m.id, await link.clear(car, m));
            } catch (e) {
              if (!(e instanceof IoError) || e instanceof LinkLost || e instanceof CarMoving) throw e;
              refused.push(`${m.name}: ${e.message}`);
            }
          }
        } finally {
          if (done.size) {
            const report = this._report(link, "after clearing", before.map((m) => done.get(m.id) || m), this.state.volts);
            this._keep(report);
            this._patch("scan", { label: report.label, results: report.modules, report });
          }
          if (refused.length) this._patch("scan", { message: `Not cleared. ${refused.join(". ")}` });
        }
      },
    );
  }

  /** The modules that matter while the fault is live. */
  scanFaultNow() {
    const { modules } = this.state.car;
    return this.startScan(FAULT_NOW.map((id) => modules.find((m) => m.id === id)).filter(Boolean), { label: "while the fault was live", thorough: false });
  }

  scanSome(ids, label) {
    return this.startScan(this.state.car.modules.filter((m) => ids.includes(m.id)), { label });
  }

  _found(link, units) {
    this._set({ extra: units });
    if (!link.simulated) this.store.setExtraModules(this.state.car.id, units);
  }

  // --- Live values --------------------------------------------------------------------------

  setGauges(keys) {
    const only = (o) => Object.fromEntries(Object.entries(o).filter(([k]) => keys.includes(k)));
    this.store.setGauges(this.state.car.id, keys);
    this._set({ gauges: keys, live: { ...this.state.live, values: only(this.state.live.values), history: only(this.state.live.history) } });
  }

  startLive() {
    // One that is still coming to a stop does not count: `_run` waits for it.
    const running = this.state.live.running && !this._op?.ctl.signal.aborted;
    if (running || !this.connected) return;
    let file = null;
    let columns = [];
    const endRecording = () => {
      file?.save().then(() => this._filesChanged());
      file = null;
      this._wantRecording = false;
      this._patch("live", { recording: null });
    };
    this._run(
      {
        begin: () => this._patch("live", { running: true }),
        fail: (message) => this.say(message),
        end: () => {
          endRecording();
          this._patch("live", { running: false });
        },
        awake: true,
      },
      async (link) => {
        const start = time.now();
        for (;;) {
          checkCancelled(link.signal);
          const keys = this.state.gauges;
          if (!keys.length) {
            await sleep(300, link.signal);
            continue;
          }
          const began = time.now();
          const row = {};
          const show = (got) => {
            Object.assign(row, got);
            const { values } = this.state.live;
            const history = { ...this.state.live.history };
            for (const [key, v] of Object.entries(got)) if (v != null) history[key] = [...(history[key] || []), v].slice(-HISTORY);
            this._patch("live", { values: { ...values, ...got }, history });
          };
          for (const key of keys) if (PID_BY_KEY[key]) show({ [key]: await link.readPid(PID_BY_KEY[key]) });
          const { car } = this.state;
          await link.readSignals(car, car.signals.filter((s) => keys.includes(s.key)), show);
          this._patch("live", { rounds: 1000 / Math.max(1, time.now() - began) });
          if (this._wantRecording && !file) {
            file = this.store.record(`${this.state.car.id}-live`, link.simulated);
            columns = keys;
            file.line(["elapsed_s", ...columns].join(","));
            this._patch("live", { recording: file.name, rows: 0 });
          }
          if (!this._wantRecording && file) endRecording();
          if (file) {
            file.line([((began - start) / 1000).toFixed(2), ...columns.map((k) => row[k]?.toFixed(3) ?? "")].join(","));
            this._patch("live", { rows: this.state.live.rows + 1 });
          }
        }
      },
    );
  }

  record(on) {
    this._wantRecording = on;
  }

  /** Leaving the live screen stops it, unless it records. */
  leaveLive() {
    if (this.state.live.running && !this._wantRecording) this.stop();
  }

  _filesChanged() {
    this._set({ files: this.state.files + 1 });
  }

  // --- Dropout watcher ----------------------------------------------------------------------

  startWatch() {
    const { car } = this.state;
    return this._run(
      {
        begin: () => this._set({ watch: { ...IDLE_WATCH, running: true, simulated: this.simulated } }),
        fail: (message) => this._patch("watch", { note: message }),
        end: () => this._patch("watch", { running: false }),
        awake: true,
      },
      async (link) => {
        const watcher = new Watcher(link, car);
        const { tracker } = watcher;
        const file = this.store.record(`${car.id}-dropouts`, link.simulated);
        const showEvents = (note) => this._patch("watch", { events: [...tracker.events], note });
        // The browser slows a hidden page down or stops it, which would look like silence.
        const onHide = () => {
          if (document.visibilityState === "hidden") tracker.note(watcher.elapsed, "The page was left or the screen went off. There may be a gap here");
        };
        if (typeof document !== "undefined") document.addEventListener("visibilitychange", onHide);
        file.line(csvHeader(watcher.ids));
        this._patch("watch", { names: watcher.names });
        try {
          for (;;) {
            try {
              await watcher.run({
                onSample: (s) => {
                  file.line(csvLine(s, watcher.ids));
                  const v = s.gatewayVolts ?? s.plugVolts;
                  const { volts } = this.state.watch;
                  this._set({
                    volts: s.plugVolts,
                    watch: {
                      ...this.state.watch,
                      elapsedMs: s.elapsedMs,
                      last: s,
                      volts: v == null ? volts : [...volts, v].slice(-WATCH_VOLTS),
                      down: Object.fromEntries(tracker.down),
                      events: [...tracker.events],
                      present: Object.fromEntries(Object.keys(s.present).map((id) => [id, tracker.everAnswered(id) ? !tracker.down.has(id) : null])),
                    },
                  });
                },
                onDrop: (gone, results) => {
                  this._patch("watch", { drops: [...this.state.watch.drops, { elapsedMs: watcher.elapsed, gone, results }] });
                  if (results.length) this._keep(this._report(link, "during a dropout", results, this.state.volts));
                },
              });
            } catch (e) {
              if (!(e instanceof LinkLost)) throw e;
              tracker.note(watcher.elapsed, "Lost the adapter, reconnecting");
              showEvents("Reconnecting to the adapter");
              const again = await this._comeBack(link);
              if (!again) throw e;
              watcher.link = again;
              tracker.note(watcher.elapsed, "Adapter is back");
              showEvents(null);
            }
          }
        } finally {
          if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onHide);
          const elapsedMs = watcher.elapsed;
          this._patch("watch", { elapsedMs, verdict: tracker.verdict(elapsedMs), events: [...tracker.events], file: { name: file.name, text: file.text() }, note: null });
          const summary = this.store.record(`${car.id}-dropouts`, link.simulated, "txt");
          summary.lines.push(watchText(car, this.state.watch).trimEnd());
          Promise.all([file.save(), summary.save()]).then(() => this._filesChanged());
        }
      },
    );
  }

  /** Tries for some minutes: a stop at the gas station should not end the log. */
  async _comeBack(old) {
    if (old.simulated || !this._device) return null;
    const { signal } = old;
    for (let i = 0; i < COME_BACK_TRIES; i++) {
      await sleep(5000, signal);
      try {
        const link = await this._establish(this._adapter(this._device, this.log), signal);
        this._set({ conn: { state: "on", label: link.label, adapter: link.elm.version, simulated: false, ignition: true } });
        this._linkJob?.ctl.abort();
        const job = { ctl: new AbortController() };
        this._linkJob = job;
        job.done = this._idle(link, job.ctl.signal).catch((e) => {
          if (!(e instanceof Cancelled)) this._lost(e);
        });
        return link.withSignal(signal);
      } catch (e) {
        if (!(e instanceof IoError)) throw e;
        this.log.note(`reconnect: ${e.message}`);
      }
    }
    return null;
  }

  // --- Guided tests -------------------------------------------------------------------------

  _test(job, step, fields, block, logging = false) {
    return this._run(
      {
        begin: () => {
          // What another test left behind must not show up under this one.
          const test = this.state.test.job === job ? this.state.test : IDLE_TEST;
          this._set({ test: { ...test, job, running: true, logging, step, message: null, progress: null, ...fields } });
        },
        fail: (message) => this._patch("test", { message }),
        end: () => this._patch("test", { running: false, logging: false, progress: null }),
        awake: true,
      },
      (link) => block(new Bench(link, this.state.car), link),
    );
  }

  testCharging() {
    return this._test("charge", "Measuring", { verdict: null, readings: [] }, async (bench) => {
      const verdict = await bench.charge((readings, progress) => this._patch("test", { readings, progress }));
      this._patch("test", { verdict });
    });
  }

  testTrims(raised) {
    return this._test("trims", raised ? "Hold 2500 rpm" : "Measuring at idle", {}, async (bench) => {
      this._trims[raised ? "raised" : "idle"] = await bench.trims(raised, (readings, progress) => this._patch("test", { readings, progress }));
      const { idle, raised: high } = this._trims;
      const signed = (v) => `${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(1)} %`;
      const line = (label, p) => p && { label, value: `bank 1 ${signed(p.bank1)}, bank 2 ${signed(p.bank2)}`, bad: false };
      this._patch("test", { readings: [line("Idle", idle), line("2500 rpm", high)].filter(Boolean), verdict: trimVerdict(idle, high) });
    });
  }

  testThermostat() {
    return this._test(
      "thermostat",
      "Logging",
      { verdict: null, readings: [] },
      async (bench, link) => {
        const file = this.store.record(`${this.state.car.id}-thermostat`, link.simulated);
        file.line("elapsed_s,coolant_c,speed_kmh");
        try {
          await bench.thermostat({
            onReadings: (readings, verdict) => this._patch("test", { readings, verdict }),
            onSample: (s) => file.line(`${(s.elapsedMs / 1000).toFixed(1)},${s.ect.toFixed(0)},${s.speed.toFixed(0)}`),
          });
        } finally {
          file.save().then(() => this._filesChanged());
        }
      },
      true,
    );
  }

  testEngine() {
    return this._test(
      "engine",
      "Logging",
      { verdict: null, readings: [] },
      async (bench, link) => {
        const file = this.store.record(`${this.state.car.id}-engine`, link.simulated);
        file.line(["elapsed_s", ...ENGINE_KEYS].join(","));
        try {
          await bench.engine({
            onReadings: (readings, verdict) => this._patch("test", { readings, verdict }),
            onSample: (s) => file.line([(s.elapsedMs / 1000).toFixed(2), ...ENGINE_KEYS.map((k) => s[k]?.toFixed(3) ?? "")].join(",")),
          });
        } finally {
          file.save().then(() => this._filesChanged());
        }
      },
      true,
    );
  }

  startWheels() {
    const brakes = this.state.car.modules.find((m) => m.id === "03");
    return this._run(
      {
        begin: () => this._set({ wheels: { ...IDLE_WHEELS, running: true } }),
        fail: (message) => this._patch("wheels", { message }),
        end: () => this._patch("wheels", { running: false, searching: null }),
        awake: true,
      },
      async (link) => {
        const blocks = await new Bench(link, this.state.car).wheels(brakes, {
          onSearch: (searching) => this._patch("wheels", { searching }),
          onSpeeds: (group, speeds) =>
            this._patch("wheels", { searching: null, group, speeds, peaks: this.state.wheels.peaks.map((p, i) => Math.max(p, speeds[i])) }),
        });
        this._patch("wheels", { blocks, message: "None of the first measuring blocks holds four wheel speeds. Their contents are below." });
      },
    );
  }

  markSpun(corner) {
    const { spun } = this.state.wheels;
    this._patch("wheels", { spun: spun.includes(corner) ? spun.filter((i) => i !== corner) : [...spun, corner] });
  }

  /** Step 1: who reports the handle? If none of the listed modules does, look for more. */
  handleFind() {
    return this._test("handle", "Looking for the code", { verdict: null, readings: [] }, async (bench, link) => {
      const { car } = this.state;
      await Promise.race([this._getTexts(), sleep(5000, link.signal)]);
      const read = (modules) => {
        let n = 0;
        return link.scan(car, modules, {
          onResult: () => this._patch("test", { progress: ++n / modules.length }),
          onStep: (step) => this._patch("test", { step }),
        });
      };
      let results = await read(this.allModules());
      if (!results.some(hasHandleCode)) {
        this._patch("test", { step: "Looking for further modules" });
        const found = await link.findUnits(car, (i, n) => this._patch("test", { progress: i / n }));
        this._found(link, found);
        const seen = new Set(results.map((r) => r.id));
        results = [...results, ...(await read(found.filter((m) => !seen.has(m.id))))];
      }
      const hits = results.filter(hasHandleCode);
      this._keep(this._report(link, "before the handle test", results, this.state.volts));
      this._set({ handleModules: hits });
      this._patch("test", {
        readings: hits.flatMap((m) => m.faults.filter((f) => f.code.startsWith(HANDLE_CODE)).map((f) => ({ label: m.name, value: f.code, bad: true }))),
        message: hits.length ? null : "No module reports the passenger handle right now, so this test has nothing to compare.",
      });
    });
  }

  _handleUnits() {
    const ids = this.state.handleModules.map((m) => m.id);
    return this.allModules().filter((m) => ids.includes(m.id));
  }

  /** Step 2: clear that code, with the handle unplugged. */
  handleClear() {
    return this._test("handle", "Clearing", { verdict: null }, async (bench, link) => {
      for (const m of this._handleUnits()) await link.clear(this.state.car, m);
      this._patch("test", { readings: [{ label: "Code", value: "cleared", bad: false }] });
    });
  }

  /** Step 3: what comes back? */
  handleRead() {
    return this._test("handle", "Reading", { verdict: null, readings: [] }, async (bench, link) => {
      const results = await link.scan(this.state.car, this._handleUnits());
      this._patch("test", { verdict: handleVerdict(results) });
    });
  }

  // --- Tools --------------------------------------------------------------------------------

  _tool(working, block) {
    return this._run(
      {
        begin: () => this._set({ tool: { working, result: null } }),
        fail: (result) => this._patch("tool", { result }),
        end: () => this._patch("tool", { working: null }),
      },
      async (link) => this._patch("tool", { result: await block(link) }),
    );
  }

  /** Looks for units that are not on the car's list. */
  findUnits() {
    return this._tool("Listening first", async (link) => {
      const found = await link.findUnits(this.state.car, (i, n) => this._patch("tool", { working: `Asking address ${i} of ${n}` }));
      this._found(link, found);
      return found.length ? `Found ${found.length}: ${found.map((m) => m.name).join(", ")}. They are part of the next scan.` : "No further modules.";
    });
  }

  /** The way a module answered the last time, or null. */
  _route(m) {
    return (this.link?.routes ?? this.store).getRoute(this.state.car.id, m.id);
  }

  /** How a module is reached, when its values have numbers. */
  _uds(m) {
    const route = this._route(m) || m.routes[0];
    return route.kind === "uds" ? route : null;
  }

  /** The airbag unit is left alone. */
  explorable() {
    return this.allModules().filter((m) => m.id !== "15" && this._uds(m));
  }

  _explore(fields, block) {
    return this._run(
      {
        begin: () => this._patch("explore", { running: true, message: null, progress: null, ...fields }),
        fail: (message) => this._patch("explore", { message }),
        end: () => this._patch("explore", { running: false }),
        awake: true,
      },
      block,
    );
  }

  /** Asks one module for every identifier of one part, and keeps what answered as a file. */
  explore(m, from) {
    const route = this._uds(m);
    return this._explore({ ...IDLE_EXPLORE, running: true, unit: m.id, step: `Reading what ${m.name} says about itself` }, async (link) => {
      const { car } = this.state;
      const part = from.toString(16).toUpperCase().padStart(4, "0");
      const file = this.store.record(`${car.id}-${hex3(route.tx)}-${part}`, link.simulated, "txt");
      const found = [];
      try {
        file.line(`${car.name}, ${m.name}, request ${hex3(route.tx)}, identifiers from ${part}`);
        for (const line of await link.details(route)) file.line(line);
        await link.explore(route, from, from + EXPLORE_PART - 1, {
          onFound: (did, data) => {
            found.push({ did, hex: hex(data), changes: 0 });
            file.line(`${did.toString(16).toUpperCase().padStart(4, "0")} ${hex(data)}`);
            this._patch("explore", { found: [...found] });
          },
          onStep: (did) => {
            if (did % 8 === 0) this._patch("explore", { step: `Asking ${m.name}`, progress: (did - from) / EXPLORE_PART });
          },
        });
        if (!found.length) this._patch("explore", { message: "Nothing in this part answers. Try another one." });
      } finally {
        file.save().then(() => this._filesChanged());
      }
    });
  }

  /** Reads what was found again and again, and counts what changes. Every change goes into a file. */
  watchFound() {
    const { car, explore } = this.state;
    const m = this.allModules().find((x) => x.id === explore.unit);
    const route = m && this._uds(m);
    if (!route) return undefined;
    return this._explore({ step: `Watching ${m.name}`, rounds: 0 }, async (link) => {
      const file = this.store.record(`${car.id}-${hex3(route.tx)}-changes`, link.simulated);
      const found = new Map(explore.found.map((f) => [String(f.did), { ...f, changes: 0 }]));
      const signals = explore.found.map((f) => ({ key: String(f.did), tx: route.tx, rx: route.rx, did: f.did, decode: hex }));
      const start = time.now();
      file.line("elapsed_s,identifier,data");
      try {
        for (let rounds = 1; ; rounds++) {
          checkCancelled(link.signal);
          await link.readSignals({ signals }, signals, (got) => {
            for (const [key, now] of Object.entries(got)) {
              const f = found.get(key);
              if (now === null || now === f.hex) continue;
              found.set(key, { ...f, hex: now, changes: f.changes + 1 });
              file.line(`${((time.now() - start) / 1000).toFixed(2)},${f.did.toString(16).toUpperCase().padStart(4, "0")},${now}`);
            }
          });
          this._patch("explore", { found: [...found.values()], rounds });
          await sleep(20, link.signal);
        }
      } finally {
        file.save().then(() => this._filesChanged());
      }
    });
  }

  // --- Changing the car ---------------------------------------------------------------------

  _module(id) {
    return this.allModules().find((m) => m.id === id) || null;
  }

  /** Modules whose coding and adaptations can be written: those with numbered values, without airbag and keyless. */
  changeable() {
    return this.allModules().filter((m) => m.id !== "15" && this._uds(m) && mayChange(this._uds(m)));
  }

  canWrite(m, did) {
    const route = this._uds(m);
    return route !== null && mayChange(route) && mayWrite(route.tx, did);
  }

  /** One job on the part of the state called `part`. */
  _job(part, fields, block) {
    return this._run(
      {
        begin: () => this._patch(part, { running: true, message: null, done: null, ...fields }),
        fail: (message) => this._patch(part, { message }),
        end: () => this._patch(part, { running: false }),
        awake: true,
      },
      block,
    );
  }

  backups() {
    return this.simulated ? this._simBackups : this.store.backups(this.state.car.id);
  }

  _keepBackup(m, did, data, info) {
    const backup = { at: Date.now(), unit: m.id, name: m.name, did, data: hex(data), part: info?.part || "", software: info?.software || "" };
    if (!this.simulated) return this.store.saveBackup(this.state.car.id, backup);
    this._simBackups = [backup, ...this._simBackups];
    return true;
  }

  /** @param next data to put into the editor, for writing a backup back */
  readChange(kind, m, did, next = null) {
    return this._job("change", { ...IDLE_CHANGE, running: true, kind, unit: m.id, did, step: `Reading ${m.name}` }, async (link) => {
      const got = await link.readData(this._uds(m), [did, ...Object.values(ABOUT)]);
      const data = got[did];
      if (!data) throw new IoError(did === CODING ? `${m.name} has no coding of this kind.` : `${m.name} does not have this number.`);
      const old = next && hexToBytes(next);
      if (old && old.length !== data.length) throw new IoError("The backup has another length than what the module holds now. Was the module replaced or updated?");
      this._patch("change", { data, info: aboutText(got), next: old });
    });
  }

  /** @param code the login, or null */
  writeChange(next, code = null) {
    const { change } = this.state;
    const m = this._module(change.unit);
    return this._job("change", { step: `Writing to ${m.name}. Leave the ignition on` }, async (link) => {
      const keep = (before) => this._keepBackup(m, change.did, before, change.info);
      const data = await this._withLogin(m, code, () => link.writeData(this._uds(m), change.did, change.data, next, { code, keep }));
      this._patch("change", { data, next: null, done: "Written and read back. Turn the ignition off for a minute, then on: many modules only look at it then." });
    });
  }

  /** Runs what needs a login. One that a module refused is not sent to it again. */
  async _withLogin(m, code, fn) {
    if (code === null) return fn();
    const login = [this.simulated, this.state.car.id, m.id, code].join("/");
    if (this._refusedLogins.has(login)) throw new IoError("The module refused this login before. Another try could lock it, so it was not sent.");
    try {
      return await fn();
    } catch (e) {
      if (e.login) this._refusedLogins.add(login);
      throw e;
    }
  }

  /** Reads the coding of every module, into the browser and into a file. */
  saveCodings() {
    return this._job("change", { ...IDLE_CHANGE, running: true, kind: "coding", step: "Reading every coding" }, async (link) => {
      const { car } = this.state;
      const file = this.store.record(`${car.id}-codings`, link.simulated, "txt");
      let saved = 0;
      try {
        for (const m of this.allModules().filter((x) => this._uds(x))) {
          this._patch("change", { step: `Reading ${m.name}` });
          let got;
          try {
            got = await link.readData(this._uds(m), [CODING, ...Object.values(ABOUT)]);
          } catch (e) {
            if (!(e instanceof IoError) || e instanceof LinkLost || e instanceof BusError) throw e;
            file.line(`${m.id} ${m.name}: ${e.message}`);
            continue;
          }
          const info = aboutText(got);
          file.line(`${m.id} ${m.name}: ${got[CODING] ? hex(got[CODING]) : "no coding"} | ${Object.values(info).filter(Boolean).join(" | ")}`);
          if (got[CODING] && this._keepBackup(m, CODING, got[CODING], info)) saved++;
        }
      } finally {
        file.save().then(() => this._filesChanged());
      }
      this._patch("change", { done: `${saved} codings saved in this browser. The same as a file is under Recordings in Tools.` });
    });
  }

  // --- Service functions --------------------------------------------------------------------

  _service(job, step, block) {
    // What another job found or said must not show up under this one.
    const { counters, battery } = this.state.service;
    return this._job("service", { ...IDLE_SERVICE, running: true, counters, battery, job, step }, block);
  }

  async _counters(link) {
    const got = await link.readData(this._uds(this._module("17")), SERVICE_COUNTERS.map(([did]) => did));
    const counters = SERVICE_COUNTERS.filter(([did, , bytes]) => got[did]?.length === bytes).map(([did, label, , show]) => ({ did, label, value: show(got[did]) }));
    this._patch("service", { counters });
    return got;
  }

  readService() {
    return this._service("reminder", "Reading the cluster", async (link) => {
      await this._counters(link);
      if (!this.state.service.counters.length) throw new IoError("This cluster keeps its service counters somewhere else.");
    });
  }

  /** Starts the inspection interval again. */
  resetInspection() {
    return this._service("reminder", "Writing to the cluster. Leave the ignition on", async (link) => {
      const m = this._module("17");
      const got = await this._counters(link);
      if (!INSPECTION.every((did) => got[did]?.length === 2)) throw new IoError("This cluster does not have the two counters of the inspection as expected, so nothing was written.");
      for (const did of INSPECTION) {
        if (u16(got[did], 0) === 0) continue;
        await link.writeData(this._uds(m), did, got[did], Uint8Array.of(0, 0), { keep: (before) => this._keepBackup(m, did, before) });
      }
      await this._counters(link);
      this._patch("service", { done: "The inspection starts again from zero. Turn the ignition off and on to see it in the cluster." });
    });
  }

  readBattery() {
    return this._service("battery", "Reading the gateway", async (link) => {
      const data = (await link.readData(this._uds(this._module("19")), [BATTERY]))[BATTERY];
      if (!data) throw new IoError("This gateway does not keep a battery record under the known number.");
      this._patch("service", { battery: data });
    });
  }

  /** Tells the gateway that a new battery of the same size and kind is in. */
  registerBattery() {
    const { battery } = this.state.service;
    return this._service("battery", "Writing to the gateway. Leave the ignition on", async (link) => {
      const m = this._module("19");
      const next = battery && nextBattery(battery);
      if (!next) throw new IoError("This battery record does not look like the known ones, so nothing was written.");
      const keep = (before) => this._keepBackup(m, BATTERY, before);
      const write = (code) => this._withLogin(m, code, () => link.writeData(this._uds(m), BATTERY, battery, next, { code, keep }));
      let after;
      try {
        after = await write(null);
      } catch (e) {
        if (!(e instanceof Refused) || e.code !== NEEDS_LOGIN) throw e;
        after = await write(LOGINS[m.id][0][0]);
      }
      this._patch("service", { battery: after, done: "The gateway has a new serial number, so it treats the battery as new. Turn the ignition off and on." });
    });
  }

  /** @param key one of ROUTINES */
  runRoutine(key) {
    const r = ROUTINES[key];
    const m = this._module(r.unit);
    return this._service(key, `Asking ${m.name} whether it knows this`, async (link) => {
      const onStatus = (now) => this._patch("service", { step: `${m.name} is working${now.length ? ` (${hex(now, " ")})` : ""}` });
      const { status, ended } = await this._withLogin(m, r.code ?? null, () => link.routine(this._uds(m), r, onStatus));
      const said = status.length ? ` Its last answer was ${hex(status, " ")}.` : "";
      this._patch("service", { done: ended ? `${m.name} says it has ended.${said}` : `Started, and the time is over. The module did not say that it has ended.${said}` });
    });
  }

  // --- Output tests -------------------------------------------------------------------------

  /** Modules whose outputs can be looked for, and those that lead through their own tests. */
  outputModules() {
    const found = this.changeable().filter((m) => OUTPUT_UNITS.includes(m.id));
    const guided = this.allModules().filter((m) => {
      const route = m.id !== "15" && this._route(m);
      return route && ["kwp", "tp20", "kline"].includes(route.kind) && mayChange(route);
    });
    return { found, guided };
  }

  outputs(m) {
    return this.simulated ? this._simOutputs[m.id] || [] : this.store.outputs(this.state.car.id, m.id);
  }

  _setOutputs(m, list) {
    if (this.simulated) this._simOutputs[m.id] = list;
    else this.store.setOutputs(this.state.car.id, m.id, list);
    this._patch("outputs", {}); // the screen reads the list again
  }

  nameOutput(m, did, name) {
    this._setOutputs(m, this.outputs(m).map((o) => (o[0] === did ? [did, name] : o)));
  }

  findOutputs(m, from) {
    return this._job("outputs", { ...IDLE_OUTPUTS, running: true, unit: m.id, step: `Asking ${m.name}`, progress: 0 }, async (link) => {
      let n = 0;
      const locked = await link.findOutputs(this._uds(m), from, from + EXPLORE_PART - 1, {
        onFound: (did) => {
          n++;
          if (!this.outputs(m).some((o) => o[0] === did)) this._setOutputs(m, [...this.outputs(m), [did, ""]].sort((a, b) => a[0] - b[0]));
        },
        onStep: (did) => {
          if (did % 8 === 0) this._patch("outputs", { progress: (did - from) / EXPLORE_PART });
        },
      });
      this._patch("outputs", { done: `${n ? `${n} outputs answer in this part.` : "No outputs in this part. Try another one."}${locked ? ` ${locked} more want a login, so they are left alone.` : ""}`,
      });
    });
  }

  tryOutput(m, did, state) {
    return this._job("outputs", { ...IDLE_OUTPUTS, running: true, unit: m.id, trying: did, step: "Watch and listen" }, (link) => link.tryOutput(this._uds(m), did, state, TRY_SECONDS));
  }

  /** A KWP2000 module leads through its own outputs. Each one waits for `goOn`, twice: on, and on to the next. */
  guideOutputs(m) {
    return this._job("outputs", { ...IDLE_OUTPUTS, running: true, unit: m.id, step: `Asking ${m.name}` }, async (link) => {
      await Promise.race([this._getTexts(), sleep(5000, link.signal)]);
      const { car } = this.state;
      await link.kwpOutputs(car, m, async (kwp) => {
        const seen = new Set();
        for (;;) {
          const number = await this._dueOutput(link, kwp);
          if (number === null || number === NO_MORE_OUTPUTS || seen.has(number)) break;
          seen.add(number);
          const [code, text] = this.texts.describeNumber(number, m.id, car);
          this._patch("outputs", { current: { code, text }, on: false, step: "Ready" });
          await this._untilGoOn(link, kwp);
          await kwp.stepOutputs();
          this._patch("outputs", { on: true, step: "On" });
          await this._untilGoOn(link, kwp);
          await kwp.stepOutputs();
        }
        this._patch("outputs", { current: null, done: seen.size ? `Through all ${seen.size} outputs.` : "This module names no outputs." });
      });
    });
  }

  goOn() {
    this._goOn?.();
  }

  /** The output that is due. A module may need a moment to name it. */
  async _dueOutput(link, kwp) {
    for (let i = 0; i < 8; i++) {
      const number = await kwp.output();
      if (number !== null) return number;
      await sleep(250, link.signal);
    }
    return null;
  }

  /** Waits for a tap, and keeps the session awake meanwhile. */
  async _untilGoOn(link, kwp) {
    let tapped = false;
    this._goOn = () => {
      tapped = true;
    };
    for (let n = 1; !tapped; n++) {
      await sleep(100, link.signal);
      if (n % 10 === 0) await kwp.output();
    }
    this._goOn = null;
  }

  /** Runs one basic settings group of a KWP2000 module until stopped, and shows its values. */
  basicSetting(m, group) {
    return this._job("outputs", { ...IDLE_OUTPUTS, running: true, unit: m.id, group, step: `Group ${group} on ${m.name}` }, (link) =>
      link.kwpBasic(this.state.car, m, group, async (kwp) => {
        for (;;) {
          this._patch("outputs", { values: await kwp.basic(group) });
          await sleep(500, link.signal);
        }
      }),
    );
  }

  // --- Emission tests -----------------------------------------------------------------------

  readEmissions() {
    return this._job("emissions", { ...IDLE_EMISSIONS, running: true, step: "Asking the engine computer" }, async (link) => {
      this._patch("emissions", { result: await link.emissions((step) => this._patch("emissions", { step })) });
    });
  }

  /** @param describe turns what was heard into text */
  listen(describe) {
    return this._tool("Listening", async (link) => describe(await link.listen(5000)));
  }

  terminal(line) {
    return this._tool("Waiting for the answer", async (link) => `> ${line}\n${(await link.terminal(line)).join("\n") || "(no answer)"}`).then(() => {
      const { result } = this.state.tool;
      if (result && !result.startsWith(">")) this._patch("tool", { result: `> ${line}\n${result}` });
    });
  }
}

export const faulty = (modules) => modules.filter((m) => m.state === FAULTS);
