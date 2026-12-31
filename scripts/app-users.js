/*
 * The people who can sign in to the site's own private tools (app_users).
 * No password is ever typed, printed or stored here: each person chooses
 * theirs on the sign-in page ("First time, or forgot your password?"), with a
 * code sent to their email.
 *
 *   node scripts/app-users.js list
 *   node scripts/app-users.js import            the Budgetter members who may
 *                                               sign in today, from Clerk, same
 *                                               ids (on BUDGET_ALLOWED_USER_IDS;
 *                                               --everyone takes the rest too)
 *   node scripts/app-users.js add <email> "<Name>"   someone new (the admin
 *                                               page does this, and emails them)
 *   node scripts/app-users.js admin <email>     lets this person invite and
 *                                               manage people. Only here: the
 *                                               page can't make another admin
 *
 * Never removes anybody; an email or id that is already there is left alone.
 * Reads POSTGRES_URL (and CLERK_SECRET_KEY for import) from .env.local.
 */
const crypto = require("crypto");
require("dotenv").config({ path: require("path").resolve(__dirname, "../.env.local") });
const { getSql, ensureTables } = require("../api/_lib/budget-db");
const { ADMIN, cleanEmail, ensureUserTables, isEmail } = require("../api/_lib/app-auth");

const mask = (email) => email.replace(/^(.).*(@.*)$/, "$1***$2");

async function insert(sql, { id, email, name }) {
  const rows = await sql`
    INSERT INTO app_users (id, email, name, apps)
    VALUES (${id}, ${email}, ${name}, ${["budgetter"]})
    ON CONFLICT DO NOTHING
    RETURNING id
  `;
  console.log(`${rows.length ? "added  " : "already"}  ${name}  ${mask(email)}`);
}

async function importFromClerk(sql, everyone) {
  const { allowedUserIds } = require("../api/_lib/budget-auth");
  const allowed = allowedUserIds();
  const { createClerkClient } = require("@clerk/backend");
  const clerk = createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY });
  const members = await sql`
    SELECT user_id, display_name FROM budget_household_members
     WHERE removed_at IS NULL ORDER BY id
  `;
  for (const m of members) {
    if (!everyone && !allowed.includes(m.user_id)) {
      console.log(`left out ${m.display_name || "a member"}: not on the allowlist`);
      continue;
    }
    const user = await clerk.users.getUser(m.user_id);
    const email = cleanEmail(
      user.primaryEmailAddress?.emailAddress || user.emailAddresses?.[0]?.emailAddress
    );
    if (!isEmail(email)) {
      console.log(`skipped  ${m.display_name || "a member"}: no email in Clerk`);
      continue;
    }
    await insert(sql, { id: m.user_id, email, name: m.display_name || user.firstName || "Friend" });
  }
}

async function main() {
  const [command, rawEmail, name] = process.argv.slice(2);
  const sql = getSql();
  if (!sql) throw new Error("POSTGRES_URL isn't set.");
  await ensureTables(sql);
  await ensureUserTables(sql);

  if (command === "list") {
    const rows = await sql`
      SELECT name, email, apps, password_hash IS NOT NULL AS has_password, last_login_at
        FROM app_users ORDER BY created_at
    `;
    console.table(rows.map((r) => ({ ...r, email: mask(r.email), apps: r.apps.join(", ") })));
  } else if (command === "import") {
    await importFromClerk(sql, rawEmail === "--everyone");
  } else if (command === "add") {
    const email = cleanEmail(rawEmail);
    if (!isEmail(email) || !name) throw new Error('Usage: node scripts/app-users.js add <email> "<Name>"');
    await insert(sql, { id: `usr_${crypto.randomBytes(12).toString("hex")}`, email, name: name.trim().slice(0, 40) });
  } else if (command === "admin") {
    const rows = await sql`
      UPDATE app_users SET apps = array_append(array_remove(apps, ${ADMIN}), ${ADMIN})
       WHERE email = ${cleanEmail(rawEmail)}
      RETURNING name, apps
    `;
    if (!rows.length) throw new Error("Nobody signs in with that email.");
    console.log(`${rows[0].name} can now open: ${rows[0].apps.join(", ")}`);
  } else {
    throw new Error(
      'Usage: node scripts/app-users.js list | import [--everyone] | add <email> "<Name>" | admin <email>'
    );
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
