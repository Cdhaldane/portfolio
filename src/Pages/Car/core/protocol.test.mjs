import assert from "node:assert/strict";
import { test } from "node:test";
import { bytesOf, hexToBytes, u16 } from "./bytes.mjs";
import { CARS, GOLF, parseRoute, routeKey } from "./cars.mjs";
import { klinePayload, oddParity, parseFrames } from "./elm.mjs";
import { BlockedRequest } from "./errors.mjs";
import { check, checkAt } from "./guard.mjs";
import { assemble } from "./isotp.mjs";
import { parseBlock, parseKwpFaults } from "./kwp.mjs";
import { PID_BY_KEY, parseCodes, supported } from "./obd.mjs";
import { parseUdsFaults, udsCode } from "./uds.mjs";

const near = (a, b, slack = 1e-9) => assert.ok(Math.abs(a - b) <= slack, `${a} is not ${b}`);
const only = (list) => {
  assert.equal(list.length, 1);
  return list[0];
};

test("the guard refuses everything that writes or moves something", () => {
  const writing = [
    0x00, 0x08, 0x11, 0x23, 0x24, 0x27, 0x28, 0x2a, 0x2c, 0x2e, 0x2f, 0x30, 0x31, 0x32, 0x33, 0x34, 0x35, 0x36, 0x37, 0x38, 0x3b, 0x3d,
    0x83, 0x84, 0x85, 0x86, 0x87,
  ];
  for (const sid of writing) assert.throws(() => check(bytesOf(sid, 0, 0)), BlockedRequest, sid.toString(16));
  for (const session of [0x02, 0x03, 0x40, 0x84, 0x85, 0x86]) assert.throws(() => check(bytesOf(0x10, session)), BlockedRequest);
  assert.throws(() => check(bytesOf(0x10)), BlockedRequest);
  assert.throws(() => check(bytesOf()), BlockedRequest);
  assert.throws(() => check(bytesOf(0x14, 0xff, 0xff, 0xff)), BlockedRequest);
  assert.throws(() => check(bytesOf(0x04)), BlockedRequest);
  // Only a real `true` opens the way to clearing, not whatever ends up in that argument.
  assert.throws(() => check(bytesOf(0x04), 1000), BlockedRequest);
});

test("the guard lets reading through", () => {
  for (const p of ["1902AE", "22F187", "3E00", "1089", "03", "0104"]) check(hexToBytes(p));
  check(bytesOf(0x14, 0xff, 0), true);
});

test("the terminal knows only harmless commands", () => {
  const harmful = [
    "ATCAF0", "ATPP0CSV00", "ATSPB", "ATSPAB", "ATTPAB", "ATPBC001", "ATCEA01", "ATSW00", "ATWM8003F114", "ATZ", "ATD", "ATH0", "ATSP4",
    "ATSH280", "ATSH8003F1", "ATRV\r04", "ATRV\n", "XATRV",
  ];
  for (const c of harmful) assert.throws(() => checkAt(c), BlockedRequest, c);
  checkAt("ATRV");
  checkAt("ATSH713");
});

test("K-line addresses carry odd parity", () => {
  assert.deepEqual(
    [0x01, 0x03, 0x05, 0x06, 0x08, 0x09, 0x15, 0x34, 0x36].map(oddParity),
    [0x01, 0x83, 0x85, 0x86, 0x08, 0x89, 0x15, 0x34, 0xb6],
  );
});

test("routes survive being remembered", () => {
  for (const car of CARS) for (const m of car.modules) for (const r of m.routes) assert.deepEqual(parseRoute(routeKey(r)), r);
  for (const bad of ["", "uds:713", "tp20:ZZ", "obd:01", "can:01", null]) assert.equal(parseRoute(bad), null);
});

/** Answers of a 2017 Golf from OBDb, with the values recorded next to them. */
test("recorded Golf answers", () => {
  const value = (key, ...lines) => {
    const s = GOLF.signals.find((x) => x.key === key);
    const m = only(assemble(parseFrames(lines)));
    assert.equal(u16(m, 1), s.did);
    return s.decode(m.slice(3));
  };
  near(value("batv", "77A05622A0721A6"), 12.614);
  near(value("batv", "77A05622A0722F1"), 12.945);
  near(value("bata", "77A07622A09000006FE"), 1.79);
  near(value("batt", "77A04622A0B2D"), 5);
  near(value("batsoc", "77A04622A0C48"), 72);
  near(value("batr", "77A04622A0E26"), 7.6);
  near(value("cabin", "7B00562261300C8"), 20);
  near(value("refp", "7B0046226052F"), 9.4);
  near(value("flapl", "7B00662262200B799"), 76.5);
  near(value("flapr", "7B00662262600BD9D"), 78.5);
  near(value("wfl", "77D100E621800000080", "77D21FFFFFFFEFFFEFF", "77D22FEAAAAAAAAAAAA"), 0);
});

/** Answers of 2008 and 2009 Cayennes from OBDb. */
test("recorded Cayenne answers", () => {
  const value = (key, line) => {
    const m = only(assemble(parseFrames([line])));
    assert.equal(m[1], PID_BY_KEY[key].id);
    return PID_BY_KEY[key].decode(m.slice(2));
  };
  near(value("vpwr", "7E8044142355E"), 13.662);
  near(value("tps", "7E80341111B"), 10.58824, 1e-4);
  near(value("rail", "7E80441230191"), 40.1);
  near(value("cat1", "7E804413C0D90"), 307.2);
  near(value("lam1", "7E80641346E4D7F5F"), 0.86172, 1e-4);
});

test("short answers have no value instead of a wrong one", () => {
  for (const s of GOLF.signals) assert.equal(s.decode(bytesOf()), null, s.key);
});

test("incomplete messages are dropped", () => {
  assert.deepEqual(assemble(parseFrames(["77D100E621800000080", "77D22FEAAAAAAAAAAAA"])), []);
  assert.deepEqual(assemble(parseFrames(["77D21FFFFFFFEFFFEFF"])), []);
});

test("UDS codes read like a dealer's printout", () => {
  assert.deepEqual([0x916f13, 0x917011, 0xd01100, 0x503515, 0x042000].map(udsCode), ["B116F13", "B117011", "U101100", "C103515", "P042000"]);
  // A test that has not run is not a fault.
  assert.deepEqual(parseUdsFaults(hexToBytes("5902FF 916F1329 91701150")).map((f) => f.text), ["B116F13"]);
  assert.deepEqual(parseUdsFaults(hexToBytes("5902FF 916F13")), []);
});

test("OBD codes and supported values", () => {
  assert.deepEqual(parseCodes(hexToBytes("4304 0420 1373 4035 C212")), ["P0420", "P1373", "C0035", "U0212"]);
  assert.deepEqual(supported(0, hexToBytes("BE1FA813")), [1, 3, 4, 5, 6, 7, 0x0c, 0x0d, 0x0e, 0x0f, 0x10, 0x11, 0x13, 0x15, 0x1c, 0x1f, 0x20]);
});

test("KWP2000 faults and measuring blocks", () => {
  assert.deepEqual(parseKwpFaults(hexToBytes("5801011BA9")), [{ number: 283, status: 0xa9 }]);
  const b = parseBlock(hexToBytes("6101 076432 056E78"));
  near(b[0].value, 50);
  assert.equal(b[0].unit, "km/h");
  near(b[1].value, 220);
});

test("K-line framing", () => {
  assert.deepEqual(klinePayload(hexToBytes("82F1035089CF")), hexToBytes("5089"));
  assert.deepEqual(klinePayload(hexToBytes("80F103025089CF")), hexToBytes("5089"));
  assert.equal(klinePayload(hexToBytes("85F10350")), null);
});
