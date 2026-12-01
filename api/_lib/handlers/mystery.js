// NIGHTCAP — the /api/game/mystery* routes. The rules live in
// ../mystery-handler.js (unit-tested with fakes); this file only wires in the
// real database, pipeline and Claude.
const { getSql, createStore } = require("../mystery-db");
const { createPipeline } = require("../mystery-pipeline");
const { createMysteryHandler } = require("../mystery-handler");
const claude = require("../mystery-claude");

module.exports = createMysteryHandler({ getSql, createStore, createPipeline, claude });
