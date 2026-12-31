import { hex2, hex3 } from "./bytes.mjs";
import { SIMOS_NOTES } from "./golfCodes.mjs";
import { GOLF_SETS, GOLF_SIGNALS } from "./golfSignals.mjs";

/*
 * The two cars: which control units they have, how each can be reached, and
 * what is worth checking.
 *
 * A route is a way to reach a unit. Its key is what gets remembered once one
 * works:
 *   obd    the emission codes every car has: services 03, 07 and 0A
 *   uds    UDS on CAN
 *   kwp    KWP2000 on CAN
 *   tp20   KWP2000 over VW TP 2.0
 *   kline  KWP2000 on the K-line, with a slow or a fast start
 */
export const obd = { kind: "obd" };
export const uds = (tx, rx = tx + 0x6a) => ({ kind: "uds", tx, rx });
export const kwpCan = (tx, rx) => ({ kind: "kwp", tx, rx });
export const tp20 = (address) => ({ kind: "tp20", address });
export const kline = (address, fast) => ({ kind: "kline", address, fast });

export function routeKey(r) {
  if (r.kind === "obd") return "obd";
  if (r.kind === "tp20") return `tp20:${hex2(r.address)}`;
  if (r.kind === "kline") return `${r.fast ? "kf" : "k5"}:${hex2(r.address)}`;
  return `${r.kind}:${hex3(r.tx)}:${hex3(r.rx)}`;
}

export function routeLabel(r) {
  if (r.kind === "obd") return "OBD-II";
  if (r.kind === "uds") return `UDS on CAN (${hex3(r.tx)})`;
  if (r.kind === "kwp") return `KWP2000 on CAN (${hex3(r.tx)})`;
  if (r.kind === "tp20") return "TP 2.0 on CAN";
  return r.fast ? "K-line, fast start" : "K-line, slow start";
}

/** The route behind a remembered key, or null when it makes no sense. */
export function parseRoute(key) {
  const [kind, ...rest] = String(key).split(":");
  const n = rest.map((h) => (/^[0-9A-F]{2,3}$/.test(h) ? parseInt(h, 16) : NaN));
  if (n.some(Number.isNaN)) return null;
  if (kind === "obd" && n.length === 0) return obd;
  if (kind === "uds" && n.length === 2) return uds(n[0], n[1]);
  if (kind === "kwp" && n.length === 2) return kwpCan(n[0], n[1]);
  if (kind === "tp20" && n.length === 1) return tp20(n[0]);
  if ((kind === "k5" || kind === "kf") && n.length === 1) return kline(n[0], kind === "kf");
  return null;
}

/**
 * id          the two-digit VW address, or a name for units found by the search
 * onlyParked  opening a session can switch the unit's function off for a moment
 * hint        said when the unit cannot be read, and whySilent when it does not answer at all
 */
const unit = (id, name, routes, extra = {}) => ({ id, name, routes, onlyParked: false, hint: null, ...extra });

// --- 2017 Golf R (Mk7, MQB) -----------------------------------------------------------------
// Units speak UDS on 11-bit CAN and answer on request + 6A. Addresses: opendbc, OVMS and OBDb, as
// collected by Caruspex.

export const GOLF = {
  id: "golf",
  name: "Golf R",
  detail: "2017 · 2.0 TSI · DQ250",
  modules: [
    unit("OBD", "Emission codes", [obd]),
    unit("01", "Engine", [uds(0x7e0, 0x7e8)]),
    unit("02", "DSG gearbox", [uds(0x7e1, 0x7e9)]),
    unit("03", "Brakes (ABS/ESC)", [uds(0x713)]),
    unit("08", "Climate control", [uds(0x746)]),
    unit("09", "Central electronics", [uds(0x70e)]),
    unit("13", "Front radar (ACC, Front Assist)", [uds(0x757)]),
    unit("15", "Airbag", [uds(0x715)], { hint: "Shares the clock spring with the wheel buttons" }),
    unit("16", "Steering column (J527)", [uds(0x70c)], { hint: "The stalks. The wheel buttons only pass through it and answer to the gateway" }),
    unit("17", "Instrument cluster", [uds(0x714)]),
    unit("19", "Gateway (J533)", [uds(0x710)], { hint: "Hears the wheel buttons, and records what dropped off the bus" }),
    unit("22", "All-wheel drive (Haldex)", [uds(0x70f)]),
    unit("42", "Driver door", [uds(0x74a)]),
    unit("44", "Power steering", [uds(0x712)]),
    unit("52", "Passenger door", [uds(0x74b)]),
    unit("5F", "Infotainment", [uds(0x773)]),
    unit("A5", "Front camera (Lane Assist)", [uds(0x74f)]),
  ],
  signals: GOLF_SIGNALS,
  sets: GOLF_SETS,
  // What a code tends to mean on this car, by how it starts.
  known: [
    ["U108E", "The gateway stopped hearing the wheel buttons. Their wire runs through the steering column and the clock spring. On another Mk7 with these codes the clock spring was broken."],
    ["B11CF", "Normal without a satellite radio subscription."],
    ["U0212", "Steering column messages went missing. Silent wheel buttons can cause this too, so look for U108E in the gateway."],
    ["U112E", "No description found. Probably follows from the same dropout as U0212."],
    ["B116F", "KESSY antenna in the driver handle."],
    ["B1170", "KESSY antenna in the passenger handle. Unplug the handle, clear, rescan: 'open' means the handle, still 'short to ground' means the door wiring."],
    ["U1011", "Low voltage entry. Only matters if it comes back."],
    ["C1081", "Common with aftermarket headlights that are not coded (left)."],
    ["C1082", "Common with aftermarket headlights that are not coded (right)."],
    ["U10BA", "Local data bus. Common with aftermarket headlights."],
    ["C1035", "Front right level sensor, used for headlight levelling."],
    ["B108D", "Passenger blend door jammed: that side does not blow cold."],
    ["P0420", "Expected with a high-flow cat."],
    ["P3018", "Exhaust flap N321. Check the connectors at the rear."],
    ["P3019", "Exhaust flap N321. Check the connectors at the rear."],
    ["P3022", "Exhaust flap N322. Check the connectors at the rear."],
    ["P3023", "Exhaust flap N322. Check the connectors at the rear."],
    ...SIMOS_NOTES,
  ],
  defaultGauges: GOLF_SETS[0].keys,
  tasks: [
    { job: "watch", title: "Catch the dropouts", why: "Shows which module goes silent first, over a whole drive." },
    { job: "faultNow", title: "It's happening right now", why: "Reads the modules involved while the fault is live. Don't switch off first." },
    { job: "handle", title: "Passenger door handle", why: "Tells a bad KESSY handle from bad door wiring." },
    { job: "engine", title: "Boost and knock", why: "Logs a drive and compares boost, knock, fuel pressure and misfires with what the engine asked for." },
    { job: "charge", title: "Charging voltage", why: "Checks the alternator with the engine running." },
  ],
  /** What changes the car or tests a part of it, by group. */
  services: {
    Service: [
      { job: "reminder", title: "Service reminder", why: "What is due, and a reset after the inspection or an oil change." },
      { job: "battery", title: "New battery", why: "Tells the car, so it charges the new one as new." },
      { job: "pads", title: "Rear brake pads", why: "Winds the electric parking brake back, and out again." },
      { job: "steering", title: "Steering angle sensor", why: "Teaches it straight ahead again, after an alignment or steering work." },
      { job: "throttle", title: "Throttle", why: "Teaches the engine its end stops, after cleaning or replacing it." },
    ],
    Test: [
      { job: "emissions", title: "Emission test", why: "Whether the car would pass, the frozen values and the measured results." },
      { job: "outputs", title: "Outputs", why: "Finds what a body module can switch, and tries it for a few seconds." },
    ],
    Change: [
      { job: "coding", title: "Coding", why: "Switches features of a module on and off, byte by byte, with a backup." },
      { job: "adapt", title: "Adaptations", why: "Single settings of a module, such as service intervals." },
    ],
  },
  cannot:
    "Not here, because nobody has published how: resets for the all-wheel drive and the DSG, and names for the outputs. Left out on purpose: the airbag module, keys and immobiliser, the odometer, and new software.",
  warning: null,
};

// --- 2009 Cayenne S (957) -------------------------------------------------------------------
// Related to the Touareg 7L, whose ABS and level control speak KWP2000. Which way the Cayenne's units
// answer is not documented anywhere I found, so each one gets every way this adapter has, cheapest
// first. On a real 957 the engine answered on CAN, the gearbox woke on the K-line at pin
// 7, and nothing else said a word. That fits what owners report: the rest is on a second K-line at pin 3,
// which no ELM327 connects.

const PIN3 = "May be on OBD pin 3, which this kind of adapter does not connect";

const cayenne = (address, name, more = [], extra = {}) =>
  unit(hex2(address), name, [tp20(address), ...more, kline(address, false), kline(address, true)], { whySilent: PIN3, ...extra });

export const CAYENNE = {
  id: "cayenne",
  name: "Cayenne S",
  detail: "2009 · 957 · 4.8 V8",
  modules: [
    unit("OBD", "Emission codes", [obd]),
    unit("01", "Engine", [uds(0x7e0, 0x7e8), kwpCan(0x7e0, 0x7e8), tp20(0x01), kline(0x01, false), kline(0x01, true)], {
      hint: "Its emission codes are listed separately",
    }),
    unit("02", "Tiptronic gearbox", [uds(0x7e1, 0x7e9), kwpCan(0x7e1, 0x7e9), tp20(0x02), kline(0x02, false), kline(0x02, true)], {
      hint: "Also logs wheel speed faults on some Cayennes",
    }),
    cayenne(0x03, "Brakes (ABS/PSM)", [uds(0x713), kwpCan(0x713, 0x77d)], { onlyParked: true, hint: "Names the wheel behind the ABS light" }),
    cayenne(0x34, "Air suspension", [uds(0x755), kwpCan(0x755, 0x7bf)], { onlyParked: true }),
    cayenne(0x15, "Airbag", [uds(0x715)]),
    cayenne(0x16, "Steering wheel"),
    cayenne(0x17, "Instrument cluster", [uds(0x714)]),
    cayenne(0x19, "Gateway", [uds(0x710)]),
    cayenne(0x22, "Transfer case"),
    cayenne(0x05, "Keyless access"),
    cayenne(0x08, "Climate control", [uds(0x746)]),
    cayenne(0x09, "Central electronics", [uds(0x70e)]),
    cayenne(0x36, "Driver seat"),
    cayenne(0x06, "Passenger seat"),
    cayenne(0x46, "Central convenience"),
    cayenne(0x65, "Tyre pressure", [uds(0x70b)]),
    cayenne(0x69, "Trailer"),
    cayenne(0x6d, "Tailgate"),
    cayenne(0x76, "Park assist", [uds(0x70a)]),
  ],
  /** What to do when a full scan reaches nothing but the units in `near`, and when a lead to pin 3 did not help. */
  farPin: {
    near: ["OBD", "01", "02"],
    text: "The other modules may be on pin 3 of the plug, which this adapter does not connect. Two owners of 2008 and 2009 cars could read theirs after joining pins 3 and 7 in an OBD extension cable. Nobody has proven it with this kind of adapter yet. With a lead from pin 3 to pin 7, use 'Scan with the pin 3 lead'.",
    lead: "Nothing answered through the pin 3 lead. Check that the ignition is on and that the lead has a metal pin in position 3. Otherwise pin 3 is not the way in on this car, or not with this adapter.",
  },
  signals: [],
  sets: [
    { name: "Daily", keys: ["rpm", "ect", "vpwr", "stft1", "stft2", "speed"] },
    { name: "Fuel trims", keys: ["rpm", "stft1", "ltft1", "stft2", "ltft2", "lam1", "lam2", "map"] },
    { name: "Cooling", keys: ["ect", "iat", "aat", "speed"] },
  ],
  known: [
    ["P1373", "Valve lift, bank 1. Compare the fuel trims of both banks before buying solenoids."],
    ["P0421", "Expected with aftermarket cats."],
    ["P0431", "Expected with aftermarket cats."],
    ["P0441", "EVAP. Start with the gas cap seal."],
    ["P0455", "EVAP. Start with the gas cap seal."],
    ["P2181", "Often the thermostat. The thermostat test here checks it."],
    ["P1083", "Look for an air leak after the air mass sensors first. Owners who only swapped the sensors got it back."],
    ["P1094", "Look for an air leak after the air mass sensors first. Owners who only swapped the sensors got it back."],
  ],
  defaultGauges: ["rpm", "ect", "vpwr", "stft1", "stft2", "speed"],
  tasks: [
    { job: "brakes", title: "ABS and PSM lights", why: "Reads which wheel the brake unit blames, then compares all four sensors on the lift." },
    { job: "level", title: "Air suspension", why: "Reads why it reports a chassis system failure." },
    { job: "charge", title: "Charging voltage", why: "Low voltage alone can upset PSM and the air suspension." },
    { job: "trims", title: "Valve lift, bank 1", why: "Compares the fuel trims of both banks for P1373." },
    { job: "thermostat", title: "Thermostat", why: "Logs the coolant temperature on the highway for P2181." },
  ],
  services: {
    Test: [
      { job: "emissions", title: "Emission test", why: "Whether the car would pass, the frozen values and the measured results." },
      { job: "outputs", title: "Output tests", why: "A module switches its parts on one after the other, such as valves, pumps and lamps." },
      { job: "basic", title: "Basic settings", why: "Runs a numbered procedure of a module and shows its values." },
    ],
  },
  cannot:
    "Not here: coding and the service reset. This adapter reaches many of this car's modules badly or not at all, and how they want to be written to is not published. A Porsche tool such as Durametric does both.",
  warning: "Noise from one corner together with the ABS light can be a failing wheel bearing. Don't drive it until that corner has been checked on a lift.",
};

export const CARS = [CAYENNE, GOLF];
export const carById = (id) => CARS.find((c) => c.id === id) || GOLF;
export const knownNote = (car, code) => car.known.find(([start]) => code.startsWith(start))?.[1] || null;

/** Whose chassis number this is, or null. */
export function carOfVin(vin) {
  if (vin.startsWith("WP1")) return CAYENNE;
  if (vin.startsWith("WVW") || vin.startsWith("3VW")) return GOLF;
  return null;
}
