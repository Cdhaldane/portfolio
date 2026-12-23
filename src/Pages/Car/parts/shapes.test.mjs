import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { CARS } from "../core/cars.mjs";
import { PIDS } from "../core/obd.mjs";
import { ICONS, SHAPES, arc, place, point, scaleOf, ticks, zones } from "./shapes.mjs";

test("a dial's numbers are round and enclose the range", () => {
  assert.deepEqual(scaleOf(0, 7000).marks, [0, 1000, 2000, 3000, 4000, 5000, 6000, 7000]);
  assert.deepEqual(scaleOf(-20, 130).marks, [-20, 0, 20, 40, 60, 80, 100, 120, 140]);
  assert.deepEqual(scaleOf(0.7, 1.3).marks, [0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3]);
  assert.deepEqual(scaleOf(10, 16).marks, [10, 11, 12, 13, 14, 15, 16]);
  for (const g of [...PIDS, ...CARS.flatMap((c) => c.signals)]) {
    if (g.hidden) continue;
    const s = scaleOf(g.low, g.high);
    assert.ok(s.low <= g.low + 1e-6 && s.high >= g.high - 1e-6 && s.steps >= 3 && s.steps <= 8, `${g.key}: ${s.marks}`);
    assert.ok(s.marks.every((m) => String(m).length <= 6), `${g.key}: ${s.marks}`);
  }
});

test("the needle stays on the dial", () => {
  const s = scaleOf(10, 16);
  assert.equal(place(s, 13), 0.5);
  assert.equal(place(s, 3), 0);
  assert.equal(place(s, 30), 1);
});

test("the red on a dial is where the rule says bad", () => {
  const s = scaleOf(10, 16);
  assert.deepEqual(zones(s, () => false), []);
  assert.deepEqual(zones(s, () => true), [[0, 1]]);
  const [low, high, ...more] = zones(s, (v) => v < 12 || v > 15);
  assert.equal(more.length, 0);
  assert.equal(low[0], 0);
  assert.ok(Math.abs(low[1] - 2 / 6) < 0.01);
  assert.ok(Math.abs(high[0] - 5 / 6) < 0.01);
  assert.equal(high[1], 1);
});

test("a dial opens downwards and is symmetrical", () => {
  assert.deepEqual(point(0.5, 80), [100, 20]);
  const [a, b] = [point(0, 80), point(1, 80)];
  assert.equal(a[1], b[1]);
  assert.ok(Math.abs(a[0] + b[0] - 200) < 0.2 && a[1] > 100);
  assert.equal(ticks(10, 80, 90, 5).split("M").length - 1, 8);
  assert.match(arc(0, 1, 90), / 1 1 /);
  assert.match(arc(0, 0.5, 90), / 0 1 /);
});

test("every car has a drawing and every job an icon", () => {
  for (const car of CARS) {
    assert.ok(SHAPES[car.id], car.id);
    for (const { job } of [...car.tasks, ...Object.values(car.services).flat()]) assert.ok(ICONS[job], job);
  }
});

/** The tokens of one car in the stylesheet. */
const css = readFileSync(new URL("../Car.css", import.meta.url), "utf8");
const tokens = (id) => Object.fromEntries([...css.split(`button)[data-car="${id}"] {`)[1].split("}")[0].matchAll(/--t-(\w+): (#\w{6})/g)].map((m) => [m[1], m[2]]));
const shared = Object.fromEntries([...css.matchAll(/--t-(bad|warn|good): (#\w{6})/g)].map((m) => [m[1], m[2]]));
const light = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05);

test("both clusters can be read in daylight", () => {
  const page = readFileSync(new URL("../Car.jsx", import.meta.url), "utf8");
  for (const { id } of CARS) {
    const t = { ...tokens(id), ...shared };
    for (const ink of ["text", "muted", "accent", "bad", "warn", "good"]) {
      for (const on of ["ground", "bar", "panel", "raised"]) assert.ok(contrast(t[ink], t[on]) >= 5.5, `${id}: ${ink} on ${on}`);
    }
    for (const fill of ["accent", "bad"]) assert.ok(contrast(t.ground, t[fill]) >= 7, `${id}: a button in ${fill}`);
    assert.ok(page.includes(`${id}: "${t.ground}"`), `${id}: the browser's bar has the ground's colour`);
  }
});
