import { knownNote } from "./cars.mjs";
import { SIMOS_CODES } from "./golfCodes.mjs";
import { golfNumber, isOwnNumber } from "./golfNumbers.mjs";
import { obdCode } from "./obd.mjs";
import { udsCode } from "./uds.mjs";

/*
 * Fault code meanings: the bundled table (public/assets/car/dtc.txt), then
 * failure types and the old VW numbers.
 *
 * A line of the table is brand, code, text and "c" when more than one source
 * agrees on it. The brand is G for a generic code, V for VW, P for Porsche.
 */

/** Faults of the brake unit. The first four are the wheel sensors. */
const BRAKES = {
  283: "Wheel speed sensor, front left (G47)",
  285: "Wheel speed sensor, front right (G45)",
  287: "Wheel speed sensor, rear right (G44)",
  290: "Wheel speed sensor, rear left (G46)",
  526: "Brake light switch (F)",
  778: "Steering angle sensor (G85)",
  1130: "ABS operation: implausible signal",
  1201: "ABS hydraulic pump supply",
  1276: "ABS hydraulic pump (V64)",
  1279: "Longitudinal acceleration sensor (G251)",
  1423: "Lateral acceleration sensor (G200)",
  1435: "Brake pressure sensor (G201)",
};

const LEVEL = {
  1437: "Ride height: control position not learned",
};

const SHARED = {
  532: "Supply voltage (terminal 30)",
  668: "Supply voltage (terminal 30)",
  1044: "Control unit incorrectly coded",
  1312: "Drivetrain data bus",
  1314: "Engine computer: no communication",
  1315: "Gearbox computer: no communication",
  1316: "Brake unit: no communication",
  1317: "Instrument cluster: no communication",
  1321: "Airbag unit: no communication",
  1299: "Gateway (J533): data bus interface",
  65535: "Internal control unit fault",
};

/** Codes the table lacks, worded from what scans of these cars said. */
const OWN = {
  B116F: "Keyless access antenna, driver side",
  B1170: "Keyless access antenna, passenger side",
  C1081: "Left headlight power output stage",
  C1082: "Right headlight power output stage",
  B1775: "Door entry lights",
  P1373: "Valve lift control, bank 1",
  U108E: "Steering wheel buttons: no communication",
  U1400: "Function limited by low voltage",
  P1719: "Function limited by the engine computer",
  P1734: "Starter release from the selector lever",
  P30DE: "Voltage drop in the alternator wiring too large",
  B1062: "Front right bass speaker",
  B10E7: "Adaptive cruise control",
  B1144: "Turn signal switch",
  B11CF: "Satellite radio tuner",
  B121C: "Right low beam shutter motor",
  C122C: "Blind spot warning lamp in the left mirror",
  U11B8: "USB or media connection: no communication",
  B1263: "Fuel flap lock circuit",
  B1330: "Anti-theft alarm sensor",
  B201A: "Software version check",
  C110A: "Front camera view",
};

/** The same for codes that mean this on the Cayenne only. */
const CAYENNE_CODES = {
  P1083: "Air mass before the throttle, upper load range",
  P1094: "Air mass before the throttle, implausible",
};

/** Whether a unit writes P0455 as 0455, as Porsche's own engine computer does, and not as a VW number. */
export const writesPlainCodes = (moduleId, car) => car.id === "cayenne" && moduleId === "01";

/**
 * Whether a fault is there right now, by its KWP2000 status, and in words. VW units say so in the top bit.
 * Porsche's engine computer follows ISO 14230 and uses the one below: on a real Cayenne that was set for
 * exactly the codes that service 07 listed as pending.
 */
export function kwpStatus(status, moduleId, car) {
  const plain = writesPlainCodes(moduleId, car);
  const active = (status & (plain ? 0x40 : 0x80)) !== 0;
  return [active, active ? "failing now" : plain ? "stored, not failing now" : "intermittent"];
}

/** The last byte of a UDS code: how it failed. */
const FAILURE_TYPES = Object.fromEntries(
  `
01 general electrical failure
02 general signal failure
04 internal failure
06 algorithm based failure
07 mechanical failure
08 bus signal or message failure
09 component failure
11 circuit short to ground
12 circuit short to battery
13 circuit open
14 circuit short to ground or open
15 circuit short to battery or open
16 voltage below threshold
17 voltage above threshold
18 current below threshold
19 current above threshold
1A resistance below threshold
1B resistance above threshold
1C voltage out of range
1D current out of range
1E resistance out of range
1F intermittent
21 signal amplitude too low
22 signal amplitude too high
23 signal stuck low
24 signal stuck high
25 signal waveform wrong
26 signal changes too slowly
27 signal changes too fast
28 signal offset out of range
29 signal invalid
2A signal stuck in range
2F signal erratic
31 no signal
36 signal frequency too low
37 signal frequency too high
38 signal frequency incorrect
41 checksum failure
42 memory failure
44 data memory failure
45 program memory failure
46 calibration memory failure
47 watchdog failure
48 supervision software failure
49 internal electronic failure
4A wrong component installed
4B over temperature
51 not programmed
52 not activated
53 deactivated
54 missing calibration
55 not configured
56 invalid configuration
57 incompatible software
61 signal calculation failure
62 signal comparison failure
63 protection time-out
64 signal implausible
65 too few signal transitions
66 too many signal transitions
67 signal wrong after event
71 actuator stuck
72 actuator stuck open
73 actuator stuck closed
74 actuator slipping
75 emergency position not reachable
76 wrong mounting position
77 commanded position not reachable
78 alignment incorrect
79 mechanical linkage failure
7A leak
7B low fluid level
81 invalid data received
82 message counter not updated
83 message protection value wrong
84 signal below allowed range
85 signal above allowed range
86 invalid signal
87 missing message
88 bus off
92 performance or incorrect operation
93 no operation
94 unexpected operation
95 incorrect assembly
96 internal component failure
97 operation blocked
98 over temperature
`
    .trim()
    .split("\n")
    .map((l) => [l.slice(0, 2), l.slice(3)]),
);

/** From 16384 up a VW fault number is a P-code in disguise. */
export function numberToPCode(n) {
  const v = n - 16384;
  if (v < 0 || v >= 4096 || v % 1024 > 999) return null;
  return `P${Math.floor(v / 1024)}${String(v % 1024).padStart(3, "0")}`;
}

export class FaultText {
  constructor(text = "") {
    this.table = new Map();
    this.load(text);
  }

  get loaded() {
    return this.table.size > 0;
  }

  /** Can come after the first questions: until then a code simply has no description. */
  load(text) {
    for (const line of text.split(/\r?\n/)) {
      const p = line.split("\t");
      if (p.length === 4) this.table.set(p[0] + p[1], [p[2], p[3] === "c"]);
    }
  }

  /** [text, whether more than one source agrees] or null */
  _entry(base, car) {
    const own = OWN[base] || (car.id === "golf" ? SIMOS_CODES : CAYENNE_CODES)[base];
    return this.table.get((car.id === "cayenne" ? "P" : "V") + base) || this.table.get(`G${base}`) || (own ? [own, true] : null);
  }

  /**
   * Codes that start with `query`, or whose text has all of its words.
   *
   * @return { found: [{ code, text, note }], total }
   */
  search(query, car, limit = 25) {
    const q = query.trim().toUpperCase();
    if (q.length < 2) return { found: [], total: 0 };
    const isCode = /^[PCBU][0-9][0-9A-F]{0,5}$/.test(q);
    const words = q.split(/\s+/);
    const brand = car.id === "cayenne" ? "P" : "V";
    const bases = new Set([...Object.keys(OWN), ...(car.id === "golf" ? Object.keys(SIMOS_CODES) : [])]);
    for (const key of this.table.keys()) if (key[0] === "G" || key[0] === brand) bases.add(key.slice(1));
    const hits = [...bases].filter((base) => {
      if (isCode) return base.startsWith(q.slice(0, 5));
      const text = this._entry(base, car)[0].toUpperCase();
      return words.every((w) => text.includes(w));
    });
    hits.sort();
    const found = hits.slice(0, limit).map((base) => {
      const code = isCode && q.length === 7 ? q : base;
      return { code, text: this.describe(code, car), note: knownNote(car, code) };
    });
    return { found, total: hits.length };
  }

  /** @param code five characters ("P0420") or seven with the failure type ("B116F13") */
  describe(code, car) {
    const base = code.slice(0, 5);
    const entry = this._entry(base, car);
    const type = code.length === 7 ? FAILURE_TYPES[code.slice(5)] : null;
    const text = !entry ? "No description on file" : entry[1] ? entry[0] : `${entry[0]} (from one source)`;
    return type ? `${text}: ${type}` : text;
  }

  /**
   * VW fault number of a KWP2000 unit, as [code, text]. Below 16384 its meaning depends on the unit, so
   * the brake numbers are only used for the brakes.
   */
  describeNumber(number, moduleId, car) {
    const p = writesPlainCodes(moduleId, car) ? obdCode(number) : numberToPCode(number);
    if (p) return [p, this.describe(p, car)];
    const own = moduleId === "03" ? BRAKES[number] : moduleId === "34" ? LEVEL[number] : null;
    return [String(number).padStart(5, "0"), own || SHARED[number] || "No description on file"];
  }

  /**
   * Three-byte fault of a UDS unit, as [code, text]. Most units of the Golf send a number of their own there. One
   * that is not on file stays a number: read as a code it would name a part that has nothing to do with it.
   */
  describeUds(number, moduleId, car) {
    if (car.id !== "golf") return [udsCode(number), this.describe(udsCode(number), car)];
    const own = golfNumber(moduleId, number);
    if (!own && isOwnNumber(number)) return [`VW ${number}`, "This unit's own fault number, meaning not on file"];
    const code = (own || udsCode(number)).replace(/^(.{5})00$/, "$1");
    return [code, this.describe(code, car)];
  }

  /** A saved scan, worded as it would be today. The bytes the car sent are kept with every fault. */
  reread(report, car) {
    const fault = (f, m) => {
      const plain = writesPlainCodes(m.id, car) && /^([0-9A-F]{4}) status ([0-9A-F]{2})/.exec(f.raw);
      if (plain) {
        const [active, words] = kwpStatus(parseInt(plain[2], 16), m.id, car);
        return this.fault(...this.describeNumber(parseInt(plain[1], 16), m.id, car), words, active, f.raw, car);
      }
      const sent = /^([0-9A-F]{6}) status/.exec(f.raw);
      if (!sent) return f;
      const [code, text] = this.describeUds(parseInt(sent[1], 16), m.id, car);
      return this.fault(code, text, f.status, f.active, f.raw, car);
    };
    return { ...report, modules: report.modules.map((m) => ({ ...m, faults: m.faults.map((f) => fault(f, m)) })) };
  }

  /** A fault as the screens and reports want it. */
  fault(code, text, status, active, raw, car) {
    return { code, text, status, active, raw, note: knownNote(car, code) };
  }
}
