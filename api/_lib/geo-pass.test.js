const test = require("node:test");
const assert = require("node:assert/strict");
const pass = require("./geo-pass");

const SECRET = "test-secret-not-a-real-key";
const NOW = Date.parse("2026-12-20T15:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

test("a pass says who it belongs to, and only to a holder of the same secret", () => {
  const token = pass.mint("user_2abcDEF", { secret: SECRET, now: NOW });
  assert.match(token, /^v1\.[\w-]+\.\d+\.[\w-]+$/);
  assert.deepEqual(pass.read(token, { secret: SECRET, now: NOW }), {
    userId: "user_2abcDEF",
    issuedAt: Math.floor(NOW / 1000),
    stale: false,
  });
  assert.equal(pass.read(token, { secret: "another-secret", now: NOW }), null);
});

test("it lasts 400 days, and asks to be renewed after a week", () => {
  const token = pass.mint("user_a", { secret: SECRET, now: NOW });
  assert.equal(pass.read(token, { secret: SECRET, now: NOW + 6 * DAY }).stale, false);
  assert.equal(pass.read(token, { secret: SECRET, now: NOW + 8 * DAY }).stale, true);
  assert.equal(pass.read(token, { secret: SECRET, now: NOW + 399 * DAY }).userId, "user_a");
  assert.equal(pass.read(token, { secret: SECRET, now: NOW + 401 * DAY }), null);
  // Issued "in the future" beyond a little clock slack: not ours.
  assert.equal(pass.read(token, { secret: SECRET, now: NOW - DAY }), null);
});

test("a tampered pass is nobody's", () => {
  const token = pass.mint("user_a", { secret: SECRET, now: NOW });
  const [v, id, at, sig] = token.split(".");
  const other = Buffer.from("user_b").toString("base64url");
  const read = (t) => pass.read(t, { secret: SECRET, now: NOW });
  assert.equal(read([v, other, at, sig].join(".")), null); // someone else's id under my signature
  assert.equal(read([v, id, String(Number(at) + 1), sig].join(".")), null); // a later date
  assert.equal(read([v, id, at, sig.slice(0, -2)].join(".")), null);
  assert.equal(read([v, id, at].join(".")), null);
  assert.equal(read(["v2", id, at, sig].join(".")), null);
  assert.equal(read(""), null);
  assert.equal(read(undefined), null);
  assert.equal(read("x".repeat(600)), null);
});

test("with no secret there are no passes at all", () => {
  assert.equal(pass.mint("user_a", { secret: "", now: NOW }), null);
  const token = pass.mint("user_a", { secret: SECRET, now: NOW });
  assert.equal(pass.read(token, { secret: "", now: NOW }), null);
  assert.equal(pass.passSecret({}), "");
  assert.equal(pass.passSecret({ CLERK_SECRET_KEY: "sk" }), "sk");
  assert.equal(pass.passSecret({ CLERK_SECRET_KEY: "sk", GEO_PASS_SECRET: "own" }), "own");
});

test("the cookie is the server's alone: HttpOnly, Strict, scoped to the game API", () => {
  const cookie = pass.setCookie("TOKEN");
  assert.equal(cookie, `geo_pass=TOKEN; Path=/api/game; Max-Age=${400 * 24 * 60 * 60}; HttpOnly; SameSite=Strict; Secure`);
  assert.equal(pass.setCookie("T", { secure: false }).includes("Secure"), false);
  assert.equal(pass.clearCookie(), "geo_pass=; Path=/api/game; Max-Age=0; HttpOnly; SameSite=Strict; Secure");
});

test("the pass is found among a request's other cookies", () => {
  assert.equal(pass.fromCookieHeader("__session=abc; geo_pass=v1.a.1.b; theme=dark"), "v1.a.1.b");
  assert.equal(pass.fromCookieHeader("geo_pass=v1.a.1.b"), "v1.a.1.b");
  assert.equal(pass.fromCookieHeader("not_geo_pass=nope; other=1"), "");
  assert.equal(pass.fromCookieHeader(undefined), "");
});
