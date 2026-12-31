// Our own sign-in: people live in this site's database (app_users), not in an
// outside service. Budgetter uses it; the other private tools still sign in
// with Clerk through budget-auth.js. NOT an endpoint itself.
//
//  - Passwords are hashed with scrypt (Node's own crypto), a fresh salt each,
//    with the cost settings stored in the hash so they can be raised later.
//  - Signing in makes a random session token. The browser holds it in an
//    HttpOnly cookie (page scripts can't read it); the database keeps only its
//    SHA-256, so a copy of the database can't be used to sign in.
//  - Being in app_users is not enough: `apps` names the tools a person may
//    open. Empty = none, so a new row lets nobody in by accident. "admin" is
//    one of them: it opens the page that invites and manages people. Only
//    scripts/app-users.js can hand that one out.
//  - A forgotten (or first) password is set with a short code sent by email.
//    A code, not a link: a link would open in the browser instead of the
//    installed app, and would sit in the address bar and the page analytics.
//
// app_users.id is TEXT because the first people came over from Clerk with
// their ids unchanged, which is what keeps every existing row theirs.
const crypto = require("crypto");
const { HttpError, sendAuthError } = require("./http-error");
const { getSql } = require("./budget-db");
const { newInviteCode, normalizeInviteCode } = require("./budget-invite");

const COOKIE = "ch_session";
const SESSION_DAYS = 30;
const CODE_MINUTES = 30;
const ADMIN = "admin";
const SCRYPT = { N: 65536, r: 8, p: 1, keylen: 64, maxmem: 160 * 1024 * 1024 };

// ---------------------------------------------------------------------------
// Tables

let ensured;
/** Create the user tables once per warm instance, in one round trip. */
function ensureUserTables(sql) {
  if (!ensured) {
    ensured = sql
      .transaction([
        sql`
          CREATE TABLE IF NOT EXISTS app_users (
            id TEXT PRIMARY KEY,
            email TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL,
            password_hash TEXT,
            apps TEXT[] NOT NULL DEFAULT '{}',
            disabled_at TIMESTAMPTZ,
            last_login_at TIMESTAMPTZ,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now()
          )`,
        sql`
          CREATE TABLE IF NOT EXISTS app_user_sessions (
            token_hash TEXT PRIMARY KEY,
            user_id TEXT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            expires_at TIMESTAMPTZ NOT NULL
          )`,
        sql`CREATE INDEX IF NOT EXISTS app_user_sessions_user_idx ON app_user_sessions (user_id)`,
        sql`
          CREATE TABLE IF NOT EXISTS app_user_codes (
            id SERIAL PRIMARY KEY,
            user_id TEXT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
            code_hash TEXT NOT NULL,
            expires_at TIMESTAMPTZ NOT NULL,
            used_at TIMESTAMPTZ
          )`,
        sql`CREATE INDEX IF NOT EXISTS app_user_codes_user_idx ON app_user_codes (user_id)`,
        sql`
          CREATE TABLE IF NOT EXISTS app_rate (
            key TEXT NOT NULL,
            at TIMESTAMPTZ NOT NULL DEFAULT now()
          )`,
        sql`CREATE INDEX IF NOT EXISTS app_rate_key_idx ON app_rate (key, at)`,
      ])
      .catch((err) => {
        ensured = undefined; // let the next request retry
        throw err;
      });
  }
  return ensured;
}

// ---------------------------------------------------------------------------
// Passwords

const derive = (password, salt, { N, r, p, keylen }) =>
  new Promise((resolve, reject) => {
    crypto.scrypt(
      password.normalize("NFKC"),
      salt,
      keylen,
      { N, r, p, maxmem: SCRYPT.maxmem },
      (err, key) => (err ? reject(err) : resolve(key))
    );
  });

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await derive(password, salt, SCRYPT);
  return ["scrypt", SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString("base64url"), key.toString("base64url")].join("$");
}

async function verifyPassword(password, stored) {
  const [scheme, N, r, p, salt, key] = String(stored || "").split("$");
  if (scheme !== "scrypt" || !key) return false;
  const expected = Buffer.from(key, "base64url");
  const actual = await derive(password, Buffer.from(salt, "base64url"), {
    N: Number(N),
    r: Number(r),
    p: Number(p),
    keylen: expected.length,
  });
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

// A real hash to check against when the email is unknown, so "no such person"
// takes as long as "wrong password" and the two can't be told apart by timing.
let decoy;
async function verifyAgainstNothing(password) {
  if (!decoy) decoy = hashPassword(crypto.randomBytes(12).toString("hex"));
  await verifyPassword(password, await decoy);
  return false;
}

/** Why a new password isn't acceptable, or null when it is. */
function passwordProblem(password) {
  if (typeof password !== "string" || password.length < 10) return "Use at least 10 characters.";
  if (password.length > 200) return "That's too long: 200 characters at most.";
  return null;
}

const cleanEmail = (value) => String(value || "").trim().toLowerCase().slice(0, 120);
const isEmail = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

// ---------------------------------------------------------------------------
// Sessions

const hashToken = (token) => crypto.createHash("sha256").update(String(token)).digest("hex");

/** One cookie's value from the raw header (req.cookies isn't always there). */
function readCookie(req, name) {
  for (const part of String(req.headers?.cookie || "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return "";
}

const isHttps = (req) =>
  String(req.headers?.["x-forwarded-proto"] || "").split(",")[0] === "https" ||
  process.env.VERCEL_ENV === "production";

function setCookie(req, res, value, maxAge) {
  const parts = [`${COOKIE}=${value}`, "Path=/", "HttpOnly", "SameSite=Lax", `Max-Age=${maxAge}`];
  if (isHttps(req)) parts.push("Secure");
  res.setHeader("Set-Cookie", parts.join("; "));
}

async function startSession(req, res, sql, userId) {
  const token = crypto.randomBytes(32).toString("base64url");
  await sql`
    INSERT INTO app_user_sessions (token_hash, user_id, expires_at)
    VALUES (${hashToken(token)}, ${userId}, now() + make_interval(days => ${SESSION_DAYS}))
  `;
  setCookie(req, res, token, SESSION_DAYS * 86400);
}

async function endSession(req, res, sql) {
  const token = readCookie(req, COOKIE);
  if (token) await sql`DELETE FROM app_user_sessions WHERE token_hash = ${hashToken(token)}`;
  setCookie(req, res, "", 0);
}

// ---------------------------------------------------------------------------
// Requests

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const LOCAL_HOST = /^(localhost|127\.0\.0\.1)(:\d+)?$/;

/**
 * The cookie travels with every request the browser makes here, including one
 * another website starts. Anything that changes data must therefore come from
 * our own pages, and the Origin header (or Sec-Fetch-Site where a browser
 * leaves Origin out) has to say so.
 */
function assertSameOrigin(req) {
  if (SAFE_METHODS.has(req.method)) return;
  const refuse = () => new HttpError(403, { error: "That request didn't come from this site.", code: "bad_origin" });
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "");
  const origin = req.headers.origin;
  if (origin) {
    let from = "";
    try {
      from = new URL(origin).host;
    } catch (_) {
      /* not a URL: refused below */
    }
    const bothLocal = LOCAL_HOST.test(from) && LOCAL_HOST.test(host);
    if (!from || (from !== host && !bothLocal)) throw refuse();
    return;
  }
  const site = req.headers["sec-fetch-site"];
  if (site && site !== "same-origin" && site !== "none") throw refuse();
}

const signedOut = () => new HttpError(401, { error: "Sign in to continue.", code: "unauthenticated" });

function requireSql(sql = getSql()) {
  if (!sql) {
    throw new HttpError(503, { error: "The database isn't configured yet.", code: "unconfigured" });
  }
  return sql;
}

/** The signed-in person ({id, email, name, apps}), or null. */
async function currentUser(req, sql) {
  const token = readCookie(req, COOKIE);
  if (!token || token.length > 200) return null;
  await ensureUserTables(sql);
  const [row] = await sql`
    SELECT u.id, u.email, u.name, u.apps
      FROM app_user_sessions s
      JOIN app_users u ON u.id = s.user_id
     WHERE s.token_hash = ${hashToken(token)}
       AND s.expires_at > now()
       AND u.disabled_at IS NULL
  `;
  return row || null;
}

/**
 * Who is asking, and may they open this tool? Every /api/budget handler calls
 * this before it touches data.
 * @returns {Promise<{ userId: string, user: object }>}
 * @throws {HttpError} 401 (signed out), 403 (other site / no access), 503 (no database)
 */
async function requireUser(req, { app = "budgetter", sql: given } = {}) {
  assertSameOrigin(req);
  if (!readCookie(req, COOKIE)) throw signedOut();
  const user = await currentUser(req, requireSql(given));
  if (!user) throw signedOut();
  if (!(user.apps || []).includes(app)) {
    const error = app === ADMIN ? "Only the admin can do that." : "This account can't open Budgetter.";
    throw new HttpError(403, { error, code: "no_access" });
  }
  return { userId: user.id, user };
}

/** What the page may know about the person signed in. */
const publicUser = (u) => ({
  id: u.id,
  name: u.name,
  email: u.email,
  isAdmin: (u.apps || []).includes(ADMIN),
});

/** The visitor's address as Vercel reports it (only ever a rate-limit key). */
const clientIp = (req) =>
  String(req.headers["x-real-ip"] || String(req.headers["x-forwarded-for"] || "").split(",")[0] || "").trim() ||
  req.socket?.remoteAddress ||
  "unknown";

/** Allow `max` uses of `key` per window, then 429. Counted in Postgres. */
async function rateLimit(sql, key, max, windowSeconds, message = "Too many tries. Wait a few minutes.") {
  const [{ n }] = await sql`
    SELECT COUNT(*)::int AS n FROM app_rate
     WHERE key = ${key} AND at > now() - make_interval(secs => ${windowSeconds})
  `;
  if (n >= max) throw new HttpError(429, { error: message, code: "too_many" });
  await sql`INSERT INTO app_rate (key) VALUES (${key})`;
  if (Math.random() < 0.05) await sql`DELETE FROM app_rate WHERE at < now() - interval '2 days'`;
}

const clearRate = (sql, key) => sql`DELETE FROM app_rate WHERE key = ${key}`;

// ---------------------------------------------------------------------------
// Emailed codes (first password, forgotten password, invitation)

// Bound to the person, so one person's code is never a way in for another.
const hashCode = (userId, code) => {
  const clean = normalizeInviteCode(code);
  if (!clean) return null;
  return crypto.createHash("sha256").update(`app-code|${userId}|${clean}`).digest("hex");
};

/** A fresh code for this person; earlier unused ones stop working. */
async function issueCode(sql, userId, minutes = CODE_MINUTES) {
  const code = newInviteCode();
  await sql.transaction([
    sql`DELETE FROM app_user_codes WHERE user_id = ${userId}`,
    sql`
      INSERT INTO app_user_codes (user_id, code_hash, expires_at)
      VALUES (${userId}, ${hashCode(userId, code)}, now() + make_interval(mins => ${minutes}))`,
  ]);
  return code;
}

/** Spend a code. True exactly once, and only before it expires. */
async function useCode(sql, userId, code) {
  const hash = hashCode(userId, code);
  if (!hash) return false;
  const rows = await sql`
    UPDATE app_user_codes SET used_at = now()
     WHERE user_id = ${userId} AND code_hash = ${hash} AND used_at IS NULL AND expires_at > now()
    RETURNING id
  `;
  return rows.length > 0;
}

module.exports = {
  ADMIN,
  CODE_MINUTES,
  COOKIE,
  HttpError,
  assertSameOrigin,
  cleanEmail,
  clearRate,
  clientIp,
  currentUser,
  endSession,
  ensureUserTables,
  hashCode,
  hashPassword,
  hashToken,
  isEmail,
  issueCode,
  passwordProblem,
  publicUser,
  rateLimit,
  readCookie,
  requireSql,
  requireUser,
  sendAuthError,
  startSession,
  useCode,
  verifyAgainstNothing,
  verifyPassword,
};
