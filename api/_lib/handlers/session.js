// /api/budget/session: signing in to Budgetter, and out again.
//   GET                      -> who is signed in (401 when nobody is)
//   POST { email, password } -> sign in; sets the session cookie
//   DELETE                   -> sign out here
const auth = require("../app-auth");

const publicUser = (u) => ({ id: u.id, name: u.name, email: u.email });
const wrong = () =>
  new auth.HttpError(401, { error: "That email and password don't match.", code: "wrong_login" });

async function signIn(req, res, sql) {
  const email = auth.cleanEmail(req.body?.email);
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  await auth.ensureUserTables(sql);
  await auth.rateLimit(sql, `login-ip:${auth.clientIp(req)}`, 30, 900);
  if (!auth.isEmail(email) || !password || password.length > 200) throw wrong();
  await auth.rateLimit(sql, `login:${email}`, 8, 900);

  const [user] = await sql`
    SELECT id, email, name, password_hash FROM app_users
     WHERE email = ${email} AND disabled_at IS NULL
  `;
  const ok = user?.password_hash
    ? await auth.verifyPassword(password, user.password_hash)
    : await auth.verifyAgainstNothing(password);
  if (!ok) throw wrong();

  await auth.clearRate(sql, `login:${email}`);
  await sql.transaction([
    sql`UPDATE app_users SET last_login_at = now() WHERE id = ${user.id}`,
    // Housekeeping while we're here: sessions and codes that have run out.
    sql`DELETE FROM app_user_sessions WHERE expires_at < now()`,
    sql`DELETE FROM app_user_codes WHERE expires_at < now()`,
  ]);
  await auth.startSession(req, res, sql, user.id);
  return res.status(200).json({ ok: true, user: publicUser(user) });
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    if (!["GET", "POST", "DELETE"].includes(req.method)) {
      res.setHeader("Allow", "GET, POST, DELETE");
      return res.status(405).json({ error: "Method not allowed" });
    }
    if (req.method === "GET") {
      const { user } = await auth.requireUser(req);
      return res.status(200).json({ ok: true, user: publicUser(user) });
    }
    auth.assertSameOrigin(req);
    const sql = auth.requireSql();
    if (req.method === "POST") return await signIn(req, res, sql);
    await auth.endSession(req, res, sql);
    return res.status(200).json({ ok: true });
  } catch (err) {
    return auth.sendAuthError(res, err);
  }
};
