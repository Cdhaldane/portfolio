import assert from "node:assert/strict";
import { test } from "node:test";
import { hexToBytes } from "./core/bytes.mjs";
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

test("live values come back when the screen is left and opened again at once", async () => {
  const { garage, until, clock } = rig();
  garage.connectSimulator();
  await until(connected);
  garage.startLive();
  await clock.advance(2000);
  garage.leaveLive();
  garage.startLive();
  await clock.advance(2000);
  const { length } = garage.state.live.history.rpm;
  await clock.advance(2000);
  assert.ok(garage.state.live.running);
  assert.ok(garage.state.live.history.rpm.length > length);
});

test("a drive check judges the pull and keeps the whole log", async () => {
  const { garage, until, store } = rig({ sim: { fixedSpeed: 100 } });
  garage.connectSimulator();
  await until(connected);
  garage.testEngine();
  await until((s) => s.test.verdict?.good === true);
  assert.equal(garage.running, "engine");
  assert.ok(garage.busyRecording);
  garage.stop();
  await until((s) => !s.test.running && s.files > 0);
  const [file] = await store.recordings();
  assert.match(file.name, /^SIMULATED-golf-engine-/);
  assert.ok(file.text.split("\n")[1].split(",").every((v) => v !== ""));
});

test("exploring a module, then watching what changes", async () => {
  const { garage, until, store, clock } = rig({ sim: { fixedSpeed: 0 } });
  garage.connectSimulator();
  await until(connected);
  assert.ok(!garage.explorable().some((m) => m.id === "15"), "the airbag unit is left alone");
  const haldex = garage.state.car.modules.find((m) => m.id === "22");
  garage.explore(haldex, 0x1000);
  await until((s) => s.explore.found.length === 2);
  await until((s) => !s.explore.running);
  assert.equal(garage.state.explore.message, null);
  garage.watchFound();
  await until((s) => s.explore.rounds > 5);
  garage.stop();
  await clock.advance(500);
  const [moving, still] = garage.state.explore.found;
  assert.ok(moving.changes > 2);
  assert.equal(still.changes, 0);
  const names = (await store.recordings()).map((f) => f.name).join();
  assert.match(names, /golf-70F-1000-/);
  assert.match(names, /golf-70F-changes-/);
});

// --- Changing the car -------------------------------------------------------------------------

const module = (garage, id) => garage.allModules().find((m) => m.id === id);

/** From here on the garage takes the simulator for a real car, with the engine off, and keeps everything. */
const asReal = (garage) => Object.assign(garage.link.transport, { simulated: false, engine: "off" });

const flipped = (data, byte, bit) => data.map((b, i) => (i === byte ? b ^ (1 << bit) : b));

test("coding: read, write, and write the backup back", async () => {
  const { garage, until, clock, storage } = rig({ sim: { fixedSpeed: 0 } });
  garage.connectSimulator();
  await until(connected);
  asReal(garage);
  const cluster = module(garage, "17");
  await clock.run(garage.readChange("coding", cluster, 0x0600));
  const { data, info } = garage.state.change;
  assert.equal(info.name, "KOMBI");
  assert.deepEqual(garage.backups(), [], "reading alone keeps nothing");

  const next = flipped(data, 1, 0);
  const work = garage.writeChange(next);
  assert.equal(garage.running, "coding");
  assert.equal(garage.busyRecording, true, "the page may not be closed now");
  await clock.run(work);
  assert.match(garage.state.change.done, /read back/);
  assert.deepEqual(garage.state.change.data, next);
  const [backup] = garage.backups();
  assert.deepEqual([backup.unit, backup.did, hexToBytes(backup.data)], ["17", 0x0600, data]);
  assert.ok(storage.map.get("twobay.backups.golf").includes(backup.data));

  await clock.run(garage.readChange("coding", cluster, 0x0600, backup.data));
  assert.deepEqual(garage.state.change.next, data);
  await clock.run(garage.writeChange(garage.state.change.next));
  assert.deepEqual(garage.state.change.data, data);
  assert.equal(garage.backups().length, 2);

  await clock.run(garage.readChange("coding", cluster, 0x0600, "0102"));
  assert.match(garage.state.change.message, /another length/);
});

test("nothing is written when the backup can't be kept", async () => {
  const { garage, until, clock, storage } = rig({ sim: { fixedSpeed: 0 } });
  garage.connectSimulator();
  await until(connected);
  asReal(garage);
  await clock.run(garage.readChange("coding", module(garage, "17"), 0x0600));
  const { data } = garage.state.change;
  storage.setItem = () => {
    throw new Error("full");
  };
  await clock.run(garage.writeChange(flipped(data, 1, 0)));
  assert.match(garage.state.change.message, /could not be saved/);
  await clock.run(garage.readChange("coding", module(garage, "17"), 0x0600));
  assert.deepEqual(garage.state.change.data, data);
});

test("a login that was refused is not sent again", async () => {
  const { garage, until, clock, sims } = rig({ sim: { fixedSpeed: 0 } });
  garage.connectSimulator();
  await until(connected);
  await clock.run(garage.readChange("coding", module(garage, "44"), 0x0600));
  const next = flipped(garage.state.change.data, 0, 4);
  const logins = () => sims[0].busRequests.filter(([, d]) => d[0] === 0x27 && d[1] === 0x04).length;
  await clock.run(garage.writeChange(next, 12345));
  assert.match(garage.state.change.message, /Wrong login/);
  await clock.run(garage.writeChange(next, 12345));
  assert.match(garage.state.change.message, /refused this login before/);
  assert.equal(logins(), 1);
  await clock.run(garage.writeChange(next, 28183));
  assert.deepEqual(garage.state.change.data, next);
  assert.equal(logins(), 2);
});

test("what the simulator is told stays out of the browser", async () => {
  const { garage, until, clock, storage } = rig({ sim: { fixedSpeed: 0 } });
  garage.connectSimulator();
  await until(connected);
  await clock.run(garage.resetInspection());
  assert.match(garage.state.service.done, /from zero/);
  const zero = garage.state.service.counters.filter((c) => /Since the inspection/.test(c.label)).map((c) => c.value);
  assert.deepEqual(zero, ["0 km", "0 days"]);
  assert.deepEqual(garage.backups().map((b) => [b.did, b.data]), [[0x22a7, "0092"], [0x22a6, "0048"]]);
  await clock.run(garage.findOutputs(module(garage, "09"), 0));
  assert.equal(garage.outputs(module(garage, "09")).length, 3);
  for (const key of storage.map.keys()) assert.ok(!/backups|outputs/.test(key), key);
});

test("a battery is registered only when the record is the documented one", async () => {
  const { garage, until, clock, sims } = rig({ sim: { fixedSpeed: 0 } });
  garage.connectSimulator();
  await until(connected);
  await clock.run(garage.registerBattery());
  assert.match(garage.state.service.message, /nothing was written/);
  await clock.run(garage.readBattery());
  await clock.run(garage.registerBattery());
  assert.match(garage.state.service.done, /new serial number/);
  assert.equal(String.fromCharCode(...garage.state.service.battery.slice(-10)), "1234567891");
  assert.equal(sims[0].busRequests.filter(([, d]) => d[0] === 0x2e && d[1] === 0x2a).length, 1);
});

test("a gateway that wants a login for its battery record gets the documented one, once", async () => {
  for (const [accepted, ok] of [[20103, true], [11111, false]]) {
    const { garage, until, clock, sims } = rig({ sim: { fixedSpeed: 0, logins: { 0x710: [accepted] } } });
    garage.connectSimulator();
    await until(connected);
    await clock.run(garage.readBattery());
    await clock.run(garage.registerBattery());
    await clock.run(garage.registerBattery());
    const { done, message } = garage.state.service;
    if (ok) assert.match(done, /new serial number/);
    else assert.match(message, /refused this login before/);
    assert.equal(sims[0].busRequests.filter(([, d]) => d[0] === 0x27 && d[1] === 0x04).length, ok ? 2 : 1);
  }
});

test("the guided functions say how they ended", async () => {
  const { garage, until, clock } = rig({ sim: { fixedSpeed: 0 } });
  garage.connectSimulator();
  await until(connected);
  for (const key of ["steering", "throttle", "padsOpen", "padsClose"]) {
    const work = garage.runRoutine(key);
    assert.equal(garage.running, key);
    await clock.run(work);
    assert.equal(garage.state.service.message, null, key);
    assert.match(garage.state.service.done, /says it has ended/, key);
  }
});

test("saving every coding keeps one of each, also as a file", async () => {
  const { garage, until, clock } = rig({ sim: { fixedSpeed: 0 } });
  garage.connectSimulator();
  await until(connected);
  asReal(garage);
  await clock.run(garage.saveCodings());
  assert.match(garage.state.change.done, /\d+ codings saved/);
  const first = garage.backups().length;
  assert.ok(first >= 10, String(first));
  await clock.run(garage.saveCodings());
  assert.equal(garage.backups().length, first, "the same data is kept once");
  const files = await clock.run(garage.store.recordings());
  const file = files.find((f) => /codings/.test(f.name));
  assert.match(file.text, /^17 .*: 03A602/m);
  assert.ok(!/SMULATEDCAR/.test(file.text));
});

test("outputs can be tried and named", async () => {
  const { garage, until, clock, sims } = rig({ sim: { fixedSpeed: 0 } });
  garage.connectSimulator();
  await until(connected);
  const body = module(garage, "09");
  await clock.run(garage.findOutputs(body, 0));
  assert.match(garage.state.outputs.done, /3 outputs/);
  await clock.run(garage.tryOutput(body, 0x0a10, Uint8Array.of(1)));
  assert.equal(garage.state.outputs.message, null);
  assert.ok(sims[0].busRequests.some(([, d]) => d[0] === 0x2f && d[3] === 3));
  garage.nameOutput(body, 0x0a10, "Left indicator");
  await clock.run(garage.findOutputs(body, 0));
  assert.deepEqual(garage.outputs(body)[0], [0x0a10, "Left indicator"], "names survive the next search");
  assert.ok(garage.outputModules().found.every((m) => !["01", "02", "03", "15", "44"].includes(m.id)));
});

test("a module leads through its outputs, one tap at a time", async () => {
  const { garage, until, clock } = rig({ carId: "cayenne" });
  garage.connectSimulator();
  await until(connected);
  assert.deepEqual(garage.outputModules().guided, []);
  garage.startScan();
  await until((s) => !s.scan.running);
  const { guided } = garage.outputModules();
  assert.ok(guided.some((m) => m.id === "34") && guided.every((m) => m.id !== "15"));

  garage.guideOutputs(module(garage, "34"));
  assert.equal(garage.running, "outputs");
  await until((s) => s.outputs.current);
  const first = garage.state.outputs.current.code;
  await clock.advance(20_000);
  assert.equal(garage.state.outputs.on, false, "it waits for as long as it takes");
  garage.goOn();
  await until((s) => s.outputs.on);
  garage.goOn();
  await until((s) => s.outputs.current?.code !== first);
  garage.goOn();
  await until((s) => s.outputs.on);
  garage.goOn();
  await until((s) => !s.outputs.running);
  assert.match(garage.state.outputs.done, /all 2 outputs/);

  garage.basicSetting(module(garage, "34"), 60);
  await until((s) => s.outputs.values);
  assert.equal(garage.running, "basic");
  garage.stop();
  await until((s) => !s.outputs.running);
  assert.equal(garage.state.outputs.message, null);
});
