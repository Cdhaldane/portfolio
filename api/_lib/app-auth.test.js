const test = require("node:test");
const assert = require("node:assert/strict");
const auth = require("./app-auth");
const session = require("./handlers/session");
const { formatInviteCode, newInviteCode } = require("./budget-invite");

const request = (method, headers = {}) => ({ method, headers, query: {}, body: {} });
const response = () => {
  const res = { headers: {}, setHeader: (k, v) => (res.headers[k] = v) };
  res.status = (code) => ((res.code = code), res);
  res.json = (body) => ((res.body = body), res);
  return res;
};

test("a password matches its own hash and nothing else", async () => {
  const stored = await auth.hashPassword("correct horse battery");
  assert.ok(stored.startsWith("scrypt$"));
  assert.ok(!stored.includes("horse"));
  assert.equal(await auth.verifyPassword("correct horse battery", stored), true);
  assert.equal(await auth.verifyPassword("correct horse batterY", stored), false);
  assert.equal(await auth.verifyPassword("anything", ""), false);
  assert.equal(await auth.verifyAgainstNothing("anything"), false);
});

test("short passwords are refused", () => {
  assert.match(auth.passwordProblem("ninechars"), /10 characters/);
  assert.equal(auth.passwordProblem("ten chars!"), null);
});

test("a code only works for the person it was sent to", () => {
  const code = newInviteCode();
  assert.notEqual(auth.hashCode("usr_a", code), auth.hashCode("usr_b", code));
  // Typed in lower case, with or without the dash, it's the same code.
  const typed = (formatInviteCode ? formatInviteCode(code) : code).toLowerCase();
  assert.equal(auth.hashCode("usr_a", typed), auth.hashCode("usr_a", code));
  assert.equal(auth.hashCode("usr_a", "nope"), null);
});

test("writes have to come from this site", () => {
  const write = (headers) => () => auth.assertSameOrigin(request("POST", { host: "example.ca", ...headers }));
  assert.doesNotThrow(write({ origin: "https://example.ca" }));
  assert.doesNotThrow(write({ "sec-fetch-site": "same-origin" }));
  assert.throws(write({ origin: "https://evil.example" }), { status: 403 });
  assert.throws(write({ origin: "null" }), { status: 403 });
  assert.throws(write({ "sec-fetch-site": "cross-site" }), { status: 403 });
  assert.doesNotThrow(() => auth.assertSameOrigin(request("GET", { host: "example.ca", origin: "https://evil.example" })));
});

test("the session cookie is found among others", () => {
  const req = request("GET", { cookie: `a=1; ${auth.COOKIE}=tok-en_1; b=2` });
  assert.equal(auth.readCookie(req, auth.COOKIE), "tok-en_1");
  assert.equal(auth.readCookie(request("GET"), auth.COOKIE), "");
});

test("no cookie means signed out, without touching the database", async () => {
  await assert.rejects(auth.requireUser(request("GET")), { status: 401 });
  const res = response();
  await session(request("GET"), res);
  assert.equal(res.code, 401);
});

test("being in the user table isn't enough: the tool has to be allowed", async () => {
  // Answers every query with this person's row.
  const as = (apps) => {
    const sql = async () => [{ id: "usr_a", email: "a@example.ca", name: "A", apps }];
    sql.transaction = async () => [];
    return sql;
  };
  const req = request("GET", { cookie: `${auth.COOKIE}=abc` });
  await assert.rejects(auth.requireUser(req, { sql: as([]) }), { status: 403 });
  assert.equal((await auth.requireUser(req, { sql: as(["budgetter"]) })).userId, "usr_a");
});
