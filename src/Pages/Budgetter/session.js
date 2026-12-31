import { createContext, useContext } from "react";

/*
 * Who is signed in to Budgetter, and the one way its panels talk to the API.
 *
 * Sign-in is our own (api/_lib/app-auth.js): the browser holds an HttpOnly
 * cookie it sends along by itself, so nothing here ever sees a token.
 * BudgetGate provides the real session; DevPreview provides a mock.
 */
export const SessionContext = createContext(null);

/** { user: { id, name, email }, signOut } */
export const useSession = () => useContext(SessionContext);

/** (path, options) => Promise<{ res, data }>, which never rejects. */
export const useApi = () => useContext(SessionContext).api;

/**
 * fetch() for /api/budget/*. A network failure resolves like a failed
 * response instead of throwing, so busy flags always unwind through a
 * caller's normal error branch.
 */
export async function sessionFetch(path, options = {}) {
  try {
    const res = await fetch(path, {
      ...options,
      headers: {
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...options.headers,
      },
    });
    let data = null;
    try {
      data = await res.json();
    } catch {
      /* Not JSON: a dev server answering for a missing API. */
    }
    return { res, data };
  } catch {
    return { res: { ok: false, status: 0 }, data: null };
  }
}

/** What to tell somebody when a call failed. */
export const failureText = ({ res, data }, fallback = "That didn't work. Try again.") =>
  res.status === 0 ? "Can't reach the server. Check your connection." : data?.error || fallback;
