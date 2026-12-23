import { bytesOf, concat, hex2, u16 } from "./bytes.mjs";
import { NoAnswer, Refused, SpeaksKwp1281 } from "./errors.mjs";
import { CLEAR, permitKwpBasic, permitKwpOutputs } from "./guard.mjs";
import { checkCancelled } from "./time.mjs";

/*
 * KWP2000, the diagnostic language of VW group units before UDS. A "link"
 * carries its messages to one unit: Tp20Channel, or one of the two below. Each
 * has `request(payload, permit)` and `close()`.
 */

/** Units that wake at one address but listen on another (seen on MK60 ABS and EDC16 engines). */
const targets = (address) => ({ 0x03: [0x03, 0x28], 0x01: [0x01, 0x10] })[address] || [address];

/** KWP2000 on the K-line at pin 7. */
export class KlineLink {
  constructor(elm) {
    this.name = "K-line";
    this.elm = elm;
  }

  static async open(elm, address, fast) {
    const key = await elm.klineOpen(address, fast);
    if (key && (key[0] & 0x7f) === 0x01) {
      await elm.klineClose();
      throw new SpeaksKwp1281();
    }
    for (const target of targets(address)) {
      await elm.klineHeader(target);
      const answers = await elm.kline(bytesOf(0x10, 0x89));
      if (answers.some((m) => m[0] === 0x50 || m[0] === 0x7f)) return new KlineLink(elm);
    }
    await elm.klineClose();
    throw new NoAnswer(`Woke up on the K-line (key bytes ${key ? key.map(hex2).join(" ") : "unknown"}) but did not answer`);
  }

  async request(payload, permit = null) {
    // What moves something is said once. Reading and clearing may be repeated.
    const tries = permit && permit !== CLEAR ? 1 : 3;
    for (let i = 0; i < tries; i++) {
      const answers = (await this.elm.kline(payload, permit)).filter((m) => m[0] === payload[0] + 0x40 || m[0] === 0x7f);
      const final = answers.filter((m) => !(m.length >= 3 && m[0] === 0x7f && m[2] === 0x78));
      if (final.length) {
        // Long lists come as several messages with the same service byte.
        const more = final.slice(1).filter((m) => m[0] === final[0][0]);
        return concat(final[0], ...more.map((m) => m.slice(2)));
      }
    }
    throw new NoAnswer();
  }

  close() {
    return this.elm.klineClose();
  }
}

/** KWP2000 on ISO-TP, as some Porsche units use it. */
export class IsoTpLink {
  constructor(elm, tx, rx) {
    this.name = "KWP2000 on CAN";
    this.elm = elm;
    this.tx = tx;
    this.rx = rx;
  }

  request(payload, permit = null) {
    return this.elm.isoTp(this.tx, this.rx, payload, 300, permit);
  }

  async close() {}
}

/** 58, count, then per fault two bytes of number and one of status. */
export function parseKwpFaults(reply) {
  const out = [];
  for (let i = 0; i < (reply[1] || 0); i++) {
    const at = 2 + i * 3;
    if (at + 2 >= reply.length) break;
    const number = u16(reply, at);
    if (number !== 0 && number !== 0xffff) out.push({ number, status: reply[at + 2] });
  }
  return out;
}

/** What the formula number of a measuring block field makes of its two operands. */
const FORMULAS = {
  0x01: [(x, y) => 0.2 * x * y, "rpm"],
  0x02: [(x, y) => 0.002 * x * y, "%"],
  0x14: [(x, y) => (x * (y - 128)) / 128, "%"],
  0x03: [(x, y) => 0.002 * x * y, "deg"],
  0x05: [(x, y) => x * (y - 100) * 0.1, "°C"],
  0x06: [(x, y) => 0.001 * x * y, "V"],
  0x15: [(x, y) => 0.001 * x * y, "V"],
  0x07: [(x, y) => 0.01 * x * y, "km/h"],
  0x08: [(x, y) => 0.1 * x * y, ""],
  0x09: [(x, y) => (y - 127) * 0.02 * x, "deg"],
  0x0c: [(x, y) => 0.001 * x * y, "Ohm"],
  0x0d: [(x, y) => (y - 127) * 0.001 * x, "mm"],
  0x0e: [(x, y) => 0.005 * x * y, "bar"],
  0x0f: [(x, y) => 0.01 * x * y, "ms"],
  0x12: [(x, y) => 0.04 * x * y, "mbar"],
  0x16: [(x, y) => 0.001 * x * y, "ms"],
  0x17: [(x, y) => (y / 256) * x, "%"],
  0x24: [(x, y) => x * 2560 + y * 10, "km"],
};

/** 61, group, then three bytes per field: a formula number and its two operands. */
export function parseBlock(reply, from = 2) {
  const out = [];
  for (let at = from; at + 2 < reply.length; at += 3) {
    const [formula, a, b] = [reply[at], reply[at + 1], reply[at + 2]];
    const known = FORMULAS[formula];
    out.push({ formula, a, b, value: known ? known[0](a, b) : null, unit: known ? known[1] : "" });
  }
  return out;
}

export const blockText = (v) => (v.value === null ? `${v.a}/${v.b} (formula ${v.formula})` : `${v.value.toFixed(2)} ${v.unit}`.trim());

export class KwpClient {
  constructor(link) {
    this.link = link;
  }

  async _ask(payload, permit = null) {
    const ask = () => this.link.request(bytesOf(...payload), permit);
    let reply;
    if (permit && permit !== CLEAR) {
      // Stop waits for the answer. Cut off half way, both sides would count frames differently, and the unit
      // would take the request that ends its test for a repetition.
      checkCancelled(this.link.elm.signal);
      reply = await this.link.elm.shield(ask);
    } else {
      reply = await ask();
    }
    if (reply[0] === 0x7f) throw new Refused(reply.length >= 3 ? reply[2] : 0x10);
    return reply;
  }

  startSession() {
    return this._ask([0x10, 0x89]);
  }

  /** Part number, component name and software version as the unit writes them. */
  async identification() {
    const reply = await this._ask([0x1a, 0x9b]);
    return Array.from(reply.slice(2), (b) => b & 0x7f)
      .filter((b) => b >= 0x20 && b <= 0x7e)
      .map((b) => String.fromCharCode(b))
      .join("")
      .replace(/ {2,}/g, " ")
      .trim();
  }

  async faults() {
    return parseKwpFaults(await this._ask([0x18, 0x02, 0xff, 0x00]));
  }

  async clear() {
    await this._ask([0x14, 0xff, 0x00], CLEAR);
  }

  async block(group) {
    return parseBlock(await this._ask([0x21, group]));
  }

  // Output tests and basic settings, as kw1281test speaks them to EDC16 engines: B8 begins, B9 goes on, BA
  // asks, and 32 B8 ends. The two bytes after it say which of the two it is.

  async beginOutputs() {
    const permit = permitKwpOutputs();
    try {
      await this._ask([0x31, 0xb8, 0, 0], permit);
    } catch (e) {
      if (!(e instanceof Refused)) throw e; // a list of what the unit can do; not every one has it
    }
    await this._ask([0x31, 0xb8, 1, 2], permit);
  }

  /** The number of the output that is due, or null when the unit names none. */
  async output() {
    const r = await this._ask([0x31, 0xba, 1, 2], permitKwpOutputs());
    return r.length >= 8 && r[4] === 3 && r[5] === 3 ? u16(r, 6) : null;
  }

  /** Switches the output that is due on, and the next time moves on to the one after it. */
  stepOutputs() {
    return this._ask([0x31, 0xb9, 1, 2], permitKwpOutputs());
  }

  endOutputs() {
    return this._ask([0x32, 0xb8, 1, 2], permitKwpOutputs());
  }

  beginBasic(group) {
    return this._ask([0x31, 0xb8, 0, group], permitKwpBasic(group));
  }

  /** The values of the group while it runs. */
  async basic(group) {
    return parseBlock(await this._ask([0x31, 0xba, 0, group], permitKwpBasic(group)), 5).filter((v) => v.formula !== 0x25);
  }

  endBasic(group) {
    return this._ask([0x32, 0xb8, 0, group], permitKwpBasic(group));
  }
}
