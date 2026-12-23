import { AdapterTimeout, BusError, LinkLost } from "./errors.mjs";
import { checkCancelled, sleep, time } from "./time.mjs";

/** Below this with the engine running, units start to misbehave. */
export const LOW_VOLTS = 11.5;
const TOGETHER_MS = 6000;
/** Above this the alternator is charging, so the engine runs. */
const RESTING_VOLTS = 13.0;
/** Units need a moment after the ignition comes on. */
const WAKE_MS = 15_000;

export function duration(ms) {
  const s = Math.floor(ms / 1000);
  const two = (n) => String(n).padStart(2, "0");
  return s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`;
}

const v1 = (v) => `${v.toFixed(1)} V`;

/*
 * Turns rounds of "who answered" into events. A unit counts as gone after
 * `missLimit` silent rounds in a row, dated back to the first of them; a single
 * lost Bluetooth or CAN frame is not a dropout.
 *
 * A sample is { elapsedMs, plugVolts, gatewayVolts, gatewayAmps, speed, rpm,
 * present: { [unit id]: answered } }.
 */
export class DropoutTracker {
  constructor(names, missLimit = 2) {
    this.names = names;
    this.missLimit = missLimit;
    /** Units that are gone right now, with the time they went silent. */
    this.down = new Map();
    /** [{ elapsedMs, unit, text, bad }] */
    this.events = [];
    /** First dropout of each unit, in order. The first one is the interesting one. */
    this.order = new Map();
    this.minVolts = null;
    this.voltsAtFirstDrop = null;
    this._misses = new Map();
    this._firstMiss = new Map();
    this._seen = new Set();
    this._lowVolts = false;
    this._asleep = false;
    this._graceUntil = 0;
  }

  everAnswered(id) {
    return this._seen.has(id);
  }

  note(elapsedMs, text) {
    this._event(elapsedMs, null, text, false);
  }

  _event(elapsedMs, unit, text, bad) {
    this.events.push({ elapsedMs, unit, text, bad });
  }

  /** Returns the units that were found to be gone in this round. */
  add(s) {
    const volts = s.gatewayVolts ?? s.plugVolts;
    if (volts != null) {
      this.minVolts = Math.min(this.minVolts ?? volts, volts);
      if (volts < LOW_VOLTS && !this._lowVolts) {
        this._lowVolts = true;
        this._event(s.elapsedMs, null, `Voltage dropped to ${v1(volts)}`, true);
      } else if (volts > LOW_VOLTS + 0.5 && this._lowVolts) {
        this._lowVolts = false;
        this._event(s.elapsedMs, null, `Voltage back to ${v1(volts)}`, false);
      }
    }
    // Everything silent at resting voltage is somebody turning the key, not a dropout.
    const units = Object.entries(s.present);
    const allSilent = this._seen.size > 0 && !units.some(([id, ok]) => ok && this._seen.has(id));
    if (allSilent && volts != null && volts >= LOW_VOLTS && volts <= RESTING_VOLTS) {
      if (!this._asleep) {
        this._asleep = true;
        this._event(s.elapsedMs, null, `Everything went silent at ${v1(volts)}. Ignition off?`, false);
      }
      this._misses.clear();
      return [];
    }
    if (this._asleep && !allSilent) {
      this._asleep = false;
      this._graceUntil = s.elapsedMs + WAKE_MS;
      this._event(s.elapsedMs, null, "Ignition on again", false);
    }
    const gone = [];
    for (const [id, ok] of units) {
      if (ok) {
        this._seen.add(id);
        this._misses.set(id, 0);
        if (this.down.has(id)) {
          this._event(s.elapsedMs, id, `${this.names[id]} is back after ${duration(s.elapsedMs - this.down.get(id))}`, false);
          this.down.delete(id);
        }
      } else if (this._seen.has(id) && s.elapsedMs >= this._graceUntil) {
        const n = (this._misses.get(id) || 0) + 1;
        this._misses.set(id, n);
        if (n === 1) this._firstMiss.set(id, s.elapsedMs);
        if (n === this.missLimit) {
          const since = this._firstMiss.get(id);
          this.down.set(id, since);
          if (this.order.size === 0) this.voltsAtFirstDrop = volts ?? null;
          if (!this.order.has(id)) this.order.set(id, since);
          this._event(since, id, `${this.names[id]} stopped answering${volts != null ? ` (${v1(volts)})` : ""}`, true);
          gone.push(id);
        }
      }
    }
    return gone;
  }

  /** What the drive showed, in careful words. */
  verdict(elapsedMs) {
    const watched = this._seen.size;
    if (watched === 0) return "No unit answered. Check the ignition and the adapter.";
    if (this.order.size === 0) {
      const lowest = this.minVolts != null ? ` Lowest voltage ${v1(this.minVolts)}.` : "";
      return `No dropouts in ${duration(elapsedMs)} with ${watched} units watched.${lowest}`;
    }
    const names = (ids) => ids.map((id) => this.names[id] || id).join(", ");
    const [, firstAt] = [...this.order][0];
    const together = [...this.order].filter(([, at]) => at - firstAt <= TOGETHER_MS).map(([id]) => id);
    const later = [...this.order.keys()].filter((id) => !together.includes(id));
    const out = [`First dropout after ${duration(firstAt)}: ${names(together)}.`];
    if (together.length >= Math.max(4, watched / 2)) {
      out.push("Many units went at once, which points at the gateway, a shared supply or the bus itself rather than one unit.");
    } else if (together.length === 1) {
      out.push("It went alone, which points at that unit, its supply, ground or connector.");
    } else {
      out.push("These went together, so look for what they share: a fuse, a ground or a bus branch.");
    }
    if (later.length) out.push(`Later also: ${names(later)}.`);
    const volts = this.voltsAtFirstDrop;
    if (volts != null) {
      out.push(
        volts < LOW_VOLTS
          ? `Voltage was low at that moment (${v1(volts)}), so check charging and supply first.`
          : `No lasting voltage drop (${v1(volts)}). A dip of a few milliseconds would not show up here.`,
      );
    }
    return out.join(" ");
  }
}

/** A unit that comes and goes must not turn the log into one long scan. */
const MAX_SCANS = 10;
const SCAN_GAP_MS = 15_000;
/** Asked along with the lost units while the fault is live: gateway, steering column, engine. */
const ALSO_ASK = ["19", "16", "01"];

export const csvHeader = (ids) => ["elapsed_s", "plug_v", "gateway_v", "gateway_a", "speed_kmh", "rpm", ...ids.map((id) => `u${id}`)].join(",");
export const csvLine = (s, ids) =>
  [(s.elapsedMs / 1000).toFixed(1), s.plugVolts, s.gatewayVolts, s.gatewayAmps, s.speed, s.rpm, ...ids.map((id) => (s.present[id] ? 1 : 0))]
    .map((v) => v ?? "")
    .join(",");

/*
 * Watches which units answer, for a whole drive. Only harmless requests in the
 * default session: "are you there", road speed, engine speed and the gateway's
 * battery reading.
 */
export class Watcher {
  constructor(link, car, units = car.modules) {
    this.link = link;
    this.car = car;
    this.units = units.flatMap((m) => {
      const route = m.routes.find((r) => r.kind === "uds");
      return route ? [[m.id, route]] : [];
    });
    this.ids = this.units.map(([id]) => id);
    this.names = Object.fromEntries(units.filter((m) => this.ids.includes(m.id)).map((m) => [m.id, m.name]));
    this.tracker = new DropoutTracker(this.names);
    this.start = time.now();
    this._scans = 0;
    this._lastScan = -Infinity;
  }

  get elapsed() {
    return time.now() - this.start;
  }

  /**
   * Runs until stopped or the adapter is lost. `this.link` can be replaced and `run` called again.
   *
   * @param onDrop called with a scan of the lost units and their neighbours while the fault is live
   */
  async run({ onSample = () => {}, onDrop = () => {} } = {}) {
    let stuck = 0;
    for (;;) {
      const { signal } = this.link;
      checkCancelled(signal);
      let sample;
      try {
        sample = await this.link.watchRound(this.car, this.units, this.elapsed);
        stuck = 0;
      } catch (e) {
        if (!(e instanceof AdapterTimeout)) throw e;
        // Also what a voltage dip looks like, so it belongs into the log.
        this.tracker.note(this.elapsed, e.message);
        if (++stuck > 3) throw new LinkLost("The adapter stopped reacting");
        try {
          await this.link.use((elm) => elm.reset());
        } catch (again) {
          // Still stuck: the next round counts it.
          if (!(again instanceof AdapterTimeout)) throw again;
        }
        continue;
      }
      const gone = this.tracker.add(sample);
      onSample(sample);
      if (gone.length && this._scans < MAX_SCANS && this.elapsed - this._lastScan >= SCAN_GAP_MS) {
        this._scans++;
        this._lastScan = this.elapsed;
        const ask = this.car.modules.filter((m) => gone.includes(m.id) || ALSO_ASK.includes(m.id));
        let live = [];
        try {
          live = await this.link.scan(this.car, ask);
        } catch (e) {
          if (!(e instanceof BusError)) throw e; // the whole bus is down, so nobody can be asked
        }
        onDrop(gone, live);
      }
      // With the ignition off nobody answers: ask less often and let the car sleep.
      if (!Object.values(sample.present).some(Boolean)) await sleep(5000, signal);
    }
  }
}
