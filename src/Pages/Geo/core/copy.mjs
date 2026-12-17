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

export const progressLabel = (index) => `${index + 1} of ${DAILY_LENGTH}`;

const DECK_NOUN = { countries: "countries", capitals: "capitals", mixed: "cards" };
export const deckNoun = (deck) => DECK_NOUN[deck] || "cards";
