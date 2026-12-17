/*
 * Geo's shaders. Every drawable carries [lon, lat, z] in its `position`
 * attribute (core/mesh.mjs) and HEAD places it: on the globe, on the flat map,
 * or part-way while one unrolls into the other. `uFlat` is that blend.
 *
 * Height above the surface is uBase + position.z * uLift: uBase stacks the
 * layers (sea under land under borders) so they never fight for depth, and
 * uLift raises whatever has z = 1, which is how a country lifts out of the map.
 *
 * placeAt() here and placeAt() in projection.mjs are the same sums and must
 * stay that way: one draws, the other turns a click back into a place.
 *
 * Colours are passed and written as plain sRGB with no conversion step, so a
 * hex here is the hex on screen.
 */

const HEAD = /* glsl */ `
uniform vec2 uCenter;
uniform float uFlat;
uniform float uBase;
uniform float uLift;

vec3 unitAt(vec2 ll) {
  float dl = ll.x - uCenter.x;
  float cp = cos(ll.y);
  float sp = sin(ll.y);
  float c0 = cos(uCenter.y);
  float s0 = sin(uCenter.y);
  return vec3(cp * sin(dl), c0 * sp - s0 * cp * cos(dl), s0 * sp + c0 * cp * cos(dl));
}

vec3 placeAt(vec2 ll, float h) {
  vec3 onGlobe = unitAt(ll) * (1.0 + h);
  vec3 onMap = vec3(ll.x - uCenter.x, ll.y - uCenter.y, h);
  return mix(onGlobe, onMap, uFlat);
}

// Soft light from over the viewer's left shoulder; none on the flat map.
float shadeAt(vec2 ll) {
  float lit = dot(unitAt(ll), normalize(vec3(-0.42, 0.55, 0.72)));
  return mix(0.64 + 0.36 * smoothstep(-0.3, 0.8, lit), 1.0, uFlat);
}

vec4 project(vec3 p) {
  return projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}
`;

export const land = {
  vertex: /* glsl */ `${HEAD}
attribute vec3 tint;
varying vec3 vTint;
void main() {
  vTint = tint * shadeAt(position.xy);
  gl_Position = project(placeAt(position.xy, uBase + position.z * uLift));
}`,
  fragment: /* glsl */ `
varying vec3 vTint;
void main() {
  gl_FragColor = vec4(vTint, 1.0);
}`,
};

export const sea = {
  vertex: /* glsl */ `${HEAD}
varying float vShade;
varying float vRim;
void main() {
  vShade = shadeAt(position.xy);
  float facing = clamp(unitAt(position.xy).z, 0.0, 1.0);
  vRim = pow(1.0 - facing, 3.0) * (1.0 - uFlat) * (1.0 - uFlat);
  gl_Position = project(placeAt(position.xy, uBase));
}`,
  fragment: /* glsl */ `
uniform vec3 uDeep;
uniform vec3 uShallow;
uniform vec3 uRim;
varying float vShade;
varying float vRim;
void main() {
  vec3 c = mix(uDeep, uShallow, smoothstep(0.64, 1.0, vShade));
  gl_FragColor = vec4(c + uRim * vRim, 1.0);
}`,
};

/** Borders, coasts, the graticule and the pin's stem. */
export const line = {
  vertex: /* glsl */ `${HEAD}
void main() {
  gl_Position = project(placeAt(position.xy, uBase + position.z * uLift));
}`,
  fragment: /* glsl */ `
uniform vec3 uColor;
uniform float uOpacity;
void main() {
  gl_FragColor = vec4(uColor, uOpacity);
}`,
};

/** A highlighted country: its lifted top (uWall 0) and its side walls (uWall 1). */
export const fill = {
  vertex: /* glsl */ `${HEAD}
varying float vShade;
varying float vTop;
void main() {
  vShade = shadeAt(position.xy);
  vTop = position.z;
  gl_Position = project(placeAt(position.xy, uBase + position.z * uLift));
}`,
  fragment: /* glsl */ `
uniform vec3 uColor;
uniform float uOpacity;
uniform float uWall;
varying float vShade;
varying float vTop;
void main() {
  float side = mix(1.0, 0.5 + 0.28 * vTop, uWall);
  gl_FragColor = vec4(uColor * vShade * side, uOpacity);
}`,
};

/** Tap rings over the countries too small to hit. aState picks the colour. */
export const marker = {
  vertex: /* glsl */ `${HEAD}
attribute float aState;
uniform float uPixel;
uniform float uSize;
varying float vState;
void main() {
  vState = aState;
  gl_Position = project(placeAt(position.xy, uBase));
  gl_PointSize = uSize * uPixel * (aState > 2.5 ? 1.4 : 1.0);
}`,
  fragment: /* glsl */ `
uniform vec3 uIdle;
uniform vec3 uHover;
uniform vec3 uWrong;
uniform vec3 uGood;
uniform vec3 uReveal;
varying float vState;
void main() {
  float d = length(gl_PointCoord - vec2(0.5)) * 2.0;
  float ring = smoothstep(0.5, 0.62, d) * (1.0 - smoothstep(0.84, 0.98, d));
  float core = 1.0 - smoothstep(0.1, 0.26, d);
  vec3 c = uIdle;
  float a = 0.8;
  if (vState < -0.5) {
    a = 0.2;
  } else if (vState > 3.5) {
    c = uReveal;
    a = 1.0;
  } else if (vState > 2.5) {
    c = uGood;
    a = 1.0;
  } else if (vState > 1.5) {
    c = uWrong;
    a = 1.0;
  } else if (vState > 0.5) {
    c = uHover;
    a = 1.0;
  }
  float alpha = max(ring, core * 0.85) * a;
  if (alpha < 0.02) discard;
  gl_FragColor = vec4(c, alpha);
}`,
};

/** The head of the capital pin. */
export const pinHead = {
  vertex: /* glsl */ `${HEAD}
uniform float uPixel;
uniform float uSize;
void main() {
  gl_Position = project(placeAt(position.xy, uBase + position.z * uLift));
  gl_PointSize = uSize * uPixel;
}`,
  fragment: /* glsl */ `
uniform vec3 uColor;
uniform float uOpacity;
void main() {
  float d = length(gl_PointCoord - vec2(0.5)) * 2.0;
  float a = (1.0 - smoothstep(0.72, 1.0, d)) * uOpacity;
  if (a < 0.02) discard;
  gl_FragColor = vec4(mix(vec3(1.0), uColor, smoothstep(0.28, 0.5, d)), a);
}`,
};

/*
 * Confetti from a point on the map. Each spark flies out along the ground and
 * up, slows, and falls back; uAge is seconds since the burst.
 */
export const burst = {
  vertex: /* glsl */ `${HEAD}
attribute vec3 aVel;
attribute vec3 aTint;
attribute float aSeed;
uniform vec2 uOrigin;
uniform float uAge;
uniform float uLife;
uniform float uSpread;
uniform float uPixel;
varying vec3 vTint;
varying float vAlpha;
void main() {
  float reach = (1.0 - exp(-2.4 * uAge)) / 2.4;
  vec2 along = aVel.xy * reach * uSpread;
  float up = max(0.0, aVel.z * reach * uSpread - 0.9 * uSpread * uAge * uAge);
  vec2 ll = uOrigin + vec2(along.x / max(cos(uOrigin.y), 0.2), along.y);
  float life = clamp(uAge / uLife, 0.0, 1.0);
  vTint = aTint;
  vAlpha = 1.0 - smoothstep(0.5, 1.0, life);
  gl_Position = project(placeAt(ll, uBase + up));
  gl_PointSize = uPixel * mix(8.0, 3.0, life) * (0.55 + aSeed);
}`,
  fragment: /* glsl */ `
varying vec3 vTint;
varying float vAlpha;
void main() {
  float d = length(gl_PointCoord - vec2(0.5)) * 2.0;
  float a = (1.0 - smoothstep(0.55, 1.0, d)) * vAlpha;
  if (a < 0.02) discard;
  gl_FragColor = vec4(vTint, a);
}`,
};

/** Background stars. These are real positions, far behind the globe. */
export const stars = {
  vertex: /* glsl */ `
attribute float aSize;
uniform float uPixel;
uniform vec2 uDrift;
varying float vGlow;
void main() {
  vec3 p = position;
  float cy = cos(uDrift.x);
  float sy = sin(uDrift.x);
  p = vec3(cy * p.x + sy * p.z, p.y, cy * p.z - sy * p.x);
  float cx = cos(uDrift.y);
  float sx = sin(uDrift.y);
  p = vec3(p.x, cx * p.y - sx * p.z, sx * p.y + cx * p.z);
  vGlow = aSize;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  gl_PointSize = uPixel * (0.9 + aSize * 1.7);
}`,
  fragment: /* glsl */ `
uniform float uOpacity;
varying float vGlow;
void main() {
  float d = length(gl_PointCoord - vec2(0.5)) * 2.0;
  float a = (1.0 - smoothstep(0.15, 1.0, d)) * (0.3 + 0.7 * vGlow) * uOpacity;
  gl_FragColor = vec4(0.84, 0.9, 1.0, a);
}`,
};

/** The glow round the globe: the inside of a slightly larger shell, brightest at the limb. */
export const halo = {
  vertex: /* glsl */ `
varying vec3 vNormal;
varying vec3 vView;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vNormal = normalize(normalMatrix * normal);
  vView = normalize(-mv.xyz);
  gl_Position = projectionMatrix * mv;
}`,
  fragment: /* glsl */ `
uniform vec3 uColor;
uniform float uOpacity;
varying vec3 vNormal;
varying vec3 vView;
void main() {
  float rim = clamp(-dot(normalize(vNormal), normalize(vView)) / 0.56, 0.0, 1.0);
  gl_FragColor = vec4(uColor, pow(rim, 2.4) * uOpacity);
}`,
};
