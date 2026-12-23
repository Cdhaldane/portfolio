import { ascii, hex, i16, u16 } from "./bytes.mjs";
import { PIDS, obdCode } from "./obd.mjs";

/*
 * What an emission test looks at: the engine computer's self-tests, the moment
 * a code was stored, and the measured results behind the self-tests. All of it
 * is standard OBD-II (SAE J1979), so it works on both cars.
 */

const CONTINUOUS = [
  [0, "Misfires"],
  [1, "Fuel system"],
  [2, "Components"],
];
const ONCE = [
  [0, "Catalyst"],
  [1, "Heated catalyst"],
  [2, "Fuel vapour (EVAP)"],
  [3, "Secondary air"],
  [5, "Oxygen sensors"],
  [6, "Oxygen sensor heaters"],
  [7, "EGR or valve timing"],
];

/** The four bytes of 01 01: lamp and count, then which self-tests exist and which are not done. */
export function parseReadiness(d) {
  const has = (byte, bit) => (d[byte] & (1 << bit)) !== 0;
  return {
    lamp: (d[0] & 0x80) !== 0,
    count: d[0] & 0x7f,
    tests: [
      ...CONTINUOUS.filter(([bit]) => has(1, bit)).map(([bit, name]) => ({ name, done: !has(1, bit + 4) })),
      ...ONCE.filter(([bit]) => has(2, bit)).map(([bit, name]) => ({ name, done: !has(3, bit) })),
    ],
  };
}

const SENSORS = (n) => `bank ${Math.floor(n / 4) + 1} sensor ${(n % 4) + 1}`;
function monitorName(id) {
  if (id >= 0x01 && id <= 0x10) return `Oxygen sensor, ${SENSORS(id - 1)}`;
  if (id >= 0x21 && id <= 0x24) return `Catalyst, bank ${id - 0x20}`;
  if (id >= 0x31 && id <= 0x34) return `EGR, bank ${id - 0x30}`;
  if (id >= 0x35 && id <= 0x38) return `Valve timing, bank ${id - 0x34}`;
  if (id >= 0x39 && id <= 0x3c) return `Fuel vapour leak, ${["cap or 0.150", "0.090", "0.040", "0.020"][id - 0x39]} inch`;
  if (id === 0x3d) return "Fuel vapour purge";
  if (id >= 0x41 && id <= 0x50) return `Oxygen sensor heater, ${SENSORS(id - 0x41)}`;
  if (id >= 0x61 && id <= 0x64) return `Heated catalyst, bank ${id - 0x60}`;
  if (id >= 0x71 && id <= 0x74) return `Secondary air ${id - 0x70}`;
  if (id >= 0x81 && id <= 0x84) return `Fuel system, bank ${id - 0x80}`;
  if (id === 0x85 || id === 0x86) return `Boost pressure, bank ${id - 0x84}`;
  if (id === 0xa1) return "Misfires, all cylinders";
  if (id >= 0xa2 && id <= 0xad) return `Misfires, cylinder ${id - 0xa1}`;
  return `Test ${hex([id])}`;
}

/**
 * 46, then nine bytes per result: monitor, test, scale, and value, lowest and highest allowed. The scale is
 * the same for all three, so it does not matter for passing. From 80 up the numbers are signed.
 */
export function parseResults(reply) {
  const out = [];
  for (let at = 1; at + 8 < reply.length; at += 9) {
    const read = reply[at + 2] >= 0x80 ? i16 : u16;
    const [value, low, high] = [3, 5, 7].map((i) => read(reply, at + i));
    // A test that has not run since the codes were cleared shows zeros throughout.
    const ran = value !== 0 || low !== 0 || high !== 0;
    out.push({ name: monitorName(reply[at]), test: hex([reply[at + 1]]), value, low, high, ran, passed: value >= low && value <= high });
  }
  return out;
}

/** 49 04 or 49 0A: a count, then text in blocks of a fixed length. */
export function parseNames(reply, block) {
  const out = [];
  for (let at = 3; at + block <= reply.length; at += block) out.push(ascii(reply.slice(at, at + block)));
  return out.filter(Boolean);
}
/** 49 06: a count, then four bytes each. */
export function parseChecks(reply) {
  const out = [];
  for (let at = 3; at + 4 <= reply.length; at += 4) out.push(hex(reply.slice(at, at + 4)));
  return out;
}

/** The values a frozen moment can hold, in the order they are asked for. */
export const FROZEN = ["rpm", "speed", "load", "ect", "stft1", "ltft1", "stft2", "ltft2", "map", "iat", "spark", "maf", "tps", "vpwr", "rail"].map((key) => PIDS.find((p) => p.key === key));
export const frozenCode = (reply) => (reply.length >= 5 && u16(reply, 3) ? obdCode(u16(reply, 3)) : null);

/** @param r what CarLink.emissions returned */
export function emissionVerdict({ readiness: r, permanent }) {
  const open = r.tests.filter((t) => !t.done).map((t) => t.name.toLowerCase());
  if (r.lamp || r.count) {
    return { good: false, title: "Would fail an emission test", text: `The engine computer reports ${r.count} stored ${r.count === 1 ? "code" : "codes"}${r.lamp ? " and asks for the check engine light" : ""}.` };
  }
  if (open.length > 1) {
    return { good: null, title: "Not ready for an emission test", text: `Not done since the codes were cleared or the battery was off: ${open.join(", ")}. Some days of mixed driving finish them.` };
  }
  if (permanent.length) return { good: null, title: "Almost ready", text: `Permanent codes are left: ${permanent.join(", ")}. They go by themselves once the car has passed those tests.` };
  return { good: true, title: "Ready for an emission test", text: open.length ? `Only one self-test is open: ${open[0]}. Most test stations accept one.` : "All self-tests are done and no code is stored." };
}
