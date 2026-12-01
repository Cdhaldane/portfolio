import React from "react";
import { render, screen, fireEvent, act, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import Charades from "./Charades";

beforeEach(() => {
  localStorage.clear();
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

const renderGame = () =>
  render(
    <MemoryRouter>
      <Charades />
    </MemoryRouter>
  );

const click = (name) => fireEvent.click(screen.getByRole("button", { name }));
const startGame = () => click(/SHUFFLE & START/i);
const beginTurn = () => click(/I'M THE ACTOR/i);
const cardText = () => screen.queryByTestId("card-text")?.textContent;

test("setup shows two teams, every deck switched on, and the rules", () => {
  renderGame();
  expect(screen.getByRole("heading", { level: 1, name: "CHARADES" })).not.toBeNull();
  expect(screen.getByLabelText("Team 1 name").value).toBe("TEAM ALPHA");
  expect(screen.getByLabelText("Team 2 name").value).toBe("TEAM BRAVO");
  expect(screen.getByText("520 CARDS")).not.toBeNull();
  expect(screen.getByRole("radiogroup", { name: "TURN TIMER" })).not.toBeNull();
});

test("setup refuses to start with no decks or a blank team name", () => {
  renderGame();
  click("CLEAR");
  startGame();
  expect(screen.getByRole("alert").textContent).toMatch(/at least one deck/i);

  click("ALL DECKS");
  fireEvent.change(screen.getByLabelText("Team 2 name"), { target: { value: "  " } });
  startGame();
  expect(screen.getByRole("alert").textContent).toMatch(/needs a name/i);
});

test("teams can be added up to four and removed down to two", () => {
  renderGame();
  click(/ADD TEAM/i);
  click(/ADD TEAM/i);
  expect(screen.getByLabelText("Team 4 name").value).toBe("TEAM DELTA");
  expect(screen.getByRole("button", { name: /ADD TEAM/i }).disabled).toBe(true);
  click("Remove team 4");
  click("Remove team 3");
  expect(screen.getByRole("button", { name: "Remove team 1" }).disabled).toBe(true);
});

test("a turn: deal a card, score it, skip one, run out the clock, fix a mis-tap, pass on", () => {
  renderGame();
  // one deck only, so every card comes from Animals
  click("CLEAR");
  click("Animals");
  startGame();
  expect(screen.getByText("ON STAGE")).not.toBeNull();

  beginTurn();
  const first = cardText();
  expect(first).toBeTruthy();
  expect(screen.getByText("ANIMALS")).not.toBeNull();
  expect(screen.getByRole("timer").textContent).toBe("60");

  click(/GOT IT/i);
  expect(screen.getByText(/GOT 1/)).not.toBeNull();
  expect(cardText()).not.toBe(first);
  click(/SKIP/i);
  expect(screen.getByText(/SKIPPED 1/)).not.toBeNull();

  act(() => {
    jest.advanceTimersByTime(61000);
  });
  expect(screen.getByText("TIME!", { selector: "h2" })).not.toBeNull();
  expect(screen.getByText(/TIME RAN OUT/)).not.toBeNull();

  // the skipped card was a mis-tap: flip it to a point
  const skipped = screen.getByRole("button", { name: /: SKIPPED\. Tap to change\./ });
  fireEvent.click(skipped);
  expect(screen.getAllByText("GOT IT", { selector: ".ch-log-state" })).toHaveLength(2);

  click(/PASS TO TEAM BRAVO/i);
  expect(screen.getByRole("heading", { name: "TEAM BRAVO" })).not.toBeNull();
  expect(within(screen.getByRole("group", { name: "TEAM ALPHA score" })).getByText("2")).not.toBeNull();
});

test("pause hides the card and freezes the clock", () => {
  renderGame();
  startGame();
  beginTurn();
  act(() => {
    jest.advanceTimersByTime(10000);
  });
  click("Pause");
  expect(screen.getByText("PAUSED")).not.toBeNull();
  expect(cardText()).toBeUndefined();
  expect(screen.getByRole("button", { name: /GOT IT/i }).disabled).toBe(true);

  act(() => {
    jest.advanceTimersByTime(120000);
  });
  expect(screen.getByRole("timer").textContent).toBe("50");
  click("Resume");
  expect(cardText()).toBeTruthy();
});

test("a whole quick game ends on the curtain call", () => {
  renderGame();
  fireEvent.click(screen.getByRole("radio", { name: "3" }));
  startGame();
  for (let turn = 0; turn < 6; turn += 1) {
    beginTurn();
    if (turn === 0) click(/GOT IT/i);
    act(() => {
      jest.advanceTimersByTime(61000);
    });
    click(turn === 5 ? /FINAL SCORES/i : /PASS TO/i);
  }
  expect(screen.getByText("CURTAIN CALL")).not.toBeNull();
  expect(screen.getByRole("heading", { name: /TEAM ALPHA WINS/ })).not.toBeNull();

  click(/REMATCH/i);
  expect(screen.getByText("ON STAGE")).not.toBeNull();
});
