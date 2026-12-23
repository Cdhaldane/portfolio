// node --test "src/Pages/Geo/**/*.test.mjs"  (npm run test:geo)
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildGraticule, buildLand, buildLines, buildSea, buildWalls, densifyRing, shareLinePoints, sliceLand, triangulate } from "./mesh.mjs";
import { named, world } from "./atlas.test-util.mjs";

const land = buildLand(world);
const DEG = 180 / Math.PI;

const onSphere = (positions, v) => {
  const lon = positions[v * 3];
  const lat = positions[v * 3 + 1];
  return [Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat)];
};

/** Twice the signed area of triangle i in the lon/lat plane (radians²). */
const planar = (i) => {
  const [a, b, c] = [land.indices[i], land.indices[i + 1], land.indices[i + 2]];
  return (
    (land.positions[b * 3] - land.positions[a * 3]) * (land.positions[c * 3 + 1] - land.positions[a * 3 + 1]) -
    (land.positions[c * 3] - land.positions[a * 3]) * (land.positions[b * 3 + 1] - land.positions[a * 3 + 1])
  );
};

/** Area of a place's triangles in the lon/lat plane, in square degrees. */
function meshArea(key) {
  const { iStart, iCount } = land.ranges.get(key);
  let sum = 0;
  for (let i = iStart; i < iStart + iCount; i += 3) sum += Math.abs(planar(i)) / 2;
  return sum * DEG * DEG;
}

/** Area of a place's rings in the lon/lat plane (outlines less holes), in square degrees. */
function ringsArea(place) {
  const shoelace = (ring) => {
    let sum = 0;
    const n = ring.length / 2;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      sum += ring[i * 2] * ring[j * 2 + 1] - ring[j * 2] * ring[i * 2 + 1];
    }
    return Math.abs(sum) / 2;
  };
  return place.polygons.reduce((total, poly) => total + shoelace(poly.rings[0]) - poly.rings.slice(1).reduce((s, r) => s + shoelace(r), 0), 0);
}

test("the land mesh is whole: every place has triangles, every index is its own", () => {
  assert.equal(land.ranges.size, world.places.length);
  assert.ok(land.positions.every(Number.isFinite));
  let v = 0;
  let i = 0;
  for (const p of world.places) {
    const r = land.ranges.get(p.key);
    assert.equal(r.vStart, v);
    assert.equal(r.iStart, i);
    assert.ok(r.iCount >= 3 && r.iCount % 3 === 0, `${p.name} has triangles`);
    for (let k = r.iStart; k < r.iStart + r.iCount; k++) {
      assert.ok(land.indices[k] >= r.vStart && land.indices[k] < r.vStart + r.vCount);
    }
    v += r.vCount;
    i += r.iCount;
  }
  assert.equal(v, land.positions.length / 3);
  assert.equal(i, land.indices.length);
});

// Measured in the lon/lat plane, where the mesh is built and clicks are resolved.
// (On the globe a few sliver triangles stand edge-on, so 3D areas would not add up.)
test("the triangles tile every place exactly: mesh area equals outline area", () => {
  for (const p of world.places) {
    const ratio = meshArea(p.key) / ringsArea(p);
    assert.ok(Math.abs(ratio - 1) < 2e-4, `${p.name} mesh/outline area is ${ratio.toFixed(6)}`);
  }
});

test("no triangle edge is long enough to cut through the globe", () => {
  for (let i = 0; i < land.indices.length; i += 3) {
    for (const [a, b] of [[0, 1], [1, 2], [2, 0]]) {
      const p = onSphere(land.positions, land.indices[i + a]);
      const q = onSphere(land.positions, land.indices[i + b]);
      assert.ok(Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) <= 0.0701);
    }
  }
});

test("splitting leaves no cracks: the mesh's open edges are exactly the outline", () => {
  for (const name of ["Russia", "South Africa", "Australia"]) {
    for (const polygon of named(name).polygons.slice(0, 2)) {
      const { tris } = triangulate(polygon);
      const uses = new Map();
      for (let t = 0; t < tris.length; t += 3) {
        for (const [a, b] of [[tris[t], tris[t + 1]], [tris[t + 1], tris[t + 2]], [tris[t + 2], tris[t]]]) {
          const key = `${Math.min(a, b)}:${Math.max(a, b)}`;
          uses.set(key, (uses.get(key) || 0) + 1);
        }
      }
      const counts = [...uses.values()];
      assert.ok(counts.every((c) => c === 1 || c === 2), `${name}: an edge belongs to one or two triangles`);
      const outline = polygon.rings.reduce((sum, ring) => sum + densifyRing(ring).length / 2, 0);
      assert.equal(counts.filter((c) => c === 1).length, outline, `${name}: open edges match its outline`);
    }
  }
});

test("triangles are wound counter-clockwise in lon/lat", () => {
  // Slack for slivers whose sign is lost when the buffers are stored as float32.
  let clockwise = 0;
  for (let i = 0; i < land.indices.length; i += 3) if (planar(i) < -1e-7) clockwise++;
  assert.equal(clockwise, 0);
});

test("a slice is one country's own little mesh, lifted", () => {
  const kenya = named("Kenya");
  const slice = sliceLand(land, kenya.key);
  const range = land.ranges.get(kenya.key);
  assert.equal(slice.positions.length, range.vCount * 3);
  assert.equal(slice.indices.length, range.iCount);
  assert.ok(slice.indices.every((i) => i < range.vCount));
  for (let v = 0; v < range.vCount; v++) {
    assert.equal(slice.positions[v * 3 + 2], 1);
    const lon = slice.positions[v * 3] * DEG;
    const lat = slice.positions[v * 3 + 1] * DEG;
    assert.ok(lon > 33 && lon < 42.5 && lat > -5.2 && lat < 5.6, "inside Kenya's box");
  }
});

test("walls run round every ring, bottom to top", () => {
  const p = named("South Africa"); // has a hole for Lesotho
  const walls = buildWalls(p);
  const points = p.polygons.reduce((sum, poly) => sum + poly.rings.reduce((s, r) => s + densifyRing(r).length / 2, 0), 0);
  assert.equal(walls.positions.length, points * 2 * 3);
  assert.equal(walls.indices.length, points * 6);
  assert.ok(walls.indices.every((i) => i < points * 2));
  for (let v = 0; v < points * 2; v++) assert.equal(walls.positions[v * 3 + 2], v % 2);
});

test("sharing line points draws the same lines from about half the vertices", () => {
  for (const flat of [buildLines(world.coasts), buildLines(world.borders), buildGraticule()]) {
    const { positions, indices } = shareLinePoints(flat);
    assert.equal(indices.length, flat.length / 3);
    assert.ok(positions.length < flat.length * 0.6, `${positions.length} of ${flat.length}`);
    let worst = 0;
    for (let i = 0; i < indices.length; i++) {
      for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs(positions[indices[i] * 3 + c] - flat[i * 3 + c]));
    }
    assert.ok(worst < 1e-6, `moved by ${worst}`);
  }
});

test("lines, graticule and sea are finite and fine-grained", () => {
  const borders = buildLines(world.borders);
  assert.ok(borders.length % 6 === 0 && borders.every(Number.isFinite));
  for (let s = 0; s < borders.length; s += 6) {
    assert.ok(Math.hypot(borders[s + 3] - borders[s], borders[s + 4] - borders[s + 1]) * DEG <= 1.5001);
  }
  // The 49th parallel is stored as a few long edges; it must be split to follow the curve.
  const long = densifyRing(Float64Array.from([-120, 49, -95, 49, -95, 30, -120, 30]));
  assert.equal(long.length / 2, 17 + 13 + 17 + 13);
  assert.ok(buildGraticule().every(Number.isFinite));
  const sea = buildSea(8, 4);
  assert.equal(sea.positions.length, 9 * 5 * 3);
  assert.equal(sea.indices.length, 8 * 4 * 6);
  assert.ok(sea.indices.every((i) => i < 45));
});
