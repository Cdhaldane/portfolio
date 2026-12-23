/*
 * What can go wrong between the page and the car. Everything here except
 * BlockedRequest and Cancelled is an IoError: a fact about the adapter or the
 * car that a scan may note and carry on from. The other two never are.
 */

export class IoError extends Error {}

/** The connection to the adapter is gone (switched off, out of range, unplugged). */
export class LinkLost extends IoError {
  constructor(message = "Lost the connection to the adapter") {
    super(message);
  }
}

/** No control unit answered. */
export class NoAnswer extends IoError {
  constructor(message = "No answer") {
    super(message);
  }
}

/** The adapter could not use the bus at all. */
export class BusError extends IoError {}

/** The adapter itself did not react, or it restarted. It is set up again before the next request. */
export class AdapterTimeout extends IoError {}

/** The unit is there, but speaks KWP1281, which an ELM327 cannot do. */
export class SpeaksKwp1281 extends IoError {
  constructor() {
    super("Speaks KWP1281 on the K-line: needs a KKL or VCDS cable, not an ELM327");
  }
}

/** The car is moving, and this may only be done standing still. */
export class CarMoving extends IoError {
  constructor(speed) {
    super(`The car is moving (${speed} km/h). Stop first.`);
  }
}

/** The car is not in the state a test needs. The message says what to do. */
export class NotReady extends IoError {}

const REASONS = {
  0x10: "Refused",
  0x11: "Not supported (in this session)",
  0x7f: "Not supported (in this session)",
  0x12: "Not available on this unit",
  0x31: "Not available on this unit",
  0x13: "Wrong message length",
  0x21: "Busy, try again",
  0x22: "Conditions not met (engine running or car moving?)",
  0x24: "Refused: a step before this one is missing",
  0x33: "Needs a login",
  0x35: "Wrong login",
  0x36: "Too many wrong logins. Leave the ignition on for ten minutes before the next try",
  0x37: "Still locked after a wrong login. Leave the ignition on for ten minutes",
  0x72: "The unit could not store it",
  0x7e: "Not possible in this session",
};

/** The unit refused a request. */
export class Refused extends IoError {
  constructor(code) {
    super(REASONS[code] || `Refused (${(code & 0xff).toString(16).toUpperCase().padStart(2, "0")})`);
    this.code = code;
  }
}

/** Thrown when something tries to send a request this page does not allow. */
export class BlockedRequest extends Error {}

/** Somebody pressed Stop. */
export class Cancelled extends Error {
  constructor() {
    super("Stopped");
  }
}
