import assert from "node:assert/strict";
import { test } from "node:test";
import { bytesOf } from "./bytes.mjs";
import { FAULTS, OK, SILENT } from "./carLink.mjs";
import { numberToPCode } from "./faultText.mjs";
import { diffScans, reportText } from "./report.mjs";
import { broadcastSpeeds, chargeVerdict, handleVerdict, thermostatVerdict, trimPhase, trimVerdict, wheelVerdict } from "./verdicts.mjs";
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
