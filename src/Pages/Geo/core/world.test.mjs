// node --test "src/Pages/Geo/**/*.test.mjs"  (npm run test:geo)
import { test } from "node:test";
import assert from "node:assert/strict";
import { COUNTRIES, TERRITORIES } from "../data/countries.mjs";
import { between, compassOf, distanceKm, locate, roundKm } from "./world.mjs";
import { named, topology, world } from "./atlas.test-util.mjs";

test("the quiz list is 197 countries, each with a capital and a region", () => {
  assert.equal(COUNTRIES.length, 197);
  assert.equal(new Set(COUNTRIES.map((c) => c.id)).size, 197);
  assert.equal(new Set(COUNTRIES.map((c) => c.name)).size, 197);
  for (const c of COUNTRIES) {
    assert.ok(c.capital.length > 1, `${c.name} has a capital`);
    assert.match(c.region, /^(AF|AS|EU|NA|SA|OC)$/);
    const [lon, lat] = c.capitalAt;
    assert.ok(Math.abs(lon) <= 180 && Math.abs(lat) <= 90, `${c.name}'s capital is on Earth`);
  }
});

test("every atlas shape is either a quiz country or a named territory", () => {
  for (const shape of topology.objects.countries.geometries) {
    const name = shape.properties.name;
    const known = TERRITORIES[name] || name === "Kosovo" || COUNTRIES.some((c) => c.id === shape.id);
    assert.ok(known, `${name} is classified`);
  }
  assert.equal(world.quiz.length, 197);
  assert.equal(world.places.length, 240);
});

test("every country has land, and only Tuvalu had to be drawn in", () => {
  for (const p of world.quiz) assert.ok(p.polygons.length > 0 && p.area > 0, `${p.name} has a shape`);
  assert.deepEqual(world.quiz.filter((p) => p.synthetic).map((p) => p.name), ["Tuvalu"]);
});

test("no ring leaves the map or steps across the antimeridian", () => {
  for (const p of world.places) {
    for (const poly of p.polygons) {
      for (const ring of poly.rings) {
        const n = ring.length / 2;
        for (let i = 0; i < n; i++) {
          const j = (i + 1) % n;
          assert.ok(Math.abs(ring[i * 2]) <= 180 + 1e-9 && Math.abs(ring[i * 2 + 1]) <= 90 + 1e-9, `${p.name} stays on the map`);
          // Antarctica is closed along the bottom of the map, which is one point on the globe.
          const alongPole = Math.abs(ring[i * 2 + 1]) > 89.99 && Math.abs(ring[j * 2 + 1]) > 89.99;
          assert.ok(alongPole || Math.abs(ring[j * 2] - ring[i * 2]) < 180, `${p.name} has no wrap-around edge`);
        }
      }
    }
  }
});

test("areas come out right, including the shapes that needed cutting", () => {
  const within = (name, lo, hi) => {
    const a = named(name).area;
    assert.ok(a > lo && a < hi, `${name} is ${Math.round(a)} km²`);
  };
  within("Russia", 16.3e6, 17.3e6);
  within("Antarctica", 11.5e6, 14.5e6);
  within("Canada", 9.3e6, 10.3e6);
  within("Fiji", 15e3, 21e3);
  within("Kenya", 5.5e5, 6.1e5);
  const land = world.places.reduce((sum, p) => sum + p.area, 0);
  assert.ok(land > 140e6 && land < 152e6, `land is ${Math.round(land / 1e6)}M km²`);
});

test("a point finds the country it is in", () => {
  const at = (lon, lat) => locate(world, lon, lat)?.name ?? null;
  assert.equal(at(2.35, 48.86), "France");
  assert.equal(at(36.82, -1.29), "Kenya");
  assert.equal(at(-175, 66.5), "Russia"); // east of the antimeridian
  assert.equal(at(100, 62), "Russia");
  assert.equal(at(0, -85), "Antarctica");
  assert.equal(at(28.2, -29.5), "Lesotho"); // an enclave, not South Africa
  assert.equal(at(44.06, 9.56), "Somalia"); // the atlas's Somaliland
  assert.equal(at(33.4, 35.3), "Cyprus"); // the atlas's Northern Cyprus
  assert.equal(at(-42, 72), "Greenland");
  assert.equal(at(-30, 30), null); // mid-Atlantic
});

test("each country's fly-to point is on its own land (tap-ring countries sit on their capital)", () => {
  for (const p of world.quiz) {
    if (p.micro) assert.deepEqual(p.at, p.country.capitalAt);
    else assert.equal(locate(world, p.at[0], p.at[1])?.key, p.key, `${p.name}'s point is inside it`);
  }
});

test("each capital is in or beside its own country", () => {
  for (const p of world.quiz) {
    const [lon, lat] = p.country.capitalAt;
    const near = p.polygons.some((poly) => lon > poly.box[0] - 0.6 && lon < poly.box[2] + 0.6 && lat > poly.box[1] - 0.6 && lat < poly.box[3] + 0.6);
    assert.ok(near, `${p.country.capital} is near ${p.name}`);
  }
});

test("specks get a tap ring; nothing else does", () => {
  const micro = world.quiz.filter((p) => p.micro).map((p) => p.name);
  for (const name of ["Vatican City", "Monaco", "Singapore", "Malta", "Tuvalu", "Luxembourg", "Maldives"]) assert.ok(micro.includes(name), `${name} has a ring`);
  for (const name of ["Belgium", "Jamaica", "Lebanon", "Fiji"]) assert.ok(!micro.includes(name), `${name} has no ring`);
  assert.ok(world.places.every((p) => !p.micro || p.quiz));
});

test("neighbours are mutual, and no two share a map colour", () => {
  assert.ok(named("France").neighbors.has(named("Spain").key));
  assert.ok(named("Somalia").neighbors.has(named("Ethiopia").key));
  assert.ok(!named("Kenya").neighbors.has(named("Zambia").key));
  for (const p of world.places) {
    for (const k of p.neighbors) {
      const q = world.byKey.get(k);
      assert.ok(q.neighbors.has(p.key), `${p.name} and ${q.name} agree`);
      assert.notEqual(p.colour, q.colour, `${p.name} and ${q.name} differ in colour`);
    }
  }
});

test("hints: how far, and which way", () => {
  const hint = (a, b) => between(world, named(a).key, named(b).key);
  assert.equal(hint("France", "Spain").touching, true);
  assert.equal(hint("Italy", "Vatican City").touching, true);
  const far = hint("Kenya", "Zambia");
  assert.equal(far.touching, false);
  assert.ok(far.km > 500 && far.km < 1300, `Kenya to Zambia is ${Math.round(far.km)} km`);
  assert.equal(far.compass, "south-west");
  assert.equal(hint("Portugal", "Japan").compass, "north-east");
  assert.equal(compassOf(359), "north");
  assert.ok(Math.abs(distanceKm([-0.12, 51.5], [2.35, 48.86]) - 344) < 12); // London to Paris
  assert.equal(roundKm(847), 850);
  assert.equal(roundKm(3), 10);
  assert.equal(roundKm(2340), 2300);
});

test("border and coast lines are short hops, never a line round the world", () => {
  for (const lines of [world.borders, world.coasts]) {
    assert.ok(lines.length > 4000);
    for (let s = 0; s < lines.length; s += 4) {
      assert.ok(Math.abs(lines[s + 2] - lines[s]) < 40 && Math.abs(lines[s + 3] - lines[s + 1]) < 40);
      assert.ok(lines[s + 1] > -89.9 && lines[s + 3] > -89.9);
    }
  }
});
