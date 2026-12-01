// NIGHTCAP's case pipeline. NOT an endpoint.
//
//   (none) ──claim──▶ writing ──batch done, passes sanitizeCase──▶ written ──check passes──▶ ready
//                        ▲            │ batch error / bad draft            │ check fails
//                        └── queued ◀─┴────────────────────────────────────┘   (failed after 3 tries)
//
// One advance() pass collects finished drafts, checks them, and starts drafts
// for the nights ahead that need one. The daily cron runs a pass, and so does
// `npm run mystery -- advance` for anyone who doesn't want to wait. A draft
// started today is collected and checked on tomorrow's pass, so the pipeline
// works LEAD nights ahead: room for a rejected draft or two before its night
// comes round. A night that still has nothing ready plays the house case.
const { nightOf, addDays, themeFor, sanitizeCase } = require("./mystery-case");

const LEAD = 3;
const MAX_ATTEMPTS = 3;
const CHECK_MS = 150000; // time to leave for one streamed fairness check
const STALE_CLAIM_MS = 15 * 60 * 1000; // a claim whose batch never got recorded
const castFor = (night) => (Number(night.slice(-2)) % 3 === 0 ? 4 : 5);

function createPipeline({ store, claude, now = () => Date.now() }) {
  async function advance({ budgetMs = 240000, includeTonight = false } = {}) {
    const started = now();
    const left = () => budgetMs - (now() - started);
    const tonight = nightOf(now());
    const steps = [];
    const rows = await store.casesFrom(tonight);
    const byNight = new Map(rows.map((r) => [r.night, r]));

    async function requeue(row, error) {
      const msg = String(error).slice(0, 1000);
      if (row.attempts >= MAX_ATTEMPTS) {
        await store.setFailed(row.night, msg);
        row.status = "failed";
        steps.push({ night: row.night, to: "failed", error: msg });
      } else {
        await store.setQueued(row.night, msg);
        row.status = "queued";
        steps.push({ night: row.night, to: "queued", error: msg });
      }
    }

    // 1. Collect finished drafts, then check them.
    for (const row of rows) {
      if (row.status === "writing" && row.batch_id) {
        let got;
        try {
          got = await claude.collectWrite(row.batch_id);
        } catch (e) {
          steps.push({ night: row.night, from: "writing", error: e.message });
          continue;
        }
        if (!got.done) {
          steps.push({ night: row.night, from: "writing", wait: "batch still running" });
          continue;
        }
        if (got.error) {
          await requeue(row, `batch: ${got.error}`);
          continue;
        }
        const draft = sanitizeCase(got.raw);
        if (!draft.ok) {
          await requeue(row, `draft: ${draft.errors.join(" ")}`);
          continue;
        }
        if (!(await store.setWritten(row.night, draft.value))) continue; // taken over meanwhile
        row.status = "written";
        row.data = draft.value;
        steps.push({ night: row.night, from: "writing", to: "written" });
      }

      if (row.status === "written") {
        if (left() < CHECK_MS) {
          steps.push({ night: row.night, from: "written", wait: "no time left to check this pass" });
          continue;
        }
        let verdict;
        try {
          verdict = await claude.checkCase(row.data);
        } catch (e) {
          // Stays written; the next pass tries the check again.
          steps.push({ night: row.night, from: "written", error: e.message });
          continue;
        }
        const j = claude.judge(row.data, verdict, { lenient: row.attempts >= MAX_ATTEMPTS });
        if (j.pass) {
          await store.setReady(row.night, row.data, j.note);
          row.status = "ready";
          steps.push({ night: row.night, from: "written", to: "ready", note: j.note });
        } else {
          await requeue(row, `check: ${j.note}`);
        }
      }
    }

    // 2. Start drafts for the nights ahead. Tonight only on request: a draft
    // started now would miss tonight unless someone keeps advancing.
    if (claude.configured()) {
      const recent = await store.recentCases(tonight);
      for (let i = includeTonight ? 0 : 1; i <= LEAD; i += 1) {
        const night = addDays(tonight, i);
        const row = byNight.get(night);
        let attempts = null;
        if (!row) {
          const claimed = await store.claim(night, themeFor(night, 0));
          attempts = claimed ? claimed.attempts : null;
        } else if (row.status === "queued") {
          const got = await store.reclaim(night, themeFor(night, row.attempts), "queued");
          attempts = got ? got.attempts : null;
        } else if (row.status === "writing" && !row.batch_id && started - new Date(row.updated_at).getTime() > STALE_CLAIM_MS) {
          const got = await store.reclaim(night, themeFor(night, row.attempts), "writing");
          attempts = got ? got.attempts : null;
        }
        if (attempts === null) continue;
        const theme = themeFor(night, attempts - 1);
        try {
          const batchId = await claude.submitWrite(night, { theme, cast: castFor(night), avoid: recent });
          await store.setBatch(night, batchId);
          steps.push({ night, to: "writing", note: `${theme} (try ${attempts})` });
        } catch (e) {
          await store.setQueued(night, `submit: ${e.message}`);
          steps.push({ night, to: "queued", error: e.message });
        }
      }
    }

    return { tonight, steps };
  }

  return { advance };
}

module.exports = { createPipeline, LEAD, MAX_ATTEMPTS };
