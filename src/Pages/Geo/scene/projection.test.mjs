// node --test "src/Pages/Geo/**/*.test.mjs"  (npm run test:geo)
import { test } from "node:test";
import assert from "node:assert/strict";
import { PerspectiveCamera, Vector3 } from "three";
import * as shaders from "./shaders.mjs";
import {
  FOV,
  geoOnGlobe,
  geoOnMap,
  globeHomeAltitude,
  hitPlane,
  hitSphere,
  lonDelta,
  mapHomeAltitude,
  placeAt,
  unitAt,
  unitsPerPixel,
  wrapLon,
} from "./projection.mjs";

const RAD = Math.PI / 180;
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);

test("the view centre faces the camera, north is up, east is right", () => {
  const view = { lon: 40 * RAD, lat: -25 * RAD, flat: 0 };
  const c = unitAt(view.lon, view.lat, view);
  near(c[0], 0);
  near(c[1], 0);
  near(c[2], 1);
  assert.ok(unitAt(view.lon, view.lat + 0.1, view)[1] > 0);
  assert.ok(unitAt(view.lon + 0.1, view.lat, view)[0] > 0);
  for (const [lon, lat] of [[0, 0], [2.5, 1.2], [-3, -1.5]]) {
    const u = unitAt(lon, lat, view);
    near(Math.hypot(...u), 1);
  }
});

test("a point on the globe turns back into the same lon/lat", () => {
  for (const view of [{ lon: 0, lat: 0, flat: 0 }, { lon: 2.9, lat: 1.1, flat: 0 }, { lon: -1.3, lat: -0.9, flat: 0 }]) {
    for (const [lon, lat] of [[0.2, 0.3], [-2.4, -1.1], [3.0, 1.3], [view.lon, view.lat]]) {
      const p = unitAt(lon, lat, view);
      const [lon2, lat2] = geoOnGlobe(p[0], p[1], p[2], view);
      near(lonDelta(lon, lon2), 0, 1e-9);
      near(lat2, lat, 1e-9);
    }
  }
});

test("globe and map agree at the centre and blend in between", () => {
  const view = { lon: 0.5, lat: 0.2, flat: 0 };
  const onGlobe = placeAt(0.9, -0.3, 0.01, view);
  near(Math.hypot(...onGlobe), 1.01);
  const onMap = placeAt(0.9, -0.3, 0.01, { ...view, flat: 1 });
  assert.deepEqual(onMap.map((v) => +v.toFixed(12)), [0.4, -0.5, 0.01]);
  const half = placeAt(0.9, -0.3, 0.01, { ...view, flat: 0.5 });
  for (let i = 0; i < 3; i++) near(half[i], (onGlobe[i] + onMap[i]) / 2);
  // The surface at the centre of the picture is at z = 1 - flat, which is what the camera stands off from.
  near(placeAt(view.lon, view.lat, 0, { ...view, flat: 0.3 })[2], 0.7);
  assert.deepEqual(geoOnMap(0.4, -0.5, view), [0.9, -0.3]);
  assert.equal(geoOnMap(3, 0, view), null);
  assert.equal(geoOnMap(0, 1.5, view), null);
});

test("rays find the sphere and the plane", () => {
  near(hitSphere([0, 0, 4], [0, 0, -1]), 3);
  assert.equal(hitSphere([0, 2, 4], [0, 0, -1]), null);
  assert.equal(hitSphere([0, 0, 4], [0, 0, 1]), null);
  near(hitPlane([0, 0, 5], [0, 0.6, -0.8]), 6.25);
  assert.equal(hitPlane([0, 0, 5], [1, 0, 0]), null);
});

test("longitudes wrap", () => {
  near(wrapLon(Math.PI + 0.1), -Math.PI + 0.1);
  near(wrapLon(-7), -7 + 2 * Math.PI);
  near(lonDelta(3.1, -3.1), 2 * Math.PI - 6.2);
  near(lonDelta(-3.1, 3.1), 6.2 - 2 * Math.PI);
});

// The page asks for the globe to be r pixels across at (cx, cy). Check that the
// camera the scene builds really draws it there, with three's own projection.
test("the framed camera puts the globe where the page asked", () => {
  const W = 1200;
  const H = 800;
  const frame = { cx: 820, cy: 430, r: 260 };
  const alt = globeHomeAltitude(frame.r, H);
  const camera = new PerspectiveCamera(FOV, 1, 0.01, 120);
  camera.position.set(0, 0, 1 + alt);
  camera.setViewOffset(W, H, W / 2 - frame.cx, H / 2 - frame.cy, W, H);
  camera.updateMatrixWorld(true);
  const px = (x, y, z) => {
    const v = new Vector3(x, y, z).project(camera);
    return [((v.x + 1) / 2) * W, ((1 - v.y) / 2) * H];
  };
  const centre = px(0, 0, 0);
  near(centre[0], frame.cx, 1e-6);
  near(centre[1], frame.cy, 1e-6);
  // The outline is where a line of sight grazes the sphere: at z = 1/d, radius sqrt(1 - 1/d²).
  const d = 1 + alt;
  const rim = Math.sqrt(1 - 1 / (d * d));
  near(px(rim, 0, 1 / d)[0] - frame.cx, frame.r, 1e-6);
  near(frame.cy - px(0, rim, 1 / d)[1], frame.r, 1e-6);

  // And a click on that pixel comes back to the same place.
  const view = { lon: 0.7, lat: 0.3, flat: 0 };
  const target = unitAt(1.0, 0.1, view);
  const [sx, sy] = px(...target);
  const far = new Vector3((sx / W) * 2 - 1, -(sy / H) * 2 + 1, 0.5).unproject(camera);
  const o = camera.position.toArray();
  const dir = [far.x - o[0], far.y - o[1], far.z - o[2]];
  const len = Math.hypot(...dir);
  const ray = dir.map((v) => v / len);
  const t = hitSphere(o, ray);
  const [lon, lat] = geoOnGlobe(o[0] + ray[0] * t, o[1] + ray[1] * t, o[2] + ray[2] * t, view);
  near(lon, 1.0, 1e-6);
  near(lat, 0.1, 1e-6);
});

// On a reveal the camera leans back. The place it looks at must stay put on screen.
test("tilting the camera pivots about the middle of the picture", () => {
  const W = 390;
  const H = 844;
  const frame = { cx: 195, cy: 413, r: 183 };
  const alt = globeHomeAltitude(frame.r, H) * 0.3;
  for (const flat of [0, 1]) {
    const pivot = 1 - flat;
    const camera = new PerspectiveCamera(FOV, 1, 0.01, 120);
    camera.position.set(0, -Math.sin(0.62) * alt, pivot + Math.cos(0.62) * alt);
    camera.lookAt(0, 0, pivot);
    camera.setViewOffset(W, H, W / 2 - frame.cx, H / 2 - frame.cy, W, H);
    camera.updateMatrixWorld(true);
    const v = new Vector3(0, 0, pivot).project(camera);
    near(((v.x + 1) / 2) * W, frame.cx, 1e-6);
    near(((1 - v.y) / 2) * H, frame.cy, 1e-6);
    // North of the pivot is further up the screen, and something lifted off the surface rises.
    const north = new Vector3(0, 0.05, pivot).project(camera);
    assert.ok(north.y > v.y);
    const lifted = new Vector3(0, 0, pivot + 0.02).project(camera);
    assert.ok(lifted.y > v.y);
  }
});

test("the flat map's home altitude makes it 1.8 radii tall, and pixels map to radians", () => {
  const H = 900;
  const r = 300;
  const alt = mapHomeAltitude(r, H);
  near(Math.PI / unitsPerPixel(alt, H), 1.8 * r, 1e-6);
  near(unitsPerPixel(2, H) * 2, unitsPerPixel(4, H));
});

// GLSL cannot be compiled by node, but the easy mistakes can be caught as text.
// (The shaders were also type-checked with glslang while they were being written.)
test("shaders: balanced, no reserved words as names, every varying is paired", () => {
  const reserved = /\b(?:float|vec[234]|int|bool|mat[34])\s+(flat|smooth|sample|centroid|input|output|filter|common|active|half|fixed|texture|patch|layout|in|out)\b/;
  for (const [name, shader] of Object.entries(shaders)) {
    for (const stage of ["vertex", "fragment"]) {
      const src = shader[stage];
      assert.equal((src.match(/{/g) || []).length, (src.match(/}/g) || []).length, `${name}.${stage} braces`);
      assert.equal((src.match(/\(/g) || []).length, (src.match(/\)/g) || []).length, `${name}.${stage} parens`);
      assert.ok(/void main\(\)/.test(src), `${name}.${stage} has main`);
      assert.ok(!reserved.test(src), `${name}.${stage} uses a reserved word as a name`);
    }
    const varyings = (src) => [...src.matchAll(/varying\s+\w+\s+(\w+);/g)].map((m) => m[1]).sort();
    assert.deepEqual(varyings(shader.vertex), varyings(shader.fragment), `${name} varyings match`);
    assert.ok(/gl_Position\s*=/.test(shader.vertex), `${name} sets gl_Position`);
    assert.ok(/gl_FragColor\s*=/.test(shader.fragment), `${name} sets gl_FragColor`);
  }
});
