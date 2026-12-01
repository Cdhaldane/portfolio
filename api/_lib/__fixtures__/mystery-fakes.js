// In-memory stand-ins for mystery-db.js and mystery-claude.js, with the same
// guarded status changes, for the NIGHTCAP handler and pipeline tests.
const real = require("../mystery-claude");

function fakeStore() {
  const cases = new Map();
  const players = new Map();
  const turns = [];
  let turnId = 0;
  const copy = (v) => (v ? JSON.parse(JSON.stringify(v)) : null);
  const row = (night, extra) => ({
    night,
    status: "writing",
    source: "claude",
    batch_id: null,
    attempts: 0,
    theme: null,
    data: null,
    note: null,
    error: null,
    asked: 0,
    updated_at: new Date().toISOString(),
    ...extra,
  });

  return {
    cases,
    players,
    turnsLog: turns,
    ensure: async () => {},

    getCase: async (night) => copy(cases.get(night)),
    casesFrom: async (night) =>
      [...cases.values()].filter((r) => r.night >= night).sort((a, b) => (a.night < b.night ? -1 : 1)).map(copy),
    recentCases: async () => ["An Old Case (victim: baker; method: poison)"],
    claim: async (night, theme) => {
      if (cases.has(night)) return null;
      cases.set(night, row(night, { attempts: 1, theme }));
      return { attempts: 1 };
    },
    reclaim: async (night, theme, from) => {
      const r = cases.get(night);
      if (!r || r.status !== from) return null;
      Object.assign(r, { status: "writing", theme, attempts: r.attempts + 1, batch_id: null });
      return { attempts: r.attempts };
    },
    setBatch: async (night, batchId) => {
      const r = cases.get(night);
      if (r && r.status === "writing") r.batch_id = batchId;
    },
    setWritten: async (night, data) => {
      const r = cases.get(night);
      if (!r || r.status !== "writing") return null;
      Object.assign(r, { status: "written", data: copy(data), error: null });
      return { night };
    },
    setReady: async (night, data, note) => {
      const r = cases.get(night);
      if (!r || !["writing", "written"].includes(r.status)) return null;
      Object.assign(r, { status: "ready", source: "claude", data: copy(data), note, error: null });
      return { night };
    },
    setQueued: async (night, error) => {
      const r = cases.get(night);
      if (r && ["writing", "written"].includes(r.status)) Object.assign(r, { status: "queued", batch_id: null, error });
    },
    setFailed: async (night, error) => {
      const r = cases.get(night);
      if (r && r.status !== "ready") Object.assign(r, { status: "failed", batch_id: null, error });
    },
    installSeed: async (night, data) => {
      const r = cases.get(night);
      if (r && r.status === "ready") return null;
      cases.set(night, { ...(r || row(night)), status: "ready", source: "seed", data: copy(data), batch_id: null });
      return { night };
    },
    bumpAsked: async (night, cap) => {
      const r = cases.get(night);
      if (!r || r.asked >= cap) return null;
      r.asked += 1;
      return { asked: r.asked };
    },
    unbumpAsked: async (night) => {
      const r = cases.get(night);
      if (r) r.asked = Math.max(r.asked - 1, 0);
    },

    countPlayers: async (night, ipHash) => [...players.values()].filter((p) => p.night === night && p.ip_hash === ipHash).length,
    addPlayer: async ({ id, night, name, secretHash, ipHash }) => {
      players.set(id, {
        id,
        night,
        name,
        secret_hash: secretHash,
        ip_hash: ipHash,
        asked: 0,
        notebook: [],
        accused: null,
        motive: null,
        solved: null,
        score: null,
        accused_at: null,
      });
    },
    getPlayer: async (id) => copy(players.get(id)),
    takeQuestion: async (id, max) => {
      const p = players.get(id);
      if (!p || p.asked >= max || p.accused_at) return null;
      p.asked += 1;
      return { asked: p.asked };
    },
    giveBackQuestion: async (id) => {
      const p = players.get(id);
      if (p) p.asked = Math.max(p.asked - 1, 0);
    },
    addTurn: async ({ playerId, suspect, question, answer, revealed }) => {
      turnId += 1;
      turns.push({ id: turnId, player_id: playerId, suspect, question, answer, revealed: [...revealed] });
      const p = players.get(playerId);
      p.notebook = [...new Set([...p.notebook, ...revealed])].sort();
      return [...p.notebook];
    },
    turns: async (playerId) => turns.filter((t) => t.player_id === playerId).map(copy),
    accuse: async (id, { accused, motive, solved, score }) => {
      const p = players.get(id);
      if (!p || p.accused_at) return null;
      Object.assign(p, { accused, motive, solved, score, accused_at: new Date(Date.now() + turnId).toISOString() });
      return { accused, motive, solved, score };
    },
    board: async (night) =>
      [...players.values()]
        .filter((p) => p.night === night && p.accused_at)
        .sort((a, b) => b.score - a.score || (a.accused_at < b.accused_at ? -1 : 1))
        .map(({ name, asked, solved, score }) => ({ name, asked, solved, score })),
    archive: async (before) =>
      [...cases.values()]
        .filter((r) => r.night < before && r.status === "ready")
        .sort((a, b) => (a.night < b.night ? 1 : -1))
        .map((r) => {
          const ps = [...players.values()].filter((p) => p.night === r.night);
          return {
            night: r.night,
            title: r.data.title,
            tagline: r.data.tagline,
            played: ps.filter((p) => p.accused_at).length,
            solved: ps.filter((p) => p.solved).length,
          };
        }),
  };
}

/**
 * A scripted Claude. `results` maps batch ids to collectWrite() results;
 * `verdict(c)` and `answer(c, id, history, question)` script the rest.
 */
function fakeClaude({ verdict, answer, configured = true } = {}) {
  const calls = { submit: [], collect: [], check: [], ask: [] };
  const results = new Map();
  return {
    calls,
    results,
    judge: real.judge,
    configured: () => configured,
    submitWrite: async (night, input) => {
      calls.submit.push({ night, ...input });
      return `batch-${night}-${calls.submit.length}`;
    },
    collectWrite: async (id) => {
      calls.collect.push(id);
      return results.get(id) || { done: false };
    },
    checkCase: async (c) => {
      calls.check.push(c.title);
      const v = verdict ? verdict(c) : null;
      if (v instanceof Error) throw v;
      return v || { killer: c.solution.killer, motive: c.solution.motive, proof: [], confidence: "certain", fileAlone: false, problems: [] };
    },
    interrogate: async (c, id, history, question) => {
      calls.ask.push({ id, history: history.map((h) => h.question), question });
      const a = answer ? answer(c, id, history, question) : { reply: `${id} says something.`, revealed: [] };
      if (a instanceof Error) throw a;
      return a;
    },
  };
}

module.exports = { fakeStore, fakeClaude };
