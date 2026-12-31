// /api/budget/password: choosing a password, the first one or a forgotten one.
//   POST { action: "code", email }                 -> email a short code
//   POST { action: "set", email, code, password }  -> save it and sign in
//
// "code" answers the same whether or not the address has an account.
const auth = require("../app-auth");
const { sendMail } = require("../app-mail");

const bad = (error) => new auth.HttpError(400, { error });

async function sendCode(req, res, sql, email) {
  await auth.rateLimit(sql, `code-ip:${auth.clientIp(req)}`, 10, 3600);
  await auth.rateLimit(sql, `code:${email}`, 5, 3600);
  const [user] = await sql`
    SELECT id, name FROM app_users WHERE email = ${email} AND disabled_at IS NULL
  `;
  if (user) {
    const code = await auth.issueCode(sql, user.id);
    await sendMail({
      to: email,
      subject: `Your Budgetter code: ${code}`,
      text: [
        `Hi ${user.name},`,
        "",
        `Your code is ${code}`,
        "",
        `Type it into Budgetter to choose your password. It works once, for ${auth.CODE_MINUTES} minutes.`,
        "",
        "If you didn't ask for this, you can ignore it: nothing changes without the code.",
      ].join("\n"),
    });
  }
  return res.status(200).json({ ok: true });
}

async function setPassword(req, res, sql, email) {
  await auth.rateLimit(sql, `set-ip:${auth.clientIp(req)}`, 20, 3600);
  await auth.rateLimit(sql, `set:${email}`, 8, 900);
  const problem = auth.passwordProblem(req.body?.password);
  if (problem) throw bad(problem);
  const [user] = await sql`
    SELECT id, email, name FROM app_users WHERE email = ${email} AND disabled_at IS NULL
  `;
  if (!user || !(await auth.useCode(sql, user.id, req.body?.code))) {
    throw bad("That code is wrong or has run out. Ask for a new one.");
  }
  const hash = await auth.hashPassword(req.body.password);
  await sql.transaction([
    sql`UPDATE app_users SET password_hash = ${hash}, last_login_at = now() WHERE id = ${user.id}`,
    // Everywhere this person was signed in is signed out.
    sql`DELETE FROM app_user_sessions WHERE user_id = ${user.id}`,
  ]);
  await auth.startSession(req, res, sql, user.id);
  return res.status(200).json({ ok: true, user: { id: user.id, name: user.name, email: user.email } });
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return res.status(405).json({ error: "Method not allowed" });
    }
    auth.assertSameOrigin(req);
    const sql = auth.requireSql();
    await auth.ensureUserTables(sql);
    const email = auth.cleanEmail(req.body?.email);
    if (!auth.isEmail(email)) throw bad("Enter your email address.");
    if (req.body?.action === "code") return await sendCode(req, res, sql, email);
    if (req.body?.action === "set") return await setPassword(req, res, sql, email);
    throw bad("Unknown action.");
  } catch (err) {
    return auth.sendAuthError(res, err);
  }
};
