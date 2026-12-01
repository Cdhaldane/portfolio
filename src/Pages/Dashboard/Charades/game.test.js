import {
  PHASE,
  SKIP_MODES,
  activeTeam,
  bestTurn,
  buildDeck,
  initState,
  leaders,
  reducer,
  roundOf,
  turnPoints,
  wordCount,
} from "./game";

const card = (text, deck = "movies") => ({ text, deck });
const DECK = ["Jaws", "Up", "Rocky", "Grease", "Titanic", "Frozen"].map((t) => card(t));

const run = (state, ...actions) => actions.reduce(reducer, state);

const started = (settings = {}, teams = ["A", "B"], deck = DECK) =>
  reducer(initState(), { type: "START", teams, settings: { seconds: 60, turns: 2, ...settings }, deck });

test("buildDeck deals every card from the chosen decks, once", () => {
  const decks = [
    { id: "x", prompts: ["one", "two", "three"] },
    { id: "y", prompts: ["four"] },
    { id: "z", prompts: ["five"] },
  ];
  const pile = buildDeck(["x", "z"], () => 0.5, decks);
  expect(pile.map((c) => c.text).sort()).toEqual(["five", "one", "three", "two"]);
  expect(pile.find((c) => c.text === "five").deck).toBe("z");
});

test("wordCount counts what the actor holds fingers up for", () => {
  expect(wordCount("Jaws")).toBe(1);
  expect(wordCount("E.T.")).toBe(1);
  expect(wordCount("Mr. Bean")).toBe(2);
  expect(wordCount("Cat got your tongue?")).toBe(4);
  expect(wordCount("Spider-Man")).toBe(1);
  expect(wordCount("Beyoncé")).toBe(1);
});

test("START seats the teams at zero and waits for the first actor", () => {
  const s = started();
  expect(s.phase).toBe(PHASE.READY);
  expect(s.teams).toEqual([
    { name: "A", score: 0 },
    { name: "B", score: 0 },
  ]);
  expect(activeTeam(s)).toBe(0);
  expect(roundOf(s)).toBe(1);
});

test("BEGIN deals the top card and starts the clock", () => {
  const s = run(started(), { type: "BEGIN", now: 1000 });
  expect(s.phase).toBe(PHASE.PLAYING);
  expect(s.card.text).toBe("Jaws");
  expect(s.endsAt).toBe(61000);
});

test("GOT and SKIP log the card and deal the next one", () => {
  const s = run(started(), { type: "BEGIN", now: 0 }, { type: "GOT" }, { type: "SKIP" });
  expect(s.log.map((c) => [c.text, c.got])).toEqual([
    ["Jaws", true],
    ["Up", false],
  ]);
  expect(s.card.text).toBe("Rocky");
});

test("skips do nothing when they're switched off", () => {
  const s = run(started({ skips: SKIP_MODES.OFF }), { type: "BEGIN", now: 0 }, { type: "SKIP" });
  expect(s.card.text).toBe("Jaws");
  expect(s.log).toEqual([]);
});

test("PAUSE freezes the clock and blocks taps; RESUME restarts it from where it stopped", () => {
  let s = run(started(), { type: "BEGIN", now: 0 }, { type: "PAUSE", now: 20000 });
  expect(s.pausedLeft).toBe(40000);
  s = run(s, { type: "GOT" });
  expect(s.log).toEqual([]);
  s = run(s, { type: "RESUME", now: 100000 });
  expect(s.pausedLeft).toBeNull();
  expect(s.endsAt).toBe(140000);
});

test("TIME_UP sends the card on screen to review unscored, and FLIP can award it", () => {
  let s = run(started(), { type: "BEGIN", now: 0 }, { type: "GOT" }, { type: "TIME_UP" });
  expect(s.phase).toBe(PHASE.REVIEW);
  expect(s.reason).toBe("time");
  expect(s.log[1]).toMatchObject({ text: "Up", got: false, missed: true });
  expect(turnPoints(s.log, s.settings.skips)).toBe(1);
  s = run(s, { type: "FLIP", index: 1 });
  expect(turnPoints(s.log, s.settings.skips)).toBe(2);
});

test("penalty skips cost a point, but the card the clock ran out on never does", () => {
  const log = [
    { text: "a", got: true, missed: false },
    { text: "b", got: false, missed: false },
    { text: "c", got: false, missed: false },
    { text: "d", got: false, missed: true },
  ];
  expect(turnPoints(log, SKIP_MODES.FREE)).toBe(1);
  expect(turnPoints(log, SKIP_MODES.PENALTY)).toBe(-1);
});

test("CONFIRM banks the turn, passes to the next team, and ends after every team's last turn", () => {
  let s = run(started(), { type: "BEGIN", now: 0 }, { type: "GOT" }, { type: "GOT" }, { type: "TIME_UP" }, { type: "CONFIRM" });
  expect(s.teams[0].score).toBe(2);
  expect(s.phase).toBe(PHASE.READY);
  expect(activeTeam(s)).toBe(1);
  expect(s.played).toEqual([{ team: 0, points: 2 }]);

  // B, then A and B again: 4 turns in a 2-team, 2-turn game
  for (let i = 0; i < 3; i += 1) {
    s = run(s, { type: "BEGIN", now: 0 }, { type: "GOT" }, { type: "TIME_UP" }, { type: "CONFIRM" });
  }
  expect(s.phase).toBe(PHASE.OVER);
  expect(s.teams.map((t) => t.score)).toEqual([3, 2]);
  expect(leaders(s.teams)).toEqual([0]);
  expect(bestTurn(s.played)).toEqual({ team: 0, points: 2 });
});

test("a short deck recycles what's been dealt instead of running dry", () => {
  const tiny = [card("one"), card("two")];
  const s = run(started({}, ["A", "B"], tiny), { type: "BEGIN", now: 0 }, { type: "GOT" }, { type: "GOT" });
  expect(s.phase).toBe(PHASE.PLAYING);
  expect(s.card.text).toBe("one");
});

test("REMATCH keeps teams and settings with fresh scores; RESET goes back to setup remembering them", () => {
  let s = run(started({ seconds: 90 }), { type: "BEGIN", now: 0 }, { type: "GOT" }, { type: "TIME_UP" }, { type: "CONFIRM" });
  const re = reducer(s, { type: "REMATCH", deck: DECK });
  expect(re.phase).toBe(PHASE.READY);
  expect(re.teams.map((t) => t.score)).toEqual([0, 0]);
  expect(re.settings.seconds).toBe(90);
  expect(re.turn).toBe(0);

  s = reducer(s, { type: "RESET" });
  expect(s.phase).toBe(PHASE.SETUP);
  expect(s.teams.map((t) => t.name)).toEqual(["A", "B"]);
  expect(s.settings.seconds).toBe(90);
});

test("leaders reports every team tied for the top", () => {
  expect(leaders([{ score: 3 }, { score: 5 }, { score: 5 }])).toEqual([1, 2]);
});

test("actions out of phase are ignored", () => {
  const s = started();
  expect(reducer(s, { type: "GOT" })).toBe(s);
  expect(reducer(s, { type: "CONFIRM" })).toBe(s);
  expect(reducer(s, { type: "TIME_UP" })).toBe(s);
});
