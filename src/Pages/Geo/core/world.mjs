import { feature, mesh, neighbors } from "topojson-client";
import { COUNTRIES, COUNTRY_BY_ID, TERRITORIES } from "../data/countries.mjs";

/*
 * The world as Geo plays on it: every shape in the atlas turned into a "place"
 * with its rings, a point to fly to, its neighbours and a map colour, plus the
 * border and coast lines. Pure data: no three.js, no DOM, so the node suite
 * can check it (core/world.test.mjs).
 *
 * Angles are degrees here, [lon, lat], as the atlas stores them. A ring is a
 * flat Float64Array [lon0, lat0, lon1, lat1, ...] without the closing repeat.
 * Rings are planar in lon/lat: the atlas already cuts shapes at the
 * antimeridian, so nothing wraps.
 */

export const EARTH_KM = 6371;
const RAD = Math.PI / 180;

/** Below this land area a country gets a tap ring, since its shape is a speck. */
export const MICRO_KM2 = 7000;

const MAP_COLOURS = 6;

/* ---------------------------------------------------------------- geometry -- */

function ringBox(ring) {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let i = 0; i < ring.length; i += 2) {
    if (ring[i] < x0) x0 = ring[i];
    if (ring[i] > x1) x1 = ring[i];
    if (ring[i + 1] < y0) y0 = ring[i + 1];
    if (ring[i + 1] > y1) y1 = ring[i + 1];
  }
  return [x0, y0, x1, y1];
}

/** Signed area of a ring on the sphere, in km². */
function ringArea(ring) {
  let sum = 0;
  const n = ring.length / 2;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    sum += (ring[j * 2] - ring[i * 2]) * RAD * (2 + Math.sin(ring[i * 2 + 1] * RAD) + Math.sin(ring[j * 2 + 1] * RAD));
  }
  return (sum * EARTH_KM * EARTH_KM) / 2;
}

function inRing(ring, x, y) {
  let inside = false;
  const n = ring.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = ring[i * 2];
    const yi = ring[i * 2 + 1];
    const xj = ring[j * 2];
    const yj = ring[j * 2 + 1];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function inPolygon(poly, x, y) {
  const b = poly.box;
  if (x < b[0] || x > b[2] || y < b[1] || y > b[3]) return false;
  if (!inRing(poly.rings[0], x, y)) return false;
  for (let h = 1; h < poly.rings.length; h++) if (inRing(poly.rings[h], x, y)) return false;
  return true;
}

/*
 * The atlas is spherical: a ring may step across the antimeridian (Russia,
 * Fiji), and Antarctica is a ring right round the pole. Both are nonsense on a
 * flat lon/lat plane, where the rest of this file works. So each atlas ring is
 * unwrapped (longitudes made continuous, running past 180 if need be), closed
 * through the pole if it circles one, then cut at the map's edges; the pieces
 * beyond an edge are slid back in on the far side.
 */
const lonStep = (from, to) => {
  const d = to - from;
  return d > 180 ? d - 360 : d < -180 ? d + 360 : d;
};

/** Sutherland–Hodgman against one meridian: keep x <= c (left) or x >= c. */
function clipAt(pts, c, left) {
  const inside = (p) => (left ? p[0] <= c : p[0] >= c);
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    const pIn = inside(p);
    if (pIn) out.push(p);
    if (pIn !== inside(q)) out.push([c, p[1] + ((q[1] - p[1]) * (c - p[0])) / (q[0] - p[0])]);
  }
  return out;
}

function flatten(pts, shift) {
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    if (Math.abs(p[0] - q[0]) < 1e-9 && Math.abs(p[1] - q[1]) < 1e-9) continue; // drop repeats
    out.push(p[0] + shift, p[1]);
  }
  return out.length >= 6 ? Float64Array.from(out) : null;
}

/** One atlas ring → the planar rings it becomes. `polar` marks a ring that circled a pole. */
function planarRings(coords) {
  const n = coords.length - 1; // GeoJSON repeats the first point
  if (n < 3) return { rings: [], polar: false };
  let pts = [[coords[0][0], coords[0][1]]];
  let x = coords[0][0];
  let lo = x;
  let hi = x;
  for (let i = 1; i < n; i++) {
    x += lonStep(coords[i - 1][0], coords[i][0]);
    pts.push([x, coords[i][1]]);
    if (x < lo) lo = x;
    if (x > hi) hi = x;
  }
  const turn = x + lonStep(coords[n - 1][0], coords[0][0]) - coords[0][0];
  const polar = Math.abs(turn) > 180;
  if (polar) {
    // A ring that hugs the pole itself is the atlas's bookkeeping, not land.
    if (pts.every((p) => Math.abs(p[1]) > 89.9)) return { rings: [], polar: true };
    const pole = pts[0][1] < 0 ? -90 : 90;
    const end = pts[0][0] + turn;
    pts = [...pts, [end, pts[0][1]], [end, pole], [pts[0][0], pole]];
    lo = Math.min(lo, end);
    hi = Math.max(hi, end);
  }
  if (lo >= -180 && hi <= 180) return { rings: [flatten(pts, 0)].filter(Boolean), polar };
  const pieces = [
    flatten(clipAt(clipAt(pts, 180, true), -180, false), 0),
    flatten(clipAt(pts, 180, false), -360),
    flatten(clipAt(pts, -180, true), 360),
  ];
  return { rings: pieces.filter(Boolean), polar };
}

/** One atlas polygon (outer ring + holes) → planar polygons { rings, box, area }. */
function polygonsOf(coords) {
  const outers = [];
  const holes = [];
  coords.forEach((ringCoords, i) => {
    const { rings, polar } = planarRings(ringCoords);
    for (const ring of rings) (i === 0 || polar ? outers : holes).push(ring);
  });
  const polygons = outers.map((ring) => ({ rings: [ring], box: ringBox(ring), area: Math.abs(ringArea(ring)) }));
  for (const hole of holes) {
    const home = polygons.find((p) => inRing(p.rings[0], hole[0], hole[1]));
    if (!home) continue;
    home.rings.push(hole);
    home.area = Math.max(0, home.area - Math.abs(ringArea(hole)));
  }
  return polygons.filter((p) => p.area > 0);
}

/** A point inside the polygon: its centroid, or the middle of its widest run at that latitude. */
function interiorPoint(poly) {
  const ring = poly.rings[0];
  const n = ring.length / 2;
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const cross = ring[i * 2] * ring[j * 2 + 1] - ring[j * 2] * ring[i * 2 + 1];
    a += cross;
    cx += (ring[i * 2] + ring[j * 2]) * cross;
    cy += (ring[i * 2 + 1] + ring[j * 2 + 1]) * cross;
  }
  if (Math.abs(a) < 1e-12) return [(poly.box[0] + poly.box[2]) / 2, (poly.box[1] + poly.box[3]) / 2];
  cx /= 3 * a;
  cy /= 3 * a;
  if (inPolygon(poly, cx, cy)) return [cx, cy];

  const xs = [];
  for (const r of poly.rings) {
    const m = r.length / 2;
    for (let i = 0, j = m - 1; i < m; j = i++) {
      const yi = r[i * 2 + 1];
      const yj = r[j * 2 + 1];
      if ((yi > cy) !== (yj > cy)) xs.push(((r[j * 2] - r[i * 2]) * (cy - yi)) / (yj - yi) + r[i * 2]);
    }
  }
  xs.sort((p, q) => p - q);
  let best = null;
  for (let i = 0; i + 1 < xs.length; i += 2) {
    if (!best || xs[i + 1] - xs[i] > best[1] - best[0]) best = [xs[i], xs[i + 1]];
  }
  return best ? [(best[0] + best[1]) / 2, cy] : [cx, cy];
}

/** Up to `count` boundary points, spread over the polygons by their size. */
function boundarySample(polygons, count) {
  const total = polygons.reduce((s, p) => s + p.rings[0].length / 2, 0);
  const out = [];
  for (const p of polygons) {
    const ring = p.rings[0];
    const n = ring.length / 2;
    const take = Math.max(1, Math.round((count * n) / total));
    for (let k = 0; k < take; k++) {
      const i = Math.floor((k * n) / take);
      out.push([ring[i * 2], ring[i * 2 + 1]]);
    }
  }
  return out;
}

/** Great-circle distance in km between two [lon, lat] points. */
export function distanceKm(a, b) {
  const dLat = (b[1] - a[1]) * RAD;
  const dLon = (b[0] - a[0]) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * RAD) * Math.cos(b[1] * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Initial compass bearing from a to b, degrees clockwise from north. */
export function bearingDeg(a, b) {
  const p1 = a[1] * RAD;
  const p2 = b[1] * RAD;
  const dl = (b[0] - a[0]) * RAD;
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return (Math.atan2(y, x) / RAD + 360) % 360;
}

const COMPASS = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"];
export const compassOf = (deg) => COMPASS[Math.round(deg / 45) % 8];

/* ------------------------------------------------------------------- build -- */

/** A small ring around a point, for a country the atlas has no shape for. */
function dot([lon, lat], r = 0.05, sides = 10) {
  const ring = [];
  for (let i = 0; i <= sides; i++) {
    const t = (-i / sides) * Math.PI * 2;
    ring.push([lon + (Math.cos(t) * r) / Math.cos(lat * RAD), lat + Math.sin(t) * r]);
  }
  return [ring];
}

/** Lines of a topojson mesh as flat segment pairs, minus the atlas's own cuts. */
function segments(multiLine) {
  const out = [];
  for (const line of multiLine.coordinates) {
    for (let i = 0; i + 1 < line.length; i++) {
      const [x0, y0] = line[i];
      const [x, y1] = line[i + 1];
      // The ring the atlas runs round the south pole is not a coast.
      if (y0 < -89.9 || y1 < -89.9) continue;
      // A step across the antimeridian is a short hop, not a line round the world.
      out.push(x0, y0, x0 + lonStep(x0, x), y1);
    }
  }
  return Float64Array.from(out);
}

/**
 * Build the world from the world-atlas countries topology.
 * Returns { places, byKey, quiz, borders, coasts }.
 */
export function buildWorld(topology) {
  const object = topology.objects.countries;
  const shapes = object.geometries;
  const features = feature(topology, object).features;

  // Which place each atlas shape belongs to.
  const keyOf = (shape) => {
    const name = shape.properties.name;
    const t = TERRITORIES[name];
    if (t?.into) return t.into;
    if (t) return `t:${name}`;
    if (name === "Kosovo") return "XK";
    return shape.id;
  };

  const byKey = new Map();
  const place = (key) => {
    if (!byKey.has(key)) {
      const country = COUNTRY_BY_ID.get(key) || null;
      byKey.set(key, { key, country, quiz: Boolean(country), polygons: [], neighbors: new Set() });
    }
    return byKey.get(key);
  };

  const owner = new Map();
  shapes.forEach((shape, i) => {
    const key = keyOf(shape);
    owner.set(shape, key);
    const p = place(key);
    if (!p.quiz) {
      const t = TERRITORIES[shape.properties.name] || {};
      p.name = t.name || shape.properties.name;
      p.of = t.of || null;
      p.note = t.note || null;
    }
    const g = features[i].geometry;
    if (!g) return;
    const polys = g.type === "Polygon" ? [g.coordinates] : g.coordinates;
    for (const coords of polys) p.polygons.push(...polygonsOf(coords));
  });

  // Countries on the list that the atlas leaves out get a dot at their capital.
  for (const c of COUNTRIES) {
    const p = place(c.id);
    if (!p.polygons.length) {
      p.polygons.push(...polygonsOf(dot(c.capitalAt)));
      p.synthetic = true;
    }
  }

  const near = neighbors(shapes);
  shapes.forEach((shape, i) => {
    const a = owner.get(shape);
    for (const j of near[i]) {
      const b = owner.get(shapes[j]);
      if (a !== b) {
        byKey.get(a).neighbors.add(b);
        byKey.get(b).neighbors.add(a);
      }
    }
  });

  const places = [...byKey.values()];
  for (const p of places) {
    if (p.quiz) p.name = p.country.name;
    p.polygons.sort((a, b) => b.area - a.area);
    p.area = p.polygons.reduce((s, poly) => s + poly.area, 0);
    p.micro = p.quiz && (p.synthetic || p.area < MICRO_KM2);
    const main = p.polygons[0];
    p.at = p.micro ? p.country.capitalAt : interiorPoint(main);
    const [x0, y0, x1, y1] = main.box;
    p.span = Math.max((x1 - x0) * Math.cos(p.at[1] * RAD), y1 - y0);
    p.sample = boundarySample(p.polygons, 72);
  }

  // Greedy map colouring, most-connected first, so neighbours never match.
  const order = [...places].sort((a, b) => b.neighbors.size - a.neighbors.size || (a.key < b.key ? -1 : 1));
  order.forEach((p, n) => {
    const used = new Set([...p.neighbors].map((k) => byKey.get(k).colour));
    let c = n % MAP_COLOURS;
    for (let tries = 0; tries < MAP_COLOURS && used.has(c); tries++) c = (c + 1) % MAP_COLOURS;
    p.colour = c;
  });

  const borders = segments(mesh(topology, object, (a, b) => a !== b && owner.get(a) !== owner.get(b)));
  const coasts = segments(mesh(topology, object, (a, b) => a === b));

  return { places, byKey, quiz: places.filter((p) => p.quiz), borders, coasts };
}

/* ------------------------------------------------------------------ lookup -- */

/** The place whose land holds [lon, lat], or null over water. */
export function locate(world, lon, lat) {
  let hit = null;
  for (const p of world.places) {
    for (const poly of p.polygons) {
      if (inPolygon(poly, lon, lat)) {
        if (!hit || p.area < hit.area) hit = p;
        break;
      }
    }
  }
  return hit;
}

/**
 * How far apart two places are, edge to edge, and which way to go.
 * { touching, km, bearing, compass }. Edge distance is sampled, so it is
 * rounded for display rather than quoted to the kilometre.
 */
export function between(world, fromKey, toKey) {
  const a = world.byKey.get(fromKey);
  const b = world.byKey.get(toKey);
  const bearing = bearingDeg(a.at, b.at);
  const base = { bearing, compass: compassOf(bearing) };
  if (a.neighbors.has(toKey)) return { ...base, touching: true, km: 0 };
  let km = Infinity;
  for (const p of a.sample) for (const q of b.sample) km = Math.min(km, distanceKm(p, q));
  return { ...base, touching: false, km };
}

/** Round a distance the way a person would say it. */
export function roundKm(km) {
  const step = km < 100 ? 10 : km < 1000 ? 50 : 100;
  return Math.max(step, Math.round(km / step) * step);
}
