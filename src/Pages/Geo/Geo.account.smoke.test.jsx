import "@testing-library/jest-dom";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { HelmetProvider } from "react-helmet-async";
import { MotionGlobalConfig } from "framer-motion";
import Geo from "./Geo";
import { COUNTRIES, COUNTRY_BY_ID } from "./data/countries.mjs";
import { dailyQuestions, dayKey, shiftDay } from "./core/game.mjs";
import { promptFor } from "./core/copy.mjs";
import { STORE_KEY } from "./core/store.mjs";

/*
 * Geo with an account, end to end in jsdom. Three things are stood in for:
 * the WebGL globe (as in Geo.smoke.test.jsx), the server (a few arrays that
 * behave like /api/game/geo, so the page's own sync logic is what's tested),
 * and Clerk (a button that says "someone signed in"). The real Clerk form and
 * the real cookie are covered where they live: api/_lib/geo-*.test.js.
 */

jest.mock("framer-motion", () => ({ ...jest.requireActual("framer-motion"), useReducedMotion: () => true }));

const mockScene = { options: null };
jest.mock("./scene/globe.mjs", () => ({
  LABEL_LIFT: { correct: 0.034, reveal: 0.026, pin: 0.085 },
  createGlobe: (canvas, options) => {
    mockScene.options = options;
    const handle = { dispose: () => {} };
    for (const name of ["setFrame", "setView", "setSpin", "setInteractive", "setRegion", "setMarks", "setPin", "focus", "lookAt", "pullBack", "zoomBy", "nudge", "burst"]) {
      handle[name] = () => {};
    }
    handle.attachLabel = () => () => {};
    return handle;
  },
}));

const mockApi = { calls: [], load: null, hello: null, days: null, progress: null };
jest.mock("./account/api", () => ({
  loadAccount: async () => {
    mockApi.calls.push(["load"]);
    return mockApi.load();
  },
  hello: async (token, name) => {
    mockApi.calls.push(["hello", token, name]);
    return mockApi.hello(token, name);
  },
  saveDays: async (days) => {
    mockApi.calls.push(["days", days]);
    return mockApi.days(days);
  },
  saveProgress: async (progress) => {
    mockApi.calls.push(["progress", progress]);
    return mockApi.progress(progress);
  },
  goodbye: async () => {
    mockApi.calls.push(["bye"]);
    return mockApi.bye();
  },
}));

// Clerk, reduced to what the page needs from it: a way to say who signed in.
const mockDoor = { props: null };
jest.mock("./account/Door", () => {
  const { createElement } = require("react");
  return {
    __esModule: true,
    default: (props) => {
      mockDoor.props = props;
      if (props.mode !== "signin") return null;
      return createElement("button", { type: "button", onClick: () => props.onSession(async () => "clerk-token", "Charlie") }, "Clerk: sign in as Charlie");
    },
  };
});

const CHA = "user_charlie";
const VAN = "user_vanessa";
const IDS = COUNTRIES.map((c) => c.id);
const today = dayKey();
const yesterday = shiftDay(today, -1);
const questions = dailyQuestions(today, IDS);
const titleOf = (q) => promptFor(q, COUNTRY_BY_ID.get(q.id)).title;
const saved = () => JSON.parse(localStorage.getItem(STORE_KEY));
// The page writes localStorage in an effect, a beat after the screen changes.
const whenSaved = (check) => waitFor(() => check(saved()));
const callsTo = (name) => mockApi.calls.filter((c) => c[0] === name);

const TEN = [1, 1, 2, 0, 3, 1, 1, 1, 2, 1]; // 23
const PERFECT = Array(10).fill(1); // 30
const ROUGH = [0, 0, 3, 3, 2, 0, 1, 0, 3, 2]; // 10

/** The server, as far as the page can tell. */
let server;
const stateFor = (me) => ({
  ok: true,
  me: server.players.find((p) => p.id === me),
  players: [...server.players].sort((a, b) => (a.id === me ? -1 : b.id === me ? 1 : 0)),
  days: server.days.map((d) => ({ ...d })),
  progress: server.progress[me] || null,
});
const signedOut = { ok: false, status: 401, code: "unauthenticated", error: "Sign in to keep score." };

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
  await waitFor(() => expect(screen.getByRole("button", { name: /Start training/ })).toBeEnabled(), { timeout: 8000 });
  return view;
}

beforeAll(() => {
  MotionGlobalConfig.skipAnimations = true;
});

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  mockScene.options = null;
  mockDoor.props = null;
  mockApi.calls = [];
  server = {
    who: null, // the account this device's cookie is for
    players: [
      { id: CHA, name: "Charlie" },
      { id: VAN, name: "Vanessa" },
    ],
    days: [],
    progress: {},
  };
  mockApi.load = () => (server.who ? { ok: true, data: stateFor(server.who) } : signedOut);
  mockApi.hello = () => {
    server.who = CHA;
    return { ok: true, data: stateFor(CHA) };
  };
  mockApi.days = (days) => {
    if (!server.who) return signedOut;
    const who = server.who;
    const have = new Set(server.days.filter((x) => x.player === who).map((x) => x.day));
    // The first result for a day stands.
    server.days.push(...days.filter((d) => !have.has(d.day)).map((d) => ({ day: d.day, player: who, marks: d.marks, ms: d.ms })));
    return { ok: true, data: stateFor(who) };
  };
  mockApi.progress = (progress) => {
    server.progress[server.who] = { mastery: progress.mastery, bestStreak: progress.bestStreak };
    return { ok: true, data: { ok: true, progress: server.progress[server.who] } };
  };
  mockApi.bye = () => {
    server.who = null;
    return { ok: true, data: { ok: true } };
  };
});

test("signed out, the game asks for nothing; signing in puts what was already played on the board", async () => {
  // Today's ten were finished on this device before anyone signed in.
  localStorage.setItem(STORE_KEY, JSON.stringify({ v: 1, daily: { [today]: { marks: TEN, picks: [], ms: 61000, done: true } } }));
  await open();

  expect(await screen.findByText("Play it together")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /See today's result/ })).toBeEnabled(); // nothing is gated
  expect(screen.queryByText("Head to head")).toBeNull();
  expect(mockDoor.props).toBeNull(); // Clerk isn't even loaded

  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  fireEvent.click(await screen.findByRole("button", { name: "Clerk: sign in as Charlie" }));

  expect(await screen.findByText("Head to head")).toBeInTheDocument();
  expect(callsTo("hello")).toEqual([["hello", "clerk-token", "Charlie"]]);
  expect(screen.getByText("Signed in as Charlie")).toBeInTheDocument();
  // The sheet has put itself away.
  expect(screen.queryByRole("button", { name: "Clerk: sign in as Charlie" })).toBeNull();

  // The device now belongs to that account, and its finished day went up.
  await waitFor(() => expect(callsTo("days")).toHaveLength(1));
  expect(callsTo("days")[0][1]).toEqual([{ day: today, marks: TEN, ms: 61000 }]);
  await whenSaved((store) => expect(store.owner).toBe(CHA));
  expect(await screen.findByLabelText("You: 23 out of 30")).toBeInTheDocument();
  // Sent once, not again when the board came back.
  expect(callsTo("days")).toHaveLength(1);
});

test("the other player's score stays face down until today's ten are finished, then both turn up", async () => {
  server.who = CHA;
  server.days = [
    { day: yesterday, player: CHA, marks: ROUGH, ms: 1000 },
    { day: yesterday, player: VAN, marks: TEN, ms: 1000 },
    { day: today, player: VAN, marks: PERFECT, ms: 30000 },
  ];
  await open();

  // No sign-in step at all: the cookie was enough.
  expect(await screen.findByText("Head to head")).toBeInTheDocument();
  expect(mockDoor.props).toBeNull();
  expect(callsTo("hello")).toHaveLength(0);

  const versus = screen.getByRole("list", { name: "Scores for the day" });
  expect(within(versus).getByText("You")).toBeInTheDocument();
  expect(within(versus).getByText("Vanessa")).toBeInTheDocument();
  expect(within(versus).getByText("Not played yet")).toBeInTheDocument();
  expect(within(versus).getByText("Played. Finish yours to see.")).toBeInTheDocument();
  expect(screen.queryByLabelText("Vanessa: 30 out of 30")).toBeNull();

  // Yesterday is history: both scores, hers the winner. One day played by both, hers.
  const table = screen.getByRole("table", { name: "Earlier days" });
  const row = within(table).getAllByRole("row")[1];
  expect(within(row).getAllByRole("cell").map((c) => c.textContent)).toEqual(["10", "23"]);
  expect(within(row).getAllByRole("cell")[1]).toHaveClass("is-lead");
  expect(screen.getByText("Vanessa leads 1–0")).toBeInTheDocument();

  // Play today's ten, every one first try.
  fireEvent.click(screen.getByRole("button", { name: /Play today's ten/ }));
  for (let i = 0; i < questions.length; i++) {
    expect(await screen.findByLabelText(titleOf(questions[i]))).toBeInTheDocument();
    tap(questions[i].id);
    expect(await screen.findByText("First try.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: i === questions.length - 1 ? /See how you did/ : /Next/ }));
  }

  // The results: her score turns face up beside mine.
  expect(await screen.findByLabelText("30 out of 30")).toBeInTheDocument();
  expect(await screen.findByLabelText("Vanessa: 30 out of 30")).toBeInTheDocument();
  expect(screen.getByLabelText("You: 30 out of 30")).toBeInTheDocument();
  expect(screen.getByText("Level on 30.")).toBeInTheDocument();

  // And it went to the server, once, as today's result.
  await waitFor(() => expect(callsTo("days")).toHaveLength(1));
  expect(callsTo("days")[0][1]).toEqual([expect.objectContaining({ day: today, marks: PERFECT })]);
  expect(server.days.filter((d) => d.player === CHA && d.day === today)).toHaveLength(1);

  // Back on the menu: yesterday was hers and today was level, so she still leads by one.
  fireEvent.click(screen.getByRole("button", { name: "Menu" }));
  expect(await screen.findByText("Vanessa leads 1–0")).toBeInTheDocument();
  expect(screen.getByLabelText("Vanessa: 30 out of 30")).toBeInTheDocument();
});

test("a daily finished on another device is finished here too", async () => {
  server.who = CHA;
  server.days = [{ day: today, player: CHA, marks: TEN, ms: 52000 }];
  server.progress[CHA] = { mastery: { "c:004": [3, 6, 4] }, bestStreak: 7 };
  // This device had only got as far as question three.
  localStorage.setItem(STORE_KEY, JSON.stringify({ v: 1, owner: CHA, daily: { [today]: { marks: [1, 0], picks: ["004"], ms: 9000, done: false } } }));
  await open();

  expect(await screen.findByRole("button", { name: /See today's result/ })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Carry on/ })).toBeNull();
  await whenSaved((store) => expect(store.daily[today]).toEqual({ marks: TEN, picks: [], ms: 52000, done: true }));
  // Training progress came down with it, and nothing was sent back up.
  expect(saved().mastery).toEqual({ "c:004": [3, 6, 4] });
  expect(saved().bestStreak).toBe(7);
  expect(callsTo("days")).toHaveLength(0);
});

test("someone else's progress on this device is never sent up as mine", async () => {
  // Vanessa played here; now Charlie signs in on the same browser.
  localStorage.setItem(
    STORE_KEY,
    JSON.stringify({ v: 1, owner: VAN, deck: "capitals", daily: { [today]: { marks: PERFECT, picks: [], ms: 1, done: true } }, mastery: { "c:004": [5, 9, 9] } }),
  );
  await open();
  fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
  fireEvent.click(await screen.findByRole("button", { name: "Clerk: sign in as Charlie" }));

  expect(await screen.findByText("Head to head")).toBeInTheDocument();
  await whenSaved((store) => expect(store).toEqual(expect.objectContaining({ owner: CHA, deck: "capitals", daily: {}, mastery: {} })));
  expect(callsTo("days")).toHaveLength(0);
  expect(screen.getByRole("button", { name: /Play today's ten/ })).toBeInTheDocument();
});

test("a browser already signed in to the site's other apps is signed in here without being asked", async () => {
  document.cookie = "__client_uat=1766000000; path=/";
  try {
    await open();
    // Clerk was loaded quietly: no sheet, no button.
    await waitFor(() => expect(mockDoor.props?.mode).toBe("auto"));
    expect(screen.queryByRole("button", { name: "Clerk: sign in as Charlie" })).toBeNull();

    await act(async () => {
      await mockDoor.props.onSession(async () => "clerk-token", "Charlie");
    });
    expect(await screen.findByText("Head to head")).toBeInTheDocument();
    expect(callsTo("hello")).toEqual([["hello", "clerk-token", "Charlie"]]);
  } finally {
    document.cookie = "__client_uat=; path=/; max-age=0";
  }
});

test("an account that isn't on the list is told so, with its id", async () => {
  mockApi.hello = () => ({ ok: false, status: 403, code: "not_allowlisted", userId: "user_stranger", error: "Not on the list." });
  await open();
  fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
  fireEvent.click(await screen.findByRole("button", { name: "Clerk: sign in as Charlie" }));

  await waitFor(() => expect(mockDoor.props.problem).toEqual({ code: "not_allowlisted", userId: "user_stranger" }));
  expect(mockDoor.props.mode).toBe("signin"); // the sheet stays up to say so
  expect(screen.queryByText("Head to head")).toBeNull();
  expect(saved().owner).toBeNull(); // the device was never handed to that account

  // Escape puts the sheet away, and the game is still just the game.
  fireEvent.keyDown(window, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("button", { name: "Clerk: sign in as Charlie" })).toBeNull());
  expect(screen.getByRole("button", { name: /Play today's ten/ })).toBeEnabled();
});

test("signing out takes two taps, and leaves the game as it was", async () => {
  server.who = CHA;
  localStorage.setItem(STORE_KEY, JSON.stringify({ v: 1, owner: CHA, daily: { [today]: { marks: TEN, picks: [], ms: 1, done: true } } }));
  server.days = [{ day: today, player: CHA, marks: TEN, ms: 1 }];
  await open();
  expect(await screen.findByText("Signed in as Charlie")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
  expect(screen.getByText("Sign out on this device?")).toBeInTheDocument();
  expect(callsTo("bye")).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Stay" }));
  expect(screen.getByText("Signed in as Charlie")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
  fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
  expect(await screen.findByText("Play it together")).toBeInTheDocument();
  expect(callsTo("bye")).toHaveLength(1);
  // The day is still on the device.
  expect(screen.getByRole("button", { name: /See today's result/ })).toBeInTheDocument();
  expect(saved().daily[today].done).toBe(true);
});

test("training progress follows a few seconds behind, not on every answer", async () => {
  server.who = CHA;
  localStorage.setItem(STORE_KEY, JSON.stringify({ v: 1, owner: CHA }));
  await open();
  expect(await screen.findByText("Head to head")).toBeInTheDocument();
  jest.useFakeTimers();
  try {

    fireEvent.click(screen.getByRole("button", { name: /Start training/ }));
    expect(await screen.findByText("Find the country")).toBeInTheDocument();
    const asked = COUNTRIES.find((c) => screen.queryByLabelText(c.name));
    tap(asked.id);
    expect(await screen.findByText("First try.")).toBeInTheDocument();
    expect(callsTo("progress")).toHaveLength(0); // not on every answer

    await act(async () => {
      jest.advanceTimersByTime(4100);
    });
    expect(callsTo("progress")).toEqual([["progress", { mastery: { [`c:${asked.id}`]: [1, 1, 1] }, bestStreak: 1 }]]);

    // Once the server has it, it isn't sent again.
    await act(async () => {
      jest.advanceTimersByTime(10000);
    });
    expect(callsTo("progress")).toHaveLength(1);
  } finally {
    jest.useRealTimers();
  }
});
