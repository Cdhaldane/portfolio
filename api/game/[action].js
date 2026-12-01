// Vercel serverless function — ALL /api/game/* routes.
//
// One dynamic function, same reasoning as api/budget/[action].js: the Hobby plan caps
// a deployment at 12 serverless functions and counts FILES under api/, not routes.
// The handlers live under api/_lib/handlers/, whose underscore prefix keeps Vercel
// from bundling them as functions of their own.
//
// Gallows Hymn's leaderboard:
//   GET  /api/game/board            the top runs
//   GET  /api/game/replay?player=…  one run's replay, to recompute it
//   POST /api/game/submit           bank a finished run
//
// NIGHTCAP, the nightly murder mystery (/dashboard/nightcap): every action
// that starts with "mystery". See api/_lib/mystery-handler.js for the list.
const hymn = require("../_lib/handlers/hymn.js");

// Loaded on first use, so the Hymn board never pays for (or breaks on) NIGHTCAP's modules.
let mystery;

module.exports = (req, res) => {
  if (!String((req.query && req.query.action) || "").startsWith("mystery")) return hymn(req, res);
  if (!mystery) mystery = require("../_lib/handlers/mystery.js");
  return mystery(req, res);
};
