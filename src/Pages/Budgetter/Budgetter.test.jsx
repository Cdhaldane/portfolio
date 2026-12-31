/* eslint-disable testing-library/no-node-access, testing-library/no-container, testing-library/no-unnecessary-act --
   which panel is hidden, and what an answer turns into, are facts about the DOM. */
import "@testing-library/jest-dom";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { SessionContext } from "./session";
import { SignInForm } from "./BudgetGate";
import { Answer } from "./Ask/AskPanel";
import { mockApi } from "./DevPreview";
import Budgetter from "./Budgetter";

jest.setTimeout(20000); // the whole page is on screen, and finding things in it is slow

/*
 * The page from the first tap to the text on screen. Only the server is made
 * up, and so are all the names and numbers.
 */

const calls = [];
const ok = (data) => ({ res: { ok: true, status: 200 }, data: { ok: true, ...data } });
const failed = (status, error) => ({ res: { ok: false, status }, data: { error } });

/** `answers` replaces what some endpoints say: { check: (sent) => reply }. */
async function open(answers = {}, user = {}) {
  calls.length = 0;
  const api = async (path, options = {}) => {
    const name = path.split("?")[0].split("/").pop();
    const sent = options.body ? JSON.parse(options.body) : null;
    calls.push({ name, method: options.method || "GET", path, sent });
    const reply = answers[name]?.(sent, options.method || "GET", path);
    return reply || (name === "check" ? ok({ review: goodReview }) : mockApi(path, options));
  };
  // Every tab loads its own data on the way in; let that settle first.
  await act(async () => {
    render(
      <SessionContext.Provider value={{ user: { id: "user_preview", name: "Alex", ...user }, api, signOut: () => {} }}>
        <Budgetter />
      </SessionContext.Provider>
    );
  });
}

const goodReview = {
  account: { verdict: "right", suggestedId: null, why: "" },
  changes: [],
  problems: [],
  summary: "Everything adds up.",
};
const sentTo = (name, method = "POST") => calls.filter((c) => c.name === name && c.method === method).map((c) => c.sent);
const tab = (name) =>
  fireEvent.click(within(screen.getByRole("navigation", { name: "Budgetter sections" })).getByRole("button", { name }));
const press = async (name, where = visible()) => {
  await act(async () => {
    fireEvent.click(within(where).getByRole("button", { name }));
  });
};
const visible = () => document.querySelector("[data-tab]:not([hidden])");
const soon = (check) => waitFor(check, { timeout: 5000 });

const csv = (name, rows = "2026-11-03,CORNER SHOP,12.00\n2026-11-04,CAFE,5.00\n") => {
  const text = `Date,Description,Amount\n${rows}`;
  const file = new File([text], name, { type: "text/csv" });
  file.text = async () => text; // not in this jsdom
  return file;
};
const drop = async (...files) => {
  const input = document.querySelector('.up-drop input[type="file"]');
  await act(async () => {
    fireEvent.change(input, { target: { files } });
  });
};
const files = () => within(screen.getByRole("list", { name: "Files" })).getAllByRole("listitem").filter((li) => li.classList.contains("up-item"));

beforeAll(() => {
  window.matchMedia = window.matchMedia || (() => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  Element.prototype.scrollIntoView = Element.prototype.scrollIntoView || (() => {}); // not in this jsdom
  global.ResizeObserver = global.ResizeObserver || class { observe() {} unobserve() {} disconnect() {} };
});

// The open tab is in the address, which outlives a test.
beforeEach(() => window.history.replaceState(null, "", "/budgetter"));

test("each tab shows its own panel and nothing else", async () => {
  await open();
  await soon(() => expect(calls.some((c) => c.name === "accounts")).toBe(true));
  const only = {
    Upload: "Drop statements here, or tap to choose",
    Ask: "Ask about your spending",
    "Income & bills": "Add income",
    Afford: "Monthly payment",
    Household: "Whose account is whose",
  };
  for (const [name, text] of Object.entries(only)) {
    tab(name);
    expect(document.querySelectorAll("[data-tab]:not([hidden])")).toHaveLength(1);
    await soon(() => expect(within(visible()).getAllByText(text).length).toBeGreaterThan(0));
    for (const other of Object.values(only).filter((t) => t !== text)) {
      expect(within(visible()).queryByText(other)).toBeNull();
    }
  }
});

test("several files at once: each finds its account, one button saves them all", async () => {
  await open();
  tab("Upload");
  await soon(() => expect(screen.getByText("So far")).toBeInTheDocument());
  await drop(csv("amex gold november.csv"), csv("triangle.csv", "2026-11-05,GARAGE,80.00\n"));

  await soon(() => expect(screen.getByRole("button", { name: "Import 2 statements" })).toBeEnabled());
  const [first, second] = files();
  expect(first).toHaveTextContent("Amex Gold");
  expect(first).toHaveTextContent("your only one of this kind");
  expect(second).toHaveTextContent("Triangle MC");
  expect(second).toHaveTextContent("All good");

  fireEvent.click(screen.getByRole("button", { name: "Import 2 statements" }));
  await soon(() => expect(screen.getAllByRole("button", { name: "Undo" })).toHaveLength(2));
  const saved = sentTo("upload").filter((b) => b.commit);
  expect(saved.map((b) => b.accountId)).toEqual([1, 2]);

  // No "upload another" step: the drop zone never left, and new files take over the list.
  await drop(csv("amex gold december.csv", "2026-12-03,SHOP,9.00\n"));
  await soon(() => expect(screen.getByRole("button", { name: "Import 1 statement" })).toBeEnabled());
  expect(files()).toHaveLength(1);
});

test("the same statement picked twice is only offered once", async () => {
  await open();
  tab("Upload");
  await drop(csv("triangle.csv"), csv("triangle (1).csv"));
  await soon(() => expect(screen.getByText("Same as another file")).toBeInTheDocument());
  await soon(() => expect(screen.getByRole("button", { name: "Import 1 statement" })).toBeEnabled());
});

test("what Claude changes is shown, and sent", async () => {
  await open({
    check: () =>
      ok({
        review: {
          ...goodReview,
          changes: [{ index: 0, category: "Shopping", why: "a corner shop" }],
          problems: [{ rows: [1], text: "This cafe also charged you the day before." }],
        },
      }),
  });
  tab("Upload");
  await drop(csv("triangle.csv"));
  await soon(() => expect(screen.getByText("1 thing to look at")).toBeInTheDocument());
  fireEvent.click(screen.getByRole("button", { name: "Review" }));
  expect(screen.getByText("This cafe also charged you the day before.")).toBeInTheDocument();
  expect(screen.getByText("Claude: a corner shop")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Import 1 statement" }));
  await soon(() => expect(screen.getByRole("button", { name: "Undo" })).toBeInTheDocument());
  expect(sentTo("upload").find((b) => b.commit).rows[0]).toMatchObject({ category: "Shopping", countPct: 100 });
});

test("a doubtful account waits for you", async () => {
  await open({
    check: (sent) =>
      sent.accountId === 2
        ? ok({ review: { ...goodReview, account: { verdict: "wrong", suggestedId: 1, why: "These look like the Gold card." } } })
        : null,
  });
  tab("Upload");
  await drop(csv("triangle.csv"));
  await soon(() => expect(screen.getByText("These look like the Gold card.")).toBeInTheDocument());
  expect(screen.queryByRole("button", { name: /^Import/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Use Amex Gold" }));
  await soon(() => expect(screen.getByRole("button", { name: "Import 1 statement" })).toBeEnabled());
  expect(files()[0]).toHaveTextContent("picked by you");
});

test("a statement already saved in another account isn't saved twice by accident", async () => {
  await open({
    upload: (sent, method, path) =>
      method === "POST" && !sent.commit
        ? mockApi(path, { method, body: JSON.stringify(sent) }).then((r) => ({
            ...r,
            data: { ...r.data, copyOf: { account: "Amex Gold", rows: 2 } },
          }))
        : null,
  });
  tab("Upload");
  await drop(csv("triangle.csv"));
  await soon(() => expect(screen.getByText(/2 of these 2 rows are already saved in Amex Gold/)).toBeInTheDocument());
  expect(screen.queryByRole("button", { name: /^Import/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "It's fine, keep both" }));
  await soon(() => expect(screen.getByRole("button", { name: "Import 1 statement" })).toBeEnabled());
});

test("an old import can be taken back, after asking", async () => {
  await open();
  tab("Upload");
  fireEvent.click(await screen.findByRole("button", { name: /^Amex Gold Aug/ }));
  const first = () => screen.getByText("2026-07-17.pdf").closest("li");
  await press("Remove", first());
  expect(first()).toHaveTextContent("Its 39 transactions are deleted.");
  await press("Cancel", first());
  expect(sentTo("upload", "DELETE")).toHaveLength(0);
  await press("Remove", first());
  await press("Remove", first());
  await soon(() => expect(calls.find((c) => c.method === "DELETE").path).toBe("/api/budget/upload?batchId=11"));
});

test("a bank it hasn't seen gets a new account, added once", async () => {
  await open();
  tab("Upload");
  await drop(csv("tangerine-chequing-oct.csv", "2026-10-03,RENT,900.00\n"), csv("tangerine-chequing-nov.csv", "2026-11-03,RENT,900.00\n"));
  await soon(() => expect(screen.getByRole("button", { name: "Import 2 statements" })).toBeEnabled());
  expect(files()[0]).toHaveTextContent("New: Tangerine chequing");
  fireEvent.click(screen.getByRole("button", { name: "Import 2 statements" }));
  await soon(() => expect(screen.getAllByRole("button", { name: "Undo" })).toHaveLength(2));
  expect(sentTo("accounts")).toHaveLength(1);
  expect(sentTo("accounts")[0]).toMatchObject({ bank: "tangerine", kind: "chequing", shared: false });
  expect(sentTo("upload").filter((b) => b.commit).map((b) => b.accountId)).toEqual([90, 90]);
});

test("without Claude, statements can still be imported", async () => {
  await open({ check: () => failed(402, "The Claude account is out of credit.") });
  tab("Upload");
  await drop(csv("triangle.csv"));
  await soon(() => expect(screen.getByText("Not checked by Claude")).toBeInTheDocument());
  expect(screen.getByRole("button", { name: "Import 1 statement" })).toBeEnabled();
});

test("a file that isn't a statement says so and doesn't hold up the others", async () => {
  await open();
  tab("Upload");
  await drop(new File(["x"], "holiday.jpg", { type: "image/jpeg" }), csv("triangle.csv"));
  await soon(() => expect(screen.getByText("Only PDF and CSV statements can be read.")).toBeInTheDocument());
  await soon(() => expect(screen.getByRole("button", { name: "Import 1 statement" })).toBeEnabled());
});

test("asking keeps the conversation, and a failure gives the question back", async () => {
  let works = true;
  await open({
    ask: (sent, method) =>
      method === "POST" ? (works ? ok({ answer: "You spent **$17.00**." }) : failed(502, "Claude isn't answering.")) : null,
  });
  tab("Ask");
  const box = await screen.findByLabelText("Your question");
  fireEvent.change(box, { target: { value: "How much on November 3?" } });
  fireEvent.submit(box.closest("form"));
  expect(await screen.findByText("$17.00")).toBeInTheDocument();
  works = false;
  fireEvent.change(box, { target: { value: "And the day after?" } });
  fireEvent.submit(box.closest("form"));
  expect(await screen.findByText("Claude isn't answering.")).toBeInTheDocument();
  expect(box).toHaveValue("And the day after?");
  expect(sentTo("ask")[1].messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
});

test("an answer's lists and bold are drawn, and nothing else is", () => {
  const { container } = render(<Answer text={"Total **$5**\n\n- one\n- **two**\n<img src=x>"} />);
  expect(container.querySelectorAll("li")).toHaveLength(2);
  expect(container.querySelectorAll("strong")).toHaveLength(2);
  expect(container.querySelector("img")).toBeNull();
});

test("signing in, and choosing a password with a code", async () => {
  const sent = [];
  let answer = failed(401, "Wrong email or password.");
  const request = async (path, { body }) => {
    sent.push([path, JSON.parse(body)]);
    return answer;
  };
  const onSignedIn = jest.fn();
  render(<SignInForm onSignedIn={onSignedIn} request={request} />);
  const type = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  const press = async (name) => {
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name }));
    });
  };
  type("Email", "alex@example.ca");
  type("Password", "not this one");
  await press("Sign in");
  expect(await screen.findByRole("alert")).toHaveTextContent("Wrong email or password.");

  answer = ok({ user: { id: "a", name: "Alex" } });
  await press("First time here, or forgot your password?");
  await press("Email me a code");
  type("Code", "ABCD-EFGH");
  type(/New password/, "a longer password");
  await press("Save and sign in");
  expect(sent[2]).toEqual([
    "/api/budget/password",
    { action: "set", email: "alex@example.ca", code: "ABCD-EFGH", password: "a longer password" },
  ]);
  expect(onSignedIn).toHaveBeenCalledWith({ id: "a", name: "Alex" });
});

test("an invitation's link opens the form ready for the code", async () => {
  window.history.replaceState(null, "", "/budgetter#invite");
  const request = jest.fn(async () => ok({ user: { id: "a", name: "Robin" } }));
  const onSignedIn = jest.fn();
  render(<SignInForm onSignedIn={onSignedIn} request={request} />);
  const type = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  type("Email", "robin@example.com");
  type("Code", "ABCD-EFGH");
  type(/New password/, "a longer password");
  await press("Save and sign in", document.body);
  expect(JSON.parse(request.mock.calls[0][1].body)).toEqual({
    action: "set",
    email: "robin@example.com",
    code: "ABCD-EFGH",
    password: "a longer password",
  });
  expect(onSignedIn).toHaveBeenCalledWith({ id: "a", name: "Robin" });
});

test("only the admin has the Admin tab", async () => {
  window.history.replaceState(null, "", "/budgetter#admin");
  await open();
  expect(screen.queryByRole("button", { name: "Admin" })).toBeNull();
  expect(visible().dataset.tab).toBe("dashboard");
  expect(calls.some((c) => c.name === "people")).toBe(false);
});

test("the admin invites somebody, and turns somebody's access off after asking", async () => {
  await open({}, { isAdmin: true });
  tab("Admin");
  await soon(() => expect(within(visible()).getByText("robin@example.com")).toBeInTheDocument());
  const type = (label, value) =>
    fireEvent.change(within(visible()).getByLabelText(label), { target: { value } });
  type("Name", "Kim ");
  type("Email", "kim@example.com");
  await press("Send invitation");
  expect(sentTo("people")).toEqual([{ action: "invite", name: "Kim", email: "kim@example.com", share: false }]);
  expect(within(visible()).getByRole("status")).toHaveTextContent("Invitation sent to Kim.");

  const sam = () => within(visible()).getByText("sam@example.com").closest("li");
  await press("Turn off", sam());
  expect(sentTo("people", "PATCH")).toHaveLength(0);
  await press("Turn off", sam());
  expect(sentTo("people", "PATCH")).toEqual([{ id: "user_partner", off: true }]);
  // Nobody can lock themselves out.
  const you = within(visible()).getByText("preview@example.com").closest("li");
  expect(within(you).queryAllByRole("button")).toHaveLength(0);
});

test("the open tab is in the address, and going back goes to the last one", async () => {
  window.history.replaceState(null, "", "/budgetter#household");
  await open();
  expect(visible().dataset.tab).toBe("household");
  tab("Transactions");
  expect(window.location.hash).toBe("#transactions");
  await act(async () => {
    window.history.replaceState(null, "", "/budgetter#household");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  expect(visible().dataset.tab).toBe("household");
});

test("a transaction's category changes with one tap in its row", async () => {
  await open();
  tab("Transactions");
  const [row] = await within(visible()).findAllByRole("button", { name: /FRESHCO/ });
  fireEvent.click(row);
  fireEvent.click(within(visible()).getByRole("combobox", { name: /^Category for FRESHCO/ }));
  await act(async () => {
    fireEvent.click(screen.getByRole("option", { name: "Dining" })); // the list floats above the page
  });
  expect(sentTo("transactions", "PATCH")).toEqual([{ id: 1, category: "Dining" }]);
  await press("Half");
  expect(sentTo("transactions", "PATCH")[1]).toEqual({ id: 1, countPct: 50 });
});

test("income and bills are added, changed and stopped from their own row", async () => {
  await open();
  tab("Income & bills");
  const bills = await within(visible()).findByRole("region", { name: "Bills" });
  await soon(() => expect(within(bills).getByText("Mortgage")).toBeInTheDocument());

  await press("Add a bill", bills);
  const type = (label, value) => fireEvent.change(within(bills).getByLabelText(label), { target: { value } });
  type("Name", "Water");
  type("Amount per month", "$41.50");
  type(/Day it's due/, "9");
  await press("Add", bills);
  expect(sentTo("recurring")[0]).toMatchObject({ label: "Water", amountCents: 4150, dueDay: 9, category: "Bills", onCard: false });

  await press("Edit Mortgage", bills);
  type("Amount per month", "1900");
  await press("Save", bills);
  // Whose it is wasn't touched, so it isn't sent.
  expect(sentTo("recurring", "PATCH")[0]).toMatchObject({ id: 1, amountCents: 190000 });
  expect(sentTo("recurring", "PATCH")[0]).not.toHaveProperty("memberUserId");

  await press("Edit Mortgage", bills);
  await press("Stop", bills);
  await press("Stop", bills);
  const [, stopped] = sentTo("recurring", "PATCH");
  expect(Object.keys(stopped)).toEqual(["id", "endMonth"]);
  expect(stopped.endMonth).toMatch(/^\d{4}-\d{2}$/);
});

test("a plan that was bought becomes two bills", async () => {
  await open();
  tab("Afford");
  await soon(() => expect(within(visible()).getByText("Bought it?")).toBeInTheDocument());
  await press("Add it to your bills");
  const [payment, insurance] = sentTo("recurring");
  expect(payment).toMatchObject({ label: "New car payment", category: "Transport", onCard: false });
  expect(payment.endMonth > payment.startMonth).toBe(true);
  expect(insurance).toMatchObject({ label: "New car insurance", amountCents: 15000, endMonth: null });
  expect(within(visible()).getByRole("status")).toHaveTextContent("Added New car payment");
});
