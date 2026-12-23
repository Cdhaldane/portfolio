import { heard } from "./carLink.mjs";

/*
 * The judging half of the guided tests: readings in, one verdict out. The
 * measuring half is bench.mjs.
 *
 *   good  true, false, or null when the test did not settle it
 */
const verdict = (good, title, text) => ({ good, title, text });
const mean = (list) => list.reduce((a, b) => a + b, 0) / list.length;

// --- Which wheel does not read like the others while they are turned ------------------------

export const CORNERS = ["Front left", "Front right", "Rear left", "Rear right"];

/**
 * Wheel speeds in the brake unit's own broadcast, as VW cars of that era send it on 4A0. Whether the
 * Cayenne does, and lets it out at the OBD plug, is not known.
 */
export function broadcastSpeeds(d) {
  if (d.length < 8) return null;
  return [0, 2, 4, 6].map((at) => ((d[at] | (d[at + 1] << 8)) >> 1) * 0.01);
}

/** The four speeds of a measuring block, if it looks like one: at least four fields in km/h. */
export function blockSpeeds(block) {
  const speeds = block.filter((v) => v.unit === "km/h" && v.value !== null).map((v) => v.value);
  return speeds.length >= 4 ? speeds.slice(0, 4) : null;
}

/**
 * @param peaks highest speed seen per corner, in the order of CORNERS
 * @param spun  the corners that were turned
 */
export function wheelVerdict(peaks, spun) {
  if (!spun.length) return verdict(null, "Nothing checked yet", "Pick a corner, spin that wheel by hand and watch the reading.");
  const dead = spun.filter((i) => peaks[i] < 0.5);
  if (!dead.length) {
    return verdict(
      true,
      "Every wheel you spun was seen",
      "The sensors and rings work at hand speed. That does not clear the bearing: play or roughness is still a fault, and a weak signal can fail only at road speed.",
    );
  }
  if (dead.length === spun.length && spun.length > 1) {
    return verdict(
      null,
      "No wheel gave a reading",
      "Either the wheels turned too slowly (many sensors need about 3 km/h) or this block does not hold wheel speeds.",
    );
  }
  return verdict(
    false,
    `No signal: ${dead.map((i) => CORNERS[i].toLowerCase()).join(", ")}`,
    "Check that sensor's seating, tip and wiring, then the magnetic ring in the bearing. A worn bearing moves the ring away from the sensor.",
  );
}

// --- Fuel trims of both banks side by side, for P1373 ---------------------------------------

/** Average total trim (short plus long) per bank. A sample is [short 1, long 1, short 2, long 2]. */
export function trimPhase(samples) {
  if (!samples.length) return null;
  const bank1 = mean(samples.map((s) => s[0] + s[1]));
  const bank2 = mean(samples.map((s) => s[2] + s[3]));
  return { bank1, bank2, gap: bank1 - bank2 };
}

export function trimVerdict(idle, raised) {
  if (!idle || !raised) return verdict(null, "Not finished", "Measure at idle and at 2500 rpm.");
  const worst = Math.max(Math.abs(idle.gap), Math.abs(raised.gap));
  if (worst > 7) {
    return verdict(
      false,
      `The banks differ by ${worst.toFixed(1)} %`,
      "That supports a real difference between the banks (cats, carbon on the valves, an air leak) behind P1373, rather than a bad solenoid.",
    );
  }
  if (worst > 5) return verdict(null, `Borderline: ${worst.toFixed(1)} % apart`, "Repeat it fully warm. Over 5 to 7 % supports a bank difference.");
  return verdict(
    true,
    `The banks match (${worst.toFixed(1)} % apart)`,
    "Uneven breathing is less likely. The valve lift solenoid and its wiring move up the list.",
  );
}

// --- Coolant temperature on the road, for P2181 ---------------------------------------------

/** @param samples [{ elapsedMs, ect, speed }] */
export function thermostatVerdict(samples) {
  const warm = samples.findIndex((s) => s.ect >= 80);
  if (warm < 0) {
    const minutes = Math.floor((samples.length ? samples[samples.length - 1].elapsedMs : 0) / 60000);
    if (minutes >= 20) return verdict(false, `Never reached 80 °C in ${minutes} minutes`, "That fits a thermostat stuck open.");
    return verdict(null, "Still warming up", "Keep driving until the coolant passes 80 °C.");
  }
  const high = Math.max(...samples.map((s) => s.ect));
  // Heat does not wait for five minutes of highway.
  if (high >= 110) {
    return verdict(false, `Too hot: ${high.toFixed(0)} °C`, "Stop and let it cool. Check the coolant level cold before driving again.");
  }
  const road = samples.slice(warm).filter((s) => s.speed >= 80);
  let time = 0;
  for (let i = 1; i < road.length; i++) time += Math.min(10_000, Math.max(0, road[i].elapsedMs - road[i - 1].elapsedMs));
  if (time < 5 * 60_000) return verdict(null, "Needs more highway", `${Math.floor(time / 60000)} of 5 minutes above 80 km/h so far.`);
  const low = Math.min(...road.map((s) => s.ect));
  if (low < 80) return verdict(false, `Drops to ${low.toFixed(0)} °C at speed`, "That fits a thermostat that does not close.");
  if (low < 85) return verdict(null, `Borderline: ${low.toFixed(0)} °C at speed`, "Repeat on a cold day. A good one holds about 85 to 95 °C.");
  return verdict(true, `Holds ${low.toFixed(0)} to ${high.toFixed(0)} °C`, "The thermostat controls properly. Look elsewhere for P2181.");
}

// --- Charging -------------------------------------------------------------------------------

/** @param volts readings with the engine running */
export function chargeVerdict(volts) {
  if (volts.length < 5) return verdict(null, "Too few readings", "The voltage could not be read often enough. Let the engine run and measure again.");
  const v = [...volts].sort((a, b) => a - b)[Math.floor(volts.length / 2)];
  const text = v.toFixed(1);
  if (v < 13.2) return verdict(false, `Charging too low: ${text} V`, "Repeat with lights and blower off. Then check the alternator, belt and battery connections.");
  if (v < 13.8) return verdict(null, `A little low: ${text} V`, "13.8 to 14.5 V is normal. A battery that needs charging can pull it down.");
  if (v <= 14.8) return verdict(true, `Charging normally: ${text} V`, "Repeat it with lights, blower and defroster on. It should stay above 13.2 V.");
  return verdict(false, `Charging too high: ${text} V`, "Check the voltage regulator.");
}

// --- Boost, knock and fuel on a drive --------------------------------------------------------

/** What the drive check reads, by signal key. */
export const ENGINE_KEYS = ["rpmx", "mapx", "mapt", "boost", "kn1", "kn2", "kn3", "kn4", "misf", "railx", "railt", "oilt"];
const KNOCK = ["kn1", "kn2", "kn3", "kn4"];

/** The longest stretch in ms during which every sample passes. Longer gaps between samples end it. */
function longest(samples, passes) {
  let best = 0;
  let from = null;
  let last = null;
  for (const s of samples) {
    if (!passes(s) || (last !== null && s.elapsedMs - last > 2500)) from = null;
    if (passes(s)) {
      from ??= s.elapsedMs;
      best = Math.max(best, s.elapsedMs - from);
    }
    last = s.elapsedMs;
  }
  return best;
}

/**
 * Compares what the engine did with what its computer asked for. The limits are rules of thumb, not VW's.
 *
 * @param samples [{ elapsedMs, ...a number or null for each of ENGINE_KEYS }]
 */
export function engineVerdict(samples) {
  const has = (s, ...keys) => keys.every((k) => s[k] != null);
  // A pull is where the computer asks for clearly more than outside pressure.
  const pull = (s) => has(s, "rpmx", "mapx", "mapt") && s.mapt >= 150 && s.rpmx >= 2500;
  const found = [];

  const counts = samples.map((s) => s.misf).filter((v) => v != null);
  const misfires = counts.reduce((n, v, i) => n + (i ? Math.max(0, v - counts[i - 1]) : 0), 0);
  if (misfires >= 3) found.push(["Misfires", `The misfire counter went up by ${misfires}. Plugs and coils first; a scan names the cylinder.`]);

  if (longest(samples, (s) => has(s, "railx", "railt") && s.railt - s.railx > 25) >= 1500) {
    found.push(["Fuel pressure too low", "Rail pressure stayed more than 25 bar under its target. High-pressure pump, or too little fuel from the tank."]);
  }
  // The turbo needs a moment, so only a lasting gap counts.
  if (longest(samples, (s) => pull(s) && s.mapt - s.mapx > 20) >= 2500) {
    found.push(["Boost too low", "Manifold pressure stayed more than 20 kPa (3 psi) under its target. Hoses and clamps, then diverter valve and wastegate."]);
  }
  if (longest(samples, (s) => pull(s) && s.mapx - s.mapt > 25) >= 1500) {
    found.push(["Boost too high", "Manifold pressure stayed more than 25 kPa (3.6 psi) over its target. Look at the wastegate and its actuator."]);
  }
  const worst = KNOCK.map((k) => Math.min(0, ...samples.map((s) => s[k] ?? 0)));
  const deepest = Math.min(...worst);
  if (deepest <= -5) {
    const bad = worst.flatMap((v, i) => (v <= deepest / 2 ? [i + 1] : []));
    found.push(
      bad.length <= 2
        ? [`Knock on cylinder ${bad.join(" and ")}`, `Timing was pulled by up to ${-deepest.toFixed(1)}° there and much less on the others. Look at that plug, coil and injector.`]
        : ["Knock on most cylinders", `Timing was pulled by up to ${-deepest.toFixed(1)}°. Usually fuel with too little octane, or very hot intake air.`],
    );
  }
  if (found.length) return verdict(false, found.map(([title]) => title).join(", "), found.map(([, text]) => text).join(" "));

  if (longest(samples, pull) < 2500) {
    return verdict(null, "No full pull yet", "Nothing wrong so far. To judge boost it needs about three seconds of full throttle from 2500 rpm in third gear, engine warm.");
  }
  if (!samples.some((s) => pull(s) && has(s, ...KNOCK, "railx", "railt"))) {
    return verdict(null, "Boost follows its target", "Knock or fuel pressure were not reported, so those are not judged.");
  }
  const peak = Math.max(...samples.map((s) => s.boost ?? -99));
  return verdict(
    true,
    "The engine does what it is asked",
    `${peak > 0 ? `Up to ${peak.toFixed(1)} psi of boost, close to its target. ` : ""}Deepest knock correction ${-deepest.toFixed(1)}°, fuel pressure steady, no misfires counted.`,
  );
}

// --- The passenger door handle: B1170 before and after unplugging it ------------------------

export const HANDLE_CODE = "B1170";
export const hasHandleCode = (m) => m.faults.some((f) => f.code.startsWith(HANDLE_CODE));

/** @param after scan results with the handle unplugged, after clearing them */
export function handleVerdict(after) {
  if (!after.some(heard)) return verdict(null, "The module did not answer", "Check that the ignition is on, then read again.");
  const found = after.flatMap((m) => m.faults.map((f) => f.code)).filter((c) => c.startsWith(HANDLE_CODE));
  if (found.some((c) => c.endsWith("13") || c.endsWith("15"))) {
    return verdict(false, "The handle is bad", "Unplugged, the module now sees an open circuit, so the wiring up to the plug is fine.");
  }
  if (found.some((c) => c.endsWith("11") || c.endsWith("14"))) {
    return verdict(
      false,
      "The wiring is bad",
      "Still short to ground with the handle unplugged. Look at the door loom, first where it bends at the hinge.",
    );
  }
  if (!found.length) {
    return verdict(
      null,
      "No code yet",
      "Touch the passenger handle area, lock and unlock once, then read again. If it stays away, suspect the plug: clean it and refit the handle.",
    );
  }
  return verdict(null, `Another failure type: ${found.join(", ")}`, "Neither open nor short to ground, so this test does not settle it.");
}
