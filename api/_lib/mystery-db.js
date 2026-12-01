// Schema + queries for NIGHTCAP (/api/game/mystery*). Shares the Neon client
// with the other tools; the `mystery_` prefix keeps it apart. NOT an endpoint.
//
//   mystery_cases    one row per night: the pipeline's progress, then the case
//                    itself (truth included; the handler only ever sends views
//                    cut from it) and the night's question count for the cap.
//   mystery_players  one detective on one night: a hashed secret, questions
//                    used, the notebook of fact ids, and the accusation.
//   mystery_turns    every question and answer, so each suspect remembers
//                    what this detective already asked them.
//
// Nights are 'YYYY-MM-DD' text (Toronto, 4 am rollover), which sorts like a
// date and comes back from the driver as the same string it went in as.
// Status changes are guarded in the WHERE clause, so a cron pass and a local
// `npm run mystery` pass can overlap without undoing each other.
const { getSql } = require("./budget-db");

function createStore(sql) {
  let ensured = false;

  async function ensure() {
    if (ensured) return;
    // Idempotent, so two cold starts racing through this is harmless.
    await sql`
      CREATE TABLE IF NOT EXISTS mystery_cases (
        night       TEXT PRIMARY KEY,
        status      TEXT NOT NULL,
        source      TEXT NOT NULL DEFAULT 'claude',
        batch_id    TEXT,
        attempts    INTEGER NOT NULL DEFAULT 0,
        theme       TEXT,
        data        JSONB,
        note        TEXT,
        error       TEXT,
        asked       INTEGER NOT NULL DEFAULT 0,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `;
    await sql`
      CREATE TABLE IF NOT EXISTS mystery_players (
        id           TEXT PRIMARY KEY,
        night        TEXT NOT NULL REFERENCES mystery_cases(night) ON DELETE CASCADE,
        name         TEXT NOT NULL,
        secret_hash  TEXT NOT NULL,
        ip_hash      TEXT,
        asked        INTEGER NOT NULL DEFAULT 0,
        notebook     JSONB NOT NULL DEFAULT '[]'::jsonb,
        accused      TEXT,
        motive       INTEGER,
        solved       BOOLEAN,
        score        INTEGER,
        accused_at   TIMESTAMPTZ,
        created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `;
    await sql`CREATE INDEX IF NOT EXISTS mystery_players_night ON mystery_players (night)`;
    await sql`
      CREATE TABLE IF NOT EXISTS mystery_turns (
        id          SERIAL PRIMARY KEY,
        player_id   TEXT NOT NULL REFERENCES mystery_players(id) ON DELETE CASCADE,
        suspect     TEXT NOT NULL,
        question    TEXT NOT NULL,
        answer      TEXT NOT NULL,
        revealed    JSONB NOT NULL DEFAULT '[]'::jsonb,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `;
    await sql`CREATE INDEX IF NOT EXISTS mystery_turns_player ON mystery_turns (player_id, id)`;
    ensured = true;
  }

  const json = (v) => JSON.stringify(v);
  const first = (rows) => rows[0] || null;

  return {
    ensure,

    // ---- cases ----------------------------------------------------------
    getCase: async (night) =>
      first(await sql`
        SELECT night, status, source, batch_id, attempts, theme, data, note, error, asked, updated_at
          FROM mystery_cases WHERE night = ${night}`),

    casesFrom: (night) => sql`
      SELECT night, status, source, batch_id, attempts, theme, data, note, error, updated_at
        FROM mystery_cases WHERE night >= ${night} ORDER BY night`,

    /** One line per recent live case, so the writer doesn't repeat itself. */
    recentCases: async (night, limit = 12) =>
      (
        await sql`
          SELECT data->>'title' AS title, data->'victim'->>'role' AS role, data->'solution'->>'method' AS method
            FROM mystery_cases
           WHERE night < ${night} AND status = 'ready' AND source = 'claude'
           ORDER BY night DESC LIMIT ${limit}`
      ).map((r) => `${r.title} (victim: ${r.role}; method: ${String(r.method || "").slice(0, 120)})`),

    /** Start a night's first draft. Null if the night already has a row. */
    claim: async (night, theme) =>
      first(await sql`
        INSERT INTO mystery_cases (night, status, theme, attempts)
        VALUES (${night}, 'writing', ${theme}, 1)
        ON CONFLICT (night) DO NOTHING
        RETURNING attempts`),

    /** Start another draft for a night in `from` status. Null if someone else got there first. */
    reclaim: async (night, theme, from) =>
      first(await sql`
        UPDATE mystery_cases
           SET status = 'writing', theme = ${theme}, attempts = attempts + 1, batch_id = NULL, updated_at = now()
         WHERE night = ${night} AND status = ${from}
        RETURNING attempts`),

    setBatch: (night, batchId) => sql`
      UPDATE mystery_cases SET batch_id = ${batchId}, updated_at = now()
       WHERE night = ${night} AND status = 'writing'`,

    setWritten: async (night, data) =>
      first(await sql`
        UPDATE mystery_cases SET status = 'written', data = ${json(data)}::jsonb, error = NULL, updated_at = now()
         WHERE night = ${night} AND status = 'writing'
        RETURNING night`),

    setReady: async (night, data, note) =>
      first(await sql`
        UPDATE mystery_cases
           SET status = 'ready', source = 'claude', data = ${json(data)}::jsonb, note = ${note}, error = NULL, updated_at = now()
         WHERE night = ${night} AND status IN ('writing', 'written')
        RETURNING night`),

    setQueued: (night, error) => sql`
      UPDATE mystery_cases SET status = 'queued', batch_id = NULL, error = ${error}, updated_at = now()
       WHERE night = ${night} AND status IN ('writing', 'written')`,

    setFailed: (night, error) => sql`
      UPDATE mystery_cases SET status = 'failed', batch_id = NULL, error = ${error}, updated_at = now()
       WHERE night = ${night} AND status <> 'ready'`,

    /** Serve the house case tonight. Never replaces a case that's already live. */
    installSeed: async (night, data) =>
      first(await sql`
        INSERT INTO mystery_cases (night, status, source, data)
        VALUES (${night}, 'ready', 'seed', ${json(data)}::jsonb)
        ON CONFLICT (night) DO UPDATE
           SET status = 'ready', source = 'seed', data = EXCLUDED.data, batch_id = NULL, updated_at = now()
         WHERE mystery_cases.status <> 'ready'
        RETURNING night`),

    /** Count one question against the night's cap. Null once the cap is reached. */
    bumpAsked: async (night, cap) =>
      first(await sql`
        UPDATE mystery_cases SET asked = asked + 1
         WHERE night = ${night} AND asked < ${cap}
        RETURNING asked`),

    unbumpAsked: (night) => sql`UPDATE mystery_cases SET asked = GREATEST(asked - 1, 0) WHERE night = ${night}`,

    // ---- players --------------------------------------------------------
    countPlayers: async (night, ipHash) =>
      (await sql`SELECT count(*)::int AS n FROM mystery_players WHERE night = ${night} AND ip_hash = ${ipHash}`)[0].n,

    addPlayer: ({ id, night, name, secretHash, ipHash }) => sql`
      INSERT INTO mystery_players (id, night, name, secret_hash, ip_hash)
      VALUES (${id}, ${night}, ${name}, ${secretHash}, ${ipHash})`,

    getPlayer: async (id) =>
      first(await sql`
        SELECT id, night, name, secret_hash, asked, notebook, accused, motive, solved, score, accused_at
          FROM mystery_players WHERE id = ${id}`),

    /** Spend one question. Null when they're out of questions or have already accused. */
    takeQuestion: async (id, max) =>
      first(await sql`
        UPDATE mystery_players SET asked = asked + 1
         WHERE id = ${id} AND asked < ${max} AND accused_at IS NULL
        RETURNING asked`),

    giveBackQuestion: (id) => sql`UPDATE mystery_players SET asked = GREATEST(asked - 1, 0) WHERE id = ${id}`,

    /** Record a turn and fold what it revealed into the notebook. Resolves the notebook. */
    addTurn: async ({ playerId, suspect, question, answer, revealed }) => {
      await sql`
        INSERT INTO mystery_turns (player_id, suspect, question, answer, revealed)
        VALUES (${playerId}, ${suspect}, ${question}, ${answer}, ${json(revealed)}::jsonb)`;
      const row = first(await sql`
        UPDATE mystery_players
           SET notebook = (
             SELECT COALESCE(jsonb_agg(DISTINCT v), '[]'::jsonb)
               FROM jsonb_array_elements_text(mystery_players.notebook || ${json(revealed)}::jsonb) AS t(v)
           )
         WHERE id = ${playerId}
        RETURNING notebook`);
      return row ? row.notebook : [];
    },

    turns: (playerId) => sql`
      SELECT suspect, question, answer, revealed
        FROM mystery_turns WHERE player_id = ${playerId} ORDER BY id`,

    /** The one accusation. Null if this detective has already made it. */
    accuse: async (id, { accused, motive, solved, score }) =>
      first(await sql`
        UPDATE mystery_players
           SET accused = ${accused}, motive = ${motive}, solved = ${solved}, score = ${score}, accused_at = now()
         WHERE id = ${id} AND accused_at IS NULL
        RETURNING accused, motive, solved, score`),

    board: (night, limit = 20) => sql`
      SELECT name, asked, solved, score
        FROM mystery_players
       WHERE night = ${night} AND accused_at IS NOT NULL
       ORDER BY score DESC, accused_at ASC
       LIMIT ${limit}`,

    archive: (before, limit = 14) => sql`
      SELECT c.night, c.data->>'title' AS title, c.data->>'tagline' AS tagline,
             count(p.id) FILTER (WHERE p.accused_at IS NOT NULL)::int AS played,
             count(p.id) FILTER (WHERE p.solved)::int AS solved
        FROM mystery_cases c
        LEFT JOIN mystery_players p ON p.night = c.night
       WHERE c.night < ${before} AND c.status = 'ready'
       GROUP BY c.night
       ORDER BY c.night DESC
       LIMIT ${limit}`,
  };
}

module.exports = { getSql, createStore };
