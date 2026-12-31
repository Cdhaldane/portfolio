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
/** A small negative number, sixteen bits. */
const minus = (v) => two(v ? 65536 - v : 0);
const negative = (d, code) => bytesOf(0x7f, d[0], code);
const codeList = (sid, list) => concat(bytesOf(sid, list.length), ...list.map((c) => bytesOf(c >> 8, c)));

// Names and part numbers are made up in the style of the real ones. A fault is code and status.
const GOLF_UNITS = {
  0x7e0: ["2.0l R4 TFSI", "5G0906259", 0x004d8e28, 0x00538d08],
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

/** Identifiers and values of the engine and the gearbox, in the units' own scales. */
const ENGINE_DIDS = {
  0x39c0: (s) => two(10 * s.manifold),
  0x39c1: (s) => two(10 * (s.manifold + (s.pull ? 4 : 0))),
  0x202a: (s) => two(10 * (s.manifold + 3)),
  0x2029: (s) => two(10 * (s.manifold + 5)),
  0x39a2: (s) => two(100 * (s.pull ? 78 : 12)),
  0x39a3: (s) => two(100 * (s.pull ? 80 : 12)),
  0x1040: (s) => two(163.84 * (s.pull ? 150 : 25)),
  0x2032: (s) => two(s.pull ? 720 : 14),
  0x13ca: () => two(99 * 120.6),
  0x2004: (s) => two(100 * (s.pull ? 9 : 4)),
  0x200a: () => two(0),
  0x200b: (s) => minus(s.pull ? 75 : 0),
  0x200c: (s) => minus(s.pull ? 150 : 0),
  0x200d: () => two(0),
  0x2904: () => two(0),
  0x2027: (s) => two(10 * (s.pull ? 196 : 90)),
  0x293b: (s) => two(10 * (s.pull ? 200 : 90)),
  0x2028: () => two(4200),
  0x10c0: (s) => two(1024 * (s.pull ? 0.86 : 1)),
  0xf444: (s) => two(32768 * (s.pull ? 0.86 : 1)),
  0x437c: (s) => two(10 * (s.pull ? 360 : 28)),
  0xf40c: (s) => two(4 * s.rpm),
  0x202f: () => two(2731.4 + 960),
  0x201e: () => two(120),
};
const GEARBOX_DIDS = {
  0x2104: () => two(78),
  0x100c: (s) => two(20 * (s.pull ? 350 : 20)),
  0x380c: (s) => two(s.rpm),
  0x380d: (s) => two(s.rpm * 0.76),
  0x38eb: (s) => two(100 * (s.pull ? 9.2 : 2.1)),
  0x38ea: () => two(40),
};

/** What can be written, per unit: identifier and data. Codings and counters are made up. */
const GOLF_DATA = {
  0x714: { 0x0600: "03A602082B00410000020E", 0x2232: "00", 0x2243: "0011F8", 0x2244: "0092", 0x22a4: "0096", 0x22a5: "016D", 0x22a6: "0048", 0x22a7: "0092" },
  0x710: { 0x0600: "0301000424085F0064000F00010F0000000000000000", 0x2a31: `0045010003${hex(toAscii("VA01234567890"))}` },
  0x70e: { 0x0600: "3A00083B2473C15A03018C108800C80000000000000000000000000000" },
  0x712: { 0x0600: "1A010000", 0xf19e: hex(toAscii("EV_SteerAssisMQB")) },
};
/** Units that want a login before a write or a routine, and which. */
const LOGINS = { 0x712: [19249, 28183] };
const GOLF_ROUTINES = { 0x712: [0x0416], 0x7e0: [0x032e], 0x713: [0x03a0, 0x03a1] };
const GOLF_OUTPUTS = { 0x70e: [0x0a10, 0x0a11, 0x0a2c], 0x746: [0x0105] };
/** The outputs the Cayenne's engine and level control lead through. */
const TP_OUTPUTS = { 0x34: [0x04f1, 0x0272, 0x04ab] };

const TP_UNITS = {
  0x03: ["7L0907379 ESP SIMULATED", [[0x011b, 0xa9]]],
  0x34: ["7L0907553 LEVEL SIMULATED", []],
  0x15: ["7L0909601 AIRBAG SIMULATED", []],
  0x16: ["7L5953549 STEERING SIMULATED", []],
};

/** Key bytes, and the address they listen on once awake. */
const KLINE_UNITS = { 0x08: [[0xef, 0x8f], 0x9a], 0x36: [[0x01, 0x8a], 0x36] };

const PIDS = [0x04, 0x05, 0x06, 0x07, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f, 0x10, 0x11, 0x23, 0x2e, 0x33, 0x34, 0x3c, 0x42, 0x44, 0x46, 0x49];

export class SimTransport {
  /**
   * @param lacks      commands to answer with "?", like a cheap clone
   * @param restartAt  the adapter restarts once at this time, as on a voltage dip
   * @param fixedSpeed fixed road speed; null lets the Golf drive around
   * @param logins     units that want a login, on top of those that always do
   * @param slowToWake the first answer on the K-line comes so late that the next request gets it
   * @param stubborn   units say yes to a write and keep their old data
   * @param noCan      a lead between plug and adapter leaves the CAN pins out
   */
  constructor(car, { latencyMs = 12, dropFrom = 40_000, dropTo = 75_000, lacks = [], restartAt = null, fixedSpeed = null, oneByOne = false, stubborn = false, logins = {}, slowToWake = false, noCan = false } = {}) {
    this.label = "Simulator";
    this.simulated = true;
    this.incoming = new Inbox();
    /** Every request that reached the pretend bus, for the tests. */
    this.busRequests = [];

    Object.assign(this, { car, latencyMs, dropFrom, dropTo, lacks, restartAt, fixedSpeed, oneByOne, stubborn, noCan, logins: { ...LOGINS, ...logins } });
    /** "off" or "on" once a job wants the engine that way; null leaves it running. */
    this.engine = null;
    /** What was written, and how each unit is being talked to. */
    this.written = new Map();
    this.sessions = new Map();
    this.longRequest = null;
    this.held = [];
    this.kwpTest = null;
    this.start = time.now();
    this.input = "";
    this.last = "";
    this.klineTarget = 0;
    this.slowToWake = slowToWake;
    this.late = null;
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
    if (this.noCan) return ["CAN ERROR"];
    // Without formatting the bytes are the frame itself. To a UDS unit "01 04" then is service 04.
    let frames;
    if (this.formatting && data.length > 7) return ["?"];
    if (this.formatting) frames = this._isoTp(this.header, data);
    else if (this.header >= 0x700 && this.protocol === "6" && !this.variable && data[0] >> 4 >= 1 && data[0] >> 4 <= 3) frames = this._longFrame(this.header, data);
    else if (this.header >= 0x700 && data[0] >= 1 && data[0] <= 7) frames = this._isoTp(this.header, data.slice(1, 1 + data[0]));
    else frames = this._rawFrame(this.header, data, single);
    if (single) frames = frames.slice(0, parseInt(line.slice(-1), 16));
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
    if (this.engine) return 0;
    return this.car === "golf" ? Math.max(0, this._wave(-70, 105, 61)) : 0;
  }

  _driving() {
    const speed = this._speed();
    const pull = speed > 60;
    return { pull, rpm: speed > 0 ? 1300 + speed * 30 : this.engine === "off" ? 0 : 710, manifold: pull ? 212 : speed > 0 ? 80 : 34 };
  }

  /** The frames of a request that was cut up by the page. */
  _longFrame(tx, d) {
    const kind = d[0] >> 4;
    if (kind === 3) return this.held;
    if (kind === 1) {
      this.longRequest = { size: ((d[0] & 0x0f) << 8) | d[1], data: d.slice(2), next: 1 };
      return this._golfHas(tx) ? [[this._answerId(tx), bytesOf(0x30, 2, 1, 0, 0, 0, 0, 0)]] : [];
    }
    const r = this.longRequest;
    if (kind !== 2 || !r || (d[0] & 0x0f) !== (r.next & 0x0f)) return [];
    r.data = concat(r.data, d.slice(1));
    r.next++;
    if (r.data.length >= r.size) {
      this.longRequest = null;
      // Of a long answer only the first frame comes, until it is asked to go on.
      const frames = this._isoTp(tx, r.data.slice(0, r.size));
      this.held = frames.slice(1);
      return frames.slice(0, 1);
    }
    // It wants to be asked again after every second frame.
    return (r.next - 1) % 2 === 0 ? [[this._answerId(tx), bytesOf(0x30, 2, 1, 0, 0, 0, 0, 0)]] : [];
  }

  _golfHas(tx) {
    return this.car === "golf" && Boolean(GOLF_UNITS[tx]);
  }

  _answerId(tx) {
    return tx + (tx >= 0x7e0 ? 8 : 0x6a);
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
    if (d[0] === 0x09) {
      if (d[1] === 2) return concat(bytesOf(0x49, 2, 1), toAscii("SMULATEDCAR000000"));
      if (d[1] === 4) return concat(bytesOf(0x49, 4, 1), toAscii("SIMULATED 0001".padEnd(16, "\0")));
      if (d[1] === 6) return bytesOf(0x49, 6, 1, 0x1a, 0x2b, 0x3c, 0x4d);
      return negative(d, 0x12);
    }
    if (d[0] === 0x02) {
      if (golf || cleared) return d[1] === 2 ? bytesOf(0x42, 2, 0, 0, 0) : negative(d, 0x12);
      if (d[1] === 2) return bytesOf(0x42, 2, 0, 0x13, 0x73);
      const live = this._livePid(bytesOf(0x01, d[1]));
      return live[0] === 0x7f ? negative(d, 0x12) : concat(bytesOf(0x42, d[1], 0), live.slice(2));
    }
    if (d[0] === 0x06) {
      if (d[1] === 0x00) return bytesOf(0x46, 0x00, 0x80, 0, 0, 0x01);
      if (d[1] === 0x20) return bytesOf(0x46, 0x20, 0x80, 0, 0, 0);
      if (d[1] === 0x01) return bytesOf(0x46, 0x01, 0x01, 0x0a, 0x0e, 0xd8, 0, 0, 0x20, 0);
      return d[1] === 0x21 ? bytesOf(0x46, 0x21, 0x80, 0x20, 0, 0x90, 0, 0, 0, 0x80) : negative(d, 0x12);
    }
    return golf ? this._golf(0x7e0, d) : negative(d, 0x11);
  }

  _livePid(d) {
    const golf = this.car === "golf";
    const pid = d[1];
    const moving = this._speed() > 0;
    const wave = (low, high, period) => this._wave(low, high, period);
    const body = () => {
      if (pid === 0x01) return this.cleared.has(0x7e0) ? bytesOf(0, 0x07, 0x65, 0x21) : golf ? bytesOf(0x01, 0x07, 0x65, 0) : bytesOf(0x86, 0x07, 0x65, 0x04);
      if (pid === 0x30) return one(12);
      if (pid === 0x31) return two(431);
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
          return two(4 * (moving ? 1300 + this._speed() * 18 : this.engine === "off" ? 0 : wave(690, 730, 5)));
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
    if (d[0] === 0x10) {
      if (d[1] !== 0x01 && d[1] !== 0x03) return negative(d, 0x12);
      // Going into the session it is already in keeps what was unlocked.
      if (d[1] === 0x01) this.sessions.delete(tx);
      else if (!this.sessions.has(tx)) this.sessions.set(tx, { open: !this.logins[tx], stamped: false, tries: 0 });
      return bytesOf(0x50, d[1], 0x00, 0x32, 0x01, 0xf4);
    }
    if ([0x27, 0x2e, 0x2f, 0x31].includes(d[0])) return this._golfChange(tx, d);
    if (d[0] === 0x14) {
      this.cleared.add(tx);
      return bytesOf(0x54);
    }
    if (d[0] === 0x19) {
      if (d[1] === 0x06) return concat(bytesOf(0x59), d.slice(1, 5), bytesOf(0x2f, 0x01, 0x02, 0x03));
      if (d[1] !== 0x02) return negative(d, 0x12);
      const list = this.cleared.has(tx) ? [] : unit.slice(2);
      if (tx === 0x710 && this._dropped) list.push(0x03023129);
      return concat(bytesOf(0x59, 0x02, 0xff), ...list.map((f) => bytesOf(f >>> 24, f >>> 16, f >>> 8, f)));
    }
    if (d[0] === 0x22) {
      if (this.oneByOne && d.length > 3) return negative(d, 0x13);
      const found = [];
      for (let at = 1; at + 1 < d.length; at += 2) {
        const data = this._did(tx, u16(d, at), unit);
        if (data) found.push(d.slice(at, at + 2), data);
      }
      return found.length ? concat(bytesOf(0x62), ...found) : negative(d, 0x31);
    }
    return negative(d, 0x11);
  }

  /** Login, writing, outputs and routines: only in the extended session, as on real units. */
  _golfChange(tx, d) {
    const s = this.sessions.get(tx);
    if (!s) return negative(d, 0x7f);
    if (d[0] === 0x27) {
      if (d[1] === 0x03) {
        s.seed = 0x12345678 + s.tries;
        return s.open ? bytesOf(0x67, 3, 0, 0, 0, 0) : bytesOf(0x67, 3, s.seed >>> 24, s.seed >>> 16, s.seed >>> 8, s.seed);
      }
      const key = d.slice(2).reduce((n, b) => n * 256 + b, 0);
      s.open = Boolean(s.seed) && (this.logins[tx] || []).some((code) => s.seed + code === key);
      if (!s.open) s.tries++;
      return s.open ? bytesOf(0x67, 4) : negative(d, 0x35);
    }
    if (d[0] === 0x2f) {
      const did = u16(d, 1);
      if (!GOLF_OUTPUTS[tx]) return negative(d, 0x11);
      if (!GOLF_OUTPUTS[tx].includes(did)) return negative(d, 0x31);
      if (d[3] === 3 && d.length !== 5) return negative(d, 0x13);
      return concat(bytesOf(0x6f), d.slice(1));
    }
    if (d[0] === 0x31) {
      const id = u16(d, 2);
      if (!s.open) return negative(d, 0x33);
      if (!(GOLF_ROUTINES[tx] || []).includes(id)) return negative(d, 0x31);
      if (d[1] === 0x01) s.routine = { id, until: this.elapsed + 8000 };
      else if (s.routine?.id !== id) return negative(d, 0x24);
      else if (d[1] === 0x02) s.routine.until = 0;
      return bytesOf(0x71, d[1], id >> 8, id, this.elapsed < s.routine.until ? 0x01 : 0x02);
    }
    const did = u16(d, 1);
    if (did === 0xf199) s.stamped = true;
    if (did === 0xf198 || did === 0xf199) return concat(bytesOf(0x6e), d.slice(1, 3));
    const old = this._did(tx, did, GOLF_UNITS[tx]);
    if (!s.open) return negative(d, 0x33);
    if (!old || !GOLF_DATA[tx]?.[did]) return negative(d, 0x31);
    if (old.length !== d.length - 3) return negative(d, 0x13);
    if (!s.stamped) return negative(d, 0x24);
    if (!this.stubborn) this.written.set(`${tx}:${did}`, d.slice(3));
    return concat(bytesOf(0x6e), d.slice(1, 3));
  }

  _did(tx, id, [name, part]) {
    const kept = this.written.get(`${tx}:${id}`);
    if (kept) return kept;
    if (GOLF_DATA[tx]?.[id]) return hexToBytes(GOLF_DATA[tx][id]);
    if (id === 0xf1a5) return bytesOf(0x00, 0x7d, 0x12, 0x34, 0x56, 0x78);
    if (id === 0xf187) return toAscii(`${part} `);
    if (id === 0xf197) return toAscii(name);
    if (id === 0xf189) return toAscii("0123");
    if (id === 0x0600) return bytesOf(0x01, 0x25, 0x00, 0x32);
    const list = tx === 0x7e0 ? ENGINE_DIDS : tx === 0x7e1 ? GEARBOX_DIDS : null;
    if (list) return list[id]?.(this._driving()) || null;
    if (tx === 0x70f && id === 0x1100) return two(this._wave(20, 900, 9));
    if (tx === 0x70f && id === 0x1101) return bytesOf(0x37);
    if (tx === 0x70f && id === 0x1102) return toAscii("SMULATEDCAR000000");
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
    if (d[0] === 0x31 || d[0] === 0x32) return this._kwpTest(address, d);
    if (d[0] === 0x21 && address === 3 && d[1] === 1) {
      const spin = (period) => Math.trunc(Math.max(0, this._wave(-4, 6, period)));
      return bytesOf(0x61, 1, 7, 100, 0, 7, 100, spin(9), 7, 100, spin(12), 7, 100, spin(15));
    }
    return negative(d, d[0] === 0x21 ? 0x31 : 0x11);
  }

  /** Output tests, which go on and off step by step, and one basic settings group. */
  _kwpTest(address, d) {
    const list = TP_OUTPUTS[address];
    const answer = (...more) => bytesOf(d[0] + 0x40, ...d.slice(1), ...more);
    if (d[0] === 0x32) {
      this.kwpTest = null;
      return answer();
    }
    if (d[2] === 1 && d[3] === 2) {
      if (!list) return negative(d, 0x12);
      if (d[1] === 0xb8) this.kwpTest = { steps: 0 };
      if (!this.kwpTest) return negative(d, 0x22);
      if (d[1] === 0xb9) this.kwpTest.steps++;
      const number = list[this.kwpTest.steps >> 1];
      return d[1] === 0xba ? answer(3, 3, number >> 8, number) : answer();
    }
    if (d[2] === 0 && d[3] === 0) return answer();
    if (d[2] !== 0 || d[3] !== 60) return negative(d, 0x31);
    return d[1] === 0xba ? answer(0, 9, 50, 127, 6, 100, 122, 0x25, 0, 0) : answer();
  }

  // --- K-line -------------------------------------------------------------------------------

  _initKline() {
    const [keyBytes, listensAt] = (this.car === "cayenne" && KLINE_UNITS[this.initAddress]) || [null, null];
    this.keyBytes = keyBytes;
    this.listensAt = listensAt;
    return [this.keyBytes ? "BUS INIT: ...OK" : "BUS INIT: ...ERROR"];
  }

  _kline(d) {
    const late = this.late;
    this.late = null;
    if (late) return late;
    if (!this.keyBytes || this.klineTarget !== this.listensAt) return ["NO DATA"];
    const reply =
      d[0] === 0x10
        ? bytesOf(0x50, 0x89)
        : d[0] === 0x1a
          ? concat(bytesOf(0x5a, 0x9b), toAscii("7L5907040 CLIMATE SIM"))
          : d[0] === 0x18
            ? bytesOf(0x58, 1, 0x05, 0x13, 0x25)
            : negative(d, 0x11);
    const m = concat(bytesOf(0x80 | reply.length, 0xf1, this.listensAt), reply);
    const lines = [hex(concat(m, bytesOf(m.reduce((a, b) => a + b, 0))))];
    if (!this.slowToWake) return lines;
    this.slowToWake = false;
    this.late = lines;
    return ["NO DATA"];
  }
}
