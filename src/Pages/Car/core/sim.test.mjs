import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { SimTransport } from "../link/sim.mjs";
import { hex } from "./bytes.mjs";
import { CAYENNE, GOLF, routeKey } from "./cars.mjs";
import { CarLink, FAULTS, OK, PROBLEM, SILENT, routeMemory } from "./carLink.mjs";
import { virtualClock } from "./clock.test-util.mjs";
import { Mode } from "./elm.mjs";
import { BlockedRequest, Cancelled, CarMoving, LinkLost } from "./errors.mjs";
import { FaultText } from "./faultText.mjs";
import { check, isClear } from "./guard.mjs";
import { SessionLog } from "./log.mjs";
import { PID_BY_KEY } from "./obd.mjs";
import { blockSpeeds } from "./verdicts.mjs";
import { Watcher, csvLine } from "./watch.mjs";

/* The real protocol code against the pretend adapter and cars. */

const texts = new FaultText(readFileSync(new URL("../../../../public/assets/car/dtc.txt", import.meta.url), "utf8"));
const brakes = CAYENNE.modules.find((m) => m.id === "03");
const signalsOf = (...keys) => GOLF.signals.filter((s) => keys.includes(s.key));

async function rig(car, options = {}) {
  const clock = virtualClock();
  const sim = new SimTransport(car, options);
  const routes = routeMemory();
  const link = new CarLink(sim, new SessionLog(), texts, routes);
  await clock.run(link.open());
  const cleared = () => sim.busRequests.some(([, d]) => isClear(d));
  return { clock, sim, routes, link, cleared };
}

test("a Golf scan reads every module", async () => {
  const { clock, link } = await rig("golf");
  const r = await clock.run(link.scan(GOLF, GOLF.modules, { thorough: true }));
  assert.deepEqual(r.map((m) => m.id), GOLF.modules.map((m) => m.id));
  assert.deepEqual(r.filter((m) => m.state === SILENT), []);
  const [climate] = r.find((m) => m.id === "08").faults;
  assert.equal(climate.code, "B108D71");
  assert.match(climate.text, /actuator stuck/);
  assert.ok(climate.note);
  assert.match(r.find((m) => m.id === "03").ident, /ESC/);
});

test("the search finds and names the keyless unit", async () => {
  const { clock, link } = await rig("golf", { fixedSpeed: 0 });
  const found = await clock.run(link.findUnits(GOLF));
  assert.deepEqual(found.map((m) => m.name), ["KESSY Sim"]);
  const [scan] = await clock.run(link.scan(GOLF, found));
  assert.deepEqual(scan.faults.map((f) => f.code).sort(), ["B116F13", "B117011"]);
});

test("the search finds an old unit that is not on the list", async () => {
  const { clock, link } = await rig("cayenne");
  const found = await clock.run(link.findUnits({ ...CAYENNE, modules: CAYENNE.modules.filter((m) => m.id !== "34") }));
  assert.deepEqual(found.map((m) => [m.id, m.name]), [["34", "7L0907553 LEVEL SIMULATED"]]);
  const [scan] = await clock.run(link.scan(CAYENNE, found));
  assert.equal(scan.state, OK);
});

test("searching and clearing are refused while moving", async () => {
  const { clock, link, cleared } = await rig("golf", { fixedSpeed: 50 });
  await assert.rejects(clock.run(link.findUnits(GOLF)), CarMoving);
  await assert.rejects(clock.run(link.clear(GOLF, GOLF.modules[1])), CarMoving);
  assert.ok(!cleared());
});

test("clearing works standing still, and only for the module asked for", async () => {
  const { clock, link, sim } = await rig("golf", { fixedSpeed: 0 });
  const climate = GOLF.modules.find((m) => m.id === "08");
  await clock.run(link.scan(GOLF, GOLF.modules));
  assert.equal((await clock.run(link.clear(GOLF, climate))).state, OK);
  assert.deepEqual(sim.busRequests.filter(([, d]) => isClear(d)).map(([tx, d]) => [tx, hex(d)]), [[0x746, "14FFFFFF"]]);
});

test("Cayenne brakes over TP 2.0", async () => {
  const { clock, link, routes } = await rig("cayenne");
  const [r] = await clock.run(link.scan(CAYENNE, [brakes], { thorough: true }));
  assert.equal(r.state, FAULTS, JSON.stringify(r));
  assert.equal(r.faults[0].code, "00283");
  assert.match(r.faults[0].text, /front left/);
  assert.equal(r.ident, "7L0907379 ESP SIMULATED");
  assert.equal(routeKey(routes.getRoute("cayenne", "03")), "tp20:03");

  const block = await clock.run(
    link.kwpSession(CAYENNE, brakes, async (read) => {
      let last;
      for (let i = 0; i < 20; i++) last = await read(1);
      return last;
    }),
  );
  assert.equal(blockSpeeds(block).length, 4);
  assert.equal((await clock.run(link.clear(CAYENNE, brakes))).state, OK);
});

test("a full Cayenne scan tells what needs a cable", async () => {
  const { clock, link } = await rig("cayenne");
  const list = await clock.run(link.scan(CAYENNE, CAYENNE.modules, { thorough: true }));
  const r = Object.fromEntries(list.map((m) => [m.id, m]));
  assert.equal(r.OBD.faults.length, 6);
  assert.match(r.OBD.faults.find((f) => f.code === "P2181").status, /pending/);
  assert.equal(r["36"].state, PROBLEM);
  assert.match(r["36"].message, /KWP1281/);
  assert.equal(r["08"].route, "K-line, slow start");
  assert.equal(r["08"].faults[0].code, "01299");
  assert.match(r["17"].message, /pin 3/);
});

test("raw frames work on adapters without user protocols", async () => {
  const { clock, link } = await rig("cayenne", { lacks: ["PB", "SPB"] });
  const [r] = await clock.run(link.scan(CAYENNE, [brakes]));
  assert.equal(r.state, FAULTS);
});

test("an adapter that lacks the finer commands still reads", async () => {
  const { clock, link } = await rig("golf", { lacks: ["FC", "TP", "AT0"] });
  const [r] = await clock.run(link.scan(GOLF, [GOLF.modules[4]]));
  assert.equal(r.faults[0].code, "B108D71");
});

test("nothing but reads reaches the bus", async () => {
  const { clock, link, sim } = await rig("cayenne");
  await clock.run(link.scan(CAYENNE, CAYENNE.modules, { thorough: true }));
  await clock.run(link.supportedPids());
  for (const [tx, d] of sim.busRequests) {
    const channel = tx >= 0x741 && tx <= 0x7bf;
    if (tx === 0x200 || (channel && d[0] >= 0x80)) continue; // TP 2.0 setup, acknowledgements, polling
    check(channel && d[0] >> 4 === 1 && d.length > 3 ? d.slice(3) : d);
  }
  assert.ok(sim.busRequests.length > 50);
});

test("the simulator proves the danger", async () => {
  // The same two bytes: a harmless reading with formatting, "clear codes" without.
  const { clock, link, cleared } = await rig("golf", { fixedSpeed: 0 });
  await clock.run(
    link.use(async (elm) => {
      await elm.useIsoTp();
      await elm.at("SH7E0");
      await elm.at("CAF0");
      await elm.command("0104");
    }),
  );
  assert.ok(cleared());
});

test("nothing is cleared by accident after listening, raw frames or the K-line", async () => {
  const { clock, link, sim, cleared } = await rig("golf", { fixedSpeed: 0 });
  await clock.run(link.listen(500));
  await clock.run(link.terminal("0104"));
  assert.equal(hex(sim.busRequests[sim.busRequests.length - 1][1]), "0104");
  await clock.run(link.use((elm) => elm.useRaw()));
  await clock.run(link.terminal("0104"));
  await assert.rejects(clock.run(link.use((elm) => elm.klineOpen(0x03, false))));
  await clock.run(link.terminal("0104"));
  assert.ok(!cleared());
});

test("nothing is cleared by accident after stopping at any moment", async () => {
  // All of it takes 860 ms. The last few close the session, and nothing may interrupt that.
  for (let after = 5; after <= 845; after += 7) {
    const { clock, link, cleared } = await rig("cayenne");
    const ctl = new AbortController();
    const op = link.withSignal(ctl.signal);
    const work = (async () => {
      await op.listen(300);
      await op.scan(CAYENNE, [brakes]);
    })();
    work.catch(() => {});
    await clock.advance(after);
    ctl.abort();
    await assert.rejects(clock.run(work), Cancelled, `after ${after} ms`);
    assert.notEqual(await clock.run(link.readPid(PID_BY_KEY.load)), null, `after ${after} ms`);
    assert.ok(!cleared(), `after ${after} ms`);
  }
});

test("an adapter that refuses to go back to formatted requests gets none", async () => {
  const { clock, link, sim, cleared } = await rig("golf", { fixedSpeed: 0 });
  await clock.run(link.listen(200));
  await clock.run(link.use((elm) => elm.useRaw()));
  sim.lacks = ["CAF1"];
  await assert.rejects(clock.run(link.terminal("0104")), /normal requests/);
  assert.equal(link.elm.mode, Mode.NONE);
  assert.ok(!cleared());
});

test("the terminal tidies what is typed, and blocks what writes", async () => {
  const { clock, link, sim, cleared } = await rig("golf", { fixedSpeed: 0 });
  await clock.run(link.terminal("01 05\r04"));
  await clock.run(link.terminal("ATSH 713"));
  await clock.run(link.terminal("22 f1 87"));
  assert.deepEqual(sim.busRequests.map(([tx, d]) => [tx, hex(d)]), [
    [0x7e0, "010504"],
    [0x713, "22F187"],
  ]);
  for (const line of ["04", "14FFFFFF", "2E2A07FF", "1003", "ATSPB", "ATCAF0"]) await assert.rejects(clock.run(link.terminal(line)), BlockedRequest);
  assert.ok(!cleared());
});

test("the chassis number never gets into the log", async () => {
  const { clock, link } = await rig("golf");
  assert.equal(await clock.run(link.vin()), "SMULATEDCAR000000");
  const log = link.log.text();
  assert.ok(!log.includes("SMULATED") && !log.includes("534D554C"), "readable or in hex");
  assert.match(log, /\(hidden\)/);
});

test("a restarting adapter is not a dropout", async () => {
  const { clock, link } = await rig("golf", { restartAt: 20_000 });
  const ctl = new AbortController();
  const watcher = new Watcher(link.withSignal(ctl.signal), GOLF);
  const work = watcher.run();
  work.catch(() => {});
  await clock.advance(35_000);
  ctl.abort();
  await assert.rejects(clock.run(work), Cancelled);
  assert.equal(watcher.tracker.order.size, 0);
  assert.equal(watcher.tracker.events.length, 1);
  assert.match(watcher.tracker.events[0].text, /restarted/);
});

test("live values", async () => {
  const { clock, link } = await rig("golf", { fixedSpeed: 0 });
  assert.ok((await clock.run(link.supportedPids())).includes(0x0c));
  assert.ok(Math.abs((await clock.run(link.readPid(PID_BY_KEY.rpm))) - 700) < 40);
  assert.equal(await clock.run(link.readPid(PID_BY_KEY.oil)), null, "this car does not report it");
  assert.ok(Math.abs((await clock.run(link.readSignal(signalsOf("batv")[0]))) - 14.1) < 0.2);
});

test("the watcher names the unit that went first", async () => {
  const { clock, link } = await rig("golf");
  const ctl = new AbortController();
  const watcher = new Watcher(link.withSignal(ctl.signal), GOLF);
  const drops = [];
  const samples = [];
  const work = watcher.run({ onSample: (s) => samples.push(s), onDrop: (gone, scan) => drops.push(scan) });
  work.catch(() => {});
  await clock.advance(100_000);
  ctl.abort();
  await assert.rejects(clock.run(work), Cancelled);
  assert.equal([...watcher.tracker.order.keys()][0], "16");
  assert.deepEqual([...watcher.tracker.order.keys()].sort(), ["13", "16", "A5"]);
  assert.equal(watcher.tracker.down.size, 0, "all came back");
  assert.ok(drops[0].find((m) => m.id === "19").faults.some((f) => f.code.startsWith("U0212")));
  assert.ok(samples[0].gatewayVolts > 13);
  assert.equal(csvLine(samples[0], watcher.ids).split(",").length, 6 + watcher.ids.length);
  assert.match(watcher.tracker.verdict(100_000), /went alone/);
});

test("a lost adapter ends the watch", async () => {
  const { clock, link, sim } = await rig("golf");
  sim.close();
  await assert.rejects(clock.run(new Watcher(link, GOLF).run()), LinkLost);
});

async function readAll(clock, link, signals) {
  const values = {};
  await clock.run(link.readSignals(GOLF, signals, (got) => Object.assign(values, got)));
  return values;
}

test("many values share a request, once their length is known", async () => {
  const { clock, link, sim } = await rig("golf", { fixedSpeed: 100 });
  const signals = signalsOf("boost", "mapx", "mapt", "kn3", "railx", "tq", "hp", "dtemp", "bfl", "brr", "injp");
  const first = await readAll(clock, link, signals);
  assert.ok(Math.abs(first.boost - (212 - 99) * 0.145038) < 0.1);
  assert.equal(first.kn3, -1.5);
  assert.equal(first.dtemp, 78);
  assert.deepEqual([first.bfl, first.brr], [80, 56], "two values out of one answer");
  assert.equal(first.injp, null, "this engine has none");
  assert.ok(Math.abs(first.hp - (360 * 4300) / 7127) < 1);

  sim.busRequests.length = 0;
  const second = await readAll(clock, link, signals);
  assert.deepEqual(second, first);
  // Seven of the engine in three requests, one of the gearbox, one of the brakes. The missing one is left alone.
  assert.equal(sim.busRequests.length, 5);
  assert.ok(sim.busRequests.every(([, d]) => d[0] === 0x22 && d.length <= 7));
});

test("a unit that takes one value per request is asked that way", async () => {
  const { clock, link, sim } = await rig("golf", { fixedSpeed: 100, oneByOne: true });
  const signals = signalsOf("mapx", "mapt", "kn3");
  const first = await readAll(clock, link, signals);
  for (let i = 0; i < 3; i++) await readAll(clock, link, signals); // learns it the hard way
  sim.busRequests.length = 0;
  assert.deepEqual(await readAll(clock, link, signals), first);
  assert.equal(sim.busRequests.length, 3);
});

test("adapters without the finer commands read the same values", async () => {
  const { clock, link } = await rig("golf", { fixedSpeed: 100, lacks: ["FC", "CRA"] });
  const signals = signalsOf("mapx", "mapt", "kn3", "tq");
  const first = await readAll(clock, link, signals);
  assert.equal(first.mapx, 212);
  assert.deepEqual(await readAll(clock, link, signals), first);
});

test("exploring finds what answers, only reads, and keeps the chassis number out", async () => {
  const { clock, link, sim } = await rig("golf", { fixedSpeed: 0 });
  const haldex = GOLF.modules.find((m) => m.id === "22").routes[0];
  const found = [];
  await clock.run(link.explore(haldex, 0x10f0, 0x110f, { onFound: (did, data) => found.push([did, hex(data)]) }));
  assert.deepEqual(found.map(([did]) => did), [0x1100, 0x1101]);
  assert.equal(found[1][1], "37");
  assert.ok(sim.busRequests.every(([, d]) => d[0] === 0x22 || d[0] === 0x01));
  assert.ok(!link.log.text().includes("SMULATEDCAR"));
  const lines = await clock.run(link.details(haldex));
  assert.ok(lines.includes("coding: 01250032"));
});

test("a silent unit does not hold up the others", async () => {
  const { clock, link, sim } = await rig("golf", { fixedSpeed: 100 });
  const signals = signalsOf("mapx", "mapt", "in1", "in2", "cp1", "cp2", "ct1", "ct2");
  await readAll(clock, link, signals);
  const golf = sim._golf.bind(sim);
  sim._golf = (tx, ...rest) => (tx === 0x7e1 ? null : golf(tx, ...rest));
  sim.busRequests.length = 0;
  const values = await readAll(clock, link, signals);
  assert.deepEqual([values.mapx, values.in1, values.ct2], [212, null, null]);
  assert.ok(sim.busRequests.filter(([tx]) => tx === 0x7e1).length <= 6, "asked a few times, not for everything");
  sim._golf = golf;
  assert.ok((await readAll(clock, link, signals)).cp1 > 9, "and it is asked again the next round");
});

test("details of a module bring what it kept about its faults", async () => {
  const { clock, link } = await rig("golf", { fixedSpeed: 0 });
  const climate = GOLF.modules.find((m) => m.id === "08").routes[0];
  const lines = await clock.run(link.details(climate));
  assert.ok(lines.some((l) => /^fault B108D.*: [0-9A-F]+$/.test(l)), lines.join("; "));
});

test("exploring is refused while moving, and gives up on a silent module", async () => {
  const moving = await rig("golf", { fixedSpeed: 30 });
  const haldex = GOLF.modules.find((m) => m.id === "22").routes[0];
  await assert.rejects(moving.clock.run(moving.link.explore(haldex, 0x1000, 0x10ff, { onFound() {} })), CarMoving);
  const { clock, link } = await rig("golf", { fixedSpeed: 0 });
  await assert.rejects(clock.run(link.explore({ kind: "uds", tx: 0x70b, rx: 0x775 }, 0x1000, 0x1fff, { onFound() {} })), /stopped answering/);
});
