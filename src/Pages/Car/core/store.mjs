import { parseRoute, routeKey } from "./cars.mjs";
import { time } from "./time.mjs";

/*
 * Everything the page keeps, all of it on this device: settings and scans in
 * localStorage, recordings in IndexedDB. Simulated scans never get here, and
 * simulated recordings are marked.
 */

const PREFIX = "twobay.";
const MAX_SCANS = 40;
/** How much of a drive is lost if the browser closes the page. */
const SAVE_EVERY_MS = 10_000;

export function memoryFiles() {
  const map = new Map();
  return {
    put: async (file) => void map.set(file.name, file),
    all: async () => [...map.values()],
    remove: async (name) => void map.delete(name),
  };
}

function databaseFiles() {
  let opening = null;
  const open = () => {
    opening ??= new Promise((resolve, reject) => {
      const r = indexedDB.open("twobay", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("files", { keyPath: "name" });
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    return opening;
  };
  const run = async (mode, fn) => {
    const db = await open();
    return new Promise((resolve, reject) => {
      const t = db.transaction("files", mode);
      const r = fn(t.objectStore("files"));
      t.oncomplete = () => resolve(r.result);
      t.onerror = t.onabort = () => reject(t.error);
    });
  };
  return {
    put: (file) => run("readwrite", (s) => s.put(file)),
    all: () => run("readonly", (s) => s.getAll()),
    remove: (name) => run("readwrite", (s) => s.delete(name)),
  };
}

/** Private windows may have no database. Then recordings last as long as the page does. */
function anyFiles() {
  const memory = memoryFiles();
  if (typeof indexedDB === "undefined") return memory;
  const database = databaseFiles();
  let use = database;
  const either = (name) => async (arg) => {
    try {
      return await use[name](arg);
    } catch {
      use = memory;
      return memory[name](arg);
    }
  };
  return { put: either("put"), all: either("all"), remove: either("remove") };
}

function anyStorage() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

const two = (n) => String(n).padStart(2, "0");
function fileStamp(d = new Date()) {
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
}

/** A file that grows line by line and is saved every few seconds on the way. */
class Recording {
  constructor(files, name) {
    this.files = files;
    this.name = name;
    this.at = Date.now();
    this.lines = [];
    this.saved = time.now();
  }

  text() {
    return `${this.lines.join("\n")}\n`;
  }

  line(s) {
    this.lines.push(s);
    if (time.now() - this.saved >= SAVE_EVERY_MS) this.save();
  }

  save() {
    this.saved = time.now();
    return this.files.put({ name: this.name, at: this.at, text: this.text() });
  }
}

export class Store {
  constructor({ storage = anyStorage(), files = anyFiles() } = {}) {
    this.storage = storage;
    this.files = files;
  }

  _get(key, fallback) {
    try {
      const text = this.storage?.getItem(PREFIX + key);
      return text == null ? fallback : JSON.parse(text);
    } catch {
      return fallback;
    }
  }

  /** Returns whether it was kept. Storage can be full, or closed to this page. */
  _put(key, value) {
    try {
      this.storage.setItem(PREFIX + key, JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  }

  get carId() {
    return this._get("car", "golf");
  }
  set carId(id) {
    this._put("car", id);
  }

  gauges(carId) {
    const keys = this._get(`gauges.${carId}`, null);
    return Array.isArray(keys) ? keys : null;
  }
  setGauges(carId, keys) {
    this._put(`gauges.${carId}`, keys);
  }

  getRoute(carId, id) {
    return parseRoute(this._get(`routes.${carId}`, {})?.[id]);
  }
  putRoute(carId, id, route) {
    this._put(`routes.${carId}`, { ...this._get(`routes.${carId}`, {}), [id]: routeKey(route) });
  }

  /** Units the search found, beyond the listed ones. */
  extraModules(carId) {
    return this._get(`extra.${carId}`, []).flatMap(([id, key, name]) => {
      const route = parseRoute(key);
      return route ? [{ id, name, routes: [route], onlyParked: false, hint: null }] : [];
    });
  }
  setExtraModules(carId, modules) {
    this._put(`extra.${carId}`, modules.map((m) => [m.id, routeKey(m.routes[0]), m.name]));
  }

  /** Newest first. */
  scans(carId) {
    const list = this._get(`scans.${carId}`, []);
    return Array.isArray(list) ? list.filter((r) => Array.isArray(r?.modules)) : [];
  }
  saveScan(report) {
    let list = [report, ...this.scans(report.carId)].sort((a, b) => b.at - a.at).slice(0, MAX_SCANS);
    // When the storage is full, the oldest scans make room.
    while (!this._put(`scans.${report.carId}`, list)) {
      if (list.length <= 1) return false;
      list = list.slice(0, Math.ceil(list.length / 2));
    }
    return true;
  }
  deleteScan(report) {
    this._put(`scans.${report.carId}`, this.scans(report.carId).filter((r) => r.at !== report.at));
  }

  /** What modules held before this page changed them, or when everything was saved. Newest first. */
  backups(carId) {
    const list = this._get(`backups.${carId}`, []);
    return Array.isArray(list) ? list.filter((b) => typeof b?.data === "string") : [];
  }
  /** Never makes room by dropping an old one: the oldest is often the factory's. */
  saveBackup(carId, backup) {
    const list = this.backups(carId);
    if (list.some((b) => b.unit === backup.unit && b.did === backup.did && b.data === backup.data)) return true;
    return this._put(`backups.${carId}`, [backup, ...list]);
  }

  /** Outputs that were found by asking, by unit: [[number, what it did]]. */
  outputs(carId, unit) {
    const list = this._get(`outputs.${carId}`, {})?.[unit];
    return Array.isArray(list) ? list : [];
  }
  setOutputs(carId, unit, list) {
    this._put(`outputs.${carId}`, { ...this._get(`outputs.${carId}`, {}), [unit]: list });
  }

  record(name, simulated, extension = "csv") {
    return new Recording(this.files, `${simulated ? "SIMULATED-" : ""}${name}-${fileStamp()}.${extension}`);
  }
  async recordings() {
    return (await this.files.all()).sort((a, b) => b.at - a.at);
  }
  deleteRecording(name) {
    return this.files.remove(name);
  }
}
