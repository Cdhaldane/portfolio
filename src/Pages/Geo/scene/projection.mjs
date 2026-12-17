/*
 * Where a [lon, lat] lands in the scene, and back again. This is the same
 * arithmetic the vertex shader does (scene/shaders.mjs, `placeAt`), kept in
 * step by hand so that a click can be turned back into a place and a label can
 * be pinned to one. Pure maths, checked in scene/projection.test.mjs.
 *
 * The view is { lon, lat, flat }: the point of the Earth at the middle of the
 * picture, and how far the globe has unrolled (0 globe, 1 flat map). Angles
 * are radians.
 *
 * Globe: a unit sphere at the origin, turned so the view centre faces +z.
 * Map:   the plane z = 0, one unit per radian, the view centre at the origin.
 * The camera looks down -z from (0, 0, 1 - flat + altitude), so "altitude" is
 * the distance to the surface at the centre of the picture in both.
 */

export const FOV = 30;
export const TAN_HALF_FOV = Math.tan((FOV * Math.PI) / 360);

/** Unit vector of [lon, lat] on the turned globe. */
export function unitAt(lon, lat, view, out = [0, 0, 0]) {
  const dl = lon - view.lon;
  const cp = Math.cos(lat);
  const sp = Math.sin(lat);
  const c0 = Math.cos(view.lat);
  const s0 = Math.sin(view.lat);
  out[0] = cp * Math.sin(dl);
  out[1] = c0 * sp - s0 * cp * Math.cos(dl);
  out[2] = s0 * sp + c0 * cp * Math.cos(dl);
  return out;
}

/** Scene position of [lon, lat] at height h above the surface. */
export function placeAt(lon, lat, h, view, out = [0, 0, 0]) {
  unitAt(lon, lat, view, out);
  const f = view.flat;
  out[0] = out[0] * (1 + h) * (1 - f) + (lon - view.lon) * f;
  out[1] = out[1] * (1 + h) * (1 - f) + (lat - view.lat) * f;
  out[2] = out[2] * (1 + h) * (1 - f) + h * f;
  return out;
}

/** The [lon, lat] of a point on the turned unit sphere. */
export function geoOnGlobe(x, y, z, view) {
  const c0 = Math.cos(view.lat);
  const s0 = Math.sin(view.lat);
  const lat = Math.asin(Math.max(-1, Math.min(1, c0 * y + s0 * z)));
  const lon = view.lon + Math.atan2(x, c0 * z - s0 * y);
  return [wrapLon(lon), lat];
}

/** The [lon, lat] of a point on the map plane, or null off the edge of the map. */
export function geoOnMap(x, y, view) {
  const lon = view.lon + x;
  const lat = view.lat + y;
  if (Math.abs(lon) > Math.PI || Math.abs(lat) > Math.PI / 2) return null;
  return [lon, lat];
}

/** Nearest hit of a ray on the unit sphere, as a distance along it, or null. */
export function hitSphere(origin, dir) {
  const b = origin[0] * dir[0] + origin[1] * dir[1] + origin[2] * dir[2];
  const c = origin[0] * origin[0] + origin[1] * origin[1] + origin[2] * origin[2] - 1;
  const disc = b * b - c;
  if (disc < 0) return null;
  const t = -b - Math.sqrt(disc);
  return t > 0 ? t : null;
}

/** Hit of a ray on the plane z = 0, or null. */
export function hitPlane(origin, dir) {
  if (Math.abs(dir[2]) < 1e-9) return null;
  const t = -origin[2] / dir[2];
  return t > 0 ? t : null;
}

export const wrapLon = (lon) => {
  const turn = Math.PI * 2;
  return ((((lon + Math.PI) % turn) + turn) % turn) - Math.PI;
};

/** Shortest signed turn from one longitude to another. */
export const lonDelta = (from, to) => wrapLon(to - from);

/**
 * Altitude at which the globe's outline is `radius` pixels on a viewport
 * `height` pixels tall.
 */
export function globeHomeAltitude(radius, height) {
  const q = (radius * 2 * TAN_HALF_FOV) / height; // tan of the outline's half-angle
  return Math.sqrt(1 + 1 / (q * q)) - 1;
}

/** Altitude at which the flat map is 1.8 x `radius` pixels tall. */
export function mapHomeAltitude(radius, height) {
  return (Math.PI * height) / (3.6 * radius * TAN_HALF_FOV);
}

/** Scene units (radians of surface, at the picture's centre) per pixel. */
export const unitsPerPixel = (altitude, height) => (2 * altitude * TAN_HALF_FOV) / height;
