import { ascii, hex, u16 } from "./bytes.mjs";

/*
 * The service functions, and where each one's request comes from.
 *
 * CarPort, a VW diagnostic program, documents its functions with decimal
 * channel numbers. For adaptations that number is the identifier itself: 8868
 * is 22A4, 8869 is 22A5, 8870 is 22A6 and 8871 is 22A7, which OBDb lists for
 * the cluster under the same names. For basic settings I took the number for
 * the routine's in the same way. Nobody has published that this is right, so
 * the page asks the module whether it knows the number before it starts one.
 */

export const CODING = 0x0600;

const days = (d) => `${u16(d, 0)} days`;
const hundreds = (d) => `${(u16(d, 0) * 100).toLocaleString("en-CA")} km`;

/** What the cluster counts towards the next service: identifier, name, bytes, how to show it. */
export const SERVICE_COUNTERS = [
  [0x2243, "Since the oil service", 3, (d) => `${(d[0] * 65536 + u16(d, 1)).toLocaleString("en-CA")} km`],
  [0x2244, "Since the oil service", 2, days],
  [0x22a6, "Since the inspection", 2, hundreds],
  [0x22a7, "Since the inspection", 2, days],
  [0x22a4, "Inspection every", 2, hundreds],
  [0x22a5, "Inspection every", 2, days],
];
/** Set to zero, these two start the inspection interval again. */
export const INSPECTION = [0x22a6, 0x22a7];

export const BATTERY = 0x2a31;

/**
 * The battery record with the serial number raised by one: how the gateway learns that a new battery of the
 * same size and kind is in. Makers also print serials such as 310314E04G; there the last digit goes up. Null
 * when the record does not end in a maker's code and such a serial.
 */
export function nextBattery(data) {
  const tail = String.fromCharCode(...data.slice(-13));
  const old = tail.slice(3);
  if (!/^[A-Z0-9]{13}$/.test(tail) || old.replace(/\D/g, "").length < 6) return null;
  const serial = /^\d+$/.test(old) ? String((Number(old) + 1) % 1e10).padStart(10, "0") : old.replace(/\d(?=\D*$)/, (d) => String((Number(d) + 1) % 10));
  const next = Uint8Array.from(data);
  next.set(Uint8Array.from(serial, (c) => c.charCodeAt(0)), data.length - 10);
  return next;
}
export const batteryText = (data) => (nextBattery(data) ? `${ascii(data.slice(-13, -10))} ${ascii(data.slice(-10))}` : hex(data, " "));

/**
 * Basic settings of the Golf. `id` is the routine, `ids` all that a job needs, `code` the login the unit
 * wants first.
 */
export const ROUTINES = {
  steering: { unit: "44", id: 1046, code: 19249, engine: "on", volts: 12.5, seconds: 120 },
  throttle: { unit: "01", id: 814, engine: "off", volts: 11.8, seconds: 60 },
  padsOpen: { unit: "03", id: 929, ids: [929, 928], engine: "off", volts: 12, seconds: 45, stoppable: false },
  padsClose: { unit: "03", id: 928, ids: [928], engine: "off", volts: 12, seconds: 45, stoppable: false },
};

/** Modules whose outputs may be tried without knowing what they are: body functions, nothing that drives, steers or brakes. */
export const OUTPUT_UNITS = ["09", "08", "17", "16", "42", "52"];

/** Adaptation numbers with a published meaning, by unit. */
export const CHANNELS = {
  17: {
    0x2232: "Reset of the oil service. The value it wants is not public",
    0x2245: "Shortest distance between oil services",
    0x2246: "Longest distance between oil services",
    0x2247: "Longest time between oil services",
    0x2248: "Oil quality: fixed or flexible service",
    0x2293: "Shortest time between oil services",
    0x22a4: "Inspection interval, in 100 km",
    0x22a5: "Inspection interval, in days",
    0x22a6: "Distance since the inspection, in 100 km",
    0x22a7: "Days since the inspection",
  },
  19: { [BATTERY]: "Battery: size, kind, maker and serial number" },
};

/**
 * Coding bits whose meaning is published. `odx` limits one to units of that family, `min` to codings of at
 * least that many bytes.
 */
export const SWITCHES = [
  { unit: "17", byte: 1, bit: 0, name: "Needle sweep when the ignition comes on", from: "several owners' lists" },
  { unit: "17", byte: 1, bit: 3, name: "Lap timer menu", from: "several owners' lists" },
  { unit: "17", byte: 10, bit: 4, min: 11, name: "Show how much fuel fits into the tank", from: "several owners' lists" },
  { unit: "44", byte: 0, bit: 4, odx: /^EV_SteerAssis(MQB|MNB)/, name: "Accepts steering by Lane Assist", from: "comma.ai" },
  { unit: "44", byte: 3, bit: 0, odx: /^EV_SteerAssisVWBSMQB/, name: "Accepts steering by Lane Assist", from: "comma.ai" },
];
export const switchesFor = (unit, data, odx) =>
  SWITCHES.filter((s) => s.unit === unit && data.length >= (s.min || s.byte + 1) && (!s.odx || s.odx.test(odx || "")));

/** Logins with a published purpose. */
export const LOGINS = { "03": [[40168, "basic settings"]], "09": [[31347, "coding"]], 19: [[20103, "adaptations"]], 44: [[28183, "coding"], [19249, "steering angle"]] };

/** Bytes that differ, as [index, before, after]. */
export const changedBytes = (before, after) => Array.from(before, (b, i) => [i, b, after[i]]).filter(([, a, b]) => a !== b);
