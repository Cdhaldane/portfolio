import { DECKS } from "./prompts";

/*
 * CHARADES as one pure reducer:
 *
 *   setup -> ready -> playing -> review -> ready -> ... -> over
 *
 * Teams take turns; each turn one actor mimes as many cards as they can
 * before the clock runs out. The clock is wall-time (`endsAt`), passed in
 * with the actions that need it, so the reducer never reads Date.now() and
 * a locked phone doesn't freeze the timer. Randomness only happens when a
 * deck is built, outside the reducer.
 */

export const MIN_TEAMS = 2;
export const MAX_TEAMS = 4;
export const TIMER_OPTIONS = [45, 60, 90];
export const TURN_OPTIONS = [3, 5, 8];
export const SKIP_MODES = Object.freeze({ FREE: "free", PENALTY: "penalty", OFF: "off" });

export const PHASE = Object.freeze({
  SETUP: "setup",
  READY: "ready",
  PLAYING: "playing",
  REVIEW: "review",
  OVER: "over",
});

export const DEFAULT_SETTINGS = Object.freeze({
  decks: DECKS.map((d) => d.id),
  seconds: 60,
  turns: 5, // per team
  skips: SKIP_MODES.FREE,
});

export const shuffle = (list, rng = Math.random) => {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};

/** Every card from the chosen decks, shuffled into one pile. */
export const buildDeck = (deckIds, rng = Math.random, decks = DECKS) =>
  shuffle(
    decks.filter((d) => deckIds.includes(d.id)).flatMap((d) => d.prompts.map((text) => ({ text, deck: d.id }))),
    rng
  );

/** Words the actor would hold up fingers for. "E.T." is one, "Mr. Bean" two. */
export const wordCount = (text) =>
  text.split(/\s+/).filter((w) => /[A-Za-z0-9À-ɏ]/.test(w)).length;

/** A turn's score: one per card guessed, minus one per skip when skips cost. The card the clock ran out on is free. */
export const turnPoints = (log, skips) =>
  log.reduce((sum, c) => {
    if (c.got) return sum + 1;
    return skips === SKIP_MODES.PENALTY && !c.missed ? sum - 1 : sum;
  }, 0);

export const totalTurns = (state) => state.teams.length * state.settings.turns;
export const activeTeam = (state) => (state.teams.length ? state.turn % state.teams.length : 0);
/** 1-based round: every team plays once per round. */
export const roundOf = (state) => Math.floor(state.turn / Math.max(state.teams.length, 1)) + 1;

export const initState = () => ({
  phase: PHASE.SETUP,
  settings: DEFAULT_SETTINGS,
  teams: [], // { name, score }
  deck: [], // cards still to deal
  dealt: [], // cards shown since the last reshuffle; recycled when the deck runs dry
  turn: 0, // turns finished so far
  card: null, // what the actor is looking at
  log: [], // this turn's cards: { text, deck, got, missed }
  endsAt: 0,
  pausedLeft: null, // ms left on the clock while paused
  reason: null, // why the turn ended: "time" | "deck"
  played: [], // every finished turn: { team, points }
});

/** Next card off the top. An empty deck reuses what's been dealt, oldest first. */
const draw = ({ deck, dealt }) => {
  let pile = deck;
  let used = dealt;
  if (!pile.length) {
    pile = used;
    used = [];
  }
  if (!pile.length) return { card: null, deck: [], dealt: [] };
  const [card, ...rest] = pile;
  return { card, deck: rest, dealt: [...used, card] };
};

/** Log the card on screen and deal the next; an empty pile ends the turn. */
const advance = (state, got) => {
  const log = [...state.log, { ...state.card, got, missed: false }];
  const next = draw(state);
  if (!next.card) {
    return { ...state, ...next, log, card: null, phase: PHASE.REVIEW, reason: "deck", pausedLeft: null };
  }
  return { ...state, ...next, log };
};

const running = (state) => state.phase === PHASE.PLAYING && state.card && state.pausedLeft === null;

export function reducer(state, action) {
  switch (action.type) {
    case "START":
      return {
        ...initState(),
        phase: PHASE.READY,
        settings: { ...DEFAULT_SETTINGS, ...action.settings },
        teams: action.teams.map((name) => ({ name, score: 0 })),
        deck: action.deck,
      };

    case "BEGIN": {
      if (state.phase !== PHASE.READY) return state;
      const next = draw(state);
      if (!next.card) return state;
      return {
        ...state,
        ...next,
        phase: PHASE.PLAYING,
        log: [],
        reason: null,
        pausedLeft: null,
        endsAt: action.now + state.settings.seconds * 1000,
      };
    }

    case "GOT":
      return running(state) ? advance(state, true) : state;

    case "SKIP":
      return running(state) && state.settings.skips !== SKIP_MODES.OFF ? advance(state, false) : state;

    case "PAUSE":
      return running(state) ? { ...state, pausedLeft: Math.max(0, state.endsAt - action.now) } : state;

    case "RESUME":
      return state.phase === PHASE.PLAYING && state.pausedLeft !== null
        ? { ...state, endsAt: action.now + state.pausedLeft, pausedLeft: null }
        : state;

    case "TIME_UP": {
      if (state.phase !== PHASE.PLAYING) return state;
      // The card on screen goes to review unscored: a buzzer-beater can be flipped to a point.
      const log = state.card ? [...state.log, { ...state.card, got: false, missed: true }] : state.log;
      return { ...state, log, card: null, phase: PHASE.REVIEW, reason: "time", pausedLeft: null };
    }

    case "FLIP":
      if (state.phase !== PHASE.REVIEW || !state.log[action.index]) return state;
      return { ...state, log: state.log.map((c, i) => (i === action.index ? { ...c, got: !c.got } : c)) };

    case "CONFIRM": {
      if (state.phase !== PHASE.REVIEW) return state;
      const team = activeTeam(state);
      const points = turnPoints(state.log, state.settings.skips);
      const turn = state.turn + 1;
      return {
        ...state,
        teams: state.teams.map((t, i) => (i === team ? { ...t, score: t.score + points } : t)),
        played: [...state.played, { team, points }],
        turn,
        log: [],
        reason: null,
        phase: turn >= totalTurns(state) ? PHASE.OVER : PHASE.READY,
      };
    }

    case "REMATCH":
      return {
        ...initState(),
        phase: PHASE.READY,
        settings: state.settings,
        teams: state.teams.map((t) => ({ ...t, score: 0 })),
        deck: action.deck,
      };

    case "RESET":
      // Back to setup, remembering the teams and settings for the form.
      return { ...initState(), settings: state.settings, teams: state.teams.map((t) => ({ ...t, score: 0 })) };

    default:
      return state;
  }
}

/** Team indexes with the top score (more than one means a tie). */
export const leaders = (teams) => {
  const best = Math.max(...teams.map((t) => t.score));
  return teams.map((t, i) => (t.score === best ? i : -1)).filter((i) => i >= 0);
};

/** The single best turn of the game, or null before any turn is played. */
export const bestTurn = (played) =>
  played.reduce((best, p) => (!best || p.points > best.points ? p : best), null);
