import { Cancelled, IoError, LinkLost } from "../core/errors.mjs";
import { Inbox, checkCancelled, sleep, time } from "../core/time.mjs";

/*
 * A Bluetooth LE adapter such as the Veepeak OBDCheck BLE, through Web
 * Bluetooth: a serial port made of two characteristics.
 *
 * Only Chrome and its relatives have Web Bluetooth, and only Bluetooth LE. An
 * adapter with classic Bluetooth alone never shows up here.
 */

const sig = (short) => `0000${short.toString(16).padStart(4, "0")}-0000-1000-8000-00805f9b34fb`;

/** Service, notifying and writing characteristic of the usual adapters. The Veepeak is the first. */
const KNOWN = [
  [sig(0xfff0), sig(0xfff1), sig(0xfff2)],
  [sig(0xffe0), sig(0xffe1), sig(0xffe1)],
  [sig(0x18f0), sig(0x2af0), sig(0x2af1)],
];

/** The browser hides every service that was not asked for up front. The last two are other serial modules. */
const SERVICES = [...KNOWN.map(([service]) => service), "e7810a71-73ae-499d-8c15-faa9aef0c3f2", "49535343-fe7d-4ae5-8fa9-9fafd205e455"];

const NAMES = ["VEEPEAK", "Veepeak", "veepeak", "OBD", "obd", "ELM", "V-LINK", "V-Link", "vLinker", "IOS-Vlink", "Android-Vlink", "Viecar", "VIECAR", "Carista", "Vgate"];

/** What fits into a packet without negotiating a larger size. */
const CHUNK = 20;

export const hasBluetooth = () => typeof navigator !== "undefined" && Boolean(navigator.bluetooth?.requestDevice);

/**
 * Opens the browser's own list of devices. Must run directly in a click. Returns null when it was closed
 * without choosing.
 *
 * @param all list everything nearby, for an adapter with an unusual name
 * @param log gets what the browser really said: the sentences shown for it are guesses at the cause
 */
export async function pickAdapter(all = false, log = null) {
  if (!hasBluetooth()) throw new IoError("This browser cannot use Bluetooth. Open the page in Chrome on Android, Windows or a Mac.");
  try {
    return await navigator.bluetooth.requestDevice(
      all
        ? { acceptAllDevices: true, optionalServices: SERVICES }
        : {
            filters: [...NAMES.map((namePrefix) => ({ namePrefix })), ...KNOWN.map(([service]) => ({ services: [service] }))],
            optionalServices: SERVICES,
          },
    );
  } catch (e) {
    log?.note(`device list${all ? ", everything" : ""}: ${e.name}: ${e.message}`);
    // Closing the list and having no Bluetooth at all come as the same error, told apart only by its text.
    if (/globally disabled|blocked|policy/i.test(e.message)) throw new IoError("Bluetooth is switched off for websites in this browser. On a company phone that is the company's setting.");
    if (/adapter not available|not supported|turned off/i.test(e.message)) throw new IoError("Turn Bluetooth on first.");
    if (/denied|permission/i.test(e.message)) throw new IoError("Chrome has no permission for nearby devices. Allow it in the phone's settings, under Chrome.");
    if (e.name === "NotFoundError") return null;
    throw new IoError(e.message || "The browser did not open its list of devices");
  }
}

/** The value of `promise`, unless it takes longer than `ms` or somebody presses Stop. */
function within(promise, ms, signal, message) {
  return new Promise((resolve, reject) => {
    const done = (settle) => (value) => {
      time.clearTimeout(id);
      signal?.removeEventListener("abort", stop);
      settle(value);
    };
    const stop = () => done(reject)(new Cancelled());
    const id = time.setTimeout(() => done(reject)(new IoError(message)), ms);
    signal?.addEventListener("abort", stop, { once: true });
    promise.then(done(resolve), (e) => done(reject)(new IoError(`${message} (${e.name || "error"})`)));
  });
}

const canNotify = (c) => c.properties.notify || c.properties.indicate;
const canWrite = (c) => c.properties.write || c.properties.writeWithoutResponse;

async function serialPort(services) {
  for (const [service, notifyId, writeId] of KNOWN) {
    const s = services.find((x) => x.uuid === service);
    if (!s) continue;
    const list = await s.getCharacteristics();
    const notify = list.find((c) => c.uuid === notifyId && canNotify(c));
    const write = list.find((c) => c.uuid === writeId && canWrite(c));
    if (notify && write) return { notify, write };
  }
  for (const s of services) {
    const list = await s.getCharacteristics().catch(() => []);
    const notify = list.find(canNotify);
    const write = list.find(canWrite);
    if (notify && write) return { notify, write };
  }
  return null;
}

export class BleTransport {
  /** @param device what pickAdapter returned. It can be used again for as long as the page is open. */
  constructor(device, log) {
    this.device = device;
    this.log = log;
    this.label = device.name || "Bluetooth adapter";
    this.simulated = false;
    this.incoming = new Inbox();
    this._ready = false;
    this._notify = null;
    this._write = null;
    this._onValue = (e) => {
      const v = e.target.value;
      this.incoming.push(new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength)));
    };
    this._onGone = () => {
      this.log.note("bluetooth: disconnected");
      if (this._ready) this.incoming.close();
    };
  }

  async open(signal) {
    this.device.addEventListener("gattserverdisconnected", this._onGone);
    let failure;
    // The first attempt often fails for no reason.
    for (let attempt = 1; attempt <= 3; attempt++) {
      checkCancelled(signal);
      try {
        await this._connect(signal);
        this._ready = true;
        return;
      } catch (e) {
        this._hangUp();
        if (!(e instanceof IoError)) throw e;
        this.log.note(`bluetooth: attempt ${attempt}: ${e.message}`);
        failure = e;
        await sleep(700, signal);
      }
    }
    throw failure;
  }

  async _connect(signal) {
    const server = await within(this.device.gatt.connect(), 12_000, signal, "The adapter did not answer. Is it plugged in, and not connected to another app?");
    await sleep(250, signal);
    const services = await within(server.getPrimaryServices(), 10_000, signal, "Could not read the adapter's services");
    const port = await within(serialPort(services), 10_000, signal, "Could not read the adapter's services");
    if (!port) throw new IoError("This device has no serial connection. Is it the OBD adapter?");
    this.log.note(`bluetooth: notify ${port.notify.uuid.slice(4, 8)}, write ${port.write.uuid.slice(4, 8)}`);
    this._notify = port.notify;
    this._write = port.write;
    port.notify.addEventListener("characteristicvaluechanged", this._onValue);
    await within(port.notify.startNotifications(), 5000, signal, "The adapter did not accept the connection");
  }

  async write(bytes) {
    for (let at = 0; at < bytes.length; at += CHUNK) {
      if (!this._ready || this.incoming.closed) throw new LinkLost();
      await this._send(bytes.slice(at, at + CHUNK));
    }
  }

  async _send(chunk) {
    const c = this._write;
    const quick = c.properties.writeWithoutResponse;
    for (let attempt = 1; ; attempt++) {
      try {
        // No signal here: half a command on its way to the adapter helps nobody.
        await within(quick ? c.writeValueWithoutResponse(chunk) : c.writeValueWithResponse(chunk), 3000, null, "The adapter does not take data any more");
        return;
      } catch (e) {
        if (attempt >= 5 || !this.device.gatt.connected) throw new LinkLost(e.message);
        await sleep(20); // the previous write is still on its way
      }
    }
  }

  _hangUp() {
    this._notify?.removeEventListener("characteristicvaluechanged", this._onValue);
    this._notify = null;
    this._write = null;
    try {
      this.device.gatt.disconnect();
    } catch {
      // It was not connected.
    }
  }

  close() {
    this._ready = false;
    this.incoming.close();
    this.device.removeEventListener("gattserverdisconnected", this._onGone);
    this._hangUp();
  }
}
