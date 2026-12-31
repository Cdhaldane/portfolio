import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Garage } from "../garage.mjs";
import { SimTransport } from "../link/sim.mjs";
import { CAYENNE, GOLF, routeKey } from "./cars.mjs";
import { CarLink, FAULTS, OK, PROBLEM, SILENT, routeMemory } from "./carLink.mjs";
import { virtualClock } from "./clock.test-util.mjs";
import { Mode } from "./elm.mjs";
import { BlockedRequest, Cancelled, CarMoving, LinkLost, Refused } from "./errors.mjs";
import { FaultText, kwpStatus } from "./faultText.mjs";
import { bytesOf, hex } from "./bytes.mjs";
import { check, isClear } from "./guard.mjs";
import { KwpClient, klineTargets, parseKwpFaults } from "./kwp.mjs";
import { SessionLog, exchanges } from "./log.mjs";
import { PID_BY_KEY } from "./obd.mjs";
import { faultCount, reportText, wiringNote } from "./report.mjs";
import { isSetupAnswer } from "./tp20.mjs";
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
  assert.doesNotMatch(r["36"].message, /pin 3/);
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
  assert.ok(drops[0].find((m) => m.id === "19").faults.some((f) => f.code === "U108E"));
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
  assert.ok(lines.some((l) => /^fault 908D71 .*: [0-9A-F]+$/.test(l)), lines.join("; "));
});

test("exploring is refused while moving, and gives up on a silent module", async () => {
  const moving = await rig("golf", { fixedSpeed: 30 });
  const haldex = GOLF.modules.find((m) => m.id === "22").routes[0];
  await assert.rejects(moving.clock.run(moving.link.explore(haldex, 0x1000, 0x10ff, { onFound() {} })), CarMoving);
  const { clock, link } = await rig("golf", { fixedSpeed: 0 });
  await assert.rejects(clock.run(link.explore({ kind: "uds", tx: 0x70b, rx: 0x775 }, 0x1000, 0x1fff, { onFound() {} })), /stopped answering/);
});

// --- What a real 957 showed ---------------------------------------------------------------------

test("a K-line unit is found where it listens, and asked there directly the next time", async () => {
  const { clock, link, sim } = await rig("cayenne");
  const asked = [];
  const answer = sim._kline.bind(sim);
  sim._kline = (d) => {
    asked.push(sim.klineTarget);
    return answer(d);
  };
  const climate = CAYENNE.modules.find((m) => m.id === "08");
  const read = async () => (await clock.run(link.scan(CAYENNE, [climate], { thorough: true })))[0].state;
  assert.equal(await read(), FAULTS);
  assert.deepEqual(asked.slice(0, 4), [0x08, 0x98, 0x99, 0x9a]);
  asked.length = 0;
  assert.equal(await read(), FAULTS);
  assert.deepEqual([...new Set(asked)], [0x9a]);
  // The gearbox woke at 02 and was silent there.
  assert.ok(klineTargets(0x02).includes(0x18));
  assert.deepEqual(klineTargets(0x36), [0x36]);
});

test("a unit that refuses one way to list its faults is asked the other ways, and no more", async () => {
  const asked = [];
  const unit = (reply) =>
    new KwpClient({
      request: async (d) => {
        asked.push(hex(d));
        return reply(d);
      },
    });
  const picky = unit((d) => (d[1] === 0x00 ? bytesOf(0x58, 1, 0x04, 0x55, 0x60) : bytesOf(0x7f, 0x18, 0x12)));
  assert.deepEqual(await picky.faults(), [{ number: 0x0455, status: 0x60 }]);
  assert.deepEqual(asked, ["1802FF00", "1800FF00"]);
  asked.length = 0;
  await assert.rejects(unit(() => bytesOf(0x7f, 0x18, 0x12)).faults(), Refused);
  assert.equal(asked.length, 4);
  asked.length = 0;
  await assert.rejects(unit(() => bytesOf(0x7f, 0x18, 0x22)).faults(), Refused);
  assert.equal(asked.length, 1);
});

test("the Cayenne's engine numbers are P codes, the other units' are VW numbers", () => {
  assert.equal(texts.describeNumber(0x0455, "01", CAYENNE)[0], "P0455");
  // Shown as 04227 and 04244 at first.
  assert.deepEqual([4227, 4244].map((n) => texts.describeNumber(n, "01", CAYENNE)[0]), ["P1083", "P1094"]);
  assert.match(texts.describeNumber(4244, "01", CAYENNE)[1], /Air mass/);
  assert.doesNotMatch(texts.describe("P1094", GOLF), /Air mass before/);
  assert.equal(texts.describeNumber(0x011b, "03", CAYENNE)[0], "00283");
  assert.equal(texts.describeNumber(0x0455, "01", GOLF)[0], "01109");
});

test("other traffic is not taken for the answer to a TP 2.0 setup", () => {
  assert.ok(isSetupAnswer(bytesOf(0x00, 0xd0, 0x00, 0x03, 0x40, 0x07, 0x01)));
  assert.ok(!isSetupAnswer(bytesOf(0x00, 0xd0, 0x00, 0x13, 0x40, 0x07, 0x01)));
  assert.ok(!isSetupAnswer(bytesOf(0x05, 0xd0, 0x8c, 0x03, 0x40, 0x07, 0x01, 0x00)));
  assert.ok(!isSetupAnswer(bytesOf(0x05, 0xd8, 0x00, 0x03, 0x40, 0x07, 0x01)));
});

test("a scan that reaches only the engine says what the wiring has to do with it", () => {
  const silent = (id, how = "K-line, slow start: no answer on the K-line") => ({ id, name: id, state: SILENT, message: how, faults: [] });
  const engine = { id: "OBD", name: "Emission codes", state: OK, message: null, faults: [] };
  const scan = (...modules) => ({ carId: "cayenne", carName: "Cayenne S", at: 0, modules });
  const wired = scan(engine, silent("02"), silent("03"), silent("34"));
  assert.match(wiringNote(wired), /pins 3 and 7/);
  assert.match(reportText(wired), /pins 3 and 7/);
  assert.match(wiringNote({ ...wired, lead: true }), /Nothing answered through the pin 3 lead/);
  assert.equal(wiringNote({ ...scan(engine, silent("03"), { ...engine, id: "34" }), lead: true }), null);
  assert.equal(wiringNote({ ...wired, simulated: true }), null);
  assert.equal(wiringNote({ ...wired, carId: "golf" }), null);
  // One of them answered, nothing answered at all, or the K-line was left out.
  assert.equal(wiringNote(scan(engine, silent("03"), { ...engine, id: "34" })), null);
  assert.equal(wiringNote(scan(silent("OBD"), silent("03"), silent("34"))), null);
  assert.equal(wiringNote(scan(engine, silent("03", "TP 2.0"), silent("34", "TP 2.0"))), null);
});

test("codes the engine lists twice count once", () => {
  const unit = (id, ...codes) => ({ id, name: id, state: FAULTS, faults: codes.map((code) => ({ code })) });
  assert.equal(faultCount({ modules: [unit("OBD", "P0455", "P1373"), unit("01", "P0455", "P1373", "P1094"), unit("03", "P0455")] }), 4);
  assert.equal(faultCount({ modules: [unit("OBD", "P0455"), unit("03", "00283")] }), 2);
});

test("a saved Cayenne scan is worded as it would be today", () => {
  const old = { code: "04244", text: "No description on file", status: "intermittent", active: false, raw: "1094 status 31", note: null };
  const brake = { ...old, code: "00283", raw: "011B status 29" };
  const r = texts.reread({ modules: [{ id: "01", faults: [old] }, { id: "03", faults: [brake] }] }, CAYENNE);
  assert.equal(r.modules[0].faults[0].code, "P1094");
  assert.equal(r.modules[0].faults[0].status, "stored, not failing now");
  assert.match(r.modules[0].faults[0].note, /air leak/);
  assert.deepEqual(r.modules[1].faults[0], brake);
});

test("the Cayenne's engine: failing now is what service 07 lists, and nothing after the count is a code", () => {
  // Another app went on reading past the count and showed seven codes the car does not have.
  const reply = [0x58, 7, 0x04, 0x55, 0xf4, 0x13, 0x73, 0xf8, 0x04, 0x31, 0xb1, 0x04, 0x21, 0xf1, 0x04, 0x41, 0xf2, 0x10, 0x83, 0x31, 0x10, 0x94, 0x31];
  const faults = parseKwpFaults(bytesOf(...reply, 0x15, 0x59, 0x12, 0x1a, 0x8b, 0x71));
  assert.equal(faults.length, 7);
  const active = faults.filter((f) => kwpStatus(f.status, "01", CAYENNE)[0]).map((f) => texts.describeNumber(f.number, "01", CAYENNE)[0]);
  assert.deepEqual(active, ["P0455", "P1373", "P0421", "P0441"]);
  assert.deepEqual(kwpStatus(0xa9, "03", CAYENNE), [true, "failing now"]);
  assert.deepEqual(kwpStatus(0x29, "03", CAYENNE), [false, "intermittent"]);
});

test("a K-line answer that comes late still names the unit it is from", async () => {
  // The next address tried got the answer, and everything after that went to nobody.
  const { clock, link } = await rig("cayenne", { slowToWake: true });
  const climate = CAYENNE.modules.find((m) => m.id === "08");
  const [r] = await clock.run(link.scan(CAYENNE, [climate], { thorough: true }));
  assert.equal(r.state, FAULTS);
  assert.equal(link.elm.klineTargets.get(0x08), 0x9a);
});

test("a lead to pin 3 is scanned over the K-line alone", async () => {
  const far = CAYENNE.modules.filter((m) => !CAYENNE.farPin.near.includes(m.id));
  for (const noCan of [true, false]) {
    const { clock, link, sim } = await rig("cayenne", { noCan });
    const r = await clock.run(link.scan(CAYENNE, far, { lead: true }));
    assert.equal(r.length, far.length);
    assert.equal(r.find((m) => m.id === "08").state, FAULTS);
    assert.match(r.find((m) => m.id === "08").route, /K-line/);
    // Asked for its speed at most, never for anything of its units.
    assert.ok(sim.busRequests.every(([, d]) => d[0] === 0x01));
    const silent = r.find((m) => m.id === "03");
    assert.equal(silent.state, SILENT);
    assert.doesNotMatch(silent.message, /does not connect/);
  }
  // Without the lead's scan the missing engine computer ends it, as before.
  const { clock, link } = await rig("cayenne", { noCan: true });
  await assert.rejects(clock.run(link.scan(CAYENNE, far, { thorough: true })));
});

test("a lead to pin 3 does not get around a moving car", async () => {
  const { clock, link } = await rig("cayenne", { fixedSpeed: 30 });
  await assert.rejects(clock.run(link.scan(CAYENNE, [brakes], { lead: true })), CarMoving);
});

test("what a silent unit said goes into the report, and silence does not", async () => {
  const log = [
    "17:50:01.000 > ATSH713",
    "17:50:01.030 < OK",
    "17:50:01.040 > 1902AE",
    "17:50:01.500 < NO DATA",
    "17:50:02.000 > ATSH8102F1",
    "17:50:02.030 < OK",
    "17:50:02.040 > ATSI",
    "17:50:04.900 < BUS INIT: ...ERROR",
    "17:50:05.000 > ATSI",
    "17:50:07.900 < BUS INIT: ...OK",
    "17:50:08.000 > 1089",
    "17:50:08.200 < 83F1187F1078A3",
  ];
  assert.deepEqual(exchanges(log), [4, 8, 9, 10, 11].map((i) => log[i]));
  assert.deepEqual(exchanges(log.slice(0, 4)), []);

  const { clock, link, sim } = await rig("cayenne");
  // Wakes up, and then never answers.
  sim._kline = () => ["NO DATA"];
  const climate = CAYENNE.modules.find((m) => m.id === "08");
  const seat = CAYENNE.modules.find((m) => m.id === "06");
  const [woke, never] = await clock.run(link.scan(CAYENNE, [climate, seat], { thorough: true }));
  assert.equal(woke.state, SILENT);
  assert.ok(woke.trace.some((l) => /BUS INIT: \.\.\.OK/.test(l)));
  assert.doesNotMatch(woke.message, /pin 3/);
  assert.deepEqual(never.trace, []);
  assert.match(never.message, /pin 3/);
  const text = reportText({ carId: "cayenne", carName: "Cayenne S", at: 0, modules: [woke, never] });
  assert.equal(text.match(/What it said/g).length, 1);
});

test("numbers of the Golf's units that are found by searching", () => {
  const read = (number, id) => texts.describeUds(number, id, GOLF);
  assert.equal(read(1057035, "732")[0], "B116F13");
  assert.match(read(1057287, "732")[1], /passenger side: circuit short to ground/);
  assert.equal(read(452874, "772")[0], "C103515");
  assert.equal(read(12554, "09")[0], "B12CB15");
  assert.equal(read(730378, "74E")[0], "C122C15");
  assert.equal(read(7943, "09")[1], "Right low beam shutter motor: circuit short to ground");
  assert.equal(read(1637, "5F")[0], "U11B8");
  assert.equal(read(13688835, "70A")[0], "U1123");
  assert.equal(read(730379, "74E")[0], "VW 730379");
});

test("a scan is compared with the last one of the whole car", () => {
  const scan = (at, label, n = 2) => ({ at, label, modules: Array(n).fill({}) });
  const [full, live, single] = [scan(1, ""), scan(2, "while the fault was live"), scan(3, "", 1)];
  const before = (history, at) => Garage.prototype.before.call({ state: { history } }, { at });
  assert.equal(before([single, live, full], 4), full);
  assert.equal(before([live], 4), live);
  assert.equal(before([], 4), null);
});
