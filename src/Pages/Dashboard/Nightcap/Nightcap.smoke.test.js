import React from "react";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import Nightcap from "./Nightcap";

// The real views the server cuts from the house case, so the page is tested
// against the API's actual shapes.
const C = require("../../../../api/_lib/mystery-case");
const { LARKSPUR } = require("../../../../api/_lib/mystery-seed");

const NIGHT = "2026-12-05";
const full = C.sanitizeCase(LARKSPUR).value;
const pub = C.publicCase(full, NIGHT);
const CREDS = { id: "a".repeat(16), secret: "b".repeat(32), night: NIGHT };

// Like a real server, every response is a fresh copy the page can't share with the fake.
const json = (status, body) =>
  Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(JSON.parse(JSON.stringify(body))) });

/** A pretend /api/game/mystery*: one detective, Theo gives up F9, Imogen did it. */
function fakeServer({ resume = false, askFails = false } = {}) {
  const me = { id: CREDS.id, name: "Sam", night: NIGHT, asked: 0, left: 20, notebook: [], turns: [], verdict: null, solution: null };
  let joined = resume;
  return jest.fn((url, opts = {}) => {
    const path = url.replace("/api/game/", "").split("?")[0];
    const body = opts.body ? JSON.parse(opts.body) : {};
    if (path === "mystery") return json(200, { night: NIGHT, source: "seed", case: pub, ...(joined ? { player: me } : {}) });
    if (path === "mystery-join") {
      joined = true;
      me.name = body.name;
      return json(201, { player: CREDS, state: me });
    }
    if (path === "mystery-ask") {
      if (askFails) return json(502, { error: "Theo didn't answer. Try again; it didn't cost a question." });
      me.asked += 1;
      me.left -= 1;
      const revealed = body.suspect === "B" ? ["F9"] : [];
      me.notebook = C.notebookFacts(full, revealed);
      const turn = { suspect: body.suspect, question: body.question, answer: "I saw a woman in a tan coat at the bin.", revealed };
      me.turns = [...me.turns, turn];
      return json(200, { turn, fresh: C.notebookFacts(full, revealed), notebook: me.notebook, asked: me.asked, left: me.left });
    }
    if (path === "mystery-accuse") {
      const solved = body.suspect === "E";
      const motiveRight = body.motive === 0;
      const verdict = { accused: body.suspect, motive: body.motive, solved, motiveRight, score: C.scoreFor({ solved, motiveRight, asked: me.asked }) };
      return json(200, { verdict, solution: C.revealCase(full), board: [{ name: me.name, asked: me.asked, solved, score: verdict.score }] });
    }
    if (path === "mystery-board") return json(200, { night: NIGHT, entries: [] });
    if (path === "mystery-archive") {
      return json(200, { entries: [{ night: "2026-12-04", number: 4, title: "The Lighthouse Keeper", tagline: "Fog, and a missing lamp.", played: 3, solved: 1 }] });
    }
    if (path === "mystery-closed") return json(200, { case: C.publicCase(full, "2026-12-04"), solution: C.revealCase(full), board: [] });
    return json(404, { error: "nope" });
  });
}

beforeEach(() => {
  localStorage.clear();
  window.HTMLElement.prototype.scrollIntoView = jest.fn();
});
afterEach(() => {
  delete global.fetch;
});

const renderPage = () =>
  render(
    <MemoryRouter>
      <Nightcap />
    </MemoryRouter>
  );

const signIn = async (name = "Sam") => {
  fireEvent.change(await screen.findByLabelText("Your detective name"), { target: { value: name } });
  fireEvent.click(screen.getByRole("button", { name: "TAKE THE CASE" }));
  await screen.findByText("TAP ONE TO QUESTION");
};

test("the case file opens with the briefing, suspects, the file's facts and a sign-in", async () => {
  global.fetch = fakeServer();
  renderPage();
  expect(await screen.findByRole("heading", { name: LARKSPUR.title })).not.toBeNull();
  expect(screen.getByText("CASE 005")).not.toBeNull();
  expect(screen.getByText("HOUSE CASE")).not.toBeNull();
  expect(screen.getByText(/Desmond Vale, 52/)).not.toBeNull();
  // suspects can't be questioned before signing the log
  expect(screen.getByRole("button", { name: /Question Theo Vale/ }).disabled).toBe(true);
  const notebook = screen.getByRole("region", { name: /NOTEBOOK/ });
  expect(within(notebook).getAllByRole("listitem")).toHaveLength(4);
  expect(within(notebook).getByText(/smelled strongly of almond/)).not.toBeNull();
});

test("a detective signs in, questions a suspect, and the answer lands in the notebook", async () => {
  global.fetch = fakeServer();
  renderPage();
  await signIn();
  expect(JSON.parse(localStorage.getItem("nightcap-detective"))).toEqual(CREDS);
  expect(screen.getByLabelText("20 of 20 questions left")).not.toBeNull();

  fireEvent.click(screen.getByRole("button", { name: /Question Theo Vale/ }));
  expect(screen.getByRole("heading", { name: "Theo Vale" })).not.toBeNull();
  // a starter fills the box; it doesn't send by itself
  fireEvent.click(screen.getByRole("button", { name: "Did you notice anything strange tonight?" }));
  const box = screen.getByLabelText("Your question for Theo Vale");
  expect(box.value).toBe("Did you notice anything strange tonight?");
  fireEvent.change(box, { target: { value: "What did you see in the alley?" } });
  fireEvent.click(screen.getByRole("button", { name: "ASK" }));

  expect(await screen.findByText("I saw a woman in a tan coat at the bin.")).not.toBeNull();
  await waitFor(() => expect(box.disabled).toBe(false));
  expect(screen.getByText(/Noted: At about 1:05 Theo/)).not.toBeNull();
  expect(screen.getByText("19", { selector: ".nc-left strong" })).not.toBeNull();
  const sent = global.fetch.mock.calls.find(([url]) => url.endsWith("mystery-ask"));
  expect(sent[1].headers["X-Nightcap-Player"]).toBe(CREDS.id);
  expect(JSON.parse(sent[1].body)).toEqual({ suspect: "B", question: "What did you see in the alley?" });

  fireEvent.click(screen.getByRole("button", { name: "Back to the case file" }));
  const notebook = screen.getByRole("region", { name: /NOTEBOOK/ });
  expect(within(notebook).getAllByRole("listitem")).toHaveLength(5);
  expect(screen.getByText("1 ASKED")).not.toBeNull();
});

test("a question that fails keeps the draft and says so", async () => {
  global.fetch = fakeServer({ askFails: true });
  renderPage();
  await signIn();
  fireEvent.click(screen.getByRole("button", { name: /Question Theo Vale/ }));
  const box = screen.getByLabelText("Your question for Theo Vale");
  fireEvent.change(box, { target: { value: "Where were you?" } });
  fireEvent.keyDown(box, { key: "Enter" });
  expect((await screen.findByRole("alert")).textContent).toMatch(/didn't cost a question/);
  await waitFor(() => expect(box.disabled).toBe(false));
  expect(box.value).toBe("Where were you?");
});

test("the accusation takes a suspect, a motive and a second tap, then opens the solution", async () => {
  global.fetch = fakeServer();
  renderPage();
  await signIn();
  fireEvent.click(screen.getByRole("button", { name: /MAKE YOUR ACCUSATION/ }));
  const commit = screen.getByRole("button", { name: /PICK A SUSPECT AND A MOTIVE/ });
  expect(commit.disabled).toBe(true);
  fireEvent.click(screen.getByRole("radio", { name: /Imogen Pryce/ }));
  fireEvent.click(screen.getByRole("radio", { name: LARKSPUR.motives[0] }));
  fireEvent.click(screen.getByRole("button", { name: /ACCUSE IMOGEN PRYCE/ }));
  // first tap only arms it
  expect(global.fetch.mock.calls.some(([url]) => url.endsWith("mystery-accuse"))).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: /YES\. IT WAS IMOGEN/ }));

  expect(await screen.findByText("CASE CLOSED")).not.toBeNull();
  expect(screen.getByRole("heading", { name: "It was Imogen Pryce." })).not.toBeNull();
  expect(screen.getByText("950", { selector: ".nc-score-val" })).not.toBeNull();
  expect(screen.getByText(/YOU HAD 0 OF 9/)).not.toBeNull();
  expect(screen.getByText("THE NIGHT, MINUTE BY MINUTE")).not.toBeNull();
  const board = screen.getByRole("region", { name: "TONIGHT'S DETECTIVES" });
  expect(within(board).getByText("Sam")).not.toBeNull();
});

test("a detective from earlier tonight picks up where they left off", async () => {
  localStorage.setItem("nightcap-detective", JSON.stringify(CREDS));
  global.fetch = fakeServer({ resume: true });
  renderPage();
  expect(await screen.findByText("TAP ONE TO QUESTION")).not.toBeNull();
  expect(screen.queryByLabelText("Your detective name")).toBeNull();
  expect(global.fetch.mock.calls[0][1].headers["X-Nightcap-Secret"]).toBe(CREDS.secret);
});

test("yesterday's detective is forgotten", async () => {
  localStorage.setItem("nightcap-detective", JSON.stringify({ ...CREDS, night: "2026-12-04" }));
  global.fetch = fakeServer();
  renderPage();
  expect(await screen.findByLabelText("Your detective name")).not.toBeNull();
  expect(localStorage.getItem("nightcap-detective")).toBeNull();
});

test("cold cases list past nights and open their solutions", async () => {
  global.fetch = fakeServer();
  renderPage();
  fireEvent.click(await screen.findByRole("button", { name: /COLD CASES/ }));
  fireEvent.click(await screen.findByRole("button", { name: /The Lighthouse Keeper/ }));
  expect(await screen.findByText("WHAT HAPPENED")).not.toBeNull();
  expect(screen.getByText(/Imogen Pryce had forged/)).not.toBeNull();
  expect(screen.getByText("CASE 004")).not.toBeNull();
});

test("when the precinct can't be reached it offers a retry", async () => {
  global.fetch = jest.fn(() => Promise.reject(new Error("offline")));
  renderPage();
  expect((await screen.findByRole("alert")).textContent).toMatch(/Can't reach the precinct/);
  global.fetch = fakeServer();
  fireEvent.click(screen.getByRole("button", { name: /TRY AGAIN/ }));
  expect(await screen.findByRole("heading", { name: LARKSPUR.title })).not.toBeNull();
});
