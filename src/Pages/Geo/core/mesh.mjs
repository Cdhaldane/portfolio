import { ShapeUtils, Vector2 } from "three";

/*
 * Turns the world's rings into buffers the scene can draw: one triangle mesh
 * for all land, line lists for borders, coasts and the graticule, a grid for
 * the sea, and side walls for a country that is being lifted out of the map.
 *
 * Every vertex is [lon, lat, z] in RADIANS, not a 3D position. The scene's
 * vertex shader places it, on the sphere or on the flat map or anywhere in
 * between, so one set of buffers serves both views (scene/globe.mjs). z is a
 * spare channel: 0 on the surface, 1 on the lifted top of a wall.
 *
 * Because the shader bends straight lon/lat edges round a sphere, long edges
 * are split here first: ring edges so borders follow their parallel, triangle
 * edges so a big country does not cut a flat chord through the globe.
 *
 * Pure typed arrays, checked headlessly in core/mesh.test.mjs.
 */

const RAD = Math.PI / 180;

/** Longest ring or line edge, in degrees of lon/lat, before it is split. */
const MAX_EDGE_DEG = 1.5;
/** Longest triangle edge as a chord of the unit sphere (about 4 degrees). */
const MAX_CHORD = 0.07;

/** Split the edges of a closed ring so none is longer than MAX_EDGE_DEG. */
export function densifyRing(ring, maxDeg = MAX_EDGE_DEG) {
  const n = ring.length / 2;
  const out = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const x0 = ring[i * 2];
    const y0 = ring[i * 2 + 1];
    const dx = ring[j * 2] - x0;
    const dy = ring[j * 2 + 1] - y0;
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) / maxDeg));
    for (let s = 0; s < steps; s++) out.push(x0 + (dx * s) / steps, y0 + (dy * s) / steps);
  }
  return out;
}

function chord(pts, a, b) {
  const la = pts[a * 2] * RAD;
  const pa = pts[a * 2 + 1] * RAD;
  const lb = pts[b * 2] * RAD;
  const pb = pts[b * 2 + 1] * RAD;
  const ca = Math.cos(pa);
  const cb = Math.cos(pb);
  return Math.hypot(ca * Math.cos(la) - cb * Math.cos(lb), ca * Math.sin(la) - cb * Math.sin(lb), Math.sin(pa) - Math.sin(pb));
}

/**
 * Triangulate one polygon (outer ring + holes) in lon/lat, then split long
 * triangle edges. Splitting is decided per edge, never per triangle, so two
 * triangles that share an edge always agree and no cracks open between them.
 * Returns { pts: [lon, lat, ...] in degrees, tris: [a, b, c, ...] }.
 */
export function triangulate(polygon) {
  const rings = polygon.rings.map((r) => densifyRing(r));
  const pts = [];
  const contours = rings.map((r) => {
    const contour = [];
    for (let i = 0; i < r.length; i += 2) {
      contour.push(new Vector2(r[i], r[i + 1]));
      pts.push(r[i], r[i + 1]);
    }
    return contour;
  });
  let tris = ShapeUtils.triangulateShape(contours[0], contours.slice(1)).flat();

  const mids = new Map();
  const midpoint = (a, b) => {
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    const key = lo * 4194304 + hi;
    let m = mids.get(key);
    if (m === undefined) {
      m = pts.length / 2;
      pts.push((pts[a * 2] + pts[b * 2]) / 2, (pts[a * 2 + 1] + pts[b * 2 + 1]) / 2);
      mids.set(key, m);
    }
    return m;
  };

  for (let pass = 0; pass < 12; pass++) {
    const next = [];
    let split = false;
    for (let t = 0; t < tris.length; t += 3) {
      const a = tris[t];
      const b = tris[t + 1];
      const c = tris[t + 2];
      const ab = chord(pts, a, b) > MAX_CHORD ? midpoint(a, b) : -1;
      const bc = chord(pts, b, c) > MAX_CHORD ? midpoint(b, c) : -1;
      const ca = chord(pts, c, a) > MAX_CHORD ? midpoint(c, a) : -1;
      const count = (ab >= 0) + (bc >= 0) + (ca >= 0);
      if (count === 0) {
        next.push(a, b, c);
        continue;
      }
      split = true;
      if (count === 3) {
        next.push(a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca);
      } else if (count === 1) {
        if (ab >= 0) next.push(a, ab, c, ab, b, c);
        else if (bc >= 0) next.push(a, b, bc, a, bc, c);
        else next.push(a, b, ca, ca, b, c);
      } else if (ca < 0) {
        next.push(ab, b, bc, a, ab, bc, a, bc, c);
      } else if (ab < 0) {
        next.push(bc, c, ca, b, bc, ca, b, ca, a);
      } else {
        next.push(ca, a, ab, c, ca, ab, c, ab, b);
      }
    }
    tris = next;
    if (!split) break;
  }

  // Wind every triangle counter-clockwise in lon/lat (outward on the globe).
  for (let t = 0; t < tris.length; t += 3) {
    const a = tris[t];
    const b = tris[t + 1];
    const c = tris[t + 2];
    const area =
      (pts[b * 2] - pts[a * 2]) * (pts[c * 2 + 1] - pts[a * 2 + 1]) -
      (pts[c * 2] - pts[a * 2]) * (pts[b * 2 + 1] - pts[a * 2 + 1]);
    if (area < 0) {
      tris[t + 1] = c;
      tris[t + 2] = b;
    }
  }
  return { pts, tris };
}

/**
 * All land as one indexed mesh. `ranges` maps a place key to the slice of
 * vertices and indices that belong to it, so the scene can colour or lift one
 * country without a second triangulation.
 */
export function buildLand(world) {
  const parts = [];
  const ranges = new Map();
  let vTotal = 0;
  let iTotal = 0;
  for (const place of world.places) {
    const range = { vStart: vTotal, vCount: 0, iStart: iTotal, iCount: 0 };
    for (const polygon of place.polygons) {
      const { pts, tris } = triangulate(polygon);
      parts.push({ pts, tris, vStart: vTotal });
      vTotal += pts.length / 2;
      iTotal += tris.length;
    }
    range.vCount = vTotal - range.vStart;
    range.iCount = iTotal - range.iStart;
    ranges.set(place.key, range);
  }
  const positions = new Float32Array(vTotal * 3);
  const indices = new Uint32Array(iTotal);
  let i = 0;
  for (const part of parts) {
    for (let v = 0; v < part.pts.length / 2; v++) {
      positions[(part.vStart + v) * 3] = part.pts[v * 2] * RAD;
      positions[(part.vStart + v) * 3 + 1] = part.pts[v * 2 + 1] * RAD;
    }
    for (const t of part.tris) indices[i++] = part.vStart + t;
  }
  return { positions, indices, ranges };
}

/** Flat segment pairs [lon0, lat0, lon1, lat1, ...] in degrees → line vertices in radians. */
export function buildLines(segments, maxDeg = MAX_EDGE_DEG) {
  const out = [];
  for (let s = 0; s < segments.length; s += 4) {
    const x0 = segments[s];
    const y0 = segments[s + 1];
    const dx = segments[s + 2] - x0;
    const dy = segments[s + 3] - y0;
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) / maxDeg));
    for (let k = 0; k < steps; k++) {
      out.push(
        (x0 + (dx * k) / steps) * RAD,
        (y0 + (dy * k) / steps) * RAD,
        0,
        (x0 + (dx * (k + 1)) / steps) * RAD,
        (y0 + (dy * (k + 1)) / steps) * RAD,
        0,
      );
    }
  }
  return Float32Array.from(out);
}

/** Two points closer than this (radians, about 6 m) are the same point of a line. */
const SAME_POINT = 1e-6;

/**
 * Segment pairs as an indexed line list: a segment that starts where the last
 * one ended shares that point instead of repeating it. Coasts and borders are
 * long chains, so this halves the vertices the phone's GPU has to place.
 */
export function shareLinePoints(flat) {
  const positions = new Float32Array(flat.length);
  const indices = new Uint32Array(flat.length / 3);
  let count = 0;
  for (let i = 0; i < indices.length; i++) {
    const at = i * 3;
    const prev = (count - 1) * 3;
    const chained =
      i % 2 === 0 &&
      count > 0 &&
      Math.abs(positions[prev] - flat[at]) < SAME_POINT &&
      Math.abs(positions[prev + 1] - flat[at + 1]) < SAME_POINT &&
      positions[prev + 2] === flat[at + 2];
    if (!chained) {
      positions.set(flat.subarray(at, at + 3), count * 3);
      count++;
    }
    indices[i] = count - 1;
  }
  return { positions: positions.slice(0, count * 3), indices };
}

/** Meridians and parallels every `step` degrees, as line vertices. */
export function buildGraticule(step = 15, detail = 3) {
  const segs = [];
  for (let lon = -180; lon < 180; lon += step) {
    for (let lat = -90 + step; lat < 90 - step; lat += detail) segs.push(lon, lat, lon, Math.min(lat + detail, 90 - step));
  }
  for (let lat = -90 + step; lat <= 90 - step; lat += step) {
    for (let lon = -180; lon < 180; lon += detail) segs.push(lon, lat, lon + detail, lat);
  }
  return buildLines(segs, 360);
}

/** The sea: a lon/lat grid over the whole map. */
export function buildSea(cols = 144, rows = 72) {
  const positions = new Float32Array((cols + 1) * (rows + 1) * 3);
  const indices = new Uint32Array(cols * rows * 6);
  let p = 0;
  for (let r = 0; r <= rows; r++) {
    for (let c = 0; c <= cols; c++) {
      positions[p++] = (-180 + (360 * c) / cols) * RAD;
      positions[p++] = (-90 + (180 * r) / rows) * RAD;
      positions[p++] = 0;
    }
  }
  let i = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const a = r * (cols + 1) + c;
      const b = a + 1;
      const d = a + cols + 1;
      const e = d + 1;
      indices[i++] = a;
      indices[i++] = b;
      indices[i++] = e;
      indices[i++] = a;
      indices[i++] = e;
      indices[i++] = d;
    }
  }
  return { positions, indices };
}

/** One country's slice of the land mesh as its own buffers, with z = 1 (the lifted top). */
export function sliceLand(land, key) {
  const range = land.ranges.get(key);
  const positions = new Float32Array(range.vCount * 3);
  for (let v = 0; v < range.vCount; v++) {
    positions[v * 3] = land.positions[(range.vStart + v) * 3];
    positions[v * 3 + 1] = land.positions[(range.vStart + v) * 3 + 1];
    positions[v * 3 + 2] = 1;
  }
  const indices = new Uint32Array(range.iCount);
  for (let i = 0; i < range.iCount; i++) indices[i] = land.indices[range.iStart + i] - range.vStart;
  return { positions, indices };
}

/** Side walls for a place: a strip round every ring from the surface (z 0) up to the lifted top (z 1). */
export function buildWalls(place) {
  const positions = [];
  const indices = [];
  for (const polygon of place.polygons) {
    for (const ring of polygon.rings) {
      const r = densifyRing(ring);
      const n = r.length / 2;
      const base = positions.length / 3;
      for (let i = 0; i < n; i++) {
        positions.push(r[i * 2] * RAD, r[i * 2 + 1] * RAD, 0, r[i * 2] * RAD, r[i * 2 + 1] * RAD, 1);
      }
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const a = base + i * 2;
        const b = base + j * 2;
        indices.push(a, b, b + 1, a, b + 1, a + 1);
      }
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}
