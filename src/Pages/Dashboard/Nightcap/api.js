/*
 * NIGHTCAP's client for /api/game/mystery*. The detective's id and secret
 * live in localStorage with the night they belong to, so a refresh (or a
 * phone that slept mid-interrogation) picks the game back up.
 */

const BASE = "/api/game";
const KEY = "nightcap-detective";

export class ApiError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code || null;
  }
}

export const loadCreds = () => {
  try {
    const c = JSON.parse(localStorage.getItem(KEY) || "null");
    return c && c.id && c.secret && c.night ? c : null;
  } catch {
    return null;
  }
};

export const saveCreds = (creds) => {
  try {
    localStorage.setItem(KEY, JSON.stringify(creds));
  } catch {
    /* private mode: the game just won't survive a refresh */
  }
};

export const clearCreds = () => {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* nothing to clear */
  }
};

async function request(path, { method = "GET", body, creds } = {}) {
  const headers = {};
  if (body) headers["Content-Type"] = "application/json";
  if (creds) {
    headers["X-Nightcap-Player"] = creds.id;
    headers["X-Nightcap-Secret"] = creds.secret;
  }
  let res;
  try {
    res = await fetch(`${BASE}/${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  } catch {
    throw new ApiError(0, "Can't reach the precinct. Check your connection.");
  }
  let data = {};
  try {
    data = await res.json();
  } catch {
    /* an empty or HTML error page */
  }
  if (!res.ok) throw new ApiError(res.status, data.error || "Something went wrong at the precinct.", data.code);
  return data;
}

export const api = {
  tonight: (creds) => request("mystery", { creds }),
  join: (name) => request("mystery-join", { method: "POST", body: { name } }),
  ask: (creds, suspect, question) => request("mystery-ask", { method: "POST", body: { suspect, question }, creds }),
  accuse: (creds, suspect, motive) => request("mystery-accuse", { method: "POST", body: { suspect, motive }, creds }),
  board: (night) => request(`mystery-board?night=${encodeURIComponent(night)}`),
  archive: () => request("mystery-archive"),
  closed: (night) => request(`mystery-closed?night=${encodeURIComponent(night)}`),
};
