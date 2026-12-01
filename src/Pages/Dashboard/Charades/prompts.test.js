import { DECKS, SIGNALS } from "./prompts";

const filled = (s) => typeof s === "string" && s.trim().length > 0;

test("deck ids and names are unique", () => {
  expect(new Set(DECKS.map((d) => d.id)).size).toBe(DECKS.length);
  expect(new Set(DECKS.map((d) => d.name.toLowerCase())).size).toBe(DECKS.length);
});

test("every deck has an icon, a sign or an explicit null, and 40 filled-in cards", () => {
  DECKS.forEach((d) => {
    expect(d.icon).toMatch(/^fa-[a-z-]+$/);
    expect(d.sign === null || filled(d.sign)).toBe(true);
    expect(d.prompts).toHaveLength(40);
    d.prompts.forEach((p) => {
      expect(filled(p)).toBe(true);
      expect(p).toBe(p.trim());
      // fits the card at phone width without shrinking to nothing
      expect(p.length).toBeLessThanOrEqual(34);
    });
  });
});

test("no card text appears twice anywhere, so no game deals a repeat", () => {
  const all = DECKS.flatMap((d) => d.prompts.map((p) => p.toLowerCase()));
  const seen = new Set();
  const dupes = all.filter((p) => (seen.has(p) ? true : (seen.add(p), false)));
  expect(dupes).toEqual([]);
});

test("the signals cheat sheet is filled in", () => {
  expect(SIGNALS.length).toBeGreaterThanOrEqual(6);
  SIGNALS.forEach((s) => {
    expect(s.icon).toMatch(/^fa-[a-z-]+$/);
    expect(filled(s.name)).toBe(true);
    expect(filled(s.how)).toBe(true);
  });
});
