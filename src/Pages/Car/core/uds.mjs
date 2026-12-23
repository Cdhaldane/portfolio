import { ascii, bytesOf, hex2, u16 } from "./bytes.mjs";
import { Refused } from "./errors.mjs";
import { CLEAR } from "./guard.mjs";

/** "B116F13": letter and digits from the first two bytes, failure type from the third. */
export const udsCode = (code) =>
  "PCBU"[(code >> 22) & 3] +
  ((code >> 20) & 3) +
  ((code >> 8) & 0xfff).toString(16).toUpperCase().padStart(3, "0") +
  hex2(code);

/** 59 02, availability mask, then three bytes of code and one of status each. */
export function parseUdsFaults(reply) {
  const out = [];
  for (let at = 3; at + 3 < reply.length; at += 4) {
    const code = (reply[at] << 16) | u16(reply, at + 1);
    const status = reply[at + 3];
    // Units also list codes whose test merely has not run yet. Those are not faults.
    const real = (status & 0b10001101) !== 0;
    if (code === 0 || !real) continue;
    out.push({
      code,
      status,
      text: udsCode(code),
      failingNow: (status & 0x01) !== 0,
      pending: (status & 0x04) !== 0,
      confirmed: (status & 0x08) !== 0,
      lamp: (status & 0x80) !== 0,
    });
  }
  return out;
}

/** UDS on ISO-TP to one control unit, in the default session. What changes a unit is in change.mjs. */
export class UdsClient {
  constructor(elm, tx, rx) {
    this.elm = elm;
    this.tx = tx;
    this.rx = rx;
  }

  async _ask(payload, wait = 200, permit = null) {
    const r = await this.elm.isoTp(this.tx, this.rx, bytesOf(...payload), wait, permit);
    if (r[0] === 0x7f) throw new Refused(r[2]);
    return r;
  }

  /** The data of one identifier, without the echo of the request. */
  async read(did) {
    const r = await this._ask([0x22, did >> 8, did & 0xff]);
    if (r.length < 3 || u16(r, 1) !== did) throw new Refused(0x31);
    return r.slice(3);
  }

  async readText(did) {
    return ascii(await this.read(did));
  }

  async faults() {
    let reply;
    try {
      // AE is the mask VW's own testers use; FF is for units that do not know all of its bits.
      reply = await this._ask([0x19, 0x02, 0xae], 400);
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      reply = await this._ask([0x19, 0x02, 0xff], 400);
    }
    return parseUdsFaults(reply);
  }

  /** What the unit kept about one fault. VW's layout is not public, so this stays raw. */
  extended(code) {
    return this._ask([0x19, 0x06, code >> 16, code >> 8, code, 0xff]);
  }

  async clear() {
    await this._ask([0x14, 0xff, 0xff, 0xff], 1000, CLEAR);
  }
}
