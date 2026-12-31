import { bytesOf, concat, hex, hex2, hex3, hexToBytes, toAscii } from "./bytes.mjs";
import { AdapterTimeout, BusError, IoError, NoAnswer } from "./errors.mjs";
import { CLEAR, check, checkAt } from "./guard.mjs";
import { assemble } from "./isotp.mjs";
import { checkCancelled, sleep, time } from "./time.mjs";

/*
 * An ELM327 adapter: AT commands, ISO-TP requests, single raw CAN frames and
 * the K-line.
 *
 * What the adapter does with a line of hex depends on its mode. With automatic
 * formatting (CAF1) it wraps the bytes as a request. Without, they are the
 * frame itself, and "01 04", engine load, would arrive as service 04, clear
 * codes. So `mode` is NONE from before the first command of every change until
 * after the last one, and nothing is sent in between, whatever gets cancelled
 * or fails.
 *
 * Not safe for concurrent use: CarLink serialises access.
 */

export const Mode = { NONE: "none", ISOTP: "isotp", RAW: "raw", KLINE: "kline" };

const PENDING = 0x78;
/** What an ELM327 can put into one request by itself. */
const MAX_REQUEST = 7;
const RAW_WAIT_MS = 152;
const TESTER_PRESENT = bytesOf(0x3e, 0x00);
const RESTARTED = /LV RESET|ERR94|ELM327 v/i;
const SPACE = toAscii(" ");

const BUS_ERRORS = [
  ["UNABLE TO CONNECT", "No bus activity. Is the ignition on?"],
  ["CAN ERROR", "CAN error. Is the ignition on?"],
  ["BUS ERROR", "Bus error"],
  ["BUS INIT", "The K-line did not start"],
  ["LP ALERT", "The adapter is going to sleep"],
  ["ACT ALERT", "The adapter is going to sleep"],
];

function throwBusProblem(lines) {
  for (const [mark, text] of BUS_ERRORS) {
    if (lines.some((l) => l.includes(mark) && !l.includes("OK"))) throw new BusError(text);
  }
}

/** VW addresses are seven bits and an odd parity bit. The adapter sends the byte as it is given. */
export function oddParity(address) {
  let ones = 0;
  for (let v = address & 0x7f; v; v >>= 1) ones += v & 1;
  return ones % 2 === 0 ? address | 0x80 : address & 0x7f;
}

/** A line such as "7E8064100BE3FA813" (spaces off): three digits of id, then whole bytes. */
export function parseFrame(raw) {
  const s = raw.replace(/ /g, "");
  if (s.length < 5 || s.length % 2 === 0 || s.length > 19 || !/^[0-9A-Fa-f]+$/.test(s)) return null;
  return { id: parseInt(s.slice(0, 3), 16), data: hexToBytes(s.slice(3)) };
}

export const parseFrames = (lines) => lines.map(parseFrame).filter(Boolean);

/** Header and checksum off an ISO 14230 message. */
export function klinePayload(m) {
  if (m.length < 3) return null;
  let at = (m[0] & 0xc0) !== 0 ? 3 : 1;
  let length = m[0] & 0x3f;
  if (length === 0) {
    if (m.length <= at) return null;
    length = m[at++];
  }
  if (m.length < at + length) return null;
  return m.slice(at, at + length);
}

/** Who sent an ISO 14230 message, or null when its header does not say. */
export const klineSource = (m) => (m.length >= 3 && (m[0] & 0xc0) !== 0 ? m[2] : null);

export class Elm327 {
  constructor(transport, log) {
    this.transport = transport;
    this.log = log;
    this.version = "unknown";
    this.mode = Mode.NONE;
    /** Stops whoever is using the adapter right now. */
    this.signal = null;
    /** Commands this adapter answered with "?". Cheap clones lack some. */
    this.unsupported = new Set();
    /** Set around requests whose answer must not end up in a shared log. */
    this.hideAnswers = false;

    /** The adapter understands the "how many frames to expect" digit, also after a request that fills a frame. */
    this._countWorks = true;
    this._longCountWorks = true;
    /** The adapter lets us write the flow control frames. */
    this._ownFlowControl = true;
    /** Pause between the frames of a long answer, in ms. Raised when the adapter's buffer overflows. */
    this._separation = 5;
    /** A command was cut short, so its answer may still arrive. */
    this._unfinished = false;
    /** The adapter restarted or got stuck: nothing is known about its settings. */
    this._needsReset = false;
    /** Last value sent per setting, so an unchanged one costs no round trip. */
    this._settings = new Map();
    /** Where units on the K-line turned out to listen, by the address that wakes them. */
    this.klineTargets = new Map();
    /** Where requests typed into the terminal go. */
    this._terminalId = 0x7e0;
  }

  /** Runs `fn` to its end even when the operation was stopped: for closing what was opened. */
  async shield(fn) {
    const signal = this.signal;
    this.signal = null;
    try {
      return await fn();
    } finally {
      this.signal = signal;
    }
  }

  // --- Talking to the adapter ---------------------------------------------------------------

  /**
   * Sends one line and returns the answer lines, without echo and prompt.
   *
   * @param stopAt ends the adapter's listening as soon as a line needs a reaction
   */
  async command(cmd, timeoutMs = 2000, stopAt = null) {
    if (!/^[ -~]*$/.test(cmd) || /[\r\n]/.test(cmd)) throw new Error("Control characters in a command");
    checkCancelled(this.signal);
    const late = { text: "" };
    if (this._unfinished) await this._interrupt(late);
    this._drain(late);
    if (cmd !== "ATZ") this._checkRestart(late.text);
    this.log.tx(cmd);
    this._unfinished = true;
    await this.transport.write(toAscii(`${cmd}\r`));
    const got = { text: "" };
    if (!(await this._readToPrompt(got, timeoutMs, stopAt))) {
      this.log.note(`no prompt after ${timeoutMs} ms, got '${this.hideAnswers ? "(hidden)" : got.text.replace(/\r/g, "|")}'`);
      this._forget();
      await this._interrupt();
      throw new AdapterTimeout(`The adapter did not finish '${cmd}'`);
    }
    this._unfinished = false;
    const lines = got.text
      .split(/[\r\n]/)
      .map((l) => l.trim())
      .filter((l) => l && l !== cmd);
    this.log.rx(this.hideAnswers ? "(hidden)" : lines.join(" | ") || "(empty)");
    if (cmd !== "ATZ" && cmd !== "ATI") this._checkRestart(got.text);
    return lines;
  }

  _forget() {
    this._needsReset = true;
    this.mode = Mode.NONE;
    this._settings.clear();
  }

  /**
   * After a voltage dip or a fatal bus error the adapter is back at its defaults: no headers, automatic
   * protocol. Everything read after that would be misunderstood.
   */
  _checkRestart(text) {
    if (!RESTARTED.test(text)) return;
    this.log.note("the adapter restarted");
    this._forget();
    throw new AdapterTimeout("The adapter restarted, as it does when the voltage dips");
  }

  /**
   * Any character stops what the adapter is doing. A space, because a return on an idle adapter would
   * repeat the last command, while spaces are ignored.
   */
  async _interrupt(into = { text: "" }, waitMs = 500) {
    await this.transport.write(SPACE);
    await this._readToPrompt(into, waitMs);
    this._unfinished = false;
  }

  _drain(into) {
    for (let chunk = this.transport.incoming.poll(); chunk; chunk = this.transport.incoming.poll()) {
      into.text += String.fromCharCode(...chunk);
    }
  }

  /** Returns whether the prompt came in time. */
  async _readToPrompt(into, timeoutMs, stopAt = null) {
    const end = time.now() + timeoutMs;
    let line = into.text.length;
    let stopped = false;
    for (;;) {
      const chunk = await this.transport.incoming.next(end - time.now(), this.signal);
      if (!chunk) return false;
      for (const b of chunk) {
        if (b === 0) continue;
        const c = String.fromCharCode(b);
        if (c === ">") return true;
        into.text += c;
        if (c === "\r") {
          if (!stopped && stopAt && stopAt(into.text.slice(line).trim())) {
            stopped = true;
            await this.transport.write(SPACE);
          }
          line = into.text.length;
        }
      }
    }
  }

  /** An AT command that is answered with OK. */
  async at(cmd, timeoutMs = 2000) {
    const ok = (await this.command(`AT${cmd}`, timeoutMs)).some((l) => l.includes("OK"));
    if (!ok) this.unsupported.add(cmd.replace(/\d.*$/, "") || cmd);
    return ok;
  }

  /** Like `at`, but skipped when `key` already has this value. */
  async _set(key, cmd) {
    if (this._settings.get(key) === cmd) return true;
    this._settings.delete(key); // unknown until the answer is in, should this be cancelled
    const ok = await this.at(cmd);
    if (ok) this._settings.set(key, cmd);
    return ok;
  }

  async reset() {
    this._settings.clear();
    this.mode = Mode.NONE;
    this._ownFlowControl = true;
    let banner;
    try {
      banner = await this.command("ATZ", 5000);
    } catch (e) {
      // The reset answer can be lost while the Bluetooth link is still settling: try twice.
      if (!(e instanceof AdapterTimeout)) throw e;
      await sleep(300, this.signal);
      banner = await this.command("ATZ", 5000);
    }
    this.version = banner.filter((l) => /elm|v/i.test(l)).pop() || "unknown";
    for (const cmd of ["E0", "L0", "S0", "H1"]) await this.at(cmd);
    await this.at("AT0"); // fixed waiting times
    if (this.version === "unknown") this.version = (await this.command("ATI"))[0] || "unknown";
    this._needsReset = false;
    this.log.note(`adapter: ${this.version}`);
  }

  /** Battery voltage at the OBD plug, as the adapter measures it. */
  async voltage() {
    for (const line of await this.command("ATRV")) {
      const m = /\d+\.\d+/.exec(line);
      if (m) return Number(m[0]);
    }
    return null;
  }

  /** First step of every change of mode. Until the last step nothing may be sent to the car. */
  async _leaveMode() {
    const was = this.mode;
    this.mode = Mode.NONE;
    this._settings.clear();
    if (this._needsReset) await this.reset();
    if (was === Mode.KLINE) await this.at("PC");
  }

  _need(wanted) {
    if (this.mode !== wanted) throw new AdapterTimeout("The adapter lost the connection to the unit");
  }

  /** TP, unlike SP, does not store the protocol in the adapter, so other apps find it as they left it. */
  async _protocol(p) {
    return (await this.at(`TP${p}`)) || (await this.at(`SP${p}`));
  }

  // --- ISO-TP: OBD-II, UDS and KWP2000 on CAN -----------------------------------------------

  async useIsoTp() {
    if (this.mode === Mode.ISOTP) return;
    await this._leaveMode();
    // 11 bit, 500 kbit/s: both cars. Both answers matter: either one missing can mean unformatted frames.
    if (!((await this._protocol("6")) && (await this.at("CAF1")))) {
      this._forget();
      throw new AdapterTimeout("The adapter did not go back to normal requests");
    }
    await this.at("CFC1");
    await this.at("V0");
    this.mode = Mode.ISOTP;
  }

  /** Our own flow control: the adapter guesses the id only for the OBD addresses, and it has a small buffer. */
  async _flowControl(tx) {
    if (!this._ownFlowControl) return;
    this._ownFlowControl =
      (await this._set("FCSH", `FCSH${hex3(tx)}`)) &&
      (await this._set("FCSD", `FCSD3000${hex2(this._separation)}`)) &&
      (await this._set("FCSM", "FCSM1"));
  }

  /**
   * One request to one control unit and its complete answer, waiting out "response pending".
   *
   * @param waitMs how long the unit may take for each frame
   * @param permit for a request that changes something, see guard.mjs
   */
  async isoTp(tx, rx, payload, waitMs = 200, permit = null) {
    check(payload, permit, tx);
    if ((permit && permit !== CLEAR) || payload.length > MAX_REQUEST) return this._once(tx, rx, payload);
    await this.useIsoTp();
    await this._set("SH", `SH${hex3(tx)}`);
    await this._set("CRA", `CRA${hex3(rx)}`);
    let wait = waitMs;
    let failure = new NoAnswer();
    for (let attempt = 0; attempt < 4; attempt++) {
      await this._flowControl(tx);
      await this._set("ST", `ST${hex2(Math.min(255, Math.max(1, Math.floor(wait / 4))))}`);
      const lines = await this.command(hex(payload), 8000);
      throwBusProblem(lines);
      const frames = parseFrames(lines).filter((f) => f.id === rx);
      const answers = assemble(frames).filter(
        (m) => m[0] === payload[0] + 0x40 || (m[0] === 0x7f && m.length >= 3 && m[1] === payload[0]),
      );
      const isPending = (m) => m[0] === 0x7f && m[2] === PENDING;
      const final = answers.filter((m) => !isPending(m)).pop();
      if (final) return final;
      if (answers.some(isPending)) {
        failure = new NoAnswer("Still busy (response pending)");
        wait = 1020;
        await sleep(400, this.signal);
      } else if (lines.some((l) => l.includes("BUFFER FULL"))) {
        failure = new NoAnswer("The answer is too long for this adapter");
        this._separation = 20;
      } else if (frames.length) {
        failure = new NoAnswer("Incomplete answer");
        wait = Math.max(wait, 400);
      } else if (attempt >= 1) {
        throw new NoAnswer();
      } else {
        failure = new NoAnswer();
      }
    }
    throw failure;
  }

  /**
   * Says something exactly once: a second "start" or "write" could do harm, and a second login counts as a
   * wrong one. A unit that needs time says so, and is then waited for with "tester present".
   */
  async _once(tx, rx, payload) {
    await this.useIsoTp();
    await this._set("SH", `SH${hex3(tx)}`);
    await this._set("CRA", `CRA${hex3(rx)}`);
    await this._flowControl(tx);
    const long = payload.length > MAX_REQUEST;
    if (!long) await this._set("ST", "STFF");
    try {
      let lines = long ? await this._sendLong(rx, payload) : await this.command(hex(payload), 8000);
      const frames = [];
      for (let waited = 0; waited < 12; waited++) {
        throwBusProblem(lines);
        frames.push(...parseFrames(lines).filter((f) => f.id === rx));
        const answers = assemble(frames).filter((m) => m[0] === payload[0] + 0x40 || (m[0] === 0x7f && m[1] === payload[0]));
        const final = answers.filter((m) => !(m[0] === 0x7f && m[2] === PENDING)).pop();
        if (final) return final;
        const begun = long && frames.length > 0 && frames[frames.length - 1].data[0] >> 4 === 1;
        if (!answers.length && !begun) throw new NoAnswer("Sent once, but not answered");
        // Unformatted, the adapter may leave asking for the rest of a long answer to us.
        lines = await this.command(begun ? `3000${hex2(this._separation)}` : long ? "023E005555555555" : "3E00", 8000);
      }
      throw new NoAnswer("Still busy (response pending)");
    } finally {
      if (long) await this.shield(() => this.at("CAF1")).catch(() => this._forget());
    }
  }

  /**
   * An ELM327 formats requests of up to seven bytes. A longer one goes out frame by frame, unformatted: the
   * first frame, the unit's "go on", then the rest. Until the last frame has arrived the unit does nothing.
   *
   * @return the lines after the last frame
   */
  async _sendLong(rx, payload) {
    // Whatever happens from here on, the next request sets the adapter up again.
    this.mode = Mode.NONE;
    this._settings.clear();
    if (!(await this.at("CAF0"))) throw new IoError("This adapter cannot send requests this long");
    const goOn = (lines) => {
      throwBusProblem(lines);
      const d = parseFrames(lines).find((f) => f.id === rx && f.data[0] >> 4 === 3)?.data;
      if (d?.[0] !== 0x30) throw new IoError("The module did not take a long request, so nothing was changed");
      return { block: d[1], pause: d[2] <= 0x7f ? d[2] : 1 };
    };
    await this.at("ST40");
    const first = concat(bytesOf(0x10 | (payload.length >> 8), payload.length), payload.slice(0, 6));
    let { block, pause } = goOn(await this._counted(first, 3000));
    await this.at("ST0A"); // nobody answers the frames in between
    for (let at = 6, n = 1; ; at += 7, n++) {
      const frame = new Uint8Array(8).fill(0x55);
      frame[0] = 0x20 | (n & 0x0f);
      frame.set(payload.slice(at, at + 7), 1);
      if (pause > 20) await sleep(pause, this.signal);
      if (at + 7 >= payload.length) {
        await this.at("STFF");
        return this.command(hex(frame), 8000);
      }
      if (block && n % block === 0) {
        await this.at("ST40");
        ({ block, pause } = goOn(await this._counted(frame, 3000)));
        await this.at("ST0A");
      } else {
        throwBusProblem(await this.command(hex(frame), 3000));
      }
    }
  }

  /** Prepares `ping`: answers of every unit in the 7xx range get through, so only the header changes. */
  async preparePing(waitMs = 152) {
    await this.useIsoTp();
    await this._anyDiagnosticId();
    await this._set("ST", `ST${hex2(Math.floor(waitMs / 4))}`);
  }

  async _anyDiagnosticId() {
    this._settings.delete("CRA");
    await this.at("CF700");
    await this.at("CM700");
  }

  /** "Are you there?" in the default session. True on any answer from `rx`, a refusal included. */
  async ping(tx, rx) {
    return (await this.pingAny(tx)).some((f) => f.id === rx);
  }

  /** Like `ping`, but returns every answer, for finding unknown units. */
  async pingAny(tx) {
    check(TESTER_PRESENT);
    this._need(Mode.ISOTP);
    await this._set("SH", `SH${hex3(tx)}`);
    const lines = await this._counted(TESTER_PRESENT, 3000);
    throwBusProblem(lines);
    return parseFrames(lines);
  }

  /**
   * A read whose answer is `size` bytes long, as fast as the adapter allows: it is told how many frames to
   * wait for. The answer can be a refusal. Null when nothing complete came; `isoTp` then finds out why.
   */
  async fastRead(tx, rx, payload, size, permit = null) {
    check(payload, permit, tx);
    await this.useIsoTp();
    await this._set("SH", `SH${hex3(tx)}`);
    await this._set("CRA", `CRA${hex3(rx)}`);
    if (size > 7) await this._flowControl(tx);
    await this._set("ST", "ST32");
    const lines = await this._counted(payload, 3000, null, size > 7 ? 1 + Math.ceil((size - 6) / 7) : 1);
    throwBusProblem(lines);
    const refused = (m) => m[0] === 0x7f && m[1] === payload[0] && m[2] !== PENDING;
    return assemble(parseFrames(lines).filter((f) => f.id === rx)).find((m) => m[0] === payload[0] + 0x40 || refused(m)) || null;
  }

  /** One OBD-II request that is answered in a single frame. */
  async fastObd(payload, tx = 0x7e0, rx = 0x7e8) {
    const m = await this.fastRead(tx, rx, payload, 7);
    return m && m[0] !== 0x7f ? m : null;
  }

  /** With a digit at the end the adapter stops waiting after that many frames. */
  async _counted(data, timeoutMs, stopAt = null, frames = 1) {
    const works = data.length > 6 ? "_longCountWorks" : "_countWorks";
    if (this[works] && frames < 16) {
      const lines = await this.command(hex(data) + frames.toString(16).toUpperCase(), timeoutMs, stopAt);
      if (!lines.includes("?")) return lines;
      this[works] = false;
    }
    return this.command(hex(data), timeoutMs, stopAt);
  }

  // --- Single CAN frames, for VW TP 2.0 -----------------------------------------------------

  /** Raw mode sends frames with exactly the bytes given: TP 2.0 units ignore padded ones. */
  async useRaw() {
    if (this.mode === Mode.RAW) return true;
    await this._leaveMode();
    const variable =
      ((await this.at("PBC001")) && (await this._protocol("B"))) || ((await this._protocol("6")) && (await this.at("V1")));
    if (!variable || !(await this.at("CAF0"))) return false;
    await this.at("CFC0");
    // Long enough for a unit to think. Frames that need a reaction end the wait early.
    await this.at(`ST${hex2(RAW_WAIT_MS / 4)}`);
    this.mode = Mode.RAW;
    return true;
  }

  /** Lets only ids through that equal `filter` in the bits of `mask`. */
  async rawFilter(filter, mask) {
    this._need(Mode.RAW);
    await this._set("CF", `CF${hex3(filter)}`);
    await this._set("CM", `CM${hex3(mask)}`);
  }

  /**
   * Sends one frame and returns what came back until it was quiet.
   *
   * @param single stop after the first answer
   * @param stopAt stop at a frame that needs a reaction in time
   */
  async rawFrame(tx, data, { single = false, stopAt = () => false } = {}) {
    this._need(Mode.RAW);
    await this._set("SH", `SH${hex3(tx)}`);
    const stop = (line) => {
      const f = parseFrame(line);
      return f !== null && stopAt(f);
    };
    const lines = single ? await this._counted(data, 4000, stop) : await this.command(hex(data), 4000, stop);
    throwBusProblem(lines);
    return parseFrames(lines);
  }

  /** Listens without sending anything, not even acknowledgements. */
  async listen(ms) {
    await this.useIsoTp();
    this.mode = Mode.NONE; // formatting is off from here on, however this ends
    this._settings.clear();
    await this.at("CAF0");
    await this.at("CSM1");
    await this.at("AR");
    this.log.tx("ATMA");
    const got = { text: "" };
    const end = time.now() + ms;
    // On a busy bus the adapter gives up with BUFFER FULL: go on until the time is over.
    while (time.now() < end) {
      this._unfinished = true;
      await this.transport.write(toAscii("ATMA\r"));
      if (!(await this._readToPrompt(got, end - time.now()))) break;
      this._unfinished = false;
      await sleep(20, this.signal);
    }
    if (this._unfinished) await this._interrupt(got, 1500);
    const frames = parseFrames(got.text.split(/[\r\n]/).map((l) => l.trim()));
    this.log.rx(`(listened ${ms} ms: ${frames.length} frames, ${new Set(frames.map((f) => f.id)).size} ids)`);
    this._checkRestart(got.text);
    await this.useIsoTp();
    return frames;
  }

  // --- K-line -------------------------------------------------------------------------------

  /**
   * Wakes the unit at `address` on pin 7 and returns the two key bytes it named itself with.
   * They tell which protocol it speaks.
   */
  async klineOpen(address, fast) {
    await this._leaveMode();
    if (!(await this._protocol(fast ? "5" : "4"))) throw new IoError("This adapter cannot use the K-line");
    await this.at("KW0"); // tell us the key bytes instead of refusing unfamiliar ones
    await this.at(`IIA${hex2(oddParity(address))}`);
    await this.klineHeader(address);
    for (const baud of fast ? ["10"] : ["10", "96"]) {
      await this.at(`IB${baud}`);
      const lines = await this.command(fast ? "ATFI" : "ATSI", 9000);
      if (!lines.some((l) => l.includes("OK"))) continue;
      this.mode = Mode.KLINE;
      const kw = /1:\s*([0-9A-F]{2}).*2:\s*([0-9A-F]{2})/.exec((await this.command("ATKW")).join(""));
      return kw ? [parseInt(kw[1], 16), parseInt(kw[2], 16)] : null;
    }
    throw new NoAnswer("No answer on the K-line");
  }

  /**
   * Asks at an address that may be the wrong one, without waiting long. Returns the address that answered, or
   * null. That is not always the one just asked: a slow unit's answer can arrive while the next one is tried.
   */
  async klineTry(target, payload) {
    this._need(Mode.KLINE);
    await this._set("ST", "ST32");
    await this._set("SH", `SH81${hex2(target)}F1`);
    const hit = (await this._klineAsk(payload)).find(({ data }) => data[0] === payload[0] + 0x40 || data[0] === 0x7f);
    return hit ? hit.source ?? target : null;
  }

  /** The adapter adds the length to the first byte. */
  async klineHeader(target) {
    await this._set("ST", "STFF");
    await this._set("SH", `SH81${hex2(target)}F1`);
    await this.at(`WM81${hex2(target)}F13E`); // what the adapter sends by itself to keep the line awake
  }

  async kline(payload, permit = null) {
    return (await this._klineAsk(payload, permit)).map((m) => m.data);
  }

  /** The answers, each with the address it came from. */
  async _klineAsk(payload, permit = null) {
    check(payload, permit);
    this._need(Mode.KLINE);
    const lines = await this.command(hex(payload), 8000);
    throwBusProblem(lines);
    return lines
      .map(hexToBytes)
      .filter(Boolean)
      .map((m) => ({ source: klineSource(m), data: klinePayload(m) }))
      .filter(({ data }) => data && data.length);
  }

  async klineClose() {
    if (this.mode === Mode.KLINE) await this._leaveMode();
  }

  // --- Terminal -----------------------------------------------------------------------------

  /**
   * A line typed by hand. AT commands come from a short list, and "ATSH 713" only sets where requests
   * go. Requests pass the same guard as everything else and always go out as formatted requests.
   */
  async terminal(line) {
    const clean = line.toUpperCase().replace(/\s/g, "");
    if (clean.startsWith("AT")) {
      checkAt(clean);
      if (clean.startsWith("ATSH")) {
        this._terminalId = parseInt(clean.slice(-3), 16);
        return ["OK"];
      }
      return this.command(clean, 5000);
    }
    const payload = hexToBytes(clean);
    if (!payload) throw new IoError("Type whole hex bytes, such as 0105, or an AT command");
    if (payload.length > 7) throw new IoError("At most 7 bytes");
    check(payload);
    await this.useIsoTp();
    await this._set("SH", `SH${hex3(this._terminalId)}`);
    await this._flowControl(this._terminalId);
    await this._anyDiagnosticId();
    await this._set("ST", "STFF");
    return this.command(hex(payload), 10000);
  }
}
