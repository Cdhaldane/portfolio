import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { bytesOf } from "./bytes.mjs";
import { CAYENNE, GOLF } from "./cars.mjs";
import { FAULTS, OK, SILENT } from "./carLink.mjs";
import { FaultText, numberToPCode } from "./faultText.mjs";
import { SIMOS_CODES } from "./golfCodes.mjs";
import { golfNumber } from "./golfNumbers.mjs";
import { diffScans, reportText } from "./report.mjs";
import { broadcastSpeeds, chargeVerdict, engineVerdict, handleVerdict, thermostatVerdict, trimPhase, trimVerdict, wheelVerdict } from "./verdicts.mjs";
import { DropoutTracker, duration } from "./watch.mjs";

const names = { 16: "Column", 19: "Gateway", "03": "Brakes", 17: "Cluster", A5: "Camera" };
const ALL = Object.keys(names);
const sample = (elapsedMs, plugVolts, ...gone) => ({
  elapsedMs,
  plugVolts,
  gatewayVolts: null,
  present: Object.fromEntries(ALL.map((id) => [id, !gone.includes(id)])),
});

test("one lost frame is not a dropout", () => {
  const t = new DropoutTracker(names);
  t.add(sample(0, 14));
  t.add(sample(2000, 14, "16"));
  t.add(sample(4000, 14));
  assert.equal(t.order.size, 0);
  assert.match(t.verdict(4000), /^No dropouts/);
});

test("a dropout is dated to the first silence", () => {
  const t = new DropoutTracker(names);
  t.add(sample(0, 14));
  t.add(sample(2000, 14, "16"));
  assert.deepEqual(t.add(sample(4000, 14, "16")), ["16"]);
  assert.equal(t.order.get("16"), 2000);
  assert.match(t.verdict(9000), /went alone/);
  t.add(sample(20_000, 14));
  assert.equal(t.down.size, 0);
  assert.match(t.events[t.events.length - 1].text, /back after 0:18/);
});

test("all at once points at the bus, not at a unit", () => {
  const t = new DropoutTracker(names);
  t.add(sample(0, 14));
  for (const at of [2000, 4000]) t.add(sample(at, 10.2, ...ALL));
  assert.match(t.verdict(9000), /Many units went at once/);
  assert.match(t.verdict(9000), /Voltage was low/);
});

test("units that never answered are not reported", () => {
  const t = new DropoutTracker(names);
  for (let i = 0; i < 5; i++) t.add(sample(i * 1000, 14, "A5"));
  assert.equal(t.order.size, 0);
});

test("ignition off is not a dropout", () => {
  const t = new DropoutTracker(names);
  t.add(sample(0, 14));
  for (let i = 0; i < 5; i++) t.add(sample(2000 + i * 2000, 12.4, ...ALL));
  // Units come back one after another when the key is turned.
  t.add(sample(20_000, 12.2, "A5", "17"));
  t.add(sample(22_000, 12.2, "A5"));
  t.add(sample(24_000, 14, "A5"));
  t.add(sample(26_000, 14));
  assert.equal(t.order.size, 0);
  assert.deepEqual(t.events.map((e) => e.text).slice(1), ["Ignition on again"]);
});

test("times read like a clock", () => {
  assert.deepEqual([0, 61_000, 3_725_000].map(duration), ["0:00", "1:01", "1:02:05"]);
});

const module = (id, state, ...codes) => ({
  id,
  name: id,
  state,
  route: null,
  ident: null,
  message: null,
  faults: codes.map((code) => ({ code, text: "", status: "", active: true, raw: "", note: null })),
});
const report = (...modules) => ({ carId: "golf", carName: "Golf", at: 0, voltage: null, simulated: false, label: "", modules });

test("silent modules are not reported as fixed", () => {
  const before = report(module("16", FAULTS, "A"), module("08", FAULTS, "B"));
  const after = report(module("16", SILENT), module("08", FAULTS, "C"));
  assert.deepEqual(diffScans(before, after), { added: ["08 C"], gone: ["08 B"], notComparable: ["16"] });
  assert.match(reportText(after, before), /not comparable \(silent in one scan\): 16/);
  assert.match(reportText({ ...after, simulated: true }), /^\*\*\* SIMULATED DATA/);
});

test("fuel trims", () => {
  const apart = trimPhase(Array(10).fill([1, 8, 0, 1]));
  assert.equal(trimVerdict(apart, apart).good, false);
  const close = trimPhase(Array(10).fill([1, 2, 0, 1]));
  assert.equal(trimVerdict(close, close).good, true);
  assert.equal(trimVerdict(close, null).good, null);
});

test("thermostat", () => {
  const drive = (ect, from, to) => Array.from({ length: to - from + 1 }, (_, i) => ({ elapsedMs: (from + i) * 1000, ect, speed: 100 }));
  assert.equal(thermostatVerdict([]).good, null);
  assert.equal(thermostatVerdict(drive(90, 0, 400)).good, true);
  assert.equal(thermostatVerdict([...drive(90, 0, 400), ...drive(74, 401, 500)]).good, false);
  assert.equal(thermostatVerdict(drive(90, 0, 60)).good, null);
  assert.equal(thermostatVerdict(drive(65, 0, 1300)).good, false);
  assert.match(thermostatVerdict([...drive(90, 0, 60), ...drive(112, 61, 62)]).title, /Too hot/);
});

test("wheels", () => {
  assert.equal(wheelVerdict([0, 4, 5, 4], [0, 1]).title, "No signal: front left");
  assert.equal(wheelVerdict([0, 0, 0, 0], [0, 1]).good, null);
  assert.equal(wheelVerdict([0, 0, 0, 0], []).good, null);
  // 50.00 km/h is 5000, one bit up: 10000 = 2710 hex, low byte first.
  assert.deepEqual(broadcastSpeeds(bytesOf(0x10, 0x27, 0, 0, 0x10, 0x27, 0x10, 0x27)), [50, 0, 50, 50]);
  assert.equal(broadcastSpeeds(bytesOf(1)), null);
});

test("door handle", () => {
  const handle = (...codes) => handleVerdict([module("B7", codes.length ? FAULTS : OK, ...codes)]);
  assert.equal(handle("B117013", "B116F13").title, "The handle is bad");
  assert.equal(handle("B117011").title, "The wiring is bad");
  assert.equal(handle("B116F13").good, null, "the driver side does not count");
  assert.equal(handleVerdict([module("B7", SILENT)]).title, "The module did not answer");
});

test("charging", () => {
  assert.equal(chargeVerdict(Array(9).fill(14.2)).good, true);
  assert.equal(chargeVerdict(Array(9).fill(12.4)).good, false);
  assert.equal(chargeVerdict([14.2]).good, null);
});

test("old VW numbers", () => {
  assert.equal(numberToPCode(16486), "P0102");
  assert.equal(numberToPCode(18010), "P1602");
  assert.equal(numberToPCode(283), null);
});

/** Seconds of one kind of driving, three samples a second. */
const driving = (from, seconds, fields) =>
  Array.from({ length: seconds * 3 }, (_, i) => ({
    ...{ elapsedMs: from * 1000 + i * 333, rpmx: 3500, mapx: 210, mapt: 214, boost: 16.1, kn1: 0, kn2: -1, kn3: 0, kn4: 0 },
    ...{ misf: 0, railx: 198, railt: 200, oilt: 95 },
    ...fields,
  }));
const cruise = driving(0, 20, { rpmx: 1900, mapx: 70, mapt: 70, boost: -4.5 });

test("a drive with one good pull", () => {
  assert.equal(engineVerdict([]).good, null);
  assert.match(engineVerdict(cruise).title, /No full pull/);
  const good = engineVerdict([...cruise, ...driving(20, 4, {})]);
  assert.equal(good.good, true);
  assert.match(good.text, /16\.1 psi/);
});

test("what a drive can show", () => {
  const after = (fields, seconds = 4) => engineVerdict([...cruise, ...driving(20, seconds, fields)]);
  assert.equal(after({ mapx: 170 }).title, "Boost too low");
  assert.match(after({ mapx: 170 }, 2).title, /No full pull/, "a turbo that spools up is not a fault");
  assert.equal(after({ mapx: 245 }).title, "Boost too high");
  assert.equal(after({ railx: 150 }).title, "Fuel pressure too low");
  assert.equal(after({ kn3: -6 }).title, "Knock on cylinder 3");
  assert.equal(after({ kn1: -6, kn2: -5, kn3: -6, kn4: -4 }).title, "Knock on most cylinders");
  assert.equal(after({ misf: 5 }).title, "Misfires");
  assert.equal(after({ misf: 5, kn2: -7 }).title, "Misfires, Knock on cylinder 2");
  // Lifting off: the target falls at once, the pressure a moment later.
  assert.equal(after({ mapt: 90 }).good, null);
  // What the car does not report is not praised.
  assert.match(after({ kn1: null, kn2: null, kn3: null, kn4: null }).title, /Boost follows/);
});

const TABLE = readFileSync(new URL("../../../../public/assets/car/dtc.txt", import.meta.url), "utf8");

test("the Golf's units send numbers of their own", () => {
  const texts = new FaultText(TABLE);
  const code = (id, number) => texts.describeUds(number, id, GOLF)[0];
  // Printed side by side in published scans of the same units.
  assert.deepEqual([0x5397, 0x5398, 0x538c, 0x538d, 0x3a44, 0x4d8e].map((n) => code("01", n)), ["P3023", "P3022", "P3019", "P3018", "P0420", "U0212"]);
  assert.deepEqual([code("02", 21222), code("19", 197169), code("13", 1076), code("13", 2068)], ["U0212", "U108E", "U1121", "U1123"]);
  assert.deepEqual(["42", "52"].map((id) => texts.describeUds(65799, id, GOLF)), Array(2).fill(["B177501", "Door entry lights: general electrical failure"]));
  // The same number means something else, or nothing known, in another unit.
  assert.deepEqual(texts.describeUds(21222, "09", GOLF), ["VW 21222", "This unit's own fault number, meaning not on file"]);
  assert.equal(code("65", 0x802102), "VW 8397058");
  // Airbag, headlights and keyless access send the code itself.
  assert.deepEqual([code("15", 0x90001b), code("55", 0x508231), code("732", 0x917011)], ["B10001B", "C108231", "B117011"]);
  assert.equal(texts.describeUds(0x042000, "01", CAYENNE)[0], "P042000");

  let known = 0;
  for (let n = 14000; n < 32000; n++) {
    if (!golfNumber("01", n)) continue;
    known++;
    assert.notEqual(texts.describeUds(n, "01", GOLF)[1], "No description on file", String(n));
  }
  assert.equal(known, 657);
});

test("a scan saved with wrong names is read again", () => {
  const texts = new FaultText(TABLE);
  const fault = (code, raw) => ({ code, text: "", status: "stored", active: false, raw, note: null });
  const m = (id, ...faults) => ({ ...module(id, FAULTS), faults });
  const saved = report(m("OBD", fault("P0420", "service 07")), m("19", fault("P030231", "030231 status 08")));
  const [obd, gateway] = texts.reread(saved, GOLF).modules;
  assert.deepEqual(obd, saved.modules[0]);
  assert.equal(gateway.faults[0].code, "U108E");
  assert.equal(gateway.faults[0].status, "stored");
  assert.match(gateway.faults[0].note, /clock spring/);
});

test("every engine code is explained, and can be looked up", () => {
  const texts = new FaultText(TABLE);
  assert.equal(Object.keys(SIMOS_CODES).length, 111);
  for (const [code, text] of Object.entries(SIMOS_CODES)) {
    assert.match(code, /^[PCBU][0-3][0-9A-F]{3}$/);
    assert.ok(text && !text.includes("#"), code);
    assert.equal(texts.describe(code, GOLF), text, `${code} is in the table already`);
  }
  assert.equal(texts.describe("P33B200", GOLF), "Misfire on cylinder 4 while injecting into the port");
  assert.equal(texts.describe("P150D", CAYENNE), "No description on file", "these belong to the Golf");

  const codes = (q, car = GOLF) => texts.search(q, car).found.map((f) => f.code);
  assert.deepEqual(codes("p0299"), ["P0299"]);
  assert.match(texts.search("P0299", GOLF).found[0].note, /Boost hoses/);
  for (const code of ["P33B0", "P33B7", "P33BA"]) assert.ok(codes("P33B").includes(code), code);
  assert.ok(codes("P33B").every((code) => code.startsWith("P33B")));
  assert.ok(codes("timing chain stretched").includes("P150D"));
  assert.match(texts.search("B117013", GOLF).found[0].text, /passenger side: circuit open/);
  assert.deepEqual(texts.search("x", GOLF), { found: [], total: 0 });
  assert.equal(texts.search("sensor", GOLF).found.length, 25);
  assert.ok(texts.search("sensor", GOLF).total > 25);
  // Only the code itself, not its relatives: P164 is oil pressure, but P1640 is the memory.
  assert.equal(texts.search("P1640", GOLF).found[0].note, null);
});
