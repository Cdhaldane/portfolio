import { hex2, u16 } from "./bytes.mjs";
import { BlockedRequest } from "./errors.mjs";

/*
 * The one gate every diagnostic request passes, whatever screen or transport it
 * comes from.
 *
 * Reading is always allowed. Everything else needs a permit: an object made for
 * one confirmed action, which lets through the requests of that action and
 * nothing more. It is an allow list, so a service nobody thought about is
 * refused, and the terminal, which never has a permit, stays read-only.
 *
 * Some things have no permit at all: flashing, erasing, writing memory, the
 * chassis number and other identities of a unit, the odometer, and any change to
 * the airbag unit or to what holds the immobiliser.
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

/** Airbag and keyless access, by CAN id and by VW address. Faults can be cleared there, nothing else. */
const LOCKED_IDS = new Set([0x715, 0x732]);
const LOCKED_ADDRESSES = new Set([0x05, 0x15, 0x25]);
const CLUSTER = 0x714;
/** Numbers below this are left alone as well: some units keep keys there. */
const SETTINGS = 0x0100;
/** Where clusters keep the distance driven. */
const ODOMETER = new Set([0x02bd, 0x2203, 0x22b8, 0x295a]);
/** From here on identifiers say what the unit is: part and serial numbers, chassis number, keys. */
const IDENTITY = 0xf000;
/** Two of them have to be written with a change: when it was made and by whom. */
export const STAMP_DATE = 0xf199;
export const STAMP_WORKSHOP = 0xf198;

export class Permit {
  /** @param allows (payload) => boolean */
  constructor(name, allows, everywhere = false) {
    this.name = name;
    this.allows = allows;
    this.everywhere = everywhere;
    Object.freeze(this);
  }
}

const is = (p, ...bytes) => p.length === bytes.length && bytes.every((b, i) => p[i] === b);
const starts = (p, ...bytes) => p.length >= bytes.length && bytes.every((b, i) => p[i] === b);
const two = (v) => [v >> 8, v & 0xff];

const extended = (p) => is(p, 0x10, 0x03);
const login = (p) => is(p, 0x27, 0x03) || (starts(p, 0x27, 0x04) && p.length === 6);

export const isClear = (p) => p[0] === 0x04 || p[0] === 0x14;

/** Behind the "clear codes" confirmation. The only one that also works on the locked units. */
export const CLEAR = new Permit("clear codes", isClear, true);

export const mayWrite = (tx, did) => did >= SETTINGS && did < IDENTITY && !(tx === CLUSTER && ODOMETER.has(did));

/** One identifier gets new data of a fixed length, with the login and the stamp that belong to it. */
export function permitWrite(tx, did, length) {
  if (!mayWrite(tx, did)) throw new BlockedRequest("This page does not change identities, keys or the odometer");
  return new Permit(
    "write",
    (p) =>
      extended(p) ||
      login(p) ||
      (starts(p, 0x2e, ...two(STAMP_DATE)) && p.length === 6) ||
      (starts(p, 0x2e, ...two(STAMP_WORKSHOP)) && p.length === 9) ||
      (starts(p, 0x2e, ...two(did)) && p.length === 3 + length),
  );
}

/** Starting, stopping and asking about these routines, without options. */
export function permitRoutine(...ids) {
  // Flashing and erasing are routines too, at 02xx and FFxx.
  if (ids.some((id) => id >> 8 === 0x02 || id >= IDENTITY)) throw new BlockedRequest("This routine belongs to flashing");
  return new Permit("routine", (p) => extended(p) || login(p) || (p[0] === 0x31 && p.length === 4 && p[1] >= 1 && p[1] <= 3 && ids.includes(u16(p, 2))));
}

/** "Take this output back", for every output: the answer tells whether there is one. Moves nothing. */
export const permitOutputSearch = () => new Permit("output search", (p) => extended(p) || (p[0] === 0x2f && p.length === 4 && p[3] === 0));

/** Setting one output, and giving it back. */
export const permitOutput = (did) =>
  new Permit("output test", (p) => extended(p) || (starts(p, 0x2f, ...two(did)) && ((p.length === 4 && p[3] === 0) || (p[3] === 3 && p.length <= 7))));

/** The output tests of a KWP2000 unit, which decides on its own what comes next. */
export const permitKwpOutputs = () =>
  new Permit("output test", (p) => is(p, 0x31, 0xb8, 0, 0) || is(p, 0x32, 0xb8, 1, 2) || [0xb8, 0xb9, 0xba].some((step) => is(p, 0x31, step, 1, 2)));

/** One basic settings group of a KWP2000 unit. */
export const permitKwpBasic = (group) =>
  new Permit("basic settings", (p) => is(p, 0x32, 0xb8, 0, group) || [0xb8, 0xba].some((step) => is(p, 0x31, step, 0, group)));

/** Whether this page may change anything on the unit behind a route. */
export function mayChange(route) {
  if (route.kind === "uds" || route.kind === "kwp") return !LOCKED_IDS.has(route.tx);
  if (route.kind === "tp20" || route.kind === "kline") return !LOCKED_ADDRESSES.has(route.address);
  return false;
}

/**
 * @param permit only on the path behind a confirmation
 * @param tx     the CAN id it goes to, where there is one
 */
export function check(payload, permit = null, tx = null) {
  if (!payload || payload.length === 0) throw new BlockedRequest("Empty request");
  const sid = payload[0];
  if (READ_ONLY.has(sid)) return;
  if (sid === 0x10 && payload.length === 2 && SESSIONS.has(payload[1])) return;
  if (permit instanceof Permit && permit.allows(payload)) {
    if (permit.everywhere || !LOCKED_IDS.has(tx)) return;
    throw new BlockedRequest("This page changes nothing on the airbag and keyless units");
  }
  throw new BlockedRequest(`Service ${hex2(sid)} is blocked here: it could change the car, and that needs your confirmation on its own screen`);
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
