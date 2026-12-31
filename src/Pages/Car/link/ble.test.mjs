import assert from "node:assert/strict";
import { test } from "node:test";
import { CarLink, FAULTS, routeMemory } from "../core/carLink.mjs";
import { CAYENNE } from "../core/cars.mjs";
import { virtualClock } from "../core/clock.test-util.mjs";
import { Cancelled, IoError, LinkLost } from "../core/errors.mjs";
import { FaultText } from "../core/faultText.mjs";
import { SessionLog } from "../core/log.mjs";
import { time } from "../core/time.mjs";
import { BleTransport, pickAdapter } from "./ble.mjs";
import { SimTransport } from "./sim.mjs";

const uuid = (short) => `0000${short}-0000-1000-8000-00805f9b34fb`;

/** What Web Bluetooth shows of an adapter: the simulated one behind a pair of characteristics. */
function fakeDevice(car = "cayenne", { failures = 0, service = "fff0", notify = "fff1", write = "fff2", quick = true, busy = 0 } = {}) {
  const sim = new SimTransport(car);
  const writes = [];
  const device = new EventTarget();
  const notifying = Object.assign(new EventTarget(), {
    uuid: uuid(notify),
    properties: { notify: true },
    startNotifications: async () => {
      sim.incoming.push = (bytes) => {
        // A view into a larger buffer, as a browser may hand it out.
        const padded = new Uint8Array(bytes.length + 4);
        padded.set(bytes, 2);
        notifying.value = new DataView(padded.buffer, 2, bytes.length);
        notifying.dispatchEvent(new Event("characteristicvaluechanged"));
      };
    },
  });
  const send = async (chunk) => {
    if (busy-- > 0) throw Object.assign(new Error("GATT operation already in progress."), { name: "NetworkError" });
    if (!device.gatt.connected) throw Object.assign(new Error("GATT Server is disconnected."), { name: "NetworkError" });
    writes.push(chunk);
    sim.write(chunk);
  };
  const writing = { uuid: uuid(write), properties: quick ? { writeWithoutResponse: true, write: true } : { write: true } };
  writing[quick ? "writeValueWithoutResponse" : "writeValueWithResponse"] = send;
  const services = [
    { uuid: uuid("180a"), getCharacteristics: async () => [{ uuid: uuid("2a29"), properties: { read: true } }] },
    { uuid: uuid(service), getCharacteristics: async () => [notifying, writing] },
  ];
  Object.assign(device, {
    name: "VEEPEAK",
    writes,
    connects: 0,
    drop: () => {
      device.gatt.connected = false;
      device.dispatchEvent(new Event("gattserverdisconnected"));
    },
    gatt: {
      connected: false,
      connect: async () => {
        device.connects++;
        if (failures-- > 0) throw Object.assign(new Error("Connection attempt failed."), { name: "NetworkError" });
        device.gatt.connected = true;
        return { getPrimaryServices: async () => services };
      },
      disconnect: () => {
        device.gatt.connected = false;
      },
    },
  });
  return device;
}

const linkTo = (device) => new CarLink(new BleTransport(device, new SessionLog()), new SessionLog(), new FaultText(), routeMemory());
const brakes = CAYENNE.modules.filter((m) => m.id === "03");

test("reads the brakes through Bluetooth, 20 bytes at a time", async () => {
  const clock = virtualClock();
  const device = fakeDevice();
  const link = linkTo(device);
  await clock.run(link.open());
  assert.equal(link.label, "VEEPEAK");
  const [r] = await clock.run(link.scan(CAYENNE, brakes));
  assert.equal(r.state, FAULTS, JSON.stringify(r));
  assert.ok(device.writes.every((w) => w.length <= 20));
  link.close();
  assert.equal(device.gatt.connected, false);
});

test("the first attempts may fail, and a busy moment is waited out", async () => {
  const clock = virtualClock();
  const device = fakeDevice("golf", { failures: 2, busy: 3 });
  const link = linkTo(device);
  await clock.run(link.open());
  assert.equal(device.connects, 3);
  assert.ok((await clock.run(link.voltage())) > 13);
});

test("other adapters: known pairs, unknown pairs, and writing with an answer", async () => {
  for (const kind of [
    { service: "ffe0", notify: "ffe1", write: "ffe2" },
    { service: "18f0", notify: "2af0", write: "2af1", quick: false },
  ]) {
    const clock = virtualClock();
    const link = linkTo(fakeDevice("golf", kind));
    await clock.run(link.open());
    assert.ok((await clock.run(link.voltage())) > 13);
  }
});

test("an adapter that never answers ends in a plain sentence, and Stop works meanwhile", async () => {
  const clock = virtualClock();
  const device = fakeDevice();
  device.gatt.connect = () => new Promise(() => {});
  await assert.rejects(clock.run(linkTo(device).open()), (e) => e instanceof IoError && /plugged in/.test(e.message));
  const ctl = new AbortController();
  const opening = linkTo(device).withSignal(ctl.signal).open();
  opening.catch(() => {});
  await clock.advance(1000);
  ctl.abort();
  await assert.rejects(clock.run(opening), Cancelled);
  assert.ok(time.now() < 60_000);
});

test("a dropped connection is noticed while waiting and while writing", async () => {
  const clock = virtualClock();
  const device = fakeDevice("golf");
  const link = linkTo(device);
  await clock.run(link.open());
  const reading = link.voltage();
  reading.catch(() => {});
  device.drop();
  await assert.rejects(clock.run(reading), LinkLost);
  await assert.rejects(clock.run(link.voltage()), LinkLost);
});

test("what the browser says when no adapter was chosen", async () => {
  const saying = (name, message) =>
    Object.defineProperty(navigator, "bluetooth", {
      configurable: true,
      value: {
        requestDevice: async () => {
          throw Object.assign(new Error(message), { name });
        },
      },
    });
  saying("NotFoundError", "User cancelled the requestDevice() chooser.");
  assert.equal(await pickAdapter(), null);
  saying("NotFoundError", "Web Bluetooth API globally disabled.");
  const log = new SessionLog();
  await assert.rejects(pickAdapter(true, log), /switched off for websites/);
  assert.match(log.text(), /device list, everything: NotFoundError: Web Bluetooth API globally disabled\./);
  saying("NotFoundError", "Bluetooth adapter not available.");
  await assert.rejects(pickAdapter(), /Turn Bluetooth on/);
  saying("NotFoundError", "User denied the browser permission to scan for Bluetooth devices.");
  await assert.rejects(pickAdapter(), /no permission/);
  delete navigator.bluetooth;
  await assert.rejects(pickAdapter(), /Chrome/);
});
