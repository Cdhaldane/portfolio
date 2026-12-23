import { i16, u16 } from "./bytes.mjs";

/*
 * Live values of the Golf beyond OBD-II, each read with service 22 in the
 * default session.
 *
 * Engine (Simos 18) and gearbox (DQ250): identifiers and scales as SimosTools
 * and MQBSimosLogVariables use them on this engine. Everything else has recorded
 * answers from 2017 Golfs in OBDb. Where two sources disagree about a value, it
 * is left out. None of it comes from VW, and a unit may lack some of them.
 */

const i8 = (d, i) => (d[i] << 24) >> 24;

/** `need` is how many bytes the decoder looks at. */
const on = (group, tx, rx) => (key, name, unit, id, low, high, need, decode, extra = {}) => ({
  key,
  name,
  unit,
  group,
  tx,
  rx,
  did: id,
  low,
  high,
  decode: (d) => (d.length < need ? null : decode(d)),
  ...extra,
});

/** Worked out from other values; `from` are their keys. */
const derived = (group, key, name, unit, from, low, high, compute) => ({ key, name, unit, group, from, low, high, compute });

const per = (n) => (d) => u16(d, 0) / n;
const signedPer = (n) => (d) => i16(d, 0) / n;

const engine = (group) => on(group, 0x7e0, 0x7e8);
const air = engine("Boost and air");
const spark = engine("Ignition and knock");
const fuel = engine("Fuel");
const power = engine("Torque, cams and oil");
const dsg = on("DSG gearbox", 0x7e1, 0x7e9);
const battery = on("Battery", 0x710, 0x77a);
const brakes = on("Brakes and wheels", 0x713, 0x77d);
const cluster = on("Torque, cams and oil", 0x714, 0x77e);
const climate = on("Climate and cooling", 0x746, 0x7b0);

const wheel = per(10);
const brakeTemp = (at) => (d) => i16(d, at) * 0.5;
const hidden = { hidden: true };

export const GOLF_SIGNALS = [
  derived("Boost and air", "boost", "Boost", "psi", ["mapx", "amb"], -15, 30, (map, amb) => (map - amb) * 0.145038),
  air("mapx", "Manifold pressure, measured", "kPa", 0x39c0, 0, 300, 2, per(10)),
  air("mapt", "Manifold pressure, target", "kPa", 0x39c1, 0, 300, 2, per(10)),
  air("chp", "Pressure before throttle, measured", "kPa", 0x202a, 0, 300, 2, per(10)),
  air("chpt", "Pressure before throttle, target", "kPa", 0x2029, 0, 300, 2, per(10)),
  air("wg", "Wastegate actuator, measured", "%", 0x39a2, 0, 100, 2, per(100)),
  air("wgt", "Wastegate actuator, target", "%", 0x39a3, 0, 100, 2, per(100)),
  air("turbo", "Turbo speed", "krpm", 0x1040, 0, 200, 2, per(163.84)),
  air("flow", "Air flow", "kg/h", 0x2032, 0, 1200, 2, per(1)),
  air("amb", "Outside air pressure, fine", "kPa", 0x13ca, 60, 110, 2, per(120.6017667), hidden),

  spark("ign", "Ignition timing, fine", "°", 0x2004, -10, 40, 2, signedPer(100)),
  spark("kn1", "Knock correction, cylinder 1", "°", 0x200a, -8, 0, 2, signedPer(100)),
  spark("kn2", "Knock correction, cylinder 2", "°", 0x200b, -8, 0, 2, signedPer(100)),
  spark("kn3", "Knock correction, cylinder 3", "°", 0x200c, -8, 0, 2, signedPer(100)),
  spark("kn4", "Knock correction, cylinder 4", "°", 0x200d, -8, 0, 2, signedPer(100)),
  spark("misf", "Misfires counted", "", 0x2904, 0, 40, 2, per(1), { digits: 0 }),

  fuel("railx", "Rail pressure, measured", "bar", 0x2027, 0, 250, 2, per(10)),
  fuel("railt", "Rail pressure, target", "bar", 0x293b, 0, 250, 2, per(10)),
  fuel("lowp", "Low-side fuel pressure, measured", "bar", 0x2025, 0, 10, 2, per(1000)),
  fuel("lowt", "Low-side fuel pressure, target", "bar", 0x2932, 0, 10, 2, per(1000)),
  fuel("hpfp", "High-pressure pump volume", "%", 0x209a, 0, 100, 2, per(100)),
  fuel("lpfp", "In-tank pump drive", "%", 0x2028, 0, 100, 2, per(100)),
  fuel("lamx", "Lambda, measured", "", 0x10c0, 0.7, 1.3, 2, per(1024)),
  fuel("lamt", "Lambda, target", "", 0xf444, 0.7, 1.3, 2, per(32768)),
  fuel("injd", "Injection time, direct", "ms", 0x13a0, 0, 10, 2, per(250), { digits: 2 }),
  fuel("injp", "Injection time, port", "ms", 0x13ac, 0, 20, 2, per(250), { digits: 2 }),

  power("tq", "Engine torque", "Nm", 0x437c, 0, 450, 2, signedPer(10)),
  power("tqr", "Engine torque, requested", "Nm", 0x4380, 0, 450, 2, signedPer(10)),
  // 7127: from Nm times rpm to mechanical horsepower.
  derived("Torque, cams and oil", "hp", "Engine power, from torque", "hp", ["tq", "rpmx"], 0, 320, (tq, rpm) => (tq * rpm) / 7127),
  power("rpmx", "Engine speed", "rpm", 0xf40c, 0, 7000, 2, per(4), hidden),
  power("vvti", "Intake cam position", "°", 0x201e, -45, 45, 2, (d) => 30 - i16(d, 0) / 10),
  power("vvte", "Exhaust cam position", "°", 0x201a, -45, 45, 2, (d) => i16(d, 0) / 10 - 24),
  power("oilt", "Oil temperature", "°C", 0x202f, -20, 150, 2, (d) => (u16(d, 0) - 2731.4) / 10),
  power("oill", "Oil level sensor", "mm", 0x11ba, 0, 120, 2, per(250)),
  cluster("oilw", "Oil wear by heat, distance", "km", 0x224b, 0, 15000, 2, per(1)),

  dsg("dtemp", "Gearbox oil temperature", "°C", 0x2104, -20, 140, 2, signedPer(1)),
  dsg("dtq", "Gearbox input torque", "Nm", 0x100c, 0, 450, 2, signedPer(20)),
  dsg("in1", "Input shaft 1", "rpm", 0x380c, 0, 7000, 2, per(1)),
  dsg("in2", "Input shaft 2", "rpm", 0x380d, 0, 7000, 2, per(1)),
  dsg("cp1", "Clutch 1 pressure", "bar", 0x38eb, 0, 15, 2, per(100)),
  dsg("cp2", "Clutch 2 pressure", "bar", 0x38ea, 0, 15, 2, per(100)),
  dsg("ct1", "Clutch 1 torque", "Nm", 0x382e, 0, 450, 2, signedPer(20)),
  dsg("ct2", "Clutch 2 torque", "Nm", 0x3838, 0, 450, 2, signedPer(20)),
  dsg("cc1", "Clutch 1 valve current", "mA", 0x3835, 0, 1000, 2, per(10)),
  dsg("cc2", "Clutch 2 valve current", "mA", 0x383e, 0, 1000, 2, per(10)),

  battery("batv", "Battery voltage (gateway)", "V", 0x2a07, 9, 16, 2, (d) => u16(d, 0) / 1000 + 4),
  battery("bata", "Battery current", "A", 0x2a09, -100, 100, 4, (d) => ((u16(d, 0) << 16) | u16(d, 2)) / 1000),
  battery("batt", "Battery temperature", "°C", 0x2a0b, -40, 80, 1, (d) => d[0] - 40),
  battery("batsoc", "Battery charge", "%", 0x2a0c, 0, 100, 1, (d) => d[0]),
  battery("batr", "Battery resistance", "mΩ", 0x2a0e, 0, 20, 1, (d) => d[0] / 5),
  battery("batrest", "Battery voltage at rest", "V", 0x2a10, 9, 16, 1, (d) => d[0] / 10 + 9),

  brakes("wfl", "Wheel speed, front left", "km/h", 0x1800, 0, 200, 2, wheel),
  brakes("wfr", "Wheel speed, front right", "km/h", 0x1801, 0, 200, 2, wheel),
  brakes("wrl", "Wheel speed, rear left", "km/h", 0x1802, 0, 200, 2, wheel),
  brakes("wrr", "Wheel speed, rear right", "km/h", 0x1803, 0, 200, 2, wheel),
  brakes("bfl", "Brake temperature, front left", "°C", 0x180c, 0, 600, 3, brakeTemp(1)),
  brakes("bfr", "Brake temperature, front right", "°C", 0x180c, 0, 600, 5, brakeTemp(3)),
  brakes("brl", "Brake temperature, rear left", "°C", 0x180c, 0, 600, 7, brakeTemp(5)),
  brakes("brr", "Brake temperature, rear right", "°C", 0x180c, 0, 600, 9, brakeTemp(7)),
  brakes("brkp", "Brake pressure", "bar", 0x1816, 0, 120, 3, (d) => i16(d, 1) / 100),

  climate("cabin", "Cabin temperature", "°C", 0x2613, -20, 60, 2, signedPer(10)),
  climate("evapt", "A/C, after evaporator", "°C", 0x2612, -20, 60, 1, (d) => i8(d, 0) * 0.333),
  climate("refp", "A/C refrigerant pressure", "bar", 0x2605, 0, 35, 1, (d) => d[0] / 5),
  climate("acrpm", "A/C compressor speed", "rpm", 0x2603, 0, 8000, 1, (d) => d[0] * 100),
  climate("acnm", "A/C compressor load", "Nm", 0x2604, 0, 25, 1, (d) => d[0] / 10, { digits: 1 }),
  climate("fan", "Radiator fan", "%", 0x2606, 0, 100, 1, (d) => d[0] * 0.4),
  climate("fant", "Radiator fan, requested", "%", 0x2607, 0, 100, 1, (d) => d[0] * 0.4),
  climate("flapl", "Blend flap, left", "%", 0x2622, 0, 100, 3, (d) => d[2] / 2),
  climate("flapr", "Blend flap, right", "%", 0x2626, 0, 100, 3, (d) => d[2] / 2),
];

/** Gauges that make sense side by side. */
export const GOLF_SETS = [
  { name: "Daily", keys: ["rpm", "speed", "boost", "oilt", "ect", "batv"] },
  { name: "Boost", keys: ["rpm", "boost", "mapx", "mapt", "wg", "wgt", "turbo", "iat"] },
  { name: "Knock", keys: ["rpm", "ign", "kn1", "kn2", "kn3", "kn4", "misf", "iat"] },
  { name: "Fuel", keys: ["rpm", "railx", "railt", "lamx", "lamt", "stft1", "ltft1", "lpfp"] },
  { name: "DSG", keys: ["dtemp", "dtq", "in1", "in2", "cp1", "cp2", "ct1", "ct2"] },
  { name: "Brakes", keys: ["wfl", "wfr", "wrl", "wrr", "bfl", "bfr", "brl", "brr"] },
  { name: "Cooling", keys: ["ect", "oilt", "dtemp", "iat", "fan", "refp"] },
];
