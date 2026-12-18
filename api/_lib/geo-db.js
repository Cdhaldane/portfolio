// Schema + queries for /api/game/geo. Shares the Neon client with Budgetter
// (same database, `geo_` table prefix so nothing can collide). NOT an
// endpoint itself.
//
// geo_daily is the scoreboard: one row per player per day, holding the ten
// marks of that day's daily ("1203110231": the try each answer landed on, 0
// for a miss). The primary key plus ON CONFLICT DO NOTHING means the first
// result a player sends for a day is the one that stands, so a daily can't be
// replayed for a better score from a second device.
//
// geo_players is who's playing: the name shown on the board, and that
// player's training progress so it follows them from phone to laptop.
// Clerk user ids are the only identity stored. No emails.
const { getSql } = require("./budget-db");

let ensured = false;

async function ensureGeoTables(sql) {
  if (ensured) return;
  // One round trip on a cold start. Both statements are idempotent, so two
  // instances racing through this is harmless.
  await sql.transaction([
    sql`
      CREATE TABLE IF NOT EXISTS geo_players (
        user_id     TEXT PRIMARY KEY,
        name        TEXT NOT NULL DEFAULT '',
        progress    JSONB,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
        seen_at     TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `,
    sql`
      CREATE TABLE IF NOT EXISTS geo_daily (
        user_id     TEXT NOT NULL,
        day         DATE NOT NULL,
        marks       TEXT NOT NULL CHECK (marks ~ '^[0-3]{10}$'),
        score       SMALLINT NOT NULL CHECK (score BETWEEN 0 AND 30),
        ms          INTEGER NOT NULL DEFAULT 0 CHECK (ms >= 0),
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (user_id, day)
      )
    `,
  ]);
  ensured = true;
}

/** Note that a player was here. A blank name never replaces a real one. */
async function touchPlayer(sql, userId, name) {
  await sql`
    INSERT INTO geo_players (user_id, name) VALUES (${userId}, ${name})
    ON CONFLICT (user_id) DO UPDATE
       SET name = CASE WHEN EXCLUDED.name <> '' THEN EXCLUDED.name ELSE geo_players.name END,
           seen_at = now()
  `;
}

async function listPlayers(sql) {
  const rows = await sql`SELECT user_id, name FROM geo_players ORDER BY created_at ASC, user_id ASC`;
  return rows.map((r) => ({ id: r.user_id, name: r.name || "" }));
}

/** Everyone's dailies from `since` on, oldest first. */
async function listDays(sql, since) {
  const rows = await sql`
    SELECT user_id, to_char(day, 'YYYY-MM-DD') AS day, marks, ms
      FROM geo_daily
     WHERE day >= ${since}
     ORDER BY day ASC, created_at ASC
  `;
  return rows.map((r) => ({ day: r.day, player: r.user_id, marks: Array.from(r.marks, Number), ms: r.ms }));
}

/** Keep each day that isn't already on file for this player. */
async function saveDays(sql, userId, days) {
  if (!days.length) return;
  await sql.transaction(
    days.map(
      (d) => sql`
        INSERT INTO geo_daily (user_id, day, marks, score, ms)
        VALUES (${userId}, ${d.day}, ${d.marks}, ${d.score}, ${d.ms})
        ON CONFLICT (user_id, day) DO NOTHING
      `
    )
  );
}

async function getProgress(sql, userId) {
  const rows = await sql`SELECT progress FROM geo_players WHERE user_id = ${userId}`;
  return rows[0] ? rows[0].progress : null;
}

async function saveProgress(sql, userId, progress) {
  const json = JSON.stringify(progress);
  await sql`
    INSERT INTO geo_players (user_id, progress) VALUES (${userId}, ${json}::jsonb)
    ON CONFLICT (user_id) DO UPDATE SET progress = EXCLUDED.progress, seen_at = now()
  `;
}

module.exports = { getSql, ensureGeoTables, touchPlayer, listPlayers, listDays, saveDays, getProgress, saveProgress };
