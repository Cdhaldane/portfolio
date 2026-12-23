import assert from "node:assert/strict";
import { test } from "node:test";
import { virtualClock } from "./core/clock.test-util.mjs";
import { FAULTS } from "./core/carLink.mjs";
import { CAYENNE, GOLF } from "./core/cars.mjs";
import { isClear } from "./core/guard.mjs";
import { Store, memoryFiles } from "./core/store.mjs";
import { Garage, faulty } from "./garage.mjs";
import { SimTransport } from "./link/sim.mjs";

/* The engine behind the screens, driven the way the screens drive it. */

function memoryStorage(limit = Infinity) {
  const map = new Map();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      if (v.length > limit) throw new Error("full");
      map.set(k, v);
    },
  };
}

const TEXTS = "V\tB108D\tHVAC air mix door right\tc\n";

function rig({ carId = "golf", sim = {}, storage = memoryStorage(), ...options } = {}) {
  const clock = virtualClock();
  const store = new Store({ storage, files: memoryFiles() });
  store.carId = carId;
  const sims = [];
  const make = (id, more = {}) => {
    const t = new SimTransport(id, { ...sim, ...more });
    sims.push(t);
    return t;
  };
  const awake = { on: 0 };
  const garage = new Garage({
    store,
    simulator: make,
    loadTexts: async () => TEXTS,
    awake: () => {
      awake.on++;
      return () => awake.on--;
    },
    ...options,
  });
  const until = async (ready, ms = 600_000) => {
    for (let t = 0; t < ms; t += 200) {
      if (ready(garage.state)) return;
      await clock.advance(200);
    }
    assert.fail(`not reached: ${ready}\n${garage.log.tail(12).join("\n")}`);
  };
  return { clock, store, storage, sims, garage, awake, make, until };
}

const connected = (s) => s.conn.state === "on";

/** A device that acts like the real adapter: not simulated, so everything is kept. */
const asDevice = (transport) => Object.assign(transport, { simulated: false, label: "Test adapter" });

test("connects, scans, and forgets the simulator afterwards", async () => {
  const { garage, until, storage, clock, awake } = rig();
  garage.connectSimulator();
  assert.equal(garage.state.conn.state, "connecting");
  await until(connected);
  assert.equal(garage.state.conn.ignition, true);
  assert.ok(garage.state.volts > 13);
  garage.startScan();
  assert.equal(garage.state.scan.running, true);
  await until((s) => !s.scan.running);
  const { scan } = garage.state;
  assert.equal(scan.report.modules.length, GOLF.modules.length);
  assert.equal(scan.report.simulated, true);
  assert.equal(scan.report.modules.find((m) => m.id === "08").faults[0].text, "HVAC air mix door right: actuator stuck");
  assert.equal(garage.state.history.length, 1);
  assert.equal(awake.on, 0);
  await clock.run(garage.disconnect());
  assert.equal(garage.state.conn.state, "off");
  assert.equal(garage.state.scan.report, null);
  assert.equal(garage.state.history.length, 0);
  assert.ok(![...storage.map.keys()].some((k) => k.includes("scans") || k.includes("routes")), "nothing simulated is kept");
});

test("nothing runs without a connection", async () => {
  const { garage, clock } = rig();
  await clock.run(garage.startScan());
  assert.equal(garage.state.scan.running, false);
  assert.match(garage.state.scan.message, /Connect/);
});

test("stop works, and starting something else stops the first", async () => {
  const { garage, until, clock } = rig();
  garage.connectSimulator();
  await until(connected);
  garage.startScan();
  await clock.advance(300);
  garage.stop();
  await until((s) => !s.scan.running);
  assert.equal(garage.state.scan.report, null);
  // The same thing twice, then another: whoever is replaced must not switch off the display of the next.
  garage.startScan();
  await clock.advance(100);
  garage.startScan();
  await clock.advance(100);
  assert.equal(garage.state.scan.running, true);
  const charge = garage.testCharging();
  await clock.advance(100);
  assert.equal(garage.state.scan.running, false);
  assert.equal(garage.state.test.running, true);
  await clock.run(charge);
  assert.equal(garage.state.test.running, false);
  assert.equal(garage.state.test.verdict.good, true);
});

test("real scans are saved, compared, and cleared only where asked", async () => {
  const box = {};
  const { garage, until, store, clock, make } = rig({ adapter: () => (box.t = asDevice(make("golf", { fixedSpeed: 0 }))) });
  garage.connect({ name: "Test adapter" });
  await until(connected);
  assert.equal(garage.state.conn.simulated, false);
  await clock.run(garage.startScan());
  const first = garage.state.scan.report;
  assert.equal(store.scans("golf").length, 1);
  assert.deepEqual(faulty(first.modules).map((m) => m.id).sort(), ["01", "08", "09", "OBD"]);
  await clock.advance(5);
  await clock.run(garage.clear(["08"]));
  const after = garage.state.scan.report;
  assert.equal(after.label, "after clearing");
  assert.deepEqual(faulty(after.modules).map((m) => m.id).sort(), ["01", "09", "OBD"]);
  assert.equal(box.t.busRequests.filter(([, d]) => isClear(d)).length, 1);
  assert.equal(store.scans("golf").length, 2);
  garage.deleteReport(first);
  assert.equal(garage.state.history.length, 1);
});

test("clearing while driving is refused and says so", async () => {
  const { garage, until, clock, sims } = rig({ sim: { fixedSpeed: 40 } });
  garage.connectSimulator();
  await until(connected);
  await clock.run(garage.startScan());
  await clock.run(garage.clear(["08"]));
  assert.match(garage.state.scan.message, /mov|km\/h/i);
  assert.equal(garage.state.scan.running, false);
  assert.ok(!sims.some((t) => t.busRequests.some(([, d]) => isClear(d))));
});

test("live values, and a recording that ends with the page", async () => {
  const { garage, until, store, clock } = rig();
  garage.connectSimulator();
  await until(connected);
  garage.startLive();
  await clock.advance(3000);
  assert.ok(garage.state.live.values.rpm > 600);
  assert.ok(garage.state.live.history.rpm.length > 2);
  garage.record(true);
  await until((s) => s.live.rows >= 5);
  assert.ok(garage.busyRecording);
  garage.leaveLive();
  await clock.advance(1000);
  assert.equal(garage.state.live.running, true, "a recording goes on in the background");
  garage.stop();
  await until((s) => !s.live.running && s.files > 0);
  assert.equal(garage.busyRecording, false);
  const [file] = await store.recordings();
  assert.match(file.name, /^SIMULATED-golf-live-/);
  const lines = file.text.trim().split("\n");
  assert.equal(lines[0], `elapsed_s,${GOLF.defaultGauges.join(",")}`);
  assert.ok(lines.length > 5);
});

test("a watched drive names the first dropout and keeps its files", async () => {
  const { garage, until, store, clock, awake } = rig();
  garage.connectSimulator();
  await until(connected);
  garage.startWatch();
  await clock.advance(30_000);
  assert.equal(awake.on, 1);
  assert.equal(garage.state.watch.present["16"], true);
  await until((s) => s.watch.down["16"] !== undefined);
  assert.equal(garage.state.watch.present["16"], false);
  await until((s) => s.watch.drops.length > 0);
  await clock.advance(60_000);
  garage.stop();
  await until((s) => !s.watch.running && s.files > 0);
  const { watch } = garage.state;
  assert.match(watch.verdict, /Steering column/);
  assert.equal(awake.on, 0);
  const files = await store.recordings();
  assert.deepEqual(files.map((f) => f.name.split(".")[1]).sort(), ["csv", "txt"]);
  assert.ok(files.every((f) => f.name.startsWith("SIMULATED-")));
  assert.match(files.find((f) => f.name.endsWith("txt")).text, /^\*\*\* SIMULATED DATA/);
});

test("a drive goes on after the adapter was gone for a while", async () => {
  const made = [];
  const { garage, until, clock, make } = rig({
    adapter: () => {
      const t = asDevice(make("golf", { dropFrom: 1e9, dropTo: 2e9 }));
      if (made.length === 1 || made.length === 2) t.open = async () => t.close(); // still out of reach
      made.push(t);
      return t;
    },
  });
  garage.connect({ name: "Test adapter" });
  await until(connected);
  garage.startWatch();
  await clock.advance(20_000);
  made[0].close();
  await until((s) => s.watch.events.some((e) => /Lost the adapter/.test(e.text)));
  await until((s) => s.watch.events.some((e) => /is back/.test(e.text)));
  assert.equal(made.length, 4);
  assert.equal(garage.state.conn.state, "on");
  await clock.advance(20_000);
  assert.deepEqual(garage.state.watch.down, {});
  garage.stop();
  await until((s) => !s.watch.running);
  assert.match(garage.state.watch.verdict, /No dropouts/);
  await clock.advance(10_000);
  assert.equal(garage.state.conn.state, "on");
});

test("a lost adapter is reported once, everywhere it matters", async () => {
  const { garage, until, sims, clock } = rig();
  garage.connectSimulator();
  await until(connected);
  garage.startScan();
  await clock.advance(200);
  sims[0].close();
  await until((s) => !s.scan.running);
  assert.equal(garage.state.conn.state, "failed");
  assert.match(garage.state.scan.message, /Lost/);
  garage.connectSimulator();
  await until(connected);
});

test("recognises the other car by its chassis number", async () => {
  const { garage, until } = rig({
    simulator: (id) => {
      const t = new SimTransport("cayenne");
      const engine = t._engine.bind(t);
      t._engine = (d) => (d[0] === 0x09 ? Uint8Array.from([0x49, 2, 1, ..."WP1SMULATED000000"].map((c) => (typeof c === "string" ? c.charCodeAt(0) : c))) : engine(d));
      return t;
    },
  });
  assert.equal(garage.state.car.id, "golf");
  garage.connectSimulator();
  await until(connected);
  assert.equal(garage.state.car.id, CAYENNE.id);
  assert.match(garage.state.toast.text, /Cayenne/);
});

test("Cayenne: brakes, wheels, trims", async () => {
  const { garage, until, clock } = rig({ carId: "cayenne" });
  garage.connectSimulator();
  await until(connected);
  await clock.run(garage.scanSome(["03", "02"], "brakes"));
  assert.equal(garage.state.scan.results.find((m) => m.id === "03").state, FAULTS);
  garage.startWheels();
  await until((s) => s.wheels.speeds.length === 4);
  garage.markSpun(1);
  await clock.advance(20_000);
  assert.ok(garage.state.wheels.peaks[1] > 1);
  garage.stop();
  await until((s) => !s.wheels.running);
  assert.equal(garage.state.wheels.message, null);
  await clock.advance(20_000); // warm enough by then
  await clock.run(garage.testTrims(false));
  assert.match(garage.state.test.readings[0].value, /^bank 1 \+/, garage.state.test.message);
});

test("the door handle test, from finding to verdict", async () => {
  const { garage, until, clock, sims } = rig({ sim: { fixedSpeed: 0 } });
  garage.connectSimulator();
  await until(connected);
  await clock.run(garage.handleFind());
  assert.deepEqual(garage.state.handleModules.map((m) => m.name), ["KESSY Sim"]);
  await clock.run(garage.handleClear());
  assert.deepEqual(sims[0].busRequests.filter(([, d]) => isClear(d)).map(([tx]) => tx), [0x732]);
  await clock.run(garage.handleRead());
  assert.equal(garage.state.test.verdict.title, "No code yet");
});

test("the tools", async () => {
  const { garage, until, clock } = rig({ sim: { fixedSpeed: 0 } });
  garage.connectSimulator();
  await until(connected);
  await clock.run(garage.terminal("0105"));
  assert.match(garage.state.tool.result, /^> 0105\n/);
  await clock.run(garage.terminal("2E2A07FF"));
  assert.match(garage.state.tool.result, /^> 2E2A07FF\n\w/);
  await clock.run(garage.listen((heard) => `${heard.length} ids`));
  assert.equal(garage.state.tool.result, "0 ids");
  await clock.run(garage.findUnits());
  assert.match(garage.state.tool.result, /KESSY Sim/);
  assert.equal(garage.state.tool.working, null);
});

test("full storage makes room by dropping the oldest scans", () => {
  const store = new Store({ storage: memoryStorage(3000), files: memoryFiles() });
  const report = (at) => ({ carId: "golf", at, modules: [{ id: "01", text: "x".repeat(300) }] });
  for (let at = 1; at <= 30; at++) assert.ok(store.saveScan(report(at)));
  const kept = store.scans("golf");
  assert.equal(kept[0].at, 30);
  assert.ok(kept.length < 10);
  assert.ok(!new Store({ storage: null, files: memoryFiles() }).saveScan(report(1)));
});
