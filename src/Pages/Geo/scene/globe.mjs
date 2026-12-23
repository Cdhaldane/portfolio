import {
  AdditiveBlending,
  BackSide,
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  LineSegments,
  Mesh,
  PerspectiveCamera,
  Points,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  Vector2,
  Vector3,
  WebGLRenderer,
} from "three";
import { locate } from "../core/world.mjs";
import { buildGraticule, buildLand, buildLines, buildSea, buildWalls, shareLinePoints, sliceLand } from "../core/mesh.mjs";
import {
  FOV,
  TAN_HALF_FOV,
  geoOnGlobe,
  geoOnMap,
  globeHomeAltitude,
  hitPlane,
  hitSphere,
  lonDelta,
  mapHomeAltitude,
  placeAt,
  unitsPerPixel,
  wrapLon,
} from "./projection.mjs";
import * as shaders from "./shaders.mjs";

/*
 * The world Geo is played on: a globe that can unroll into a flat map, built
 * from the atlas shapes (core/world.mjs, core/mesh.mjs). Owns its canvas and
 * its render loop; React calls the methods at the bottom and listens for
 * picks. Same division of labour as the Garage showroom (Garage/car/scene.mjs).
 *
 * How it is put together:
 *   - Nothing in the scene ever moves or turns. Every vertex is a [lon, lat]
 *     and the vertex shader places it from three numbers: the view centre and
 *     how flat the map is (scene/shaders.mjs). Spinning the globe, panning the
 *     map and unrolling one into the other are all just those uniforms.
 *   - Clicks are solved with maths, not a raycast against 100k triangles: the
 *     pointer's ray meets the sphere or the plane, that point becomes a
 *     [lon, lat], and core/world.mjs says whose land it is. Countries too small
 *     to hit carry a tap ring, which is tested first.
 *   - A highlighted country is its own small mesh laid over the land, which
 *     can lift out of the map on side walls.
 *
 *   - To show an answer the camera flies in and leans back, so the country that
 *     has lifted out of the map shows its sides and the capital's pin stands up.
 *
 * Renders on demand: no frames while nothing moves. Under reduced motion the
 * camera cuts instead of flying, and there is no spin, glide or confetti.
 */

const RAD = Math.PI / 180;
const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
const mix = (a, b, t) => a + (b - a) * t;
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const easeOut = (t) => 1 - (1 - t) ** 3;

/** "#rrggbb" → plain sRGB triple, written to the screen as is. */
const rgb = (hex) => {
  const n = parseInt(hex.slice(1), 16);
  return new Vector3(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
};

/* The look. Land is paper, the sea is ink; the brand's blue, sage and coral do the talking. */
const LAND = ["#f1f3e7", "#e2e9d3", "#d3ded0", "#ece5d0", "#d7e1e6", "#e7dbdd"].map(rgb);
const TERRITORY = rgb("#8d968f");
const ICE = rgb("#b9c6d2");
const DIM_TO = rgb("#1a2947");
const COLOUR = {
  hover: rgb("#ffffff"),
  wrong: rgb("#ff5d3b"),
  correct: rgb("#3fd28b"),
  reveal: rgb("#ffc24a"),
  seaDeep: rgb("#0a1838"),
  seaShallow: rgb("#16316b"),
  seaRim: rgb("#2a55b8"),
  border: rgb("#1a1a17"),
  coast: rgb("#c4d6ff"),
  graticule: rgb("#9db6ff"),
  halo: rgb("#2f6bff"),
  ring: rgb("#f4f7ff"),
};
const CONFETTI = ["#2f6bff", "#6f9a5e", "#ff5d3b", "#ffc24a", "#ffffff", "#3fd28b"].map(rgb);

/* Heights above the surface, in globe radii. Far enough apart never to fight for depth. */
const LAYER = { sea: -0.002, graticule: -0.001, land: 0, fill: 0.0004, line: 0.0008, marker: 0.0016 };
const LIFT = { correct: 0.034, reveal: 0.026 };
const PIN_HEIGHT = 0.085;
/** How far the camera leans back when it flies in to show an answer (radians). */
const FOCUS_TILT = 0.62;

const LOOK = {
  hover: { colour: COLOUR.hover, opacity: 0.3, lift: 0 },
  wrong: { colour: COLOUR.wrong, opacity: 0.95, lift: 0 },
  correct: { colour: COLOUR.correct, opacity: 1, lift: LIFT.correct },
  reveal: { colour: COLOUR.reveal, opacity: 1, lift: LIFT.reveal },
};
const MARKER_STATE = { dim: -1, idle: 0, hover: 1, wrong: 2, correct: 3, reveal: 4 };

const K_MAX = 1.12; // furthest out, as a multiple of the home altitude
const MIN_ALTITUDE = { globe: 0.035, map: 0.06 };
const SPIN_RAD_S = 0.085;
const SPARKS = 90;

function geometry(positions, indices) {
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(positions, 3));
  if (indices) g.setIndex(new BufferAttribute(indices, 1));
  return g;
}

/**
 * Mount the globe on a canvas. Throws if WebGL is not available.
 *   onPick({ key, quiz, name, x, y })  a tap or click: the place hit, or key null over water
 *   onHover(key | null)                the mouse moved onto or off a country
 */
export function createGlobe(canvas, { world, reducedMotion = false, onPick, onHover } = {}) {
  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "high-performance" });
  renderer.setClearColor(0x000000, 0);

  const scene = new Scene();
  const camera = new PerspectiveCamera(FOV, 1, 0.01, 120);

  /* --- the view: everything that moves is in here --- */
  // tilt leans the camera back from straight overhead, so a lifted country shows its sides.
  const view = { lon: -1.35, lat: 0.42, flat: 0, k: 1, tilt: 0 };
  const frame = { cx: 0, cy: 0, r: 100 }; // where the globe sits on the canvas, CSS px
  const frameGoal = { cx: 0, cy: 0, r: 100 };
  let framed = false;
  let flatGoal = 0;
  let W = 1;
  let H = 1;

  const shared = {
    uCenter: { value: new Vector2(view.lon, view.lat) },
    uFlat: { value: 0 },
    uPixel: { value: 1 },
  };
  const material = (shader, uniforms, options = {}) =>
    new ShaderMaterial({
      vertexShader: shader.vertex,
      fragmentShader: shader.fragment,
      uniforms: { ...shared, uBase: { value: 0 }, uLift: { value: 0 }, ...uniforms },
      side: DoubleSide,
      ...options,
    });
  const add = (object, order) => {
    object.frustumCulled = false; // positions are lon/lat, so three's bounds mean nothing
    object.renderOrder = order;
    scene.add(object);
    return object;
  };

  /* --- backdrop: stars, and the glow round the globe --- */
  const starCount = 460;
  const starAt = new Float32Array(starCount * 3);
  const starSize = new Float32Array(starCount);
  {
    let seed = 20261217;
    const rand = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    for (let i = 0; i < starCount; i++) {
      // A cone behind the globe: the camera only ever looks down -z.
      const spread = Math.sqrt(rand()) * 0.78;
      const turn = rand() * Math.PI * 2;
      starAt[i * 3] = Math.sin(spread) * Math.cos(turn) * 60;
      starAt[i * 3 + 1] = Math.sin(spread) * Math.sin(turn) * 60;
      starAt[i * 3 + 2] = -Math.cos(spread) * 60;
      starSize[i] = rand() ** 3;
    }
  }
  const starGeometry = geometry(starAt);
  starGeometry.setAttribute("aSize", new BufferAttribute(starSize, 1));
  const starMaterial = new ShaderMaterial({
    vertexShader: shaders.stars.vertex,
    fragmentShader: shaders.stars.fragment,
    uniforms: { uPixel: shared.uPixel, uDrift: { value: new Vector2() }, uOpacity: { value: 1 } },
    transparent: true,
    depthWrite: false,
  });
  add(new Points(starGeometry, starMaterial), -2);

  const haloMaterial = new ShaderMaterial({
    vertexShader: shaders.halo.vertex,
    fragmentShader: shaders.halo.fragment,
    uniforms: { uColor: { value: COLOUR.halo }, uOpacity: { value: 0.85 } },
    side: BackSide,
    blending: AdditiveBlending,
    transparent: true,
    depthWrite: false,
  });
  const halo = add(new Mesh(new SphereGeometry(1.19, 72, 48), haloMaterial), -1);

  /* --- the map itself --- */
  const seaData = buildSea();
  const seaMaterial = material(
    shaders.sea,
    { uDeep: { value: COLOUR.seaDeep }, uShallow: { value: COLOUR.seaShallow }, uRim: { value: COLOUR.seaRim } },
    { polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 },
  );
  seaMaterial.uniforms.uBase.value = LAYER.sea;
  add(new Mesh(geometry(seaData.positions, seaData.indices), seaMaterial), 0);

  const lineMaterial = (colour, opacity, base) => {
    const m = material(shaders.line, { uColor: { value: colour }, uOpacity: { value: opacity } }, { transparent: true, depthWrite: false });
    m.uniforms.uBase.value = base;
    return m;
  };
  const lineGeometry = (flat) => {
    const { positions, indices } = shareLinePoints(flat);
    return geometry(positions, indices);
  };
  add(new LineSegments(lineGeometry(buildGraticule()), lineMaterial(COLOUR.graticule, 0.11, LAYER.graticule)), 1);

  const land = buildLand(world);
  const landGeometry = geometry(land.positions, land.indices);
  const tints = new Float32Array((land.positions.length / 3) * 3);
  landGeometry.setAttribute("tint", new BufferAttribute(tints, 3));
  const landMaterial = material(shaders.land, {}, { polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
  add(new Mesh(landGeometry, landMaterial), 2);

  add(new LineSegments(lineGeometry(buildLines(world.coasts)), lineMaterial(COLOUR.coast, 0.38, LAYER.line)), 4);
  add(new LineSegments(lineGeometry(buildLines(world.borders)), lineMaterial(COLOUR.border, 0.58, LAYER.line)), 4);

  /* --- tap rings on the countries too small to hit --- */
  const micro = world.quiz.filter((p) => p.micro);
  const markerAt = new Float32Array(micro.length * 3);
  const markerState = new Float32Array(micro.length);
  micro.forEach((p, i) => {
    markerAt[i * 3] = p.at[0] * RAD;
    markerAt[i * 3 + 1] = p.at[1] * RAD;
  });
  const markerGeometry = geometry(markerAt);
  markerGeometry.setAttribute("aState", new BufferAttribute(markerState, 1));
  const markerMaterial = material(
    shaders.marker,
    {
      uSize: { value: 15 },
      uIdle: { value: COLOUR.ring },
      uHover: { value: COLOUR.hover },
      uWrong: { value: COLOUR.wrong },
      uGood: { value: COLOUR.correct },
      uReveal: { value: COLOUR.reveal },
    },
    { transparent: true, depthWrite: false },
  );
  markerMaterial.uniforms.uBase.value = LAYER.marker;
  add(new Points(markerGeometry, markerMaterial), 5);

  /* --- the capital pin: a stem and a head --- */
  const pinGeometry = geometry(new Float32Array([0, 0, 0, 0, 0, 1]));
  const pinLift = { value: 0 };
  const pinOpacity = { value: 0 };
  const pinStemMaterial = material(shaders.line, { uColor: { value: COLOUR.ring }, uOpacity: pinOpacity }, { transparent: true, depthWrite: false });
  pinStemMaterial.uniforms.uLift = pinLift;
  pinStemMaterial.uniforms.uBase.value = LAYER.marker;
  const pinHeadMaterial = material(
    shaders.pinHead,
    { uColor: { value: COLOUR.halo }, uOpacity: pinOpacity, uSize: { value: 13 } },
    { transparent: true, depthWrite: false },
  );
  pinHeadMaterial.uniforms.uLift = pinLift;
  pinHeadMaterial.uniforms.uBase.value = LAYER.marker;
  const pinHeadGeometry = geometry(new Float32Array([0, 0, 1]));
  const pinStem = add(new LineSegments(pinGeometry, pinStemMaterial), 6);
  const pinHead = add(new Points(pinHeadGeometry, pinHeadMaterial), 6);
  pinStem.visible = false;
  pinHead.visible = false;
  const pin = { at: null, grow: 0, goal: 0 };

  /* --- confetti --- */
  const sparkVel = new Float32Array(SPARKS * 3);
  const sparkTint = new Float32Array(SPARKS * 3);
  const sparkSeed = new Float32Array(SPARKS);
  for (let i = 0; i < SPARKS; i++) {
    const turn = (i / SPARKS) * Math.PI * 2 + Math.sin(i * 12.9898) * 0.6;
    const out = 0.35 + (Math.sin(i * 78.233) * 0.5 + 0.5) * 0.9;
    sparkVel[i * 3] = Math.cos(turn) * out;
    sparkVel[i * 3 + 1] = Math.sin(turn) * out;
    sparkVel[i * 3 + 2] = 0.5 + (Math.sin(i * 37.719) * 0.5 + 0.5) * 1.1;
    const c = CONFETTI[i % CONFETTI.length];
    sparkTint[i * 3] = c.x;
    sparkTint[i * 3 + 1] = c.y;
    sparkTint[i * 3 + 2] = c.z;
    sparkSeed[i] = Math.sin(i * 4.137) * 0.5 + 0.5;
  }
  const sparkGeometry = geometry(new Float32Array(SPARKS * 3));
  sparkGeometry.setAttribute("aVel", new BufferAttribute(sparkVel, 3));
  sparkGeometry.setAttribute("aTint", new BufferAttribute(sparkTint, 3));
  sparkGeometry.setAttribute("aSeed", new BufferAttribute(sparkSeed, 1));
  const sparkMaterial = material(
    shaders.burst,
    { uOrigin: { value: new Vector2() }, uAge: { value: 0 }, uLife: { value: 1.25 }, uSpread: { value: 0.1 } },
    { transparent: true, depthWrite: false, depthTest: false },
  );
  sparkMaterial.uniforms.uBase.value = LAYER.marker;
  const sparks = add(new Points(sparkGeometry, sparkMaterial), 7);
  sparks.visible = false;
  let sparkAge = -1;

  /* --- colouring the land --- */
  let region = null;
  function paintLand() {
    for (const place of world.places) {
      const c = place.quiz ? LAND[place.colour] : place.key === "t:Antarctica" ? ICE : TERRITORY;
      const out = region && !(place.quiz && place.country.region === region);
      const r = out ? mix(c.x, DIM_TO.x, 0.74) : c.x;
      const g = out ? mix(c.y, DIM_TO.y, 0.74) : c.y;
      const b = out ? mix(c.z, DIM_TO.z, 0.74) : c.z;
      const { vStart, vCount } = land.ranges.get(place.key);
      for (let v = vStart; v < vStart + vCount; v++) {
        tints[v * 3] = r;
        tints[v * 3 + 1] = g;
        tints[v * 3 + 2] = b;
      }
    }
    landGeometry.attributes.tint.needsUpdate = true;
  }
  paintLand();

  /* --- highlighted countries --- */
  const fills = new Map();
  const marks = new Map(); // key → "wrong" | "correct" | "reveal"
  let hoverKey = null;

  function fillFor(key) {
    let f = fills.get(key);
    if (f) return f;
    const slice = sliceLand(land, key);
    const uniforms = { uColor: { value: new Vector3(1, 1, 1) }, uOpacity: { value: 0 }, uLift: { value: 0 } };
    const topMaterial = material(shaders.fill, { ...uniforms, uWall: { value: 0 } }, { transparent: true });
    topMaterial.uniforms.uBase.value = LAYER.fill;
    const top = add(new Mesh(geometry(slice.positions, slice.indices), topMaterial), 3);
    top.visible = false;
    f = { key, top, walls: null, uniforms, state: null, opacity: 0, lift: 0, speed: 0, goalOpacity: 0, goalLift: 0 };
    fills.set(key, f);
    return f;
  }

  function wallsFor(f) {
    if (f.walls) return f.walls;
    const data = buildWalls(world.byKey.get(f.key));
    const wallMaterial = material(shaders.fill, { ...f.uniforms, uWall: { value: 1 } }, { transparent: true });
    wallMaterial.uniforms.uBase.value = LAYER.fill;
    f.walls = add(new Mesh(geometry(data.positions, data.indices), wallMaterial), 3);
    return f.walls;
  }

  function refreshFills() {
    const want = new Map(marks);
    if (hoverKey && !want.has(hoverKey)) want.set(hoverKey, "hover");
    for (const f of fills.values()) {
      if (!want.has(f.key) && f.state) {
        f.state = null;
        f.goalOpacity = 0;
        f.goalLift = 0;
      }
    }
    for (const [key, state] of want) {
      const f = fillFor(key);
      if (f.state === state) continue;
      const look = LOOK[state];
      f.state = state;
      f.uniforms.uColor.value = look.colour;
      f.goalOpacity = look.opacity;
      f.goalLift = look.lift;
      if (state === "wrong" && !reducedMotion) f.speed = 0.22; // a thump: up a touch, then back
      if (look.lift > 0) wallsFor(f);
      // Only a country that is solid needs to write depth; a glaze over the land must not.
      const solid = look.opacity >= 1;
      f.top.material.depthWrite = solid;
      if (f.walls) f.walls.material.depthWrite = solid;
    }
    micro.forEach((p, i) => {
      const state = want.get(p.key);
      markerState[i] = state
        ? MARKER_STATE[state]
        : region && p.country.region !== region
          ? MARKER_STATE.dim
          : MARKER_STATE.idle;
    });
    markerGeometry.attributes.aState.needsUpdate = true;
    wake();
  }

  /** Step the highlight springs. Returns true while anything is still moving. */
  function stepFills(dt, liftScale) {
    let moving = false;
    for (const f of fills.values()) {
      if (reducedMotion) {
        f.opacity = f.goalOpacity;
        f.lift = f.goalLift;
        f.speed = 0;
      } else {
        f.opacity += (f.goalOpacity - f.opacity) * (1 - Math.exp(-dt * 13));
        // A lightly damped spring, so a country arrives with a small overshoot.
        const steps = Math.max(1, Math.ceil(dt / 0.008));
        const h = dt / steps;
        for (let s = 0; s < steps; s++) {
          f.speed += ((f.goalLift - f.lift) * 210 - f.speed * 15) * h;
          f.lift += f.speed * h;
        }
        if (Math.abs(f.goalOpacity - f.opacity) > 0.004 || Math.abs(f.goalLift - f.lift) > 0.00008 || Math.abs(f.speed) > 0.0008) {
          moving = true;
        } else {
          f.opacity = f.goalOpacity;
          f.lift = f.goalLift;
          f.speed = 0;
        }
      }
      const shown = f.opacity > 0.004;
      f.top.visible = shown;
      if (f.walls) f.walls.visible = shown && f.lift > 0.0002;
      f.uniforms.uOpacity.value = f.opacity;
      f.uniforms.uLift.value = Math.max(0, f.lift) * liftScale;
    }
    return moving;
  }

  /* --- camera --- */
  const homeAltitude = () => mix(globeHomeAltitude(frame.r, H), mapHomeAltitude(frame.r, H), view.flat);
  const altitude = () => homeAltitude() * view.k;
  const minK = () => mix(MIN_ALTITUDE.globe, MIN_ALTITUDE.map, view.flat) / homeAltitude();

  function syncCamera() {
    const alt = altitude();
    // The camera stands off from the surface at the middle of the picture, and
    // leans back from it by the tilt: south of overhead, looking north.
    const pivot = 1 - view.flat;
    camera.position.set(0, -Math.sin(view.tilt) * alt, pivot + Math.cos(view.tilt) * alt);
    camera.lookAt(0, 0, pivot);
    camera.near = clamp(alt * 0.2, 0.004, 1);
    // Shift the picture so the globe sits at (frame.cx, frame.cy) instead of dead centre.
    camera.setViewOffset(W, H, W / 2 - frame.cx, H / 2 - frame.cy, W, H);
    camera.updateMatrixWorld(true);
  }

  /** Keep the view on the map: latitude short of the poles, and the flat map from sliding off. */
  function boundView(target = view, flat = flatGoal) {
    if (flat > 0.5) {
      const halfHeight = mapHomeAltitude(frame.r, H) * target.k * TAN_HALF_FOV;
      const halfWidth = (halfHeight * W) / H;
      const maxLat = Math.max(0, Math.PI / 2 - halfHeight * 0.5);
      const maxLon = Math.max(0, Math.PI - halfWidth * 0.5);
      target.lat = clamp(target.lat, -maxLat, maxLat);
      target.lon = clamp(target.lon, -maxLon, maxLon);
    } else {
      target.lat = clamp(target.lat, -1.48, 1.48);
      target.lon = wrapLon(target.lon);
    }
    return target;
  }

  /* --- tweens: flights and the unroll --- */
  const tweens = new Map(); // "lon" | "lat" | "k" | "tilt" | "flat" → { from, to, start, duration, ease }
  function tween(key, to, duration, ease = easeInOut) {
    if (reducedMotion || duration <= 0) {
      tweens.delete(key);
      view[key] = to;
    } else {
      tweens.set(key, { from: view[key], to, start: 0, duration, ease });
    }
    wake();
  }
  function stepTweens(now) {
    for (const [key, t] of tweens) {
      if (!t.start) t.start = now;
      const p = clamp((now - t.start) / (t.duration * 1000), 0, 1);
      view[key] = mix(t.from, t.to, t.ease(p));
      if (p >= 1) tweens.delete(key);
    }
    return tweens.size > 0;
  }
  const dropFlight = () => {
    tweens.delete("lon");
    tweens.delete("lat");
    tweens.delete("k");
  };

  function flyTo(lon, lat, k, duration = 1.15, tilt = 0) {
    const goal = boundView({ lon, lat, k: clamp(k, minK(), K_MAX) });
    glide.lon = 0;
    glide.lat = 0;
    // On the globe take the short way round; on the map there is only one way.
    const toLon = flatGoal > 0.5 ? goal.lon : view.lon + lonDelta(view.lon, goal.lon);
    tween("lon", toLon, duration);
    tween("lat", goal.lat, duration);
    tween("k", goal.k, duration);
    tween("tilt", tilt, duration);
  }

  /* --- pointer → place --- */
  const ndc = new Vector3();
  const origin = [0, 0, 0];
  const direction = [0, 0, 0];
  const point = [0, 0, 0];

  /** The [lon, lat] (radians) under a client point, or null off the Earth. */
  function geoAt(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1, 0.5).unproject(camera);
    origin[0] = camera.position.x;
    origin[1] = camera.position.y;
    origin[2] = camera.position.z;
    const dx = ndc.x - origin[0];
    const dy = ndc.y - origin[1];
    const dz = ndc.z - origin[2];
    const len = Math.hypot(dx, dy, dz) || 1;
    direction[0] = dx / len;
    direction[1] = dy / len;
    direction[2] = dz / len;
    if (view.flat < 0.5) {
      const t = hitSphere(origin, direction);
      if (t === null) return null;
      return geoOnGlobe(origin[0] + direction[0] * t, origin[1] + direction[1] * t, origin[2] + direction[2] * t, view);
    }
    const t = hitPlane(origin, direction);
    if (t === null) return null;
    return geoOnMap(origin[0] + direction[0] * t, origin[1] + direction[1] * t, view);
  }

  const screen = new Vector3();
  /** Pixel of a [lon, lat] (radians) at height h within the canvas's `rect`, and whether it faces the camera. */
  function screenOf(lon, lat, h, rect) {
    placeAt(lon, lat, h, view, point);
    // On the globe a point is in view while the camera is above its horizon: p . camera > 1.
    const over = point[0] * camera.position.x + point[1] * camera.position.y + point[2] * camera.position.z;
    const front = view.flat > 0.5 || over > 1;
    screen.set(point[0], point[1], point[2]).project(camera);
    return {
      x: rect.left + ((screen.x + 1) / 2) * rect.width,
      y: rect.top + ((1 - screen.y) / 2) * rect.height,
      front: front && screen.z < 1,
    };
  }

  /** What is under a client point: a tap ring within `reach` px first, then whoever's land it is. */
  function pick(clientX, clientY, reach) {
    const rect = canvas.getBoundingClientRect();
    let best = null;
    let bestDist = reach;
    for (const p of micro) {
      const s = screenOf(p.at[0] * RAD, p.at[1] * RAD, 0, rect);
      if (!s.front) continue;
      const d = Math.hypot(s.x - clientX, s.y - clientY);
      if (d < bestDist) {
        best = p;
        bestDist = d;
      }
    }
    if (best) return best;
    const geo = geoAt(clientX, clientY);
    return geo ? locate(world, geo[0] / RAD, geo[1] / RAD) : null;
  }

  /* --- drag, glide, pinch, wheel --- */
  const pointers = new Map();
  const glide = { lon: 0, lat: 0 }; // rad/s, carried on after a drag is let go
  let drag = null; // { x, y, moved, multi, t, samples }
  let interactive = true;
  let spinning = false;
  const settled = () => Math.abs(view.flat - flatGoal) < 0.02;

  function panBy(dxPx, dyPx) {
    const rate = unitsPerPixel(altitude(), H);
    // Near a pole on the globe, a pixel sideways is many degrees of longitude.
    const squeeze = mix(Math.max(Math.cos(view.lat), 0.22), 1, view.flat);
    const before = { lon: view.lon, lat: view.lat };
    view.lon -= (dxPx * rate) / squeeze;
    view.lat += dyPx * rate;
    boundView();
    return { lon: lonDelta(before.lon, view.lon), lat: view.lat - before.lat };
  }

  function zoomAt(factor, clientX, clientY) {
    tweens.delete("k");
    const before = geoAt(clientX, clientY);
    view.k = clamp(view.k * factor, minK(), K_MAX);
    syncCamera();
    const after = before && geoAt(clientX, clientY);
    if (after) {
      // Keep the place under the pointer under the pointer.
      const dLon = lonDelta(after[0], before[0]);
      const dLat = before[1] - after[1];
      if (Math.abs(dLon) < 0.6 && Math.abs(dLat) < 0.6) {
        view.lon += dLon;
        view.lat += dLat;
      }
    }
    boundView();
    wake();
  }

  const pinchState = () => {
    const [a, b] = [...pointers.values()];
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, dist: Math.hypot(a.x - b.x, a.y - b.y) };
  };
  let pinch = null;

  const onDown = (e) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      /* the pointer is already gone */
    }
    glide.lon = 0;
    glide.lat = 0;
    if (pointers.size === 1) {
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false, multi: false, t: performance.now(), samples: [] };
    } else if (pointers.size === 2) {
      if (drag) drag.multi = true;
      pinch = pinchState();
    }
  };

  let hoverQueued = null;
  let disposed = false;
  const onMove = (e) => {
    const held = pointers.get(e.pointerId);
    if (held) {
      const dx = e.clientX - held.x;
      const dy = e.clientY - held.y;
      held.x = e.clientX;
      held.y = e.clientY;
      if (pointers.size >= 2 && pinch) {
        const next = pinchState();
        dropFlight();
        if (next.dist > 8 && pinch.dist > 8) zoomAt(pinch.dist / next.dist, next.x, next.y);
        panBy(next.x - pinch.x, next.y - pinch.y);
        pinch = next;
        wake();
        return;
      }
      if (!drag || e.pointerId !== drag.id) return;
      const slop = e.pointerType === "mouse" ? 4 : 9;
      if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < slop) return;
      if (!drag.moved) {
        drag.moved = true;
        dropFlight();
        canvas.style.cursor = "grabbing";
        setHover(null);
      }
      const moved = panBy(dx, dy);
      const now = performance.now();
      drag.samples.push({ t: now, lon: moved.lon, lat: moved.lat });
      while (drag.samples.length && now - drag.samples[0].t > 110) drag.samples.shift();
      wake();
      return;
    }
    if (e.pointerType !== "mouse" || !interactive) return;
    if (!hoverQueued) {
      requestAnimationFrame(() => {
        const at = hoverQueued;
        hoverQueued = null;
        if (!at || disposed || pointers.size || !settled()) return;
        const place = pick(at.x, at.y, 11);
        setHover(place?.quiz ? place.key : null);
        canvas.style.cursor = place?.quiz ? "pointer" : "";
      });
    }
    hoverQueued = { x: e.clientX, y: e.clientY };
  };

  const onUp = (e) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinch = null;
    if (!drag || e.pointerId !== drag.id) return;
    const done = drag;
    drag = null;
    canvas.style.cursor = "";
    if (done.moved) {
      // Carry the last tenth of a second of movement on as a glide.
      const span = done.samples.length ? (performance.now() - done.samples[0].t) / 1000 : 0;
      if (!reducedMotion && !done.multi && span > 0.02) {
        glide.lon = done.samples.reduce((s, m) => s + m.lon, 0) / span;
        glide.lat = done.samples.reduce((s, m) => s + m.lat, 0) / span;
      }
      wake();
      return;
    }
    if (done.multi || !interactive || !settled() || performance.now() - done.t > 700) return;
    const place = pick(e.clientX, e.clientY, e.pointerType === "mouse" ? 11 : 20);
    onPick?.({
      key: place ? place.key : null,
      quiz: Boolean(place?.quiz),
      name: place ? place.name : null,
      x: e.clientX,
      y: e.clientY,
    });
  };

  const onCancel = (e) => {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinch = null;
    if (drag && e.pointerId === drag.id) drag = null;
    canvas.style.cursor = "";
  };

  const onLeave = () => {
    hoverQueued = null;
    setHover(null);
  };

  const onWheel = (e) => {
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 240 : 1;
    const pull = e.ctrlKey ? 0.012 : 0.0014; // a trackpad pinch arrives as ctrl + wheel
    zoomAt(Math.exp(clamp(e.deltaY * unit, -300, 300) * pull), e.clientX, e.clientY);
  };

  function setHover(key) {
    if (key === hoverKey) return;
    hoverKey = key;
    onHover?.(key);
    refreshFills();
  }

  canvas.addEventListener("pointerdown", onDown);
  canvas.addEventListener("pointermove", onMove);
  canvas.addEventListener("pointerup", onUp);
  canvas.addEventListener("pointercancel", onCancel);
  canvas.addEventListener("pointerleave", onLeave);
  canvas.addEventListener("wheel", onWheel, { passive: false });

  /* --- labels: DOM elements pinned to places --- */
  const labels = new Map(); // element → { lon, lat, h } in radians
  function placeLabels() {
    if (!labels.size) return;
    const liftScale = liftScaleNow();
    // Labels are placed from the canvas's own corner, so no layout read is needed here.
    const box = { left: 0, top: 0, width: W, height: H };
    for (const [el, at] of labels) {
      const s = screenOf(at.lon, at.lat, at.h * liftScale, box);
      el.style.setProperty("--x", s.x.toFixed(1));
      el.style.setProperty("--y", s.y.toFixed(1));
      el.toggleAttribute("data-away", !s.front);
    }
  }

  /* --- the loop --- */
  // Lifts are sized for the whole globe; close up they shrink so a country does not hit the lens.
  const liftScaleNow = () => clamp(altitude() * 0.7, 0.1, 1);
  let raf = 0;
  let last = 0;
  let visible = true;
  let dirty = true;

  function frameStep(now) {
    raf = 0;
    if (!visible) return;
    const dt = Math.min(0.05, last ? (now - last) / 1000 : 0.016);
    last = now;

    let busy = stepTweens(now);

    // Ease the globe to where the page wants it.
    const ease = reducedMotion ? 1 : 1 - Math.exp(-dt * 5.5);
    frame.cx += (frameGoal.cx - frame.cx) * ease;
    frame.cy += (frameGoal.cy - frame.cy) * ease;
    frame.r += (frameGoal.r - frame.r) * ease;
    if (Math.abs(frameGoal.cx - frame.cx) + Math.abs(frameGoal.cy - frame.cy) + Math.abs(frameGoal.r - frame.r) > 0.3) busy = true;
    else Object.assign(frame, frameGoal);

    if (!drag && (glide.lon || glide.lat)) {
      view.lon += glide.lon * dt;
      view.lat += glide.lat * dt;
      const keep = Math.exp(-dt * 4.2);
      glide.lon *= keep;
      glide.lat *= keep;
      if (Math.hypot(glide.lon, glide.lat) < 0.012) glide.lon = glide.lat = 0;
      else busy = true;
      boundView();
    }

    const idle = spinning && !reducedMotion && !drag && !pointers.size && !tweens.has("lon") && flatGoal < 0.5;
    if (idle) {
      view.lon = wrapLon(view.lon + SPIN_RAD_S * dt);
      busy = true;
    }

    if (pin.grow !== pin.goal) {
      pin.grow = reducedMotion ? pin.goal : pin.grow + (pin.goal - pin.grow) * (1 - Math.exp(-dt * 9));
      if (Math.abs(pin.goal - pin.grow) < 0.004) pin.grow = pin.goal;
      else busy = true;
    }
    const liftScale = liftScaleNow();
    pinStem.visible = pinHead.visible = pin.grow > 0.01 && Boolean(pin.at);
    pinLift.value = PIN_HEIGHT * liftScale * easeOut(pin.grow);
    pinOpacity.value = pin.grow;

    if (sparkAge >= 0) {
      sparkAge += dt;
      sparkMaterial.uniforms.uAge.value = sparkAge;
      if (sparkAge > sparkMaterial.uniforms.uLife.value) {
        sparkAge = -1;
        sparks.visible = false;
      } else busy = true;
    }

    if (stepFills(dt, liftScale)) busy = true;

    shared.uCenter.value.set(view.lon, view.lat);
    shared.uFlat.value = view.flat;
    haloMaterial.uniforms.uOpacity.value = 0.85 * (1 - view.flat) ** 3;
    halo.visible = view.flat < 0.98;
    starMaterial.uniforms.uDrift.value.set(Math.sin(view.lon) * 0.05, view.lat * 0.05);

    syncCamera();
    renderer.render(scene, camera);
    placeLabels();

    if (busy || dirty) raf = requestAnimationFrame(frameStep);
    else last = 0;
    dirty = false;
  }

  function wake() {
    dirty = true;
    if (!raf && visible) raf = requestAnimationFrame(frameStep);
  }

  /* --- size and visibility --- */
  const resize = () => {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return;
    W = w;
    H = h;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    renderer.setPixelRatio(ratio);
    renderer.setSize(w, h, false);
    shared.uPixel.value = ratio;
    if (!framed) {
      Object.assign(frameGoal, { cx: w / 2, cy: h / 2, r: Math.min(w, h) * 0.4 });
      Object.assign(frame, frameGoal);
    }
    wake();
  };
  const sizer = new ResizeObserver(resize);
  sizer.observe(canvas);
  resize();

  const onVisibility = () => {
    visible = !document.hidden;
    if (visible) wake();
  };
  document.addEventListener("visibilitychange", onVisibility);

  // Build every shader now, behind the loader. The highlight, pin and confetti
  // are first drawn when an answer lands, which is the worst moment to stall.
  if (world.quiz.length) fillFor(world.quiz[0].key);
  syncCamera();
  renderer.compile(scene, camera);

  wake();

  return {
    /** Where the globe sits on the canvas: centre and radius in CSS px. `snap` skips the glide. */
    setFrame({ cx, cy, r }, { snap = false } = {}) {
      Object.assign(frameGoal, { cx, cy, r: Math.max(20, r) });
      if (snap || !framed) Object.assign(frame, frameGoal);
      framed = true;
      wake();
    },

    /** "globe" or "flat": unroll or roll up, and settle back to the whole world. */
    setView(mode) {
      const next = mode === "flat" ? 1 : 0;
      if (next === flatGoal) return;
      flatGoal = next;
      glide.lon = 0;
      glide.lat = 0;
      tween("flat", next, 1.25);
      const goal = boundView({ lon: view.lon, lat: next ? view.lat * 0.4 : view.lat, k: 1 }, next);
      tween("lon", goal.lon, 1.25);
      tween("lat", goal.lat, 1.25);
      tween("k", 1, 1.25);
      tween("tilt", 0, 1.25);
    },

    /** A slow turn while nothing else is happening (the home screen). */
    setSpin(on) {
      spinning = Boolean(on);
      wake();
    },

    /** Whether taps answer and the mouse highlights. Dragging always works. */
    setInteractive(on) {
      interactive = Boolean(on);
      if (!interactive) {
        setHover(null);
        canvas.style.cursor = "";
      }
    },

    /** Light one region ("AF", "EU", ...) and dim the rest; null lights everything. */
    setRegion(next) {
      const value = next && next !== "WORLD" ? next : null;
      if (value === region) return;
      region = value;
      paintLand();
      refreshFills();
    },

    /** The countries to highlight: [{ key, state: "wrong" | "correct" | "reveal" }]. */
    setMarks(list) {
      marks.clear();
      for (const m of list) if (world.byKey.has(m.key) && LOOK[m.state]) marks.set(m.key, m.state);
      refreshFills();
    },

    /** Stand a pin on [lon, lat] (degrees), or take it away with null. */
    setPin(at) {
      if (at) {
        // Asking for the pin that is already standing must not replay its rise.
        if (pin.goal === 1 && pin.at && pin.at[0] === at[0] && pin.at[1] === at[1]) return;
        pin.at = at;
        pinGeometry.attributes.position.array.set([at[0] * RAD, at[1] * RAD, 0, at[0] * RAD, at[1] * RAD, 1]);
        pinGeometry.attributes.position.needsUpdate = true;
        pinHeadGeometry.attributes.position.array.set([at[0] * RAD, at[1] * RAD, 1]);
        pinHeadGeometry.attributes.position.needsUpdate = true;
        pin.grow = 0;
        pin.goal = 1;
      } else {
        pin.goal = 0;
      }
      wake();
    },

    /** Fly to a place and close in until it fills a good part of the globe's frame. */
    focus(key, { duration = 1.2 } = {}) {
      const place = world.byKey.get(key);
      if (!place) return;
      const home = mix(globeHomeAltitude(frameGoal.r, H), mapHomeAltitude(frameGoal.r, H), flatGoal);
      const fit = (Math.max(place.span, 2.5) * RAD) / unitsPerPixel(1, H) / (frameGoal.r * 0.9);
      flyTo(place.at[0] * RAD, place.at[1] * RAD, clamp(fit / home, 0.1, 0.92), duration, FOCUS_TILT);
    },

    /** Fly to [lon, lat] (degrees) at the whole-world zoom, or closer with a smaller k. */
    lookAt(at, { k = 1, duration = 1.3 } = {}) {
      flyTo(at[0] * RAD, at[1] * RAD, k, duration);
    },

    /** Pull back to the whole world, keeping whatever is in the middle in the middle. */
    pullBack({ duration = 0.9 } = {}) {
      if (view.k > 0.97 && view.tilt < 0.01 && !tweens.has("k") && !tweens.has("tilt")) return;
      flyTo(view.lon, view.lat, 1, duration);
    },

    /** Turn the globe or slide the map by a number of pixels (the arrow keys). */
    nudge(dxPx, dyPx) {
      dropFlight();
      panBy(dxPx, dyPx);
      wake();
    },

    /** Zoom in (factor < 1) or out about the middle of the globe's frame. */
    zoomBy(factor) {
      const from = tweens.get("k")?.to ?? view.k;
      tween("k", clamp(from * factor, minK(), K_MAX), 0.35, easeOut);
    },

    /** Confetti from a place. */
    burst(key) {
      const place = world.byKey.get(key);
      if (!place || reducedMotion) return;
      sparkMaterial.uniforms.uOrigin.value.set(place.at[0] * RAD, place.at[1] * RAD);
      sparkMaterial.uniforms.uSpread.value = clamp(altitude() * 0.12, 0.005, 0.42);
      sparkAge = 0;
      sparks.visible = true;
      wake();
    },

    /**
     * Pin a DOM element to [lon, lat] (degrees). Each frame the scene writes
     * --x and --y (px from the canvas's top-left) on it, and data-away while the
     * place is round the back of the globe. `lift` rides a lifted country.
     * Returns a function that lets go.
     */
    attachLabel(el, { at, lift = 0 }) {
      labels.set(el, { lon: at[0] * RAD, lat: at[1] * RAD, h: lift });
      wake();
      return () => labels.delete(el);
    },

    dispose() {
      disposed = true;
      cancelAnimationFrame(raf);
      raf = 0;
      visible = false;
      sizer.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerup", onUp);
      canvas.removeEventListener("pointercancel", onCancel);
      canvas.removeEventListener("pointerleave", onLeave);
      canvas.removeEventListener("wheel", onWheel);
      labels.clear();
      scene.traverse((o) => {
        o.geometry?.dispose();
        o.material?.dispose();
      });
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}

/** Heights the page can pin a label to: the top of a lifted country, the head of the pin. */
export const LABEL_LIFT = { correct: LIFT.correct, reveal: LIFT.reveal, pin: PIN_HEIGHT };
