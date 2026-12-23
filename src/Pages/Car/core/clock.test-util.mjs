import { time } from "./time.mjs";

/**
 * Puts a clock into `time` that only moves when the test says so. A drive of an hour takes as long as the
 * code needs to think about it.
 */
export function virtualClock() {
  let now = 0;
  let last = 0;
  const timers = new Map();
  Object.assign(time, {
    now: () => now,
    setTimeout: (fn, ms) => {
      timers.set(++last, { at: now + Math.max(0, ms), fn });
      return last;
    },
    clearTimeout: (id) => timers.delete(id),
  });
  // After this every promise that can go on has gone on.
  const settle = () => new Promise((r) => setImmediate(r));
  const next = () => {
    let first = null;
    for (const [id, t] of timers) if (!first || t.at < first.at) first = { id, ...t };
    return first;
  };
  const fire = (t) => {
    timers.delete(t.id);
    now = Math.max(now, t.at);
    t.fn();
  };
  return {
    now: () => now,
    /** Runs until the promise is settled and returns its value. */
    async run(promise) {
      let done = false;
      const mark = () => {
        done = true;
      };
      promise.then(mark, mark);
      for (;;) {
        await settle();
        if (done) return promise;
        const t = next();
        if (!t) throw new Error("Nothing is left that could settle this promise");
        fire(t);
      }
    },
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        await settle();
        const t = next();
        if (!t || t.at > end) break;
        fire(t);
      }
      now = end;
    },
  };
}
