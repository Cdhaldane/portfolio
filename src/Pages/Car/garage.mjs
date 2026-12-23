import { Bench } from "./core/bench.mjs";
import { CarLink, FAULTS, routeMemory } from "./core/carLink.mjs";
import { carById, carOfVin } from "./core/cars.mjs";
import { AdapterTimeout, BusError, Cancelled, CarMoving, IoError, LinkLost } from "./core/errors.mjs";
import { FaultText } from "./core/faultText.mjs";
import { SessionLog } from "./core/log.mjs";
import { PID_BY_KEY } from "./core/obd.mjs";
import { watchText } from "./core/report.mjs";
import { Store } from "./core/store.mjs";
import { checkCancelled, sleep, time } from "./core/time.mjs";
import { HANDLE_CODE, hasHandleCode, handleVerdict, trimVerdict } from "./core/verdicts.mjs";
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
    const { watch, test, scan, wheels, live, tool } = this.state;
    if (watch.running) return "watch";
    if (test.running) return test.job;
    if (scan.running) return "scan";
    if (wheels.running) return "brakes";
    if (live.recording !== null) return "live";
    return tool.working ? "tools" : null;
  }

  /** Closing the page now would cut a recording short. */
  get busyRecording() {
    const { watch, live, test } = this.state;
    return watch.running || live.recording !== null || (test.running && test.logging);
  }

  say(toast) {
    this._set({ toast: toast && { text: toast, id: time.now() } });
  }

  /** The table of fault descriptions. A failed download is tried again before the next scan. */
  _getTexts() {
    if (this.texts.loaded) return Promise.resolve();
    this._textsLoading ??= this._loadTexts()
      .then((text) => this.texts.load(text))
      .catch((e) => this.log.note(`fault texts: ${e.message}`))
      .finally(() => {
        this._textsLoading = null;
      });
    return this._textsLoading;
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
    this._set({
      car,
      gauges: this.store.gauges(car.id) || car.defaultGauges,
      extra: this.simulated ? [] : this.store.extraModules(car.id),
      scan: IDLE_SCAN,
      live: IDLE_LIVE,
      watch: IDLE_WATCH,
      wheels: IDLE_WHEELS,
      test: IDLE_TEST,
      handleModules: [],
      history: this._scansOf(car),
    });
  }

  _scansOf(car) {
    return this.simulated ? this._simScans.filter((r) => r.carId === car.id) : this.store.scans(car.id);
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
    return [...this.state.car.modules, ...this.state.extra];
  }

  _report(link, label, modules, voltage) {
    const { car } = this.state;
    return { carId: car.id, carName: car.name, at: Date.now(), voltage, simulated: link.simulated, label, modules };
  }

  startScan(modules = this.allModules(), { label = "", thorough = true } = {}) {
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
          onResult: (r) => this._patch("scan", { results: [...this.state.scan.results, r] }),
          onStep: (step) => this._patch("scan", { step }),
        });
        const report = this._report(link, label, results, await link.voltage());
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

  /** The full scan before this one, to compare with. */
  before(report) {
    return this.state.history.find((r) => r.at < report.at && r.modules.length > 1) || null;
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

  _readValue(link, key) {
    const pid = PID_BY_KEY[key];
    if (pid) return link.readPid(pid);
    const signal = this.state.car.signals.find((s) => s.key === key);
    return signal ? link.readSignal(signal) : null;
  }

  startLive() {
    if (this.state.live.running || !this.connected) return;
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
          for (const key of keys) {
            const v = await this._readValue(link, key);
            row[key] = v;
            const { values, history } = this.state.live;
            this._patch("live", {
              values: { ...values, [key]: v },
              history: v == null ? history : { ...history, [key]: [...(history[key] || []), v].slice(-HISTORY) },
            });
          }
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
