import { bytesOf, hex } from "./bytes.mjs";
import { IoError, NoAnswer, NotReady, Refused } from "./errors.mjs";
import { STAMP_DATE, STAMP_WORKSHOP, permitOutput, permitOutputSearch, permitRoutine, permitWrite } from "./guard.mjs";
import { checkCancelled, sleep, time } from "./time.mjs";
import { UdsClient } from "./uds.mjs";

/*
 * Everything that changes a UDS unit: coding and adaptation, basic settings,
 * output tests.
 *
 * The order of a write is the one comma.ai's openpilot and OVMS use on real VW
 * group cars: extended session, login if the unit wants one, the date and the
 * workshop number, then the data, then read it back. A unit gets each request
 * once. A login that was refused is never tried again by itself.
 */

/** The workshop number of whoever wrote to the unit last. Handing it back is what VW's own order of steps expects. */
const LAST_WORKSHOP = 0xf1a5;
/** Four identifiers in one request: nine bytes, so an adapter that gets an answer to it can send long ones. */
const LONG_READ = [0x22, 0xf1, 0x87, 0xf1, 0x89, 0xf1, 0x91, 0xf1, 0x97];

const bcd = (n) => (Math.floor(n / 10) << 4) | n % 10;
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const did2 = (did) => [did >> 8, did & 0xff];

/** Refusals that tell a routine is known, only not in progress: wrong order, conditions, busy. */
const KNOWN = new Set([0x21, 0x22, 0x24]);

export class UnitChange {
  constructor(elm, tx, rx) {
    this.elm = elm;
    this.tx = tx;
    this.rx = rx;
    this.client = new UdsClient(elm, tx, rx);
  }

  async _ask(permit, ...payload) {
    const r = await this.elm.isoTp(this.tx, this.rx, bytesOf(...payload), 200, permit);
    if (r[0] === 0x7f) throw new Refused(r[2]);
    return r;
  }

  /** Runs `fn` in the extended session and always leaves it, also after Stop. */
  async _session(permit, fn) {
    await this._ask(permit, 0x10, 0x03);
    try {
      return await fn();
    } finally {
      await this.elm.shield(() => this.client._ask([0x10, 0x01])).catch((e) => this.elm.log.note(`leaving the session: ${e.message}`));
    }
  }

  /** VW's login: the unit names a number, and gets it back with the login code added. */
  async _login(permit, code) {
    if (code === null) return;
    const seed = (await this._ask(permit, 0x27, 0x03)).slice(2);
    if (seed.every((b) => b === 0)) return; // already open
    if (seed.length !== 4) throw new IoError("This module uses another kind of login than this page knows");
    const sum = (seed.reduce((n, b) => n * 256 + b, 0) + code) % 2 ** 32;
    try {
      await this._ask(permit, 0x27, 0x04, sum >>> 24, sum >>> 16, sum >>> 8, sum);
    } catch (e) {
      if (e instanceof Refused) e.login = true;
      throw e;
    }
  }

  /** Whether requests longer than a frame get through, tried with one that only reads. */
  async _canSendLong() {
    // A refusal is as good: it means the whole request arrived.
    const r = await this.elm.isoTp(this.tx, this.rx, bytesOf(...LONG_READ));
    return r.length > 0;
  }

  /** The date, and the workshop number the unit already has. Units without these fields don't miss them. */
  async _stamp(permit, now) {
    const optional = (e) => {
      if (!(e instanceof Refused)) throw e;
      this.elm.log.note(`stamp: ${e.message}`);
      return null;
    };
    const read = (did) => this.client.read(did).catch(optional);
    const valid = (d) => (d?.length === 6 && d.some((b) => b !== 0) ? d : null);
    const workshop = valid(await read(LAST_WORKSHOP)) || valid(await read(STAMP_WORKSHOP));
    await this._ask(permit, 0x2e, ...did2(STAMP_DATE), bcd(now.getFullYear() % 100), bcd(now.getMonth() + 1), bcd(now.getDate())).catch(optional);
    // Nothing but zeros would lock the unit's adaptations until somebody writes a real number.
    if (workshop) await this._ask(permit, 0x2e, ...did2(STAMP_WORKSHOP), ...workshop).catch(optional);
  }

  /**
   * Gives one identifier new data of the same length.
   *
   * @param expected what the data was when the change was decided on
   * @param keep     (before) stores the old data; nothing is written unless it returns true
   * @return the data read back afterwards
   */
  async write(did, expected, next, { code = null, keep, now = new Date() }) {
    const before = await this.client.read(did);
    if (!same(before, expected)) throw new IoError("The module holds something else than a moment ago. Read it again first.");
    if (next.length !== before.length) throw new IoError(`It has to stay ${before.length} bytes long`);
    if (same(next, before)) throw new IoError("Nothing to change");
    const permit = permitWrite(this.tx, did, next.length);
    if (!(await this._canSendLong())) throw new IoError("This adapter cannot send requests this long");
    // From the first write to the last read nobody can press Stop.
    return this.elm.shield(() =>
      this._session(permit, async () => {
        await this._login(permit, code);
        if (!keep(before)) throw new IoError("The old data could not be saved in this browser, so nothing was written");
        await this._stamp(permit, now);
        let doubt = null;
        try {
          await this._ask(permit, 0x2e, ...did2(did), ...next);
        } catch (e) {
          if (!(e instanceof NoAnswer)) throw e;
          doubt = e; // it may have arrived all the same
        }
        const after = await this.client.read(did).catch((e) => {
          throw new IoError(`It was sent, but could not be read back (${e.message}). Read it again before you do anything else.`);
        });
        if (same(after, next)) return after;
        if (same(after, before)) throw new IoError(`The module kept its old data${doubt ? `. ${doubt.message}` : ""}`);
        throw new IoError(`The module now holds ${hex(after, " ")}, which is neither the old nor the new data. Write the backup back.`);
      }),
    );
  }

  /** Whether the unit knows a routine. Asking for results starts nothing. */
  async _knows(permit, id) {
    try {
      await this._ask(permit, 0x31, 0x03, ...did2(id));
      return true;
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      if (e.code === 0x33) throw e;
      return KNOWN.has(e.code);
    }
  }

  /**
   * Starts a routine and follows it until it says it is over, `seconds` have gone, or somebody stops it.
   *
   * @param ids      every routine the job needs; none is started unless the unit knows them all
   * @param onStatus (bytes after the routine's number)
   */
  async routine(id, { ids = [id], code = null, seconds = 60, stoppable = true, onStatus = () => {} }) {
    const permit = permitRoutine(...ids);
    return this._session(permit, async () => {
      await this._login(permit, code);
      for (const x of ids) if (!(await this._knows(permit, x))) throw new NotReady(`This module does not know the function (${x}). Nothing was started.`);
      checkCancelled(this.elm.signal);
      const start = time.now();
      let last;
      let ended = false;
      try {
        last = (await this._ask(permit, 0x31, 0x01, ...did2(id))).slice(4);
        onStatus(last);
        while (time.now() - start < seconds * 1000) {
          await sleep(1000, this.elm.signal);
          try {
            last = (await this._ask(permit, 0x31, 0x03, ...did2(id))).slice(4);
          } catch (e) {
            if (!(e instanceof Refused)) throw e;
            await this.elm.isoTp(this.tx, this.rx, bytesOf(0x3e, 0x00)); // it does not tell; keep the session open
            continue;
          }
          onStatus(last);
          // The low half of the first byte says 1 while a routine runs.
          if (last.length && (last[0] & 0x0f) !== 1) {
            ended = true;
            break;
          }
        }
      } finally {
        if (!ended && stoppable) {
          await this.elm.shield(() => this._ask(permit, 0x31, 0x02, ...did2(id))).catch((e) => this.elm.log.note(`stopping: ${e.message}`));
        }
      }
      return { status: last, ended };
    });
  }

  /**
   * Which outputs the unit has, found by handing each one back to it. That moves nothing.
   *
   * @return how many more there are that want a login
   */
  async findOutputs(from, to, { onFound, onStep = () => {}, parked }) {
    const permit = permitOutputSearch();
    return this._session(permit, async () => {
      let silent = 0;
      let locked = 0;
      for (let did = from; did <= to; did++) {
        onStep(did);
        if ((did - from) % 128 === 0) {
          await parked();
          await this._ask(permit, 0x10, 0x03);
        }
        const m = await this.elm.fastRead(this.tx, this.rx, bytesOf(0x2f, ...did2(did), 0x00), 7, permit);
        if (!m) {
          if (++silent >= 4) throw new IoError("The module stopped answering. Turn the ignition off and on, then try a smaller part.");
          continue;
        }
        silent = 0;
        if (m[0] === 0x7f && (m[2] === 0x11 || m[2] === 0x7f)) throw new IoError("This module has no output tests");
        if (m[0] === 0x7f && m[2] === 0x33) locked++;
        if (m[0] === 0x6f) onFound(did);
      }
      return locked;
    });
  }

  /** Sets one output for some seconds, then always gives it back. */
  async output(did, state, seconds) {
    const permit = permitOutput(did);
    return this._session(permit, async () => {
      try {
        await this._ask(permit, 0x2f, ...did2(did), 0x03, ...state);
        for (let i = 0; i < seconds; i++) {
          await sleep(1000, this.elm.signal);
          await this.elm.isoTp(this.tx, this.rx, bytesOf(0x3e, 0x00));
        }
      } finally {
        await this.elm.shield(() => this._ask(permit, 0x2f, ...did2(did), 0x00)).catch((e) => this.elm.log.note(`giving it back: ${e.message}`));
      }
    });
  }
}
