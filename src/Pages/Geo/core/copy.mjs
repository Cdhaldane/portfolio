import { DAILY_LENGTH, MAX_DAILY } from "./game.mjs";

/*
 * The words Geo says. Kept apart from the components so the tone is in one
 * place and the node suite can read it (core/copy.test.mjs).
 */

const km = (n) => n.toLocaleString("en-CA");

/** What the big prompt asks. */
export function promptFor(question, country) {
  return question.kind === "capital"
    ? { kicker: "Find the country whose capital is", title: country.capital }
    : { kicker: "Find the country", title: country.name };
}

/**
 * After a wrong pick. The first miss says how far off it was; the second adds
 * which way to go. `hint` is world.between(picked, answer), `roundKm` its rounding.
 */
export function missLine({ name, hint, misses, roundKm }) {
  const lead = `That's ${name}.`;
  const detail = hint.touching ? "So close: it shares a border." : `About ${km(roundKm(hint.km))} km off.`;
  const turn = misses >= 2 ? `Head ${hint.compass}.` : "";
  return { lead, detail, turn };
}

export const repeatLine = (name) => `You already tried ${name}.`;

/** Before the answer is given away: what it costs. `streak` is training's run. */
export function sureLine({ daily, streak = 0 }) {
  const lead = "Give up on this one?";
  if (daily) return { lead, fact: "It scores no points." };
  return { lead, fact: streak > 1 ? `It ends your run of ${streak}.` : "It comes back in a few questions." };
}

/** A click on land that is not on the quiz list. Never costs a try. */
export function territoryLine(place) {
  if (place.of) return `${place.name} belongs to ${place.of}, so it isn't on the list.`;
  if (place.note) return `${place.name}: ${place.note}. Not on the list.`;
  return `${place.name} isn't on the list.`;
}

const WINS = ["First try.", "Second try.", "Last try. Phew."];
export const winLine = (mark) => WINS[mark - 1];

/** The sentence under a finished round: what the place is. */
export function factLine(question, country) {
  return question.kind === "capital"
    ? `${country.capital} is the capital of ${country.name}.`
    : `${country.name}. Its capital is ${country.capital}.`;
}

export function verdict(score) {
  if (score >= MAX_DAILY) return "Flawless.";
  if (score >= MAX_DAILY * 0.86) return "Globetrotter.";
  if (score >= MAX_DAILY * 0.66) return "Well travelled.";
  if (score >= MAX_DAILY * 0.4) return "Getting your bearings.";
  return "It's a big world. Ten more tomorrow.";
}

/* ---------------------------------------------------------- head to head -- */
/* These read the scoreboard from core/sync.mjs (boardOf): players come me first. */

/** A player as the board names them. */
export const playerName = (player) => (player.you ? "You" : player.name || "Player");

/** Where a two-player series stands: "You lead 3–2". Empty until a day has been played by both. */
export function standingLine(board) {
  if (board.players.length !== 2 || !board.level) return "";
  const [you, them] = board.players;
  if (you.wins === them.wins) return `Level at ${you.wins}–${them.wins}`;
  return you.wins > them.wins ? `You lead ${you.wins}–${them.wins}` : `${playerName(them)} leads ${them.wins}–${you.wins}`;
}

/** One day, said in a line, once you have played it: who took it and by how much. */
export function duelLine(board, day) {
  const row = board.rows.find((r) => r.day === day);
  const mine = row?.entries[0];
  if (!mine || board.players.length < 2) return "";
  const others = board.players.slice(1).filter((_, i) => row.entries[i + 1]);
  if (!others.length) {
    return board.players.length === 2 ? `${playerName(board.players[1])} hasn't played this one yet.` : "Nobody else has played this one yet.";
  }
  const scores = row.entries.filter(Boolean).map((e) => e.score);
  const top = Math.max(...scores);
  if (row.tied) return mine.score === top ? `Level on ${top}.` : `Tied at the top on ${top}.`;
  const next = Math.max(...scores.filter((s) => s !== top));
  if (row.winner === board.players[0].id) return `You took it by ${top - next}.`;
  return `${playerName(board.players.find((p) => p.id === row.winner))} took it by ${top - mine.score}.`;
}

export const progressLabel = (index) => `${index + 1} of ${DAILY_LENGTH}`;

const DECK_NOUN = { countries: "countries", capitals: "capitals", mixed: "cards" };
export const deckNoun = (deck) => DECK_NOUN[deck] || "cards";
