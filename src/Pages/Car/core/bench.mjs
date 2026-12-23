import { NotReady, Refused } from "./errors.mjs";
import { PID_BY_KEY } from "./obd.mjs";
import { checkCancelled, sleep, time } from "./time.mjs";
import { ENGINE_KEYS, blockSpeeds, chargeVerdict, engineVerdict, thermostatVerdict, trimPhase } from "./verdicts.mjs";
import { duration } from "./watch.mjs";

/* The measuring half of the guided tests. The judging half is verdicts.mjs. */

const CHARGE_SAMPLES = 15;
const TRIM_SAMPLES = 20;
const SEARCH_GROUPS = 20;

const show = (v, unit, digits = 1) => (v == null ? "–" : `${v.toFixed(digits)} ${unit}`);
const reading = (label, value, bad = false) => ({ label, value, bad });

export class Bench {
  constructor(link, car) {
    this.link = link;
    this.car = car;
  }

  _pid(key) {
    return this.link.readPid(PID_BY_KEY[key]);
  }

  /** @param onReadings (readings, progress 0 to 1) */
  async charge(onReadings) {
    const volts = [];
    const battery = this.car.signals.find((s) => s.key === "batv");
    for (let i = 0; i < CHARGE_SAMPLES; i++) {
      const rpm = await this._pid("rpm");
      if (rpm == null || rpm < 400) throw new NotReady("Start the engine first.");
      const plug = await this.link.voltage();
      const gateway = battery ? await this.link.readSignal(battery) : null;
      const computer = await this._pid("vpwr");
      const best = gateway ?? computer ?? plug;
      if (best != null) volts.push(best);
      onReadings(
        [
          reading("Engine", show(rpm, "rpm", 0)),
          reading("At the OBD plug", show(plug, "V")),
          computer != null && reading("Engine computer", show(computer, "V", 2)),
          gateway != null && reading("Battery (gateway)", show(gateway, "V", 2)),
        ].filter(Boolean),
        (i + 1) / CHARGE_SAMPLES,
      );
      await sleep(700, this.link.signal);
    }
    return chargeVerdict(volts);
  }

  /** Both banks at one engine speed, averaged over about 20 seconds. */
  async trims(raised, onReadings) {
    const [low, high] = raised ? [2200, 2800] : [500, 1100];
    const samples = [];
    let missed = 0;
    while (samples.length < TRIM_SAMPLES) {
      const rpm = await this._pid("rpm");
      if (rpm == null) throw new NotReady("Start the engine first.");
      const ect = await this._pid("ect");
      if (ect != null && ect < 75) throw new NotReady(`Let the engine warm up first: coolant is at ${ect.toFixed(0)} °C, it needs 75.`);
      const trims = [];
      for (const key of ["stft1", "ltft1", "stft2", "ltft2"]) trims.push(await this._pid(key));
      const inRange = rpm >= low && rpm <= high;
      if (inRange && trims.every((t) => t != null)) samples.push(trims);
      else if (++missed > 60) {
        throw new NotReady(
          inRange ? "The engine computer does not report all four fuel trims." : `Hold ${raised ? "2500 rpm" : "idle"} and measure again.`,
        );
      }
      onReadings(
        [
          reading("Engine", show(rpm, "rpm", 0), !inRange),
          reading("Bank 1, short + long", `${show(trims[0], "%")}  ${show(trims[1], "%")}`),
          reading("Bank 2, short + long", `${show(trims[2], "%")}  ${show(trims[3], "%")}`),
        ],
        samples.length / TRIM_SAMPLES,
      );
      await sleep(300, this.link.signal);
    }
    return trimPhase(samples);
  }

  /** Runs until stopped. */
  async thermostat({ onReadings, onSample }) {
    const samples = [];
    const start = time.now();
    for (;;) {
      checkCancelled(this.link.signal);
      const ect = await this._pid("ect");
      const speed = await this._pid("speed");
      const elapsedMs = time.now() - start;
      if (ect != null && speed != null) {
        const s = { elapsedMs, ect, speed };
        samples.push(s);
        onSample(s);
      }
      onReadings(
        [
          reading("Coolant", show(ect, "°C", 0), (ect ?? 0) >= 110),
          reading("Speed", show(speed, "km/h", 0)),
          reading("Time", duration(elapsedMs)),
        ],
        thermostatVerdict(samples),
      );
      await sleep(1500, this.link.signal);
    }
  }

  /** Boost, knock, fuel pressure and misfires on a drive. Runs until stopped. */
  async engine({ onReadings, onSample }) {
    const signals = ENGINE_KEYS.map((key) => this.car.signals.find((s) => s.key === key));
    const samples = [];
    const start = time.now();
    const best = { boost: -Infinity, knock: 0 };
    for (;;) {
      checkCancelled(this.link.signal);
      const s = { elapsedMs: time.now() - start };
      await this.link.readSignals(this.car, signals, (values) => Object.assign(s, values));
      if (!samples.length && !(s.rpmx >= 400)) {
        throw new NotReady(s.rpmx == null ? "The engine computer does not report these values." : "Start the engine first.");
      }
      samples.push(s);
      onSample(s);
      const knock = Math.min(0, ...[s.kn1, s.kn2, s.kn3, s.kn4].filter((v) => v != null));
      best.boost = Math.max(best.boost, s.boost ?? -Infinity);
      best.knock = Math.min(best.knock, knock);
      onReadings(
        [
          reading("Engine", show(s.rpmx, "rpm", 0)),
          reading("Boost, highest", `${show(s.boost, "psi")}, ${Number.isFinite(best.boost) ? best.boost.toFixed(1) : "–"}`),
          reading("Knock, deepest", `${show(knock, "°")}, ${best.knock.toFixed(1)}`, best.knock <= -5),
          reading("Rail pressure", show(s.railx, "bar", 0)),
          reading("Oil", show(s.oilt, "°C", 0), s.oilt >= 135),
          reading("Time", duration(s.elapsedMs)),
        ],
        engineVerdict(samples),
      );
      await sleep(20, this.link.signal);
    }
  }

  /**
   * Streams the four wheel speeds until stopped. Which measuring block holds them is not documented for
   * this car, so the first blocks are searched for one with four speeds in it.
   *
   * @return the blocks that were read, as [group, values], when none of them fits
   */
  wheels(module, { onSearch, onSpeeds }) {
    return this.link.kwpSession(this.car, module, async (read) => {
      const seen = [];
      let group = 0;
      for (let g = 1; g <= SEARCH_GROUPS && !group; g++) {
        onSearch(g);
        try {
          const block = await read(g);
          seen.push([g, block]);
          if (blockSpeeds(block)) group = g;
        } catch (e) {
          if (!(e instanceof Refused)) throw e;
        }
      }
      while (group) {
        checkCancelled(this.link.signal);
        const speeds = blockSpeeds(await read(group));
        if (speeds) onSpeeds(group, speeds);
      }
      return seen;
    });
  }
}
