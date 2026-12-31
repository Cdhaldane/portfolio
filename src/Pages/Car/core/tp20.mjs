import { bytesOf, concat, hex2, u16 } from "./bytes.mjs";
import { IoError, NoAnswer } from "./errors.mjs";
import { check } from "./guard.mjs";

/*
 * VW TP 2.0, the transport of KWP2000 on CAN in VW group cars from about 2004
 * to 2012.
 *
 * Setup goes to 0x200 with the unit's address and is answered from 0x200 +
 * address with the two ids of the channel. A0/A1 exchange block size and
 * timing, A3 asks "still there?", A8 closes. The high nibble of a data frame
 * says whether more follow and whether an acknowledgement (Bx) is due, the low
 * nibble counts frames.
 *
 * An ELM327 only hears the bus while a command runs, and the unit wants its
 * acknowledgement within 100 ms. So listening ends the moment a frame arrives
 * that needs a reaction. What the unit sent in between is fetched with A3, and
 * a frame it repeats because the acknowledgement was late is recognised by its
 * number.
 */

const SETUP_ID = 0x200;
const TESTER_RX = 0x300;
const TEST = 0xa3;
const CLOSE = 0xa8;
/** Block size 15, 100 ms to wait for an acknowledgement, 5 ms between frames. */
const PARAMETERS = [0x0f, 0x8a, 0xff, 0x32, 0xff];
const MAX_POLLS = 12;
const MAX_ROUNDS = 80;

/**
 * Whether this is a unit's "yes" to the setup, and not something the car sends anyway under the same id: a
 * whole frame, with two ids marked as valid, for the application asked for.
 */
export const isSetupAnswer = (d) => d.length === 7 && d[1] === 0xd0 && d[3] >> 3 === 0 && d[5] >> 3 === 0 && d[6] === 0x01;

const isPending = (m) => m.length >= 3 && m[0] === 0x7f && m[2] === 0x78;
const needsReaction = (first) => first >> 4 <= 1 || first === TEST || first === CLOSE;

export class Tp20Channel {
  constructor(elm, address) {
    this.name = "TP 2.0";
    this.elm = elm;
    this.address = address;
    this.tx = 0;
    this.rx = TESTER_RX;
    this.txSeq = 0;
    this.rxSeq = 0;
    this.open = false;
    this.buffer = bytesOf();
  }

  static async open(elm, address, tries = 2) {
    if (!(await elm.useRaw())) throw new IoError("This adapter cannot send raw CAN frames");
    const channel = new Tp20Channel(elm, address);
    await channel._connect(tries);
    return channel;
  }

  async _connect(tries) {
    const answerId = SETUP_ID + this.address;
    // Let through this unit's setup answer and its channel, and as little else as one filter can.
    const mask = ~(answerId ^ TESTER_RX) & 0x7ff;
    await this.elm.rawFilter(TESTER_RX & mask, mask);
    const setup = bytesOf(this.address, 0xc0, 0x00, 0x10, TESTER_RX & 0xff, TESTER_RX >> 8, 0x01);
    let ok = null;
    for (let i = 0; i < tries && !ok; i++) {
      // Only the first answer: the unit repeats it until the parameters arrive, and closes when they are late.
      const answers = (await this.elm.rawFrame(SETUP_ID, setup, { single: true }))
        .filter((f) => f.id === answerId && f.data.length >= 6)
        .map((f) => f.data);
      ok = answers.find(isSetupAnswer) || null;
      const refused = answers.find((d) => d[1] >= 0xd6 && d[1] <= 0xd8);
      if (!ok && refused) throw new IoError(`Refused the channel (${hex2(refused[1])})`);
    }
    if (!ok) throw new NoAnswer("No answer to the TP 2.0 setup");
    this.rx = ok[2] | ((ok[3] & 0x07) << 8);
    this.tx = ok[4] | ((ok[5] & 0x07) << 8);
    this.open = true;
    if (this.rx !== TESTER_RX) await this.elm.rawFilter(this.rx, 0x7ff);
    const agreed = (f) => f.id === this.rx && f.data[0] === 0xa1;
    const answers = await this.elm.rawFrame(this.tx, bytesOf(0xa0, ...PARAMETERS), { stopAt: agreed });
    if (!answers.some(agreed)) {
      await this.close();
      throw new NoAnswer("No answer to the TP 2.0 parameters");
    }
  }

  /** Sends one frame and listens until it is quiet, or until something needs a reaction. */
  async _send(frame) {
    const frames = await this.elm.rawFrame(this.tx, frame, { stopAt: (f) => f.id === this.rx && needsReaction(f.data[0]) });
    return frames.filter((f) => f.id === this.rx).map((f) => f.data);
  }

  async request(payload, permit = null) {
    check(payload, permit);
    if (!this.open) throw new IoError("TP 2.0 channel is closed");
    // Everything this page sends fits into one frame: two bytes of length and up to five of message.
    if (payload.length > 5) throw new Error("Request too long for a single TP 2.0 frame");
    const request = concat(bytesOf(0x10 | this.txSeq, 0, payload.length), payload);
    this.buffer = bytesOf();
    let frames = await this._send(request);
    let acknowledged = false;
    let sends = 1;
    let polls = 0;
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const messages = [];
      let ackDue = false;
      let asked = false;
      for (const d of frames) {
        const first = d[0];
        const kind = first >> 4;
        if (first === CLOSE) {
          this.open = false;
          throw new IoError("The unit closed the channel");
        } else if (first === TEST) {
          asked = true;
        } else if (kind === 0xb || kind === 0x9) {
          if ((first & 0x0f) === ((this.txSeq + 1) & 0x0f)) acknowledged = true;
        } else if (kind <= 3) {
          // A new frame is an answer, so the request arrived. A repeated one proves nothing.
          if (this._take(d, messages)) acknowledged = true;
          if (kind <= 1) ackDue = true;
        }
      }
      const done = messages.filter((m) => !isPending(m)).pop();
      const next = [];
      if (ackDue) next.push(...(await this._send(bytesOf(0xb0 | this.rxSeq))));
      if (asked) next.push(...(await this._send(bytesOf(0xa1, ...PARAMETERS))));
      if (done) {
        this.txSeq = (this.txSeq + 1) & 0x0f;
        return done;
      }
      if (ackDue || asked) {
        polls = 0;
        frames = next;
      } else if (!acknowledged && sends < 3) {
        sends++;
        frames = await this._send(request);
      } else if (++polls > MAX_POLLS) {
        throw new NoAnswer(acknowledged ? "Request accepted but not answered" : "Request not acknowledged");
      } else {
        frames = await this._send(bytesOf(TEST));
      }
    }
    throw new NoAnswer("The unit keeps repeating itself");
  }

  /** Takes a data frame; whole messages go to `messages`. Returns whether this was the frame that was due. */
  _take(d, messages) {
    const kind = d[0] >> 4;
    if ((d[0] & 0x0f) !== this.rxSeq) return false;
    this.rxSeq = (this.rxSeq + 1) & 0x0f;
    this.buffer = concat(this.buffer, d.slice(1));
    if (kind === 1 || kind === 3) {
      if (this.buffer.length >= 2) {
        const length = u16(this.buffer, 0) & 0x7fff;
        if (length > 0 && this.buffer.length >= 2 + length) messages.push(this.buffer.slice(2, 2 + length));
      }
      this.buffer = bytesOf();
    }
    return true;
  }

  async close() {
    if (!this.open) return;
    this.open = false;
    await this.elm.rawFrame(this.tx, bytesOf(CLOSE), { stopAt: (f) => f.id === this.rx && f.data[0] === CLOSE });
  }
}
