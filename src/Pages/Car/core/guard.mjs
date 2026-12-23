import { hex2 } from "./bytes.mjs";
import { BlockedRequest } from "./errors.mjs";

/*
 * The one gate every diagnostic request passes, whatever screen or transport it
 * comes from.
 *
 * The page reads and it clears fault codes. It never codes, adapts, flashes,
 * unlocks, resets a module or drives an actuator, so those services are not
 * merely unused: they are refused here. It is an allow list, so a service
 * nobody thought about is refused as well.
 */

/** Services that only read, or that only keep a connection open. */
const READ_ONLY = new Set([
  0x01, 0x02, 0x03, 0x05, 0x06, 0x07, 0x09, 0x0a, // OBD-II
  0x12, 0x13, 0x17, 0x18, 0x1a, 0x21, // KWP2000: freeze frame, faults, identification, values
  0x19, 0x22, // UDS: faults, data
  0x3e, // tester present
  0x20, 0x81, 0x82, // KWP2000: stop session, start and stop communication
]);

/** Session types: UDS default, and the plain diagnostic sessions of KWP2000. No extended, no programming. */
const SESSIONS = new Set([0x01, 0x81, 0x89]);

const OBD_CLEAR = 0x04;
const CLEAR = 0x14;
const SESSION = 0x10;

export const isClear = (payload) => payload[0] === OBD_CLEAR || payload[0] === CLEAR;

/** @param clearAllowed true only on the path behind the "clear codes" confirmation. */
export function check(payload, clearAllowed = false) {
  if (!payload || payload.length === 0) throw new BlockedRequest("Empty request");
  const sid = payload[0];
  if (READ_ONLY.has(sid)) return;
  if (sid === SESSION && payload.length === 2 && SESSIONS.has(payload[1])) return;
  if (isClear(payload)) {
    if (clearAllowed === true) return;
    throw new BlockedRequest("Clearing codes only works from the Clear button, after you confirm it");
  }
  throw new BlockedRequest(`Service ${hex2(sid)} is blocked: this page only reads, and clears fault codes`);
}

/*
 * What the terminal may tell the adapter: ask for its state, and address a unit
 * in the diagnostic range. Anything that changes protocol or formatting could
 * turn a harmless request into another one.
 */
const AT_ALLOWED = /^AT(RV|I|@1|DP|DPN|KW|CS|IGN|SH7[0-9A-F]{2})$/;

export function checkAt(command) {
  if (!AT_ALLOWED.test(command)) {
    throw new BlockedRequest("Only ATRV, ATI, AT@1, ATDP, ATDPN, ATKW, ATCS, ATIGN and ATSH 7xx work here");
  }
}
