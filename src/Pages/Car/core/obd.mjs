import { u16 } from "./bytes.mjs";

/* Live values of the engine computer (OBD-II service 01) and its emission codes. */

const pct = (d) => (d[0] * 100) / 255;
const trim = (d) => d[0] / 1.28 - 100;
const lambda = (d) => (u16(d, 0) * 2) / 65536;
const minus40 = (d) => d[0] - 40;

/** `bytes` counts the data after the PID; `low` and `high` are what the gauge expects. */
const pid = (id, key, name, unit, bytes, low, high, decode) => ({ id, key, name, unit, bytes, low, high, decode });

export const PIDS = [
  pid(0x0c, "rpm", "Engine speed", "rpm", 2, 0, 7000, (d) => u16(d, 0) / 4),
  pid(0x0d, "speed", "Road speed", "km/h", 1, 0, 200, (d) => d[0]),
  pid(0x05, "ect", "Coolant temperature", "°C", 1, -20, 130, minus40),
  pid(0x0f, "iat", "Intake air temperature", "°C", 1, -20, 160, minus40),
  pid(0x5c, "oil", "Oil temperature", "°C", 1, -20, 150, minus40),
  pid(0x46, "aat", "Outside temperature", "°C", 1, -40, 50, minus40),
  pid(0x42, "vpwr", "Engine computer voltage", "V", 2, 9, 16, (d) => u16(d, 0) / 1000),
  pid(0x04, "load", "Engine load", "%", 1, 0, 100, pct),
  pid(0x43, "absload", "Absolute load", "%", 2, 0, 250, (d) => (u16(d, 0) * 100) / 255),
  pid(0x06, "stft1", "Short fuel trim, bank 1", "%", 1, -25, 25, trim),
  pid(0x07, "ltft1", "Long fuel trim, bank 1", "%", 1, -25, 25, trim),
  pid(0x08, "stft2", "Short fuel trim, bank 2", "%", 1, -25, 25, trim),
  pid(0x09, "ltft2", "Long fuel trim, bank 2", "%", 1, -25, 25, trim),
  pid(0x0b, "map", "Manifold pressure", "kPa", 1, 0, 255, (d) => d[0]),
  pid(0x33, "baro", "Outside air pressure", "kPa", 1, 60, 110, (d) => d[0]),
  pid(0x10, "maf", "Air mass", "g/s", 2, 0, 400, (d) => u16(d, 0) / 100),
  pid(0x0e, "spark", "Ignition timing", "°", 1, -20, 50, (d) => d[0] / 2 - 64),
  pid(0x11, "tps", "Throttle", "%", 1, 0, 100, pct),
  pid(0x49, "app", "Accelerator pedal", "%", 1, 0, 100, pct),
  pid(0x23, "rail", "Fuel rail pressure", "bar", 2, 0, 250, (d) => u16(d, 0) / 10),
  pid(0x34, "lam1", "Lambda, bank 1", "", 4, 0.7, 1.3, lambda),
  pid(0x38, "lam2", "Lambda, bank 2", "", 4, 0.7, 1.3, lambda),
  pid(0x44, "lamset", "Lambda, commanded", "", 2, 0.7, 1.3, lambda),
  pid(0x3c, "cat1", "Catalyst temperature, bank 1", "°C", 2, 0, 1000, (d) => u16(d, 0) / 10 - 40),
  pid(0x3d, "cat2", "Catalyst temperature, bank 2", "°C", 2, 0, 1000, (d) => u16(d, 0) / 10 - 40),
  pid(0x2e, "evap", "EVAP purge", "%", 1, 0, 100, pct),
  pid(0x2f, "fuel", "Fuel level", "%", 1, 0, 100, pct),
  pid(0x1f, "runtime", "Time since start", "s", 2, 0, 7200, (d) => u16(d, 0)),
  pid(0x31, "clrdist", "Distance since codes cleared", "km", 2, 0, 65535, (d) => u16(d, 0)),
];

export const PID_BY_KEY = Object.fromEntries(PIDS.map((p) => [p.key, p]));

/** PIDs set in the answer to 0100, 0120, 0140 ... */
export function supported(base, data) {
  const out = [];
  if (data.length < 4) return out;
  for (let i = 0; i < 32; i++) if (data[i >> 3] & (0x80 >> (i % 8))) out.push(base + i + 1);
  return out;
}

export const obdCode = (v) =>
  "PCBU"[(v >> 14) & 3] + ((v >> 12) & 3) + (v & 0xfff).toString(16).toUpperCase().padStart(3, "0");

/** Two-byte codes after 43, 47 or 4A and the count byte used on CAN. */
export function parseCodes(reply) {
  const out = [];
  for (let at = 2; at + 1 < reply.length; at += 2) {
    const v = u16(reply, at);
    if (v !== 0) out.push(obdCode(v));
  }
  return [...new Set(out)];
}
