const test = require("node:test");
const assert = require("node:assert/strict");

// The database is made up: `answers` pairs a piece of a query with its rows,
// and every query that ran is kept in `ran`.
let answers = [];
let ran = [];
const sql = (strings, ...values) => {
  const text = strings.join("?").replace(/\s+/g, " ").trim();
  return {
    then: (done, fail) => {
      ran.push({ text, values });
      const hit = answers.find(([part]) => text.includes(part));
      return Promise.resolve(hit ? hit[1] : []).then(done, fail);
    },
  };
};
sql.transaction = async (list) => {
  const out = [];
  for (const query of list) out.push(await query);
  return out;
};

process.env.EMAIL_MODE = "log";
const db = require("./budget-db");
db.getSql = () => sql;
db.ensureTables = async () => {};
const auth = require("./app-auth");
const people = require("./handlers/people");
const session = require("./handlers/session");

const ME = { id: "usr_me", name: "Alex", email: "alex@example.ca", apps: ["budgetter", "admin"] };
const signedInAs = (user, more = []) => {
  ran = [];
  answers = [
    ...more,
    ["FROM app_user_sessions s", [user]],
    ["FROM app_rate", [{ n: 0 }]],
    ["FROM budget_household_members m JOIN budget_households h", [{ id: 1, name: "Home", owner_user_id: ME.id, role: "owner" }]],
  ];
};

async function call(method, { body = {}, query = {}, handler = people } = {}) {
  const res = { setHeader() {} };
  res.status = (code) => ((res.code = code), res);
  res.json = (data) => ((res.body = data), res);
  const headers = { cookie: `${auth.COOKIE}=abc`, host: "example.ca", origin: "https://example.ca" };
  const { log } = console;
  res.mail = "";
  console.log = (line) => (res.mail += line);
  try {
    await handler({ method, headers, body, query, socket: {} }, res);
  } finally {
    console.log = log;
  }
  return res;
}
const wrote = (part) => ran.filter((q) => q.text.startsWith(part));
const changes = () => ran.filter((q) => /^(INSERT INTO|UPDATE|DELETE FROM) (?!app_rate)/.test(q.text));

test("somebody who isn't the admin gets nowhere", async () => {
  for (const method of ["GET", "POST", "PATCH", "DELETE"]) {
    signedInAs({ ...ME, apps: ["budgetter"] });
    const res = await call(method, { body: { action: "invite", name: "Sam", email: "sam@example.ca" }, query: { id: "usr_x" } });
    assert.equal(res.code, 403, method);
    assert.equal(changes().length, 0, method);
  }
});

test("the page is told who the admin is, and nothing it can change", async () => {
  signedInAs(ME);
  assert.deepEqual((await call("GET", { handler: session })).body.user, {
    id: "usr_me",
    name: "Alex",
    email: "alex@example.ca",
    isAdmin: true,
  });
  signedInAs({ ...ME, apps: ["budgetter"] });
  assert.equal((await call("GET", { handler: session })).body.user.isAdmin, false);
});

test("an invitation adds them, emails a code, and keeps the code from the admin", async () => {
  signedInAs(ME);
  const res = await call("POST", { body: { action: "invite", name: "  Sam   Lee ", email: " Sam@Example.ca " } });
  assert.equal(res.code, 201);
  const [added] = wrote("INSERT INTO app_users");
  assert.match(added.values[0], /^usr_[0-9a-f]{24}$/);
  assert.deepEqual(added.values.slice(1), ["sam@example.ca", "Sam Lee", ["budgetter"]]); // never "admin"
  assert.equal(wrote("INSERT INTO budget_household_members").length, 0);

  const [code] = res.mail.match(/[A-Z0-9]{4}-[A-Z0-9]{4}/);
  assert.match(res.mail, /https:\/\/example\.ca\/budgetter#invite/);
  assert.ok(!JSON.stringify(res.body).includes(code));
  const [kept] = wrote("INSERT INTO app_user_codes");
  assert.ok(!kept.values.includes(code)); // only its hash
  assert.equal(kept.values[2], 7 * 24 * 60);
});

test("sharing the household is a choice, and only its owner's", async () => {
  const body = { action: "invite", name: "Sam", email: "sam@example.ca", share: true };
  signedInAs(ME);
  await call("POST", { body });
  const [seat] = wrote("INSERT INTO budget_household_members");
  assert.equal(seat.values[0], 1);

  signedInAs(ME, [
    ["FROM budget_household_members m JOIN budget_households h", [{ id: 1, name: "Home", owner_user_id: "usr_b", role: "member" }]],
  ]);
  const res = await call("POST", { body });
  assert.equal(res.code, 403);
  assert.equal(changes().length, 0);
});

test("an invitation needs a name and an address nobody has yet", async () => {
  signedInAs(ME);
  assert.equal((await call("POST", { body: { action: "invite", name: " ", email: "sam@example.ca" } })).code, 400);
  assert.equal((await call("POST", { body: { action: "invite", name: "Sam", email: "sam" } })).code, 400);
  signedInAs(ME, [["SELECT name, disabled_at", [{ name: "Sam", disabled_at: null }]]]);
  const res = await call("POST", { body: { action: "invite", name: "Sam", email: "sam@example.ca" } });
  assert.equal(res.code, 409);
  assert.equal(changes().length, 0);
});

test("an invitation is sent again only while it's still needed", async () => {
  const person = { id: "usr_sam", name: "Sam", email: "sam@example.ca", has_password: false };
  signedInAs(ME, [["AS has_password FROM app_users", [person]]]);
  assert.match((await call("POST", { body: { action: "resend", id: person.id } })).mail, /Your code/);
  signedInAs(ME, [["AS has_password FROM app_users", [{ ...person, has_password: true }]]]);
  const res = await call("POST", { body: { action: "resend", id: person.id } });
  assert.equal(res.code, 400);
  assert.equal(res.mail, "");
});

test("turning access off signs them out, and can't be done to yourself", async () => {
  signedInAs(ME, [["UPDATE app_users SET disabled_at", [{ id: "usr_sam" }]]]);
  assert.equal((await call("PATCH", { body: { id: "usr_sam", off: true } })).code, 200);
  assert.deepEqual(wrote("DELETE FROM app_user_sessions")[0].values, ["usr_sam"]);
  assert.deepEqual(wrote("DELETE FROM app_user_codes")[0].values, ["usr_sam"]);

  signedInAs(ME);
  assert.equal((await call("PATCH", { body: { id: ME.id, off: true } })).code, 400);
  assert.equal((await call("PATCH", { body: { id: "usr_sam" } })).code, 400);
  assert.equal(changes().length, 0);
});

test("an invitation can only be taken back while nothing hangs on it", async () => {
  signedInAs(ME, [["DELETE FROM app_users u", [{ id: "usr_sam" }]]]);
  assert.equal((await call("DELETE", { query: { id: "usr_sam" } })).code, 200);
  signedInAs(ME); // the DELETE's own conditions matched nobody
  assert.equal((await call("DELETE", { query: { id: "usr_kim" } })).code, 409);
  assert.equal(wrote("DELETE FROM budget_household_members").length, 0);
});

test("the list says where people stand and nothing about their money", async () => {
  const row = { email: "x@example.ca", disabled_at: null, last_login_at: null, has_password: false, household_id: null, unused: true };
  signedInAs(ME, [
    [
      "SELECT u.id, u.name, u.email, u.disabled_at",
      [
        { ...row, id: ME.id, name: "Alex", has_password: true, household_id: 1, unused: false },
        { ...row, id: "b", name: "Sam" },
        { ...row, id: "c", name: "Kim", has_password: true, disabled_at: "2026-01-01", unused: false },
      ],
    ],
  ]);
  const { body } = await call("GET");
  assert.deepEqual(body.people.map((p) => [p.name, p.status, p.sharesYours, p.canCancel]), [
    ["Alex", "in", true, false],
    ["Sam", "invited", false, true],
    ["Kim", "off", false, false],
  ]);
  assert.deepEqual(Object.keys(body.people[1]).sort(), [
    "canCancel", "email", "id", "isYou", "lastSignIn", "name", "sharesYours", "status",
  ]);
});
