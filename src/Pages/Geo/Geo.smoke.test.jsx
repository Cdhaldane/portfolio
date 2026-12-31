import "@testing-library/jest-dom";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { HelmetProvider } from "react-helmet-async";
import { MotionGlobalConfig } from "framer-motion";
import Geo from "./Geo";
import { COUNTRIES, COUNTRY_BY_ID } from "./data/countries.mjs";
import { dailyQuestions, dayKey } from "./core/game.mjs";
import { promptFor } from "./core/copy.mjs";
import { STORE_KEY } from "./core/store.mjs";

/*
 * The page, end to end, with the one thing jsdom cannot do swapped out: the
 * WebGL globe. The stand-in records what the page asks of it and lets the test
 * tap countries by handing picks straight to onPick, the way the scene would.
 * The atlas, the world model and the rules are all real.
 */

// Zero-length transitions, so screens and notes settle at once.
jest.mock("framer-motion", () => ({ ...jest.requireActual("framer-motion"), useReducedMotion: () => true }));

const mockScene = { options: null, calls: [], disposed: 0 };
jest.mock("./scene/globe.mjs", () => {
  const record =
    (name) =>
    (...args) => {
      mockScene.calls.push([name, ...args]);
      return name === "attachLabel" ? () => {} : undefined;
    };
  return {
    LABEL_LIFT: { correct: 0.034, reveal: 0.026, pin: 0.085 },
    createGlobe: (canvas, options) => {
      mockScene.options = options;
      const handle = {};
      for (const name of ["setFrame", "setView", "setSpin", "setInteractive", "setRegion", "setMarks", "setPin", "focus", "lookAt", "pullBack", "zoomBy", "nudge", "burst", "attachLabel"]) {
        handle[name] = record(name);
      }
      handle.dispose = () => {
        mockScene.disposed += 1;
      };
      return handle;
    },
  };
});

// No scoreboard here: this suite is the game as it plays with no account at
// all (Geo.account.smoke.test.jsx signs in). "off" is what the page sees under
// plain `npm start`, where there is no API to ask.
jest.mock("./account/api", () => {
  const off = async () => ({ ok: false, status: 0, off: true });
  return { loadAccount: off, hello: off, saveDays: off, saveProgress: off, goodbye: off };
});

const IDS = COUNTRIES.map((c) => c.id);
const today = dayKey();
const questions = dailyQuestions(today, IDS);
const titleOf = (q) => promptFor(q, COUNTRY_BY_ID.get(q.id)).title;
const lastCall = (name) => [...mockScene.calls].reverse().find((c) => c[0] === name);
const saved = () => JSON.parse(localStorage.getItem(STORE_KEY));

const tap = (id) =>
  act(() => {
    mockScene.options.onPick({ key: id, quiz: true, name: COUNTRY_BY_ID.get(id).name, x: 100, y: 100 });
  });

async function open() {
  const view = render(
    <HelmetProvider>
      <MemoryRouter initialEntries={["/geo"]}>
        <Geo />
      </MemoryRouter>
    </HelmetProvider>,
  );
  // The atlas and the scene load behind the first paint; the buttons wake when they land.
  await waitFor(() => expect(screen.getByRole("button", { name: /Start training/ })).toBeEnabled(), { timeout: 8000 });
  return view;
}

beforeAll(() => {
  MotionGlobalConfig.skipAnimations = true;
});

beforeEach(() => {
  localStorage.clear();
  mockScene.options = null;
  mockScene.calls = [];
  mockScene.disposed = 0;
});

test("home: the two ways in, and the globe turning behind them", async () => {
  await open();
  expect(screen.getByRole("button", { name: /Play today's ten/ })).toBeEnabled();
  expect(screen.getByText(/197 countries and their capitals/)).toBeInTheDocument();
  expect(screen.getByText(/of 197 countries learned/)).toBeInTheDocument();
  await waitFor(() => expect(lastCall("setSpin")).toBeTruthy());
  expect(lastCall("setSpin")[1]).toBe(true);
  expect(lastCall("setInteractive")[1]).toBe(false);
  expect(lastCall("setFrame")[1]).toEqual(expect.objectContaining({ cx: expect.any(Number), cy: expect.any(Number), r: expect.any(Number) }));
  // With no API there is no account UI at all, not even an invitation.
  expect(screen.queryByText("Play it together")).toBeNull();
  expect(screen.queryByText("Head to head")).toBeNull();
});

test("the daily: a miss gets a hint, the answer lifts, and ten rounds make a result", async () => {
  await open();
  fireEvent.click(screen.getByRole("button", { name: /Play today's ten/ }));

  const first = questions[0];
  expect(await screen.findByLabelText(titleOf(first))).toBeInTheDocument();
  expect(lastCall("setInteractive")[1]).toBe(true);
  expect(lastCall("setSpin")[1]).toBe(false);

  // Water costs nothing and says nothing; a territory explains itself.
  act(() => mockScene.options.onPick({ key: null, quiz: false, name: null, x: 5, y: 5 }));
  act(() => mockScene.options.onPick({ key: "t:Greenland", quiz: false, name: "Greenland", x: 5, y: 5 }));
  expect(await screen.findByText(/Greenland belongs to Denmark/)).toBeInTheDocument();
  expect(screen.getByLabelText("3 tries left")).toBeInTheDocument();

  // A wrong country: named, with how far off it was, and marked on the globe.
  const wrong = IDS.find((id) => id !== first.id && id !== questions[1].id);
  tap(wrong);
  expect(await screen.findByText(`That's ${COUNTRY_BY_ID.get(wrong).name}.`)).toBeInTheDocument();
  expect(screen.getByLabelText("2 tries left")).toBeInTheDocument();
  expect(lastCall("setMarks")[1]).toEqual([{ key: wrong, state: "wrong" }]);
  expect(saved().daily[today].picks).toEqual([wrong]);

  // The same wrong country again is free.
  tap(wrong);
  expect(await screen.findByText(/You already tried/)).toBeInTheDocument();
  expect(screen.getByLabelText("2 tries left")).toBeInTheDocument();

  // Then the right one, on the second try.
  tap(first.id);
  expect(await screen.findByText("Second try.")).toBeInTheDocument();
  expect(lastCall("setMarks")[1]).toEqual([
    { key: wrong, state: "wrong" },
    { key: first.id, state: "correct" },
  ]);
  expect(lastCall("setPin")[1]).toEqual(COUNTRY_BY_ID.get(first.id).capitalAt);
  expect(lastCall("focus")[1]).toBe(first.id);
  expect(lastCall("burst")[1]).toBe(first.id);
  expect(saved().daily[today]).toEqual(expect.objectContaining({ marks: [2], picks: [], done: false }));
  expect(screen.getByLabelText("2 points")).toBeInTheDocument();

  // Taps after the round is over do nothing.
  tap(wrong);
  expect(saved().daily[today].marks).toEqual([2]);

  // Question two: give up. The answer is shown and scores nothing.
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  expect(await screen.findByLabelText(titleOf(questions[1]))).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Show me" }));
  expect(await screen.findByText("Give up on this one?")).toBeInTheDocument();
  expect(saved().daily[today].marks).toEqual([2]); // only asked so far
  fireEvent.click(screen.getByRole("button", { name: "Show it" }));
  expect(await screen.findByText(`It was ${COUNTRY_BY_ID.get(questions[1].id).name}.`)).toBeInTheDocument();
  expect(lastCall("setMarks")[1]).toEqual([{ key: questions[1].id, state: "reveal" }]);
  expect(saved().daily[today].marks).toEqual([2, 0]);

  // The other eight, first try each.
  for (let i = 2; i < questions.length; i++) {
    fireEvent.click(screen.getByRole("button", { name: i === 2 ? "Next" : /Next/ }));
    expect(await screen.findByLabelText(titleOf(questions[i]))).toBeInTheDocument();
    tap(questions[i].id);
    expect(await screen.findByText("First try.")).toBeInTheDocument();
  }

  fireEvent.click(screen.getByRole("button", { name: /See how you did/ }));
  expect(await screen.findByLabelText("26 out of 30")).toBeInTheDocument();
  expect(screen.getByText("Globetrotter.")).toBeInTheDocument();
  expect(saved().daily[today]).toEqual(expect.objectContaining({ marks: [2, 0, 1, 1, 1, 1, 1, 1, 1, 1], done: true }));
  // The globe wears all ten.
  expect(lastCall("setMarks")[1]).toHaveLength(10);
  expect(lastCall("setMarks")[1][1]).toEqual({ key: questions[1].id, state: "wrong" });

  // A row flies to its country and stands the pin on its capital.
  fireEvent.click(screen.getByRole("button", { name: new RegExp(COUNTRY_BY_ID.get(questions[1].id).name) }));
  expect(lastCall("focus")[1]).toBe(questions[1].id);
  expect(lastCall("setPin")[1]).toEqual(COUNTRY_BY_ID.get(questions[1].id).capitalAt);

  // Back on the menu the daily is spent: it shows the score, not a way to replay.
  fireEvent.click(screen.getByRole("button", { name: "Menu" }));
  expect(await screen.findByRole("button", { name: /See today's result/ })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Play today's ten/ })).toBeNull();
});

test("Show me asks first, and there are three ways to say no", async () => {
  await open();
  fireEvent.click(screen.getByRole("button", { name: /Play today's ten/ }));
  const first = questions[0];
  expect(await screen.findByLabelText(titleOf(first))).toBeInTheDocument();
  const [wrong, other] = IDS.filter((id) => id !== first.id);
  const hint = `That's ${COUNTRY_BY_ID.get(wrong).name}.`;
  tap(wrong);
  expect(await screen.findByText(hint)).toBeInTheDocument();

  // Keep trying is the same button in the same place, so a double tap lands on it. The hint comes back.
  const button = screen.getByRole("button", { name: "Show me" });
  fireEvent.click(button);
  expect(await screen.findByText("Give up on this one?")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Keep trying" })).toBe(button);
  fireEvent.click(button);
  expect(await screen.findByText(hint)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Show it" })).toBeNull();

  // Escape closes the question, not the game.
  fireEvent.click(screen.getByRole("button", { name: "Show me" }));
  expect(await screen.findByText("Give up on this one?")).toBeInTheDocument();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(await screen.findByText(hint)).toBeInTheDocument();
  expect(screen.getByLabelText(titleOf(first))).toBeInTheDocument();

  // So does playing on: the tap counts as a guess.
  fireEvent.click(screen.getByRole("button", { name: "Show me" }));
  expect(await screen.findByText("Give up on this one?")).toBeInTheDocument();
  tap(other);
  expect(await screen.findByText(`That's ${COUNTRY_BY_ID.get(other).name}.`)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Show it" })).toBeNull();
  expect(screen.getByLabelText("1 try left")).toBeInTheDocument();
  expect(saved().daily[today].marks).toEqual([]);
});

test("a daily left half-way is picked up where it was", async () => {
  localStorage.setItem(STORE_KEY, JSON.stringify({ v: 1, daily: { [today]: { marks: [1, 1, 3], picks: ["004"], ms: 9000, done: false } } }));
  await open();
  fireEvent.click(screen.getByRole("button", { name: /Carry on · 4 of 10/ }));
  expect(await screen.findByLabelText(titleOf(questions[3]))).toBeInTheDocument();
  // 004 (Afghanistan) was already tried on this question, unless it is the answer.
  const kept = questions[3].id === "004" ? 3 : 2;
  expect(screen.getByLabelText(`${kept} tries left`)).toBeInTheDocument();
  expect(screen.getByLabelText("7 points")).toBeInTheDocument();
});

test("training: pick a deck and a region, and a first-try answer is remembered", async () => {
  await open();
  fireEvent.click(screen.getByRole("button", { name: "Capitals" }));
  fireEvent.click(screen.getByRole("button", { name: "Africa" }));
  expect(screen.getByText(/of 54 capitals learned/)).toBeInTheDocument();
  expect(lastCall("setRegion")[1]).toBe("AF");
  expect(lastCall("lookAt")).toBeTruthy();
  expect(saved()).toEqual(expect.objectContaining({ deck: "capitals", region: "AF" }));

  fireEvent.click(screen.getByRole("button", { name: /Start training/ }));
  expect(await screen.findByText("Find the country whose capital is")).toBeInTheDocument();

  // Whatever it asked, the scene was told nothing is marked yet; answer it.
  const african = COUNTRIES.filter((c) => c.region === "AF");
  const asked = african.find((c) => screen.queryByLabelText(c.capital));
  expect(asked).toBeTruthy();
  tap(asked.id);
  expect(await screen.findByText("First try.")).toBeInTheDocument();
  expect(saved().mastery[`k:${asked.id}`]).toEqual([1, 1, 1]);
  expect(screen.getByLabelText("1 in a row")).toBeInTheDocument();

  // The next question is a different African capital.
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  await waitFor(() => expect(screen.queryByLabelText(asked.capital)).toBeNull());
  expect(african.some((c) => screen.queryByLabelText(c.capital))).toBe(true);

  // Escape goes back to the menu.
  fireEvent.keyDown(window, { key: "Escape" });
  expect(await screen.findByRole("button", { name: /Start training/ })).toBeInTheDocument();
});

test("the map tools drive the scene, and leaving the page lets the globe go", async () => {
  const view = await open();
  fireEvent.click(screen.getByRole("button", { name: /Unroll it into a flat map/ }));
  expect(lastCall("setView")[1]).toBe("flat");
  expect(saved().view).toBe("flat");
  expect(screen.getByRole("button", { name: /Roll it up into a globe/ })).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: /Start training/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Zoom in" }));
  expect(lastCall("zoomBy")[1]).toBeLessThan(1);
  fireEvent.keyDown(window, { key: "ArrowLeft" });
  expect(lastCall("nudge").slice(1)).toEqual([70, 0]);

  view.unmount();
  expect(mockScene.disposed).toBe(1);
});
