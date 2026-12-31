import assert from "node:assert/strict";
import { test } from "node:test";
import { SimTransport } from "../link/sim.mjs";
import { bytesOf, hex, hexToBytes, toAscii } from "./bytes.mjs";
import { CAYENNE, GOLF, parseRoute, uds } from "./cars.mjs";
import { CarLink, routeMemory } from "./carLink.mjs";
import { virtualClock } from "./clock.test-util.mjs";
import { emissionVerdict, parseReadiness, parseResults } from "./emissions.mjs";
import { BlockedRequest, Cancelled, CarMoving, IoError, NotReady, Refused } from "./errors.mjs";
import { SessionLog } from "./log.mjs";
import { BATTERY, CODING, ROUTINES, SWITCHES, batteryText, changedBytes, nextBattery, switchesFor } from "./services.mjs";

/* Whatever changes a car, against the pretend one. Most of these ask what happens when something goes wrong. */

const CLUSTER = uds(0x714, 0x77e);
const GATEWAY = uds(0x710, 0x77a);
const BODY = uds(0x70e, 0x778);
const STEERING = uds(0x712, 0x77c);
const now = new Date(2026, 11, 23);

async function rig(car = "golf", options = {}) {
  const clock = virtualClock();
  const sim = new SimTransport(car, { fixedSpeed: 0, ...options });
  const routes = routeMemory();
  const link = new CarLink(sim, new SessionLog(), { fault: (...f) => f, describeNumber: (n) => [String(n), ""] }, routes);
  await clock.run(link.open());
  const run = (p) => clock.run(p);
  /** Requests to one unit, without keeping the session open. */
  const sent = (tx) => sim.busRequests.filter(([id, d]) => id === tx && d[0] !== 0x3e).map(([, d]) => hex(d));
  const read = async (route, did) => (await run(link.readData(route, [did])))[did];
  return { clock, sim, routes, link, run, sent, read };
}

/** The same data with one byte changed. */
const withByte = (data, i, v) => {
  const out = Uint8Array.from(data);
  out[i] = v;
  return out;
};
const writes = (list) => list.filter((h) => h.startsWith("2E"));

test("coding is written in the order real units want, and read back", async () => {
  const { link, run, sent, read, sim } = await rig();
  const before = await read(CLUSTER, CODING);
  const next = withByte(before, 1, before[1] | 1);
  const kept = [];
  sim.busRequests.length = 0;
  const after = await run(link.writeData(CLUSTER, CODING, before, next, { now, keep: (d) => kept.push(hex(d)) }));
  assert.deepEqual(after, next);
  assert.deepEqual(kept, [hex(before)]);
  assert.deepEqual(sent(0x714), [
    "220600",
    "22F187F189F191F197", // proves that long requests arrive, without changing anything
    "1003",
    "22F1A5",
    "2EF199261223",
    "2EF198007D12345678",
    `2E0600${hex(next)}`,
    "220600",
    "1001",
  ]);
  assert.deepEqual(await read(CLUSTER, CODING), next);
});

test("long codings survive being cut into frames", async () => {
  for (const lacks of [[], ["ST"], ["FC"], ["CRA"]]) {
    const { link, run, read } = await rig("golf", { lacks });
    const before = await read(BODY, CODING);
    assert.ok(before.length > 20);
    const next = before.map((b, i) => (b + i) & 0xff);
    assert.deepEqual(await run(link.writeData(BODY, CODING, before, next, { keep: () => true })), next, lacks.join());
  }
});

test("a login is worked out from the number the unit names, and asked for when it is missing", async () => {
  const { link, run, sent, read, sim } = await rig();
  const before = await read(STEERING, CODING);
  const next = withByte(before, 0, before[0] ^ 0x10);
  const write = (code) => run(link.writeData(STEERING, CODING, before, next, { code, keep: () => true }));
  await assert.rejects(write(null), (e) => e instanceof Refused && e.code === 0x33 && !e.login);
  assert.deepEqual(await read(STEERING, CODING), before);
  sim.busRequests.length = 0;
  assert.deepEqual(await write(28183), next);
  assert.ok(sent(0x712).includes("27041234C48F")); // 12345678 and 28183
});

test("a wrong login is sent once, and nothing is written after it", async () => {
  const { link, run, sent, read, sim } = await rig();
  const before = await read(STEERING, CODING);
  sim.busRequests.length = 0;
  let kept = 0;
  const work = link.writeData(STEERING, CODING, before, withByte(before, 0, 0), { code: 11111, keep: () => ++kept });
  await assert.rejects(run(work), (e) => e instanceof Refused && e.code === 0x35 && e.login);
  const requests = sent(0x712);
  assert.equal(requests.filter((h) => h.startsWith("2704")).length, 1);
  assert.deepEqual(writes(requests), []);
  assert.equal(kept, 0);
  assert.equal(requests[requests.length - 1], "1001", "the session is left all the same");
});

test("nothing is written unless everything about it is as expected", async () => {
  const { link, run, sent, read, sim } = await rig();
  const before = await read(CLUSTER, CODING);
  const next = withByte(before, 1, 0);
  const keep = () => true;
  const refused = [
    [() => link.writeData(CLUSTER, CODING, next, before, { keep }), IoError, "the module holds something else"],
    [() => link.writeData(CLUSTER, CODING, before, before, { keep }), IoError, "no change"],
    [() => link.writeData(CLUSTER, CODING, before, next.slice(1), { keep }), IoError, "another length"],
    [() => link.writeData(CLUSTER, CODING, before, next, { keep: () => false }), IoError, "no backup"],
    [() => link.writeData(uds(0x715, 0x77f), CODING, before, next, { keep }), IoError, "airbag"],
    [() => link.writeData(uds(0x732, 0x79c), CODING, before, next, { keep }), IoError, "keyless"],
    [() => link.writeData(parseRoute("tp20:34"), CODING, before, next, { keep }), IoError, "not UDS"],
  ];
  for (const [work, kind, why] of refused) await assert.rejects(run(work()), kind, why);
  assert.deepEqual(sim.busRequests.filter(([, d]) => d[0] === 0x2e), []);
  assert.deepEqual(sent(0x715), []);

  const vin = await read(CLUSTER, 0xf187);
  await assert.rejects(run(link.writeData(CLUSTER, 0xf187, vin, withByte(vin, 0, 0x36), { keep })), BlockedRequest);
});

test("nothing is written while moving, with the engine running, or without a proven long request", async () => {
  const moving = await rig("golf", { fixedSpeed: 40 });
  const data = await moving.read(CLUSTER, CODING);
  const next = withByte(data, 1, 0);
  const keep = () => true;
  await assert.rejects(moving.run(moving.link.writeData(CLUSTER, CODING, data, next, { keep })), CarMoving);

  const idling = await rig();
  Object.defineProperty(idling.sim, "engine", { get: () => null, set: () => {} });
  await assert.rejects(idling.run(idling.link.writeData(CLUSTER, CODING, data, next, { keep })), NotReady);

  const flat = await rig();
  flat.sim._volts = () => 11.2;
  await assert.rejects(flat.run(flat.link.writeData(CLUSTER, CODING, data, next, { keep })), /charger/);

  const short = await rig();
  short.sim._longFrame = () => []; // an adapter that drops them
  await assert.rejects(short.run(short.link.writeData(CLUSTER, CODING, data, next, { keep })), /long request/);
  for (const { sim } of [moving, idling, flat, short]) assert.ok(sim.busRequests.every(([, d]) => d[0] !== 0x2e && d[0] !== 0x10));
});

test("a write that can't be read back says so", async () => {
  const { link, run, read, sim } = await rig();
  const before = await read(CLUSTER, CODING);
  const golf = sim._golf.bind(sim);
  let written = false;
  sim._golf = (tx, d) => {
    if (written) return null; // gone, as on a restart
    if (d[0] === 0x2e && d[1] === 0x06) written = true;
    return golf(tx, d);
  };
  const work = run(link.writeData(CLUSTER, CODING, before, withByte(before, 1, 0), { keep: () => true }));
  await assert.rejects(work, /could not be read back/);
  assert.equal(sim.busRequests.filter(([, d]) => d[0] === 0x2e && d[1] === 0x06).length, 1, "and it is not sent again");
});

test("a unit that says yes and keeps its old data is found out", async () => {
  const { link, run, read } = await rig("golf", { stubborn: true });
  const before = await read(CLUSTER, CODING);
  await assert.rejects(run(link.writeData(CLUSTER, CODING, before, withByte(before, 1, 0), { keep: () => true })), /kept its old data/);
});

test("stopping never leaves a write half done, and the next request is formatted again", async () => {
  const sample = await rig();
  const before = await sample.read(BODY, CODING);
  const next = before.map((b) => b ^ 0xff);
  let whole = 0;
  for (let after = 0; after <= 2400; after += 60) {
    const { clock, link, sim, run, read } = await rig();
    const ctl = new AbortController();
    const work = link.withSignal(ctl.signal).writeData(BODY, CODING, before, next, { keep: () => true });
    work.catch(() => {});
    await clock.advance(after);
    ctl.abort();
    const done = await run(work.then(() => true, (e) => assert.ok(e instanceof Cancelled, e.stack)));
    assert.deepEqual(await read(BODY, CODING), done ? next : before, `after ${after} ms`);
    assert.equal(sim.sessions.size, 0, `after ${after} ms: the session is closed`);
    assert.ok(!sim.busRequests.some(([, d]) => d[0] === 0x04 || d[0] === 0x14));
    if (done) whole++;
  }
  assert.ok(whole > 0 && whole < 41, `${whole} got through`);
});

test("a routine is started only when the unit knows it, and is followed to its end", async () => {
  const { link, run, sent } = await rig();
  const heard = [];
  const { status, ended } = await run(link.routine(STEERING, ROUTINES.steering, (s) => heard.push(hex(s))));
  assert.equal(ended, true);
  assert.equal(hex(status), "02");
  assert.equal(heard[0], "01");
  const requests = sent(0x712);
  assert.ok(requests.indexOf("31030416") < requests.indexOf("31010416"), "asked first");
  assert.equal(requests.filter((h) => h.startsWith("3101")).length, 1);
  assert.ok(!requests.includes("31020416"), "it ended by itself");

  const other = await rig();
  await assert.rejects(other.run(other.link.routine(BODY, { id: 0x0416 })), /does not know/);
  assert.ok(!other.sent(0x70e).some((h) => h.startsWith("3101")));
});

test("both steps of the brake pads have to be known before the first one starts", async () => {
  const { link, run, sent, sim } = await rig();
  const brakes = uds(0x713, 0x77d);
  await run(link.routine(brakes, ROUTINES.padsOpen));
  assert.ok(sent(0x713).includes("310103A1"));
  sim.busRequests.length = 0;
  await run(link.routine(brakes, ROUTINES.padsClose));
  assert.deepEqual(sent(0x713).filter((h) => h.startsWith("3101")), ["310103A0"]);

  const other = await rig();
  const golf = other.sim._golf.bind(other.sim);
  other.sim._golf = (tx, d) => (hex(d).endsWith("03A0") && d[0] === 0x31 ? bytesOf(0x7f, 0x31, 0x31) : golf(tx, d));
  await assert.rejects(other.run(other.link.routine(brakes, ROUTINES.padsOpen)), /928/);
  assert.ok(!other.sent(0x713).includes("310103A1"));
});

test("Stop ends a routine", async () => {
  const { clock, link, run, sent, sim } = await rig();
  const ctl = new AbortController();
  const work = link.withSignal(ctl.signal).routine(uds(0x7e0, 0x7e8), ROUTINES.throttle);
  work.catch(() => {});
  await clock.advance(3000);
  ctl.abort();
  await assert.rejects(run(work), Cancelled);
  const requests = sent(0x7e0);
  assert.ok(requests.includes("3101032E") && requests.includes("3102032E"));
  assert.equal(sim.sessions.size, 0);
});

test("outputs are found without moving anything, tried once, and given back", async () => {
  const { clock, link, run, sent, sim } = await rig();
  const found = [];
  await run(link.findOutputs(BODY, 0x0a00, 0x0a3f, { onFound: (did) => found.push(did) }));
  assert.deepEqual(found, [0x0a10, 0x0a11, 0x0a2c]);
  assert.ok(sent(0x70e).every((h) => h === "1003" || h === "1001" || /^2F0A[0-9A-F]{2}00$/.test(h)));

  sim.busRequests.length = 0;
  await run(link.tryOutput(BODY, 0x0a10, bytesOf(0x01), 2));
  assert.deepEqual(sent(0x70e), ["1003", "2F0A100301", "2F0A1000", "1001"]);

  sim.busRequests.length = 0;
  const ctl = new AbortController();
  const work = link.withSignal(ctl.signal).tryOutput(BODY, 0x0a11, bytesOf(0x01), 60);
  work.catch(() => {});
  await clock.advance(5000);
  ctl.abort();
  await assert.rejects(run(work), Cancelled);
  assert.deepEqual(sent(0x70e).slice(-2), ["2F0A1100", "1001"]);

  await assert.rejects(run(link.findOutputs(CLUSTER, 0, 10, { onFound() {} })), /no output tests/);

  const golf = sim._golf.bind(sim);
  sim._golf = (tx, d) => (hex(d) === "2F0A1100" ? bytesOf(0x7f, 0x2f, 0x33) : golf(tx, d));
  const open = [];
  assert.equal(await run(link.findOutputs(BODY, 0x0a10, 0x0a12, { onFound: (did) => open.push(did) })), 1, "one wants a login");
  assert.deepEqual(open, [0x0a10]);
});

test("a KWP2000 unit leads through its outputs and basic settings, and is always released", async () => {
  const { clock, link, run, routes, sim } = await rig("cayenne");
  const level = CAYENNE.modules.find((m) => m.id === "34");
  await assert.rejects(run(link.kwpOutputs(CAYENNE, level, async () => {})), /Scan the car first/);
  routes.putRoute("cayenne", "34", parseRoute("tp20:34"));

  const seen = [];
  await run(
    link.kwpOutputs(CAYENNE, level, async (kwp) => {
      for (;;) {
        const n = await kwp.output();
        if (n === 0x04ab) break;
        seen.push(n);
        await kwp.stepOutputs();
        assert.equal(await kwp.output(), n, "still the same while it is on");
        await kwp.stepOutputs();
      }
    }),
  );
  assert.deepEqual(seen, [0x04f1, 0x0272]);
  assert.equal(sim.kwpTest, null);

  const values = await run(link.kwpBasic(CAYENNE, level, 60, (kwp) => kwp.basic(60)));
  assert.equal(values.length, 2, "without the padding");
  await assert.rejects(run(link.kwpBasic(CAYENNE, level, 61, (kwp) => kwp.basic(61))), Refused);

  for (let after = 0; after <= 4000; after += 130) {
    const ctl = new AbortController();
    const work = link.withSignal(ctl.signal).kwpOutputs(CAYENNE, level, async (kwp) => {
      for (;;) await kwp.output();
    });
    work.catch(() => {});
    await clock.advance(after);
    ctl.abort();
    await assert.rejects(run(work), Cancelled);
    assert.equal(sim.kwpTest, null, `also after Stop at ${after} ms`);
  }

  routes.putRoute("cayenne", "15", parseRoute("tp20:15"));
  const airbag = CAYENNE.modules.find((m) => m.id === "15");
  await assert.rejects(run(link.kwpOutputs(CAYENNE, airbag, async () => {})), IoError);
});

test("a new battery gets the next serial number", async () => {
  const { read } = await rig();
  const record = await read(GATEWAY, BATTERY);
  const next = nextBattery(record);
  assert.equal(next.length, record.length);
  assert.equal(batteryText(record), "VA0 1234567890");
  assert.equal(batteryText(next), "VA0 1234567891");
  assert.deepEqual(changedBytes(record, next), [[record.length - 1, 0x30, 0x31]]);
  assert.equal(batteryText(nextBattery(toAscii("..JCB9999999999"))), "JCB 0000000000");
  assert.equal(batteryText(nextBattery(toAscii("..VA0310314E04G"))), "VA0 310314E05G");
  assert.equal(batteryText(nextBattery(toAscii("..VA0310314E09G"))), "VA0 310314E00G");
  for (const odd of ["", "1234567890", "VAR123456789", "VAR12345678.0", "VAROABCDEFG12"]) assert.equal(nextBattery(toAscii(odd)), null, odd);
});

test("a known switch shows only where it fits", () => {
  const steering = hexToBytes("1A010000");
  assert.deepEqual(switchesFor("44", steering, "EV_SteerAssisMQB").map((s) => s.byte), [0]);
  assert.deepEqual(switchesFor("44", steering, "EV_SteerAssisVWBSMQBA").map((s) => s.byte), [3]);
  assert.deepEqual(switchesFor("44", steering, ""), []);
  assert.deepEqual(switchesFor("17", new Uint8Array(4), "").map((s) => s.bit), [0, 3]);
  assert.deepEqual(switchesFor("17", new Uint8Array(0), ""), []);
  for (const s of SWITCHES) assert.ok(GOLF.modules.some((m) => m.id === s.unit) && s.from && s.bit < 8);
});

test("emission tests of both cars", async () => {
  const cayenne = await rig("cayenne");
  const r = await cayenne.run(cayenne.link.emissions());
  assert.equal(r.readiness.lamp, true);
  assert.equal(r.readiness.count, 6);
  assert.equal(r.frozen.code, "P1373");
  assert.ok(r.frozen.values.some((v) => v.unit === "rpm" && v.value > 0));
  assert.equal(r.results.find((x) => /Catalyst/.test(x.name)).passed, false);
  assert.deepEqual(r.software.checks, ["1A2B3C4D"]);
  assert.deepEqual(r.software.names, ["SIMULATED 0001"]);
  assert.deepEqual(r.since, { warmups: 12, km: 431 });
  assert.equal(emissionVerdict(r).good, false);
  assert.ok(!cayenne.link.log.text().includes("SMULATEDCAR"));

  const golf = await rig("golf");
  const g = await golf.run(golf.link.emissions());
  assert.equal(g.frozen.code, null);
  assert.ok(golf.sim.busRequests.every(([, d]) => d[0] <= 0x0a), "only reads");
});

test("reading readiness and results", () => {
  // Lamp off, no codes; misfires not finished; catalyst done, EVAP not.
  const r = parseReadiness(hexToBytes("00170504"));
  assert.deepEqual(r.tests.map((t) => [t.name, t.done]), [
    ["Misfires", false],
    ["Fuel system", true],
    ["Components", true],
    ["Catalyst", true],
    ["Fuel vapour (EVAP)", false],
  ]);
  const verdict = (hexes, permanent = []) => emissionVerdict({ readiness: parseReadiness(hexToBytes(hexes)), permanent }).good;
  assert.equal(verdict("00170504"), null);
  assert.equal(verdict("00070504"), true, "one open test is accepted");
  assert.equal(verdict("00070500", ["P0420"]), null);
  assert.equal(verdict("81070500"), false);

  const [signed] = parseResults(hexToBytes("46A20B80FFF0FFE00010"));
  assert.deepEqual([signed.value, signed.low, signed.high, signed.passed], [-16, -32, 16, true]);
  assert.equal(signed.name, "Misfires, cylinder 1");
  assert.equal(parseResults(hexToBytes("46010101000000000000"))[0].ran, false);
  assert.deepEqual(parseResults(hexToBytes("460101")), []);
});
