// /api/budget/people: who can sign in to Budgetter. For the admin only (an
// account with "admin" among its apps, see app-auth.js).
//
//   GET                                  -> everyone, and where they stand
//   POST   { action: "invite", name, email, share } -> add someone, email them
//   POST   { action: "resend", id }      -> email the invitation again
//   PATCH  { id, off }                   -> turn somebody's access off, or on
//   DELETE ?id=                          -> take back an invitation nobody used
//
// This page is about access, never about money: it can't show what anybody
// spends, and it never shows the emailed code, which would let the admin
// choose somebody else's password.
const crypto = require("crypto");
const auth = require("../app-auth");
const { sendMail } = require("../app-mail");
const { getSql, ensureTables } = require("../budget-db");
const { resolveHousehold } = require("../budget-household");

const NAME_MAX = 40;
const INVITE_DAYS = 7;

const refuse = (status, error) => new auth.HttpError(status, { error });

async function list(sql, res, userId, household) {
  const rows = await sql`
    SELECT u.id, u.name, u.email, u.disabled_at, u.last_login_at,
           u.password_hash IS NOT NULL AS has_password,
           m.household_id,
           (u.password_hash IS NULL
             AND NOT EXISTS (SELECT 1 FROM budget_transactions t WHERE t.user_id = u.id)
             AND NOT EXISTS (SELECT 1 FROM budget_accounts a WHERE a.user_id = u.id OR a.member_user_id = u.id)
           ) AS unused
      FROM app_users u
      LEFT JOIN budget_household_members m ON m.user_id = u.id AND m.removed_at IS NULL
     WHERE 'budgetter' = ANY(u.apps)
     ORDER BY u.created_at, u.name
  `;
  return res.status(200).json({
    ok: true,
    household: { name: household.name, canShare: household.isOwner },
    people: rows.map((r) => ({
      id: r.id,
      name: r.name,
      email: r.email,
      isYou: r.id === userId,
      status: r.disabled_at ? "off" : r.has_password ? "in" : "invited",
      lastSignIn: r.last_login_at,
      sharesYours: r.household_id === household.id,
      canCancel: r.unused && r.id !== userId,
    })),
  });
}

/** Email somebody the way in. Their address came from our own table. */
async function sendInvitation(req, sql, person, from) {
  const code = await auth.issueCode(sql, person.id, INVITE_DAYS * 24 * 60);
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "");
  const site = /^(localhost|127\.)/.test(host) ? `http://${host}` : `https://${host}`;
  const { sent } = await sendMail({
    to: person.email,
    subject: `${from} added you to Budgetter`,
    text: [
      `Hi ${person.name},`,
      "",
      `${from} added you to Budgetter, a private page for keeping track of spending.`,
      "",
      `1. Open ${site}/budgetter#invite`,
      "2. Fill in this email address, the code below, and a password you choose.",
      "",
      `Your code: ${code}`,
      "",
      `It works once, for ${INVITE_DAYS} days. After that, open the same page and ask for a new one.`,
      "",
      "Not expecting this? You can ignore it.",
    ].join("\n"),
  });
  return sent;
}

async function invite(req, sql, res, user, household) {
  const name = String(req.body?.name || "").trim().replace(/\s+/g, " ").slice(0, NAME_MAX);
  const email = auth.cleanEmail(req.body?.email);
  const share = req.body?.share === true;
  if (!name) throw refuse(400, "Enter their name.");
  if (!auth.isEmail(email)) throw refuse(400, "Enter their email address.");
  if (share && !household.isOwner) throw refuse(403, "Only the owner of your household can share it.");

  const [taken] = await sql`SELECT name, disabled_at FROM app_users WHERE email = ${email}`;
  if (taken) {
    throw refuse(
      409,
      taken.disabled_at
        ? `${taken.name} already has that email. Their access is off; turn it back on below.`
        : `${taken.name} already has an account with that email.`
    );
  }
  const person = { id: `usr_${crypto.randomBytes(12).toString("hex")}`, name, email };
  await sql.transaction([
    sql`
      INSERT INTO app_users (id, email, name, apps)
      VALUES (${person.id}, ${email}, ${name}, ${["budgetter"]})`,
    // Without this they get a household of their own the first time they open it.
    ...(share
      ? [
          sql`
            INSERT INTO budget_household_members (household_id, user_id, role, display_name)
            VALUES (${household.id}, ${person.id}, 'member', ${name})`,
        ]
      : []),
  ]);
  const emailed = await sendInvitation(req, sql, person, user.name);
  return res.status(201).json({ ok: true, id: person.id, emailed });
}

async function resend(req, sql, res, user) {
  const [person] = await sql`
    SELECT id, name, email, password_hash IS NOT NULL AS has_password FROM app_users
     WHERE id = ${String(req.body?.id || "")} AND disabled_at IS NULL AND 'budgetter' = ANY(apps)
  `;
  if (!person) throw refuse(404, "That person isn't on the list, or their access is off.");
  if (person.has_password) throw refuse(400, `${person.name} has already signed in.`);
  return res.status(200).json({ ok: true, emailed: await sendInvitation(req, sql, person, user.name) });
}

async function setAccess(req, sql, res, userId) {
  const id = String(req.body?.id || "");
  if (typeof req.body?.off !== "boolean") throw refuse(400, "Nothing to change.");
  if (id === userId) throw refuse(400, "You can't turn off your own access.");
  const [[person]] = await sql.transaction([
    sql`
      UPDATE app_users SET disabled_at = CASE WHEN ${req.body.off} THEN now() END
       WHERE id = ${id} AND 'budgetter' = ANY(apps)
      RETURNING id`,
    // Signed out everywhere, and an invitation that was still open is void.
    sql`DELETE FROM app_user_sessions WHERE user_id = ${id}`,
    sql`DELETE FROM app_user_codes WHERE user_id = ${id}`,
  ]);
  if (!person) throw refuse(404, "That person isn't on the list.");
  return res.status(200).json({ ok: true });
}

/** Only for somebody who never got in and owns nothing. Checked in the DELETE itself. */
async function cancel(req, sql, res, userId) {
  const id = String(req.query?.id || "");
  const gone = await sql`
    DELETE FROM app_users u
     WHERE u.id = ${id} AND u.id <> ${userId} AND u.password_hash IS NULL AND 'budgetter' = ANY(u.apps)
       AND NOT EXISTS (SELECT 1 FROM budget_transactions t WHERE t.user_id = u.id)
       AND NOT EXISTS (SELECT 1 FROM budget_accounts a WHERE a.user_id = u.id OR a.member_user_id = u.id)
    RETURNING u.id
  `;
  if (!gone.length) throw refuse(409, "They've already used Budgetter. Turn their access off instead.");
  await sql`DELETE FROM budget_household_members WHERE user_id = ${id} AND role = 'member'`;
  return res.status(200).json({ ok: true });
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    const { userId, user } = await auth.requireUser(req, { app: auth.ADMIN });
    if (!["GET", "POST", "PATCH", "DELETE"].includes(req.method)) {
      res.setHeader("Allow", "GET, POST, PATCH, DELETE");
      return res.status(405).json({ error: "Method not allowed" });
    }
    const sql = auth.requireSql(getSql());
    await ensureTables(sql);
    if (req.method === "PATCH") return await setAccess(req, sql, res, userId);
    if (req.method === "DELETE") return await cancel(req, sql, res, userId);

    const household = await resolveHousehold(sql, userId);
    if (req.method === "GET") return await list(sql, res, userId, household);

    // Every POST sends an email.
    await auth.rateLimit(sql, `people:${userId}`, 20, 3600, "That's a lot of emails. Try again in an hour.");
    if (req.body?.action === "invite") return await invite(req, sql, res, user, household);
    if (req.body?.action === "resend") return await resend(req, sql, res, user);
    throw refuse(400, "Unknown action.");
  } catch (err) {
    return auth.sendAuthError(res, err);
  }
};
