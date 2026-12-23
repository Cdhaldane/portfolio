/*
 * Fault codes of the Golf R's engine computer (Simos 18).
 *
 * SimosTools lists the 424 codes this computer can set. The shared table explains
 * 313 of them; the rest are here, in our own words.
 */

const lines = (text) =>
  Object.fromEntries(
    text
      .trim()
      .split("\n")
      .map((l) => [l.slice(0, 5), l.slice(6)]),
  );

/** Codes that differ only in the cylinder, 1 to 4. */
const each = (codes, text) => Object.fromEntries(codes.split(" ").map((code, i) => [code, text.replace("#", i + 1)]));

export const SIMOS_CODES = {
  ...lines(`
C10A7 Rolling road mode recognised
P1049 Exhaust cam adjuster valve: short to ground
P1050 Exhaust cam adjuster valve: open circuit
P1158 Manifold pressure sensor: implausible against the measured mixture
P119A Fuel pressure sensor: implausible
P1387 Engine computer: internal fault
P1397 Crankshaft sensor wheel: learned correction at its limit
P14AC Exhaust flap 2: mechanical fault
P150B Acceleration monitoring: limit exceeded
P150C The engine can't deliver the speed the gearbox asked for
P150D Timing chain stretched
P151B Ignition supply (terminal 15): implausible
P151E Oil pressure stage switches earlier, to protect a stretched timing chain
P1526 Intake cam adjuster valve: short to battery
P1527 Intake cam adjuster valve: short to ground
P1528 Intake cam adjuster valve: open circuit
P1571 Left engine mount valve: short to battery
P1575 Right engine mount valve: short to battery
P15A0 Neutral position sensor: electrical fault
P15A1 Neutral position sensor: implausible
P15A4 Vehicle shutdown active
P164A Oil pressure switch: implausible
P164C Oil pressure switch for the low stage: implausible
P164E Oil pressure control valve: electrical fault
P167D Start/stop button: electrical fault
P1680 Limp mode that stays until it is reset
P1682 Implausible message from the brake unit
P168B Oil pressure switch 3 (piston cooling): implausible with the engine off
P168C Oil pressure switch 3 (piston cooling): implausible with the engine running
P168D Oil pressure switch 3 (piston cooling): malfunction
P16BF Auxiliary coolant pump: short to ground
P16C0 Auxiliary coolant pump: short to battery
P16C1 Auxiliary coolant pump: open circuit
P16C6 Auxiliary coolant pump: running dry
P16C7 Auxiliary coolant pump: blocked
P16C8 Auxiliary coolant pump: overheated
P1723 Starter lock signal: open circuit
P181B Gear recognition sensor: electrical fault
P181D Gear recognition sensor: fault
P1888 Coolant shut-off valve: short to battery
P1889 Coolant shut-off valve: short to ground or open circuit
P1944 Radiator fan control unit: too hot
P1945 Radiator fan control unit: short circuit
P1946 Radiator fan control unit: faulty, or its supply is open
P1987 Function limited because the brakes are hot
P19A0 Gearbox coolant valve: short to battery
P19A1 Gearbox coolant valve: short to ground
P19A2 Gearbox coolant valve: open circuit
P3017 Exhaust flap valve 1 (N321): short to battery
P3018 Exhaust flap valve 1 (N321): short to ground
P3019 Exhaust flap valve 1 (N321): open circuit
P3021 Exhaust flap valve 2 (N322): short to battery
P3022 Exhaust flap valve 2 (N322): short to ground
P3023 Exhaust flap valve 2 (N322): open circuit
P3045 Fuel pump electronics: faulty
P3046 Starter relay 1: stuck or does not switch
P3047 Starter relay 2: short to battery
P3048 Starter relay 2: short to ground
P3049 Starter relay 2: open circuit
P3050 Starter relay 2: stuck or does not switch
P3052 Starter feedback (terminal 50): short to battery
P3053 Starter feedback (terminal 50): short to ground or open circuit
P3054 Starter does not turn: blocked, or an electrical fault
P3077 Fuel pump electronics: supply voltage
P307A Intake: air flow too low
P3082 Clutch position sensor: implausible
P3088 Starter relay: electrical fault
P308D Fuel pump: turns too slowly
P308E Fuel pump electronics: too hot
P334A Wastegate actuator: electrical fault
U1003 Towing recognition unit: no communication
U1004 Towing recognition unit: implausible signal
U1008 Gateway has a fault stored: read its codes
U100A Access and start unit: no communication
U100B Access and start unit: implausible signal
U1010 Parking brake unit has a fault stored: read its codes
U1021 Central electronics has a fault stored: read its codes
U1095 Steering lock unit: no communication
U10BB Power steering unit: implausible signal
`),
  ...each("P10B1 P10B2 P10B3 P10B4", "Direct injector, cylinder #: monitoring found a fault"),
  ...each("P11A1 P11A5 P11A9 P11AD", "Valve lift actuator A, cylinder #: open circuit or short to ground"),
  ...each("P11A3 P11A7 P11AB P11AF", "Valve lift actuator B, cylinder #: open circuit or short to ground"),
  ...each("P11BF P11C1 P11C3 P11C5", "Valve lift actuator A, cylinder #: output range"),
  ...each("P11C0 P11C2 P11C4 P11C6", "Valve lift actuator B, cylinder #: output circuit"),
  ...each("P33AF P33B0 P33B1 P33B2", "Misfire on cylinder # while injecting into the port"),
  ...each("P33B7 P33B8 P33B9 P33BA", "Misfire on cylinder # while injecting directly"),
  ...each("P33BF P33C0 P33C1 P33C2", "Misfire on cylinder # while injecting both ways"),
};

const hint = (starts, text) => starts.split(" ").map((s) => [s, text]);

/** Where to start looking. General workshop knowledge about this engine, not a VW procedure. */
export const SIMOS_NOTES = [
  ...hint("P0016 P0017 P150D P151E", "Cam and crank timing or chain stretch. Have the chain checked before driving on."),
  ...hint("P0011 P0014 P000A P000B P0341 P0366", "Check oil level and oil age first, then the cam adjuster valve."),
  ...hint("P0299", "Boost hoses and clamps first, then the diverter valve and the wastegate. The Boost gauges show target beside measured."),
  ...hint("P0234 P2263 P2563 P0045 P00AF P334A", "Look at the wastegate actuator and its rod. The Boost gauges show its target beside its position."),
  ...hint("P0171 P2187 P2177 P0507 P2279 P1158 P307A", "Too much air for the fuel: an air leak, often the PCV valve on top of the engine."),
  ...hint("P0172 P2188 P2178", "Too much fuel or too little air: a leaking injector, fuel in the oil, or the PCV valve."),
  ...hint("P0087 P0088 P119A", "The Fuel gauges show rail pressure beside its target. If the low side sags too, start in the tank."),
  ...hint("P0300 P0301 P0302 P0303 P0304", "Plugs and coils first. Swap that coil with another cylinder and see whether the code moves with it."),
  ...hint("P33B7 P33B8 P33B9 P33BA P10B1 P10B2 P10B3 P10B4", "Only with direct injection, so the direct injector or its fuel supply is more likely than plug or coil."),
  ...hint("P2181 P0128 P0597 P0598 P0599", "Usually the thermostat and water pump housing. It also likes to leak: check the coolant level cold."),
  ...hint("P11A P11B P11C", "One valve lift actuator on the exhaust cam. Unplug it, look for oil in the plug, compare it with its neighbour."),
  ...hint("P164A P164B P164C P164D P164E P168B P168C P168D P0521 P0522 P0523 P0524", "Oil pressure. Check the oil level before anything else. With a red oil light, switch the engine off."),
  ...hint("P0441 P0455 P0456 P0457", "EVAP. Gas cap seal first, then the purge valve in the engine bay."),
  ...hint("P16BF P16C", "The small electric coolant pump. It cools the turbo after switching off."),
];
