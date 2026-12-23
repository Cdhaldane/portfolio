import { bytesOf, concat, hex, hex2, hex3, hexToBytes, toAscii, u16 } from "../core/bytes.mjs";
import { oddParity } from "../core/elm.mjs";
import { Inbox, sleep, time } from "../core/time.mjs";

/*
 * A pretend adapter plugged into a pretend car, for trying the page and for its
 * tests. It behaves like an ELM327 at the level of single commands, so the real
 * protocol code runs against it.
 *
 * Its Golf loses the steering column unit for a while; its Cayenne has a brake
 * unit on TP 2.0 with a front left sensor fault. None of it is evidence of how
 * the real cars behave.
 */

const clamp = (v, low, high) => Math.min(high, Math.max(low, v));
const two = (v) => {
  const n = clamp(Math.trunc(v), 0, 65535);
  return bytesOf(n >> 8, n & 0xff);
};
const one = (v) => bytesOf(clamp(Math.trunc(v), 0, 255));
const negative = (d, code) => bytesOf(0x7f, d[0], code);
const codeList = (sid, list) => concat(bytesOf(sid, list.length), ...list.map((c) => bytesOf(c >> 8, c)));

// Names and part numbers are made up in the style of the real ones. A fault is code and status.
const GOLF_UNITS = {
  0x7e0: ["2.0l R4 TFSI", "5G0906259", 0xc2120008, 0x30180008],
  0x7e1: ["GSG DSG AG6", "02E300011"],
  0x713: ["ESC", "5Q0614517"],
  0x746: ["AirCondFrontUDS", "5G0907044", 0x908d712f],
  0x70e: ["BCM MQB", "5Q0937086", 0x9775012f],
  0x757: ["ACC MRR", "5Q0907561"],
  0x715: ["AirbagVW20", "5Q0959655"],
  0x70c: ["Lenks. Modul", "5Q0953549"],
  0x714: ["KOMBI", "5G1920740"],
  0x710: ["GW MQB High", "5Q0907530"],
  0x70f: ["Haldex4Motion", "0CQ907554"],
  0x74a: ["TSG FS", "5Q0959593"],
  0x712: ["EPS_MQB_ZFLS", "5Q0909144"],
  0x74b: ["TSG BFS", "5Q0959592"],
  0x773: ["MU-H-LND-NA", "5G0035020"],
  0x74f: ["MQB_B_MFK", "3Q0980654"],
  0x732: ["KESSY Sim", "5Q0959435", 0x916f1329, 0x91701129],
};

const TP_UNITS = {
  0x03: ["7L0907379 ESP SIMULATED", [[0x011b, 0xa9]]],
  0x34: ["7L0907553 LEVEL SIMULATED", []],
  0x15: ["7L0909601 AIRBAG SIMULATED", []],
  0x16: ["7L5953549 STEERING SIMULATED", []],
};

const PIDS = [0x04, 0x05, 0x06, 0x07, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f, 0x10, 0x11, 0x23, 0x2e, 0x33, 0x34, 0x3c, 0x42, 0x44, 0x46, 0x49];

export class SimTransport {
  /**
   * @param lacks      commands to answer with "?", like a cheap clone
   * @param restartAt  the adapter restarts once at this time, as on a voltage dip
   * @param fixedSpeed fixed road speed; null lets the Golf drive around
   */
  constructor(car, { latencyMs = 12, dropFrom = 40_000, dropTo = 75_000, lacks = [], restartAt = null, fixedSpeed = null } = {}) {
    this.label = "Simulator";
    this.simulated = true;
    this.incoming = new Inbox();
    /** Every request that reached the pretend bus, for the tests. */
    this.busRequests = [];

    Object.assign(this, { car, latencyMs, dropFrom, dropTo, lacks, restartAt, fixedSpeed });
    this.start = time.now();
    this.input = "";
    this.last = "";
    this.klineTarget = 0;
    this.restartDone = false;
    this.initAddress = 0x33;
    this.keyBytes = null;
    this.cleared = new Set();
    this.pids = car === "golf" ? PIDS : [...PIDS, 0x08, 0x09, 0x38, 0x3d];
    this._defaults();

    this.channel = 0;
    this.unitSeq = 0;
    this.expect = 0;
    this.waiting = [];
    /** The last data frame, until it is acknowledged. */
    this.unacknowledged = null;
    this.requests = 0;
    this.asking = false;
  }

  get elapsed() {
    return time.now() - this.start;
  }

  open(signal) {
    return sleep(this.latencyMs, signal);
  }

  close() {
    this.incoming.close();
  }

  async write(bytes) {
    for (const b of bytes) {
      if (b !== 13) {
        this.input += String.fromCharCode(b);
        continue;
      }
      const line = this.input.trim().toUpperCase();
      this.input = "";
      await sleep(this.latencyMs);
      let answer;
      if (this.restartAt !== null && !this.restartDone && this.elapsed >= this.restartAt) {
        this.restartDone = true;
        this._defaults();
        answer = ["LV RESET", "", "ELM327 v2.2"];
      } else {
        answer = this._answer(line || this.last);
      }
      if (line) this.last = line;
      const out = toAscii(`${answer.join("\r")}\r\r>`);
      for (let at = 0; at < out.length; at += 20) this.incoming.push(out.slice(at, at + 20));
    }
  }

  _defaults() {
    this.header = 0x7df;
    this.filter = null;
    this.formatting = true;
    this.variable = false;
    this.headers = false;
    this.protocol = "0";
  }

  _answer(line) {
    if (!line) return [];
    if (!line.startsWith("AT")) return this._request(line);
    const c = line.slice(2).replace(/ /g, "");
    if (this.lacks.some((l) => c.startsWith(l))) return ["?"];
    const from = (i) => parseInt(c.slice(i), 16) || 0;
    if (c === "Z") {
      this._defaults();
      return ["ELM327 v2.2"];
    }
    if (c === "I") return ["ELM327 v2.2"];
    if (c === "RV") return [`${this._volts().toFixed(1)}V`];
    if (c === "KW") return [this.keyBytes ? `1:${hex2(this.keyBytes[0])} 2:${hex2(this.keyBytes[1])}` : "1:-- 2:--"];
    if (c === "SI") return this._initKline();
    if (c === "FI") {
      this.keyBytes = null;
      return ["BUS INIT: ...ERROR"];
    }
    if (c === "MA") return ["STOPPED"];
    if (c === "H1") this.headers = true;
    else if (c === "H0") this.headers = false;
    else if (c.startsWith("SH") && c.length === 5) this.header = from(2);
    else if (c.startsWith("SH") && c.length === 8) this.klineTarget = from(4) >> 8;
    else if (c.startsWith("CRA")) this.filter = c.length > 3 ? from(3) : null;
    else if ((c.startsWith("CF") && c.length === 5) || c === "AR") this.filter = null;
    else if (c.startsWith("TP") || c.startsWith("SP")) {
      this.protocol = c.slice(2);
      this.variable = this.protocol === "B";
    } else if (c === "V1") this.variable = true;
    else if (c === "V0") this.variable = false;
    else if (c.startsWith("CAF")) this.formatting = c.endsWith("1");
    // An address with the wrong parity bit wakes nobody.
    else if (c.startsWith("IIA")) this.initAddress = oddParity(from(3)) === from(3) ? from(3) & 0x7f : 0;
    else if (c === "PC") this.keyBytes = null;
    return ["OK"];
  }

  _request(line) {
    const single = line.length % 2 === 1;
    const data = hexToBytes(single ? line.slice(0, -1) : line);
    if (!data) return ["?"];
    if (this.protocol === "4" || this.protocol === "5") return this._kline(data);
    // Without formatting the bytes are the frame itself. To a UDS unit "01 04" then is service 04.
    let frames;
    if (this.formatting) frames = this._isoTp(this.header, data);
    else if (this.header >= 0x700 && data[0] >= 1 && data[0] <= 7) frames = this._isoTp(this.header, data.slice(1, 1 + data[0]));
    else frames = this._rawFrame(this.header, data, single);
    if (single) frames = frames.slice(0, 1);
    const lines = frames.filter(([id]) => this.filter === null || this.filter === id).map(([id, d]) => (this.headers ? hex3(id) : "") + hex(d));
    return lines.length ? lines : ["NO DATA"];
  }

  // --- The cars -----------------------------------------------------------------------------

  _volts() {
    return 14.1 + 0.1 * Math.sin(this.elapsed / 4000);
  }

  get _dropped() {
    return this.car === "golf" && this.elapsed >= this.dropFrom && this.elapsed <= this.dropTo;
  }

  _wave(low, high, periodS) {
    return low + (high - low) * (0.5 + 0.5 * Math.sin((this.elapsed / 1000 / periodS) * 6.283));
  }

  /** Drives and stops in turn, so clearing codes can be tried as well as refused. */
  _speed() {
    if (this.fixedSpeed !== null) return this.fixedSpeed;
    return this.car === "golf" ? Math.max(0, this._wave(-70, 105, 61)) : 0;
  }

  _isoTp(tx, data) {
    this.busRequests.push([tx, data]);
    let rx;
    let reply;
    if (tx === 0x7e0 || tx === 0x7df) {
      rx = 0x7e8;
      reply = this._engine(data);
    } else if (this.car === "golf") {
      rx = tx + (tx >= 0x7e0 ? 8 : 0x6a);
      reply = this._golf(tx, data);
    } else if (tx === 0x7e1) {
      rx = 0x7e9;
      reply = data[0] === 0x10 ? bytesOf(0x50, data[1]) : data[0] === 0x18 ? bytesOf(0x58, 0) : negative(data, 0x11);
    }
    return reply ? this._segment(reply).map((d) => [rx, d]) : [];
  }

  _segment(m) {
    const full = (d) => concat(d, new Uint8Array(8 - d.length));
    if (m.length <= 7) return [full(concat(bytesOf(m.length), m))];
    const out = [concat(bytesOf(0x10 | (m.length >> 8), m.length), m.slice(0, 6))];
    for (let at = 6, n = 1; at < m.length; at += 7, n++) out.push(full(concat(bytesOf(0x20 | (n & 0x0f)), m.slice(at, at + 7))));
    return out;
  }

  _engine(d) {
    const golf = this.car === "golf";
    const cleared = this.cleared.has(0x7e0);
    if (d[0] === 0x01) return this._livePid(d);
    if (d[0] === 0x03) return codeList(0x43, cleared ? [] : golf ? [0x0420] : [0x1373, 0x0421, 0x0431, 0x0441, 0x0455, 0x2181]);
    if (d[0] === 0x07) return codeList(0x47, golf || cleared ? [] : [0x1373, 0x2181]);
    if (d[0] === 0x0a) return codeList(0x4a, []);
    if (d[0] === 0x04) {
      this.cleared.add(0x7e0);
      return bytesOf(0x44);
    }
    if (d[0] === 0x09) return d[1] === 2 ? concat(bytesOf(0x49, 2, 1), toAscii("SMULATEDCAR000000")) : negative(d, 0x12);
    return golf ? this._golf(0x7e0, d) : negative(d, 0x11);
  }

  _livePid(d) {
    const golf = this.car === "golf";
    const pid = d[1];
    const moving = this._speed() > 0;
    const wave = (low, high, period) => this._wave(low, high, period);
    const body = () => {
      if (pid === 0x00 || pid === 0x20 || pid === 0x40) {
        const bits = new Uint8Array(4);
        for (const k of [...this.pids, 0x20, 0x40]) if (k > pid && k <= pid + 32) bits[(k - 1 - pid) >> 3] |= 0x80 >> ((k - 1 - pid) % 8);
        return bits;
      }
      if (!this.pids.includes(pid)) return null;
      switch (pid) {
        case 0x05:
          return one(40 + (golf ? 92 : Math.min(94, 60 + this.elapsed / 1000)));
        case 0x0f:
          return one(40 + wave(24, 38, 30));
        case 0x46:
          return one(43);
        case 0x0c:
          return two(4 * (moving ? 1300 + this._speed() * 18 : wave(690, 730, 5)));
        case 0x0d:
          return one(this._speed());
        case 0x0b:
          return one(moving ? wave(60, 190, 11) : 34);
        case 0x06:
          return one((100 + wave(-1.5, 2.5, 3)) * 1.28);
        case 0x07:
          return one((100 + (golf ? 1.6 : 7.8)) * 1.28);
        case 0x08:
          return one((100 + wave(-1.5, 2, 3.7)) * 1.28);
        case 0x09:
          return one(100.8 * 1.28);
        case 0x10:
          return two(100 * wave(6, 60, 11));
        case 0x23:
          return two(10 * wave(60, 160, 9));
        case 0x34:
        case 0x38:
          return concat(two(32768 * wave(0.98, 1.02, 2)), bytesOf(0x80, 0));
        case 0x3c:
        case 0x3d:
          return two(10 * (40 + wave(420, 510, 25)));
        case 0x42:
          return two(1000 * this._volts());
        case 0x44:
          return two(32768);
        case 0x33:
          return one(99);
        case 0x0e:
          return one(2 * (64 + wave(4, 28, 7)));
        default:
          return one(wave(30, 120, 13));
      }
    };
    const b = body();
    return b ? concat(bytesOf(0x41, pid), b) : negative(d, 0x12);
  }

  _golf(tx, d) {
    const unit = GOLF_UNITS[tx];
    if (!unit) return null;
    if (this._dropped && tx === 0x70c) return null;
    if (this._dropped && (tx === 0x74f || tx === 0x757) && this.elapsed > this.dropFrom + 9000) return null;
    if (d[0] === 0x3e) return bytesOf(0x7e, 0);
    if (d[0] === 0x14) {
      this.cleared.add(tx);
      return bytesOf(0x54);
    }
    if (d[0] === 0x19) {
      if (d[1] !== 0x02) return negative(d, 0x12);
      const list = this.cleared.has(tx) ? [] : unit.slice(2);
      if (tx === 0x710 && this._dropped) list.push(0xc2120029);
      return concat(bytesOf(0x59, 0x02, 0xff), ...list.map((f) => bytesOf(f >>> 24, f >>> 16, f >>> 8, f)));
    }
    if (d[0] === 0x22) {
      const data = this._did(tx, u16(d, 1), unit);
      return data ? concat(bytesOf(0x62, d[1], d[2]), data) : negative(d, 0x31);
    }
    return negative(d, 0x11);
  }

  _did(tx, id, [name, part]) {
    if (id === 0xf187) return toAscii(`${part} `);
    if (id === 0xf197) return toAscii(name);
    if (id === 0xf189) return toAscii("0123");
    if (tx === 0x710) {
      if (id === 0x2a07) return two((this._volts() - 4) * 1000);
      if (id === 0x2a09) return concat(bytesOf(0, 0), two(this._wave(500, 9000, 20)));
      if (id === 0x2a0b) return bytesOf(0x2d);
      if (id === 0x2a0c) return bytesOf(0x48);
      if (id === 0x2a0e) return bytesOf(0x26);
    }
    if (tx === 0x713) {
      if (id >= 0x1800 && id <= 0x1803) return concat(two(10 * this._speed()), bytesOf(0, 0x80), new Uint8Array(7).fill(0xff));
      if (id === 0x180c) return bytesOf(0, 0, 160, 0, 158, 0, 110, 0, 112);
    }
    if (tx === 0x746) {
      if (id === 0x2613) return bytesOf(0, 0xc8);
      if (id === 0x2622) return bytesOf(0, 0xb7, 0x99);
      if (id === 0x2626) return bytesOf(0, 0xbd, 0x12);
    }
    return null;
  }

  // --- TP 2.0 -------------------------------------------------------------------------------

  _rawFrame(tx, d, single) {
    this.busRequests.push([tx, d]);
    // Real units ignore frames that are padded to eight bytes.
    if (this.car === "golf" || !this.variable) return [];
    if (tx === 0x200 && d.length === 7 && d[1] === 0xc0 && TP_UNITS[d[0]]) {
      this.channel = d[0];
      this.unitSeq = 0;
      this.expect = 0;
      this.unacknowledged = null;
      const ok = [0x200 + this.channel, bytesOf(this.channel, 0xd0, 0x00, 0x03, 0x40 + this.channel, 0x07, 0x01)];
      if (single) return [ok];
      // Seen on a real car: it repeats this until the parameters come, and closes when they don't.
      this.channel = 0;
      return [...Array(7).fill(ok), [0x300, bytesOf(0xa8)]];
    }
    if (this.channel === 0 || tx !== 0x740 + this.channel) return [];
    const first = d[0];
    if (first >> 4 === 0xb) {
      if ((first & 0x0f) === this.unitSeq) this.unacknowledged = null;
      return [];
    }
    // A frame whose acknowledgement got lost comes again before anything else.
    const again = this.unacknowledged ? [[0x300, this.unacknowledged]] : [];
    const rest = () => {
      const list = this.waiting.map((w) => [0x300, w]);
      this.waiting = [];
      return list;
    };
    if (first === 0xa1) {
      this.asking = false;
      return [...again, ...rest()];
    }
    if (this.asking) return [...again, [0x300, bytesOf(0xa3)]];
    if (first === 0xa0 || first === 0xa3) {
      const late = rest();
      return [...again, [0x300, bytesOf(0xa1, 0x0f, 0x8a, 0xff, 0x4a, 0xff)], ...(first === 0xa3 ? late : [])];
    }
    if (first === 0xa8) {
      this.channel = 0;
      return [...again, [0x300, bytesOf(0xa8)]];
    }
    return first >> 4 === 1 ? [...again, ...this._answerTp(d)] : again;
  }

  _answerTp(d) {
    if ((d[0] & 0x0f) !== this.expect) return [[0x300, bytesOf(0xb0 | this.expect)]];
    this.expect = (this.expect + 1) & 0x0f;
    const reply = this._kwp(this.channel, d.slice(3, 3 + d[2]));
    const whole = concat(bytesOf(reply.length >> 8, reply.length), reply);
    const data = [];
    for (let at = 0; at < whole.length; at += 7) {
      const kind = at + 7 >= whole.length ? 1 : 2;
      data.push(concat(bytesOf((kind << 4) | this.unitSeq), whole.slice(at, at + 7)));
      this.unitSeq = (this.unitSeq + 1) & 0x0f;
    }
    const ack = [0x300, bytesOf(0xb0 | this.expect)];
    this.unacknowledged = data[data.length - 1];
    // Now and then the unit checks on us first.
    if (++this.requests % 5 === 0) {
      this.unacknowledged = null;
      this.waiting = data;
      this.asking = true;
      return [ack, [0x300, bytesOf(0xa3)]];
    }
    // Every other answer comes late, as on a slow unit.
    if (this.expect % 2 === 0) {
      this.unacknowledged = null;
      this.waiting = data;
      return [ack];
    }
    return [ack, ...data.map((f) => [0x300, f])];
  }

  _kwp(address, d) {
    const [ident, faults] = TP_UNITS[address];
    if (d[0] === 0x10) return bytesOf(0x50, d[1]);
    if (d[0] === 0x1a) return concat(bytesOf(0x5a, 0x9b), toAscii(ident));
    if (d[0] === 0x18) {
      const list = this.cleared.has(address) ? [] : faults;
      return concat(bytesOf(0x58, list.length), ...list.map(([n, s]) => bytesOf(n >> 8, n, s)));
    }
    if (d[0] === 0x14) {
      this.cleared.add(address);
      return bytesOf(0x54, 0xff, 0);
    }
    if (d[0] === 0x21 && address === 3 && d[1] === 1) {
      const spin = (period) => Math.trunc(Math.max(0, this._wave(-4, 6, period)));
      return bytesOf(0x61, 1, 7, 100, 0, 7, 100, spin(9), 7, 100, spin(12), 7, 100, spin(15));
    }
    return negative(d, d[0] === 0x21 ? 0x31 : 0x11);
  }

  // --- K-line -------------------------------------------------------------------------------

  _initKline() {
    this.keyBytes = this.car === "golf" ? null : { 0x08: [0xef, 0x8f], 0x36: [0x01, 0x8a] }[this.initAddress] || null;
    return [this.keyBytes ? "BUS INIT: ...OK" : "BUS INIT: ...ERROR"];
  }

  _kline(d) {
    if (!this.keyBytes || this.klineTarget !== this.initAddress) return ["NO DATA"];
    const reply =
      d[0] === 0x10
        ? bytesOf(0x50, 0x89)
        : d[0] === 0x1a
          ? concat(bytesOf(0x5a, 0x9b), toAscii("7L5907040 CLIMATE SIM"))
          : d[0] === 0x18
            ? bytesOf(0x58, 1, 0x05, 0x13, 0x25)
            : negative(d, 0x11);
    const m = concat(bytesOf(0x80 | reply.length, 0xf1, this.initAddress), reply);
    return [hex(concat(m, bytesOf(m.reduce((a, b) => a + b, 0))))];
  }
}
