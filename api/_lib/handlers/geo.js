// Geo's scoreboard: /api/game/geo. The rules live in ../geo-handler.js
// (unit-tested with fakes); this file only wires in the real auth, the
// device pass and the database.
const { requireUser, HttpError, allowedUserIds } = require("../budget-auth");
const db = require("../geo-db");
const pass = require("../geo-pass");
const { createGeoHandler } = require("../geo-handler");

module.exports = createGeoHandler({ requireUser, HttpError, allowedUserIds, pass, getSql: db.getSql, db });
