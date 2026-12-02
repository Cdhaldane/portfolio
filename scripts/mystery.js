#!/usr/bin/env node
// NIGHTCAP from the terminal: the same pipeline the daily cron runs, against
// whatever database .env.local points at. Handy for writing the first cases
// without waiting a day per step.
//
//   npm run mystery -- status             the nights ahead at a glance
//   npm run mystery -- advance            one pipeline pass (tonight included)
//   npm run mystery -- advance --loop     keep passing every 60 s until nothing is in flight
//
// Needs POSTGRES_URL (.env.local) and ANTHROPIC_API_KEY (.env.local, or the
// root .env). Every draft and check is billed to that key: about a cent a
// case on Haiku 5.5 (estimated). Prints which database host it's about to touch.
const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../.env.local") });
if (!process.env.ANTHROPIC_API_KEY) require("dotenv").config({ path: path.resolve(__dirname, "../.env") });

const { getSql, createStore } = require("../api/_lib/mystery-db");
const { createPipeline } = require("../api/_lib/mystery-pipeline");
const { nightOf, caseNumber } = require("../api/_lib/mystery-case");
const claude = require("../api/_lib/mystery-claude");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function status(store) {
  const rows = await store.casesFrom(nightOf());
  if (!rows.length) console.log("Nothing in the works. Run: npm run mystery -- advance");
  for (const r of rows) {
    const title = r.data && r.data.title ? ` ${r.data.title}` : "";
    console.log(`  ${r.night}  #${String(caseNumber(r.night)).padStart(3)}  ${r.status.padEnd(8)} ${r.source.padEnd(6)} try ${r.attempts}${title}${r.error ? `  ! ${r.error.slice(0, 160)}` : ""}`);
  }
  return rows;
}

async function main() {
  const [cmd = "status", ...args] = process.argv.slice(2);
  const sql = getSql();
  if (!sql) throw new Error("POSTGRES_URL isn't set (.env.local).");
  try {
    console.log(`Database: ${new URL(process.env.POSTGRES_URL).hostname}`);
  } catch (_) {
    /* unparseable URL: the driver will complain */
  }
  const store = createStore(sql);
  await store.ensure();

  if (cmd === "status") {
    await status(store);
    return;
  }

  if (cmd === "advance") {
    if (!claude.configured()) throw new Error("ANTHROPIC_API_KEY isn't set (.env.local or .env).");
    const loop = args.includes("--loop");
    const pipeline = createPipeline({ store, claude });
    for (;;) {
      const r = await pipeline.advance({ budgetMs: 10 * 60 * 1000, includeTonight: true });
      for (const s of r.steps) {
        console.log(`  ${s.night}: ${s.from || ""}${s.to ? ` → ${s.to}` : ""}${s.wait ? ` (${s.wait})` : ""}${s.note ? ` · ${s.note}` : ""}${s.error ? ` ! ${s.error.slice(0, 200)}` : ""}`);
      }
      const rows = await status(store);
      if (!loop || !rows.some((row) => ["writing", "written", "queued"].includes(row.status))) return;
      await sleep(60000);
    }
  }

  throw new Error(`Unknown command "${cmd}". Try: status | advance [--loop]`);
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
