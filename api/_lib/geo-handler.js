// The /api/game/geo request handler, built from injected dependencies so the
// sign-in, validation and "first result stands" rules are unit-tested without
// Clerk or Neon (see geo-handler.test.js). NOT an endpoint;
// api/_lib/handlers/geo.js wires it up and api/game/[action].js routes to it.
//
//   GET                                   → the scoreboard and my progress:
//                                           { me, players, days, progress }
//   POST { action: "hello", name }        → the same, and remember my name.
//                                           The page sends this once, with a
//                                           Clerk token, right after sign-in
//   POST { action: "days", days: [{ day, marks, ms }] }
//                                         → keep finished dailies (the first
//                                           result for a day is the one that
//                                           stands), then the scoreboard
//   POST { action: "progress", mastery, bestStreak }
//                                         → fold this device's training
//                                           progress into what is on file
//   POST { action: "bye" }                → forget this device
//
// Who is asking is settled one of two ways, in this order:
//   1. a Clerk session token (Authorization: Bearer), checked by the same
//      requireUser() as every other private surface. A good one also earns
//      the device its pass.
//   2. the pass: Geo's own long-lived cookie (see geo-pass.js for why).
// Either way the user id must be on BUDGET_ALLOWED_USER_IDS, the same
// fail-closed list as Budgetter and Bowler, checked on every request.
//
// Like the other private handlers, nothing about server config is said to a
// caller who hasn't been identified: the database is looked for only after.
const {
  KEEP_DAYS,
  todayUtc,
  shiftDay,
  validateDays,
  validateProgress,
  readProgress,
  mergeMastery,
  cleanName,
} = require("./geo-normalize");

const AUTH = Object.freeze({ allowlistEnv: "BUDGET_ALLOWED_USER_IDS", product: "Geo" });
/** A full year of days plus every card's progress is about 35KB. */
const MAX_BODY_CHARS = 96 * 1024;

function bearer(req) {
  const header = String((req.headers && req.headers.authorization) || "");
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  // A fetch wrapper that stringifies a missing token must not count as one.
  return token && token !== "null" && token !== "undefined" ? token : "";
}

/** Behind Vercel everything is https; plain http only happens on localhost. */
const isSecure = (req) => String(req.headers["x-forwarded-proto"] || "https").split(",")[0].trim() !== "http";

/**
 * Writes must come from the page itself. The pass is SameSite=Strict, so a
 * browser already won't attach it to another site's request; this is the
 * second lock, for anything that slips past that.
 */
function sameOrigin(req) {
  // The browser sets this one itself; page script can't forge it.
  const site = req.headers["sec-fetch-site"];
  if (site) return site === "same-origin";
  // Older browsers: compare the Origin with the host that was asked for.
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const { host } = new URL(origin);
    return host === req.headers["x-forwarded-host"] || host === req.headers.host;
  } catch (_) {
    return false;
  }
}

function createGeoHandler({ requireUser, HttpError, allowedUserIds, pass, getSql, db, now = Date.now }) {
  const issue = (req, res, userId) => {
    const token = pass.mint(userId, { now: now() });
    if (token) res.setHeader("Set-Cookie", pass.setCookie(token, { secure: isSecure(req) }));
  };

  /** @returns {Promise<string>} the caller's user id, or throws an HttpError */
  async function identify(req, res) {
    if (bearer(req)) {
      try {
        const { userId } = await requireUser(req, AUTH);
        issue(req, res, userId);
        return userId;
      } catch (err) {
        // A Clerk token that has run out is exactly what the pass is for.
        // Anything else (not on the list, auth not set up) is final.
        if (!(err instanceof HttpError) || err.status !== 401) throw err;
      }
    }
    const held = pass.read(pass.fromCookieHeader(req.headers.cookie), { now: now() });
    if (!held) throw new HttpError(401, { error: "Sign in to keep score.", code: "unauthenticated" });
    if (!allowedUserIds(AUTH.allowlistEnv).includes(held.userId)) {
      res.setHeader("Set-Cookie", pass.clearCookie({ secure: isSecure(req) }));
      throw new HttpError(403, {
        error: "This account isn't on the Geo allowlist.",
        code: "not_allowlisted",
        userId: held.userId,
      });
    }
    if (held.stale) issue(req, res, held.userId);
    return held.userId;
  }

  async function stateFor(sql, userId) {
    const since = shiftDay(todayUtc(now()), -KEEP_DAYS);
    const [known, days, progress] = await Promise.all([
      db.listPlayers(sql),
      db.listDays(sql, since),
      db.getProgress(sql, userId),
    ]);
    const names = new Map(known.map((p) => [p.id, p.name]));
    // Me first, then everyone else in the order they joined.
    const ids = [...new Set([userId, ...known.map((p) => p.id), ...days.map((d) => d.player)])];
    const players = ids.map((id) => ({ id, name: names.get(id) || "" }));
    return { ok: true, me: players[0], players, days, progress: progress ? readProgress(progress) : null };
  }

  async function saveProgress(res, sql, userId, body) {
    const parsed = validateProgress(body);
    if (!parsed.ok) return res.status(400).json({ error: parsed.error });
    const stored = readProgress(await db.getProgress(sql, userId));
    const merged = {
      mastery: mergeMastery(stored.mastery, parsed.value.mastery),
      bestStreak: Math.max(stored.bestStreak, parsed.value.bestStreak),
    };
    await db.saveProgress(sql, userId, merged);
    return res.status(200).json({ ok: true, progress: merged });
  }

  return async function geoHandler(req, res) {
    res.setHeader("Cache-Control", "no-store");
    if (req.method !== "GET" && req.method !== "POST") {
      res.setHeader("Allow", "GET, POST");
      return res.status(405).json({ error: "Method not allowed" });
    }
    const posted = req.method === "POST";
    const body = posted && req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};

    try {
      if (posted) {
        if (!sameOrigin(req)) {
          throw new HttpError(403, { error: "That request didn't come from Geo.", code: "cross_site" });
        }
        if (JSON.stringify(body).length > MAX_BODY_CHARS) {
          return res.status(413).json({ error: "That's too much to save in one go." });
        }
        // Forgetting a device needs no proof of who it was.
        if (body.action === "bye") {
          res.setHeader("Set-Cookie", pass.clearCookie({ secure: isSecure(req) }));
          return res.status(200).json({ ok: true });
        }
      }

      const userId = await identify(req, res);
      const sql = getSql();
      if (!sql) {
        throw new HttpError(503, { error: "The scoreboard's database isn't configured yet.", code: "unconfigured" });
      }
      await db.ensureGeoTables(sql);

      if (!posted) return res.status(200).json(await stateFor(sql, userId));

      switch (body.action) {
        case "hello":
          await db.touchPlayer(sql, userId, cleanName(body.name));
          return res.status(200).json(await stateFor(sql, userId));
        case "days": {
          const parsed = validateDays(body.days, now());
          if (!parsed.ok) return res.status(400).json({ error: parsed.error });
          await db.touchPlayer(sql, userId, "");
          await db.saveDays(sql, userId, parsed.value);
          return res.status(200).json(await stateFor(sql, userId));
        }
        case "progress":
          return await saveProgress(res, sql, userId, body);
        default:
          return res.status(400).json({ error: "Unknown action." });
      }
    } catch (err) {
      if (err instanceof HttpError) return res.status(err.status).json(err.payload);
      console.error("Geo API error:", err);
      return res.status(500).json({ error: "Something went wrong. Please try again." });
    }
  };
}

module.exports = { createGeoHandler, AUTH };
