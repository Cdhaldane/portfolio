/*
 * /api/game/geo calls. Nothing here throws: every failure resolves to
 * { ok: false, ... } so the page's flags always unwind.
 *
 * Most calls carry no token. After one sign-in the server keeps the device
 * signed in with its own cookie (api/_lib/geo-pass.js), which the browser
 * attaches by itself; only `hello` brings a Clerk token, to earn that cookie.
 *
 * What a failure means:
 *   off      there is no Geo API here at all (plain `npm start`, or a test):
 *            the page stays exactly as it is without an account
 *   offline  the request never got an answer
 *   status   401 signed out, 403 not on the list (with the caller's `userId`),
 *            503 the server isn't set up
 */

const PATH = "/api/game/geo";

async function call(method, body, { token, keepalive } = {}) {
  if (typeof fetch !== "function") return { ok: false, status: 0, off: true };
  try {
    const res = await fetch(PATH, {
      method,
      credentials: "same-origin",
      keepalive: Boolean(keepalive),
      headers: {
        Accept: "application/json",
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    let data = null;
    try {
      data = await res.json();
    } catch {
      // Not JSON: the dev server answering with index.html, so no API here.
      return { ok: false, status: res.status, off: true };
    }
    if (res.ok) return { ok: true, data };
    return {
      ok: false,
      status: res.status,
      code: (data && data.code) || null,
      userId: (data && data.userId) || null,
      error: (data && data.error) || "That didn't go through.",
    };
  } catch {
    return { ok: false, status: 0, offline: true };
  }
}

/** The scoreboard and my progress, if this device is signed in. */
export const loadAccount = () => call("GET");
/** Right after a Clerk sign-in: introduce this device and get its pass. */
export const hello = (token, name) => call("POST", { action: "hello", name }, { token });
/** Keep finished dailies: [{ day, marks, ms }]. Answers with the scoreboard. */
export const saveDays = (days) => call("POST", { action: "days", days });
/** Fold this device's training progress into the account's. */
export const saveProgress = (progress, options) => call("POST", { action: "progress", ...progress }, options);
/** Forget this device. */
export const goodbye = () => call("POST", { action: "bye" });
