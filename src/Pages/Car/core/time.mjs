import { Cancelled, LinkLost } from "./errors.mjs";

/*
 * Waiting. All of it goes through `time`, so the tests can run an hour's drive
 * in a second, and all of it takes an AbortSignal, so Stop works at any moment.
 */

export const time = {
  now: () => performance.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id),
};

export const checkCancelled = (signal) => {
  if (signal?.aborted) throw new Cancelled();
};

export function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Cancelled());
      return;
    }
    const onAbort = () => {
      time.clearTimeout(id);
      reject(new Cancelled());
    };
    const id = time.setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** What arrived from the adapter and was not read yet. */
export class Inbox {
  constructor() {
    this.chunks = [];
    this.closed = false;
    this.waiter = null;
  }

  push(chunk) {
    if (this.closed) return;
    this.chunks.push(chunk);
    this.waiter?.();
  }

  close() {
    this.closed = true;
    this.waiter?.();
  }

  /** A chunk that is already here, or null. */
  poll() {
    return this.chunks.shift() || null;
  }

  /** The next chunk, or null when none comes within `ms`. */
  next(ms, signal) {
    if (signal?.aborted) return Promise.reject(new Cancelled());
    if (this.chunks.length) return Promise.resolve(this.chunks.shift());
    if (this.closed) return Promise.reject(new LinkLost());
    if (ms <= 0) return Promise.resolve(null);
    return new Promise((resolve, reject) => {
      const done = (settle) => {
        this.waiter = null;
        time.clearTimeout(id);
        signal?.removeEventListener("abort", onAbort);
        settle();
      };
      const onAbort = () => done(() => reject(new Cancelled()));
      const id = time.setTimeout(() => done(() => resolve(null)), ms);
      this.waiter = () => done(() => (this.chunks.length ? resolve(this.chunks.shift()) : reject(new LinkLost())));
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }
}

/** One at a time, in the order they asked. */
export class Mutex {
  constructor() {
    this.tail = Promise.resolve();
  }

  async run(fn, signal) {
    const before = this.tail;
    let release;
    this.tail = new Promise((r) => {
      release = r;
    });
    await before;
    try {
      checkCancelled(signal);
      return await fn();
    } finally {
      release();
    }
  }
}
