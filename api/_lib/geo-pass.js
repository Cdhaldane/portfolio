// Geo's "remember this device" pass. NOT an endpoint.
//
// Why Geo doesn't lean on the Clerk session alone: a Clerk session ends seven
// days after sign-in unless the instance's Maximum lifetime is raised, and a
// development instance keeps its browser token in a cookie written by
// JavaScript, which Safari on iPhone throws away after a week away. Either one
// signs a player out of a game she opens for two minutes a day, and then her
// scores quietly stop arriving.
//
// So Clerk is asked who someone is exactly once per device. /api/game/geo
// then hands back this pass: a cookie the server sets itself (HttpOnly, so
// script can't read it and Safari's week-long cap on script-written storage
// doesn't apply), good for 400 days and renewed as it is used. It carries a
// Clerk user id and a signature, nothing else, and it opens nothing but Geo's
// scores: the path is /api/game, and only the geo handler reads it.
//
// It is not a way round the allowlist. The handler checks the id against
// BUDGET_ALLOWED_USER_IDS on every request, so taking someone off that list
// shuts their pass too.
//
// The signing key is derived from GEO_PASS_SECRET if that is set, otherwise
// from CLERK_SECRET_KEY, which production already has. Changing either one
// signs every device out of Geo.
const crypto = require("crypto");

const COOKIE = "geo_pass";
const COOKIE_PATH = "/api/game";
/** Chrome won't keep any cookie longer than this, so there is no point asking for more. */
const MAX_AGE_S = 400 * 24 * 60 * 60;
/** A pass older than this is swapped for a fresh one the next time it is shown. */
const RENEW_AFTER_S = 7 * 24 * 60 * 60;
/** Slack for a pass that looks like it was issued slightly in the future. */
const SKEW_S = 300;

const b64 = (value) => Buffer.from(value).toString("base64url");
const passSecret = (env = process.env) => env.GEO_PASS_SECRET || env.CLERK_SECRET_KEY || "";
const keyFrom = (secret) =>
  secret ? crypto.createHmac("sha256", String(secret)).update("geo-pass:v1").digest() : null;
const sign = (key, body) => crypto.createHmac("sha256", key).update(body).digest();

/** A pass for this user, or null when there is no secret to sign it with. */
function mint(userId, { secret = passSecret(), now = Date.now() } = {}) {
  const key = keyFrom(secret);
  if (!key || !userId) return null;
  const body = `v1.${b64(String(userId))}.${Math.floor(now / 1000)}`;
  return `${body}.${b64(sign(key, body))}`;
}

/**
 * Who a pass belongs to, or null if it is forged, expired or not a pass.
 * @returns {{ userId: string, issuedAt: number, stale: boolean } | null}
 */
function read(token, { secret = passSecret(), now = Date.now() } = {}) {
  const key = keyFrom(secret);
  if (!key || typeof token !== "string" || token.length > 512) return null;
  const parts = token.split(".");
  if (parts.length !== 4 || parts[0] !== "v1" || !/^\d{1,12}$/.test(parts[2])) return null;
  const want = sign(key, parts.slice(0, 3).join("."));
  const got = Buffer.from(parts[3], "base64url");
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return null;
  const issuedAt = Number(parts[2]);
  const age = Math.floor(now / 1000) - issuedAt;
  if (age < -SKEW_S || age > MAX_AGE_S) return null;
  const userId = Buffer.from(parts[1], "base64url").toString("utf8");
  return userId ? { userId, issuedAt, stale: age > RENEW_AFTER_S } : null;
}

/** The pass in a request's Cookie header, or "". */
function fromCookieHeader(header) {
  for (const part of String(header || "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === COOKIE) return part.slice(at + 1).trim();
  }
  return "";
}

// SameSite=Strict: the pass only ever travels on the page's own fetches, never
// on a request another site started.
const attrs = (maxAge, secure) =>
  `Path=${COOKIE_PATH}; Max-Age=${maxAge}; HttpOnly; SameSite=Strict${secure ? "; Secure" : ""}`;

const setCookie = (token, { secure = true } = {}) => `${COOKIE}=${token}; ${attrs(MAX_AGE_S, secure)}`;
const clearCookie = ({ secure = true } = {}) => `${COOKIE}=; ${attrs(0, secure)}`;

module.exports = { COOKIE, MAX_AGE_S, RENEW_AFTER_S, passSecret, mint, read, fromCookieHeader, setCookie, clearCookie };
