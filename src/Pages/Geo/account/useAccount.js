import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { blank } from "../core/store.mjs";
import { adopt, claim, mergeMastery, progressKey, unsent } from "../core/sync.mjs";
import { goodbye, hello, loadAccount, saveDays, saveProgress } from "./api";

/*
 * Geo's account, as the page sees it: who (if anyone) this device is signed
 * in as, the scoreboard, and the quiet work of keeping the device and the
 * server in step.
 *
 * Signing in is not a gate. The game plays the same signed out, and everything
 * is still kept on the device first; an account only means finished days go up
 * to sit beside the other player's, and training progress follows the player.
 * So nothing here ever blocks the game, and a failed request just waits for
 * the next chance.
 *
 * Clerk is only ever asked who someone is once per device. After that the
 * server's own cookie keeps the device signed in (api/_lib/geo-pass.js), so
 * the Clerk SDK is not even loaded on a normal visit. It is fetched (the lazy
 * Door, account/Door.jsx) in three cases, held in `door`:
 *   "signin"   the player asked to sign in: the sheet is up
 *   "auto"     this browser already has a Clerk session from another of the
 *              site's apps, so try to sign in with it, silently
 *   "signout"  ending the Clerk session after the device has been forgotten
 *
 * status:  checking  the first answer hasn't come back
 *          in        signed in: me, players and days are the scoreboard
 *          out       not signed in (problem says why, if there is a reason)
 *          offline   no answer, and this device has never been told otherwise
 *          off       there is no Geo API here: show no account UI at all
 */

/** sessionStorage: a sign-in is under way in this tab (it survives a trip to Google and back). */
const DOOR_FLAG = "geo.door";
const SAVE_AFTER_MS = 4000;
/** Coming back to the menu re-reads the board, but not more often than this. */
const REFRESH_EVERY_MS = 20000;

const OUT = Object.freeze({ status: "out", me: null, players: [], days: [], progress: null, problem: null });

const doorFlag = (on) => {
  try {
    if (on === undefined) return window.sessionStorage.getItem(DOOR_FLAG) === "1";
    if (on) window.sessionStorage.setItem(DOOR_FLAG, "1");
    else window.sessionStorage.removeItem(DOOR_FLAG);
  } catch {
    /* blocked storage: sign-in still works, it just can't resume after a redirect */
  }
  return false;
};

/** Clerk's own marker for "this browser has a session": a non-zero __client_uat cookie. */
const clerkHint = () => {
  try {
    return /(?:^|;\s*)__client_uat[^=;]*=[1-9]/.test(document.cookie);
  } catch {
    return false;
  }
};

/** Clerk's sign-in routes live in the hash here ("#/sso-callback"), so one in the URL means a sign-in is part-way through. */
const midFlow = () => {
  try {
    return window.location.hash.startsWith("#/");
  } catch {
    return false;
  }
};

/** Take a finished (or abandoned) sign-in route out of the URL, so the next visit doesn't reopen the sheet. */
const clearFlow = () => {
  try {
    if (midFlow()) window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
  } catch {
    /* the hash stays: harmless */
  }
};

export function useAccount({ store, setStore }) {
  const [state, setState] = useState({ ...OUT, status: "checking" });
  const [door, setDoor] = useState(null);
  const [doorProblem, setDoorProblem] = useState(null);
  const [doorBusy, setDoorBusy] = useState(false);
  const [retry, setRetry] = useState(0);

  const alive = useRef(true);
  const loading = useRef(false);
  const lastLoad = useRef(0);
  const autoTried = useRef(false);
  const sending = useRef(false);
  const sent = useRef(new Set());
  const pending = useRef(null);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  /** Take the server's word: the board, and anything of mine this device lacks. */
  const accept = useCallback(
    (data) => {
      setState({ status: "in", me: data.me, players: data.players, days: data.days, progress: data.progress || null, problem: null });
      setStore((s) => {
        const mine = claim(s, data.me.id, blank);
        const daily = adopt(
          mine.daily,
          data.days.filter((d) => d.player === data.me.id),
        );
        const mastery = mergeMastery(mine.mastery, data.progress?.mastery);
        const bestStreak = Math.max(mine.bestStreak, data.progress?.bestStreak || 0);
        if (mine === s && daily === s.daily && mastery === s.mastery && bestStreak === s.bestStreak) return s;
        return { ...mine, daily, mastery, bestStreak };
      });
    },
    [setStore],
  );

  const refresh = useCallback(async () => {
    if (loading.current) return;
    loading.current = true;
    const r = await loadAccount();
    loading.current = false;
    if (!alive.current) return;
    lastLoad.current = Date.now();

    if (r.ok) {
      accept(r.data);
    } else if (r.off || r.offline) {
      // Keep whatever is showing; only a first load has to pick something.
      setState((s) => (s.status === "checking" ? { ...OUT, status: r.off ? "off" : "offline" } : s));
    } else if (r.status === 401) {
      setState(OUT);
      if (!autoTried.current) {
        autoTried.current = true;
        // Part-way through a sign-in, the sheet has to be there to finish it.
        // Otherwise a session Clerk already holds is worth one silent try.
        const next = midFlow() ? "signin" : clerkHint() ? "auto" : doorFlag() ? "signin" : null;
        if (next) setDoor(next);
      }
    } else if (r.status === 403) {
      setState({ ...OUT, problem: { code: "not_allowlisted", userId: r.userId } });
    } else {
      setState((s) => (s.status === "in" ? s : { ...OUT, status: "off" }));
    }
  }, [accept]);

  /** Re-read the board if it has been a while (coming back to the menu, or to the tab). */
  const peek = useCallback(() => {
    if (Date.now() - lastLoad.current > REFRESH_EVERY_MS) refresh();
  }, [refresh]);

  useEffect(() => {
    refresh();
    const onVisible = () => {
      if (document.hidden) {
        // Leaving: send any training progress still waiting on its timer.
        pending.current?.({ keepalive: true });
        return;
      }
      setRetry((n) => n + 1);
      peek();
    };
    const onOnline = () => {
      setRetry((n) => n + 1);
      refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onOnline);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onOnline);
    };
  }, [refresh, peek]);

  const myId = state.status === "in" ? state.me.id : null;
  // The device's days only go up once they are known to be this account's.
  const synced = Boolean(myId) && store.owner === myId;
  const mine = useMemo(() => (myId ? state.days.filter((d) => d.player === myId) : []), [state.days, myId]);

  /* --- finished dailies go up as soon as they exist --- */
  useEffect(() => {
    if (!synced || sending.current) return;
    const todo = unsent(store.daily, mine).filter((d) => !sent.current.has(d.day));
    if (!todo.length) return;
    sending.current = true;
    saveDays(todo).then((r) => {
      sending.current = false;
      if (!alive.current) return;
      if (r.ok) {
        // Asked once per visit: a day the server won't keep is not asked again.
        todo.forEach((d) => sent.current.add(d.day));
        accept(r.data);
      } else if (r.status === 401) {
        setState(OUT);
      }
      // Anything else: the days stay on the device and go up on the next try.
    });
  }, [synced, store.daily, mine, retry, accept]);

  /* --- training progress follows a few seconds behind --- */
  const serverKey = progressKey(state.progress?.mastery, state.progress?.bestStreak);
  const localKey = useMemo(() => progressKey(store.mastery, store.bestStreak), [store.mastery, store.bestStreak]);
  const { mastery, bestStreak } = store;
  useEffect(() => {
    if (!synced || localKey === serverKey) return undefined;
    const send = (options) => {
      pending.current = null;
      saveProgress({ mastery, bestStreak }, options).then((r) => {
        if (!r.ok || !alive.current) return;
        const saved = r.data.progress;
        setState((s) => (s.status === "in" ? { ...s, progress: saved } : s));
        // Another device may have learned things since: take those too.
        setStore((s) => {
          const merged = mergeMastery(s.mastery, saved.mastery);
          const best = Math.max(s.bestStreak, saved.bestStreak || 0);
          return merged === s.mastery && best === s.bestStreak ? s : { ...s, mastery: merged, bestStreak: best };
        });
      });
    };
    pending.current = send;
    const id = setTimeout(() => pending.current === send && send(), SAVE_AFTER_MS);
    return () => {
      clearTimeout(id);
      if (pending.current === send) pending.current = null;
    };
  }, [synced, localKey, serverKey, mastery, bestStreak, retry, setStore]);

  /* --- the door --- */
  const openDoor = useCallback(() => {
    doorFlag(true);
    setDoorProblem(null);
    setDoor("signin");
  }, []);

  const closeDoor = useCallback(() => {
    doorFlag(false);
    clearFlow();
    setDoor(null);
    setDoorProblem(null);
    setDoorBusy(false);
  }, []);

  /** Clerk says someone is signed in: trade that for this device's pass. */
  const enter = useCallback(
    async (getToken, name) => {
      setDoorBusy(true);
      let token = null;
      try {
        token = await getToken();
      } catch {
        /* no token: reported below */
      }
      const r = token ? await hello(token, name) : { ok: false, status: 0, offline: true };
      if (!alive.current) return;
      setDoorBusy(false);
      if (r.ok) {
        accept(r.data);
        closeDoor();
        return;
      }
      setDoorProblem(
        r.status === 403 ? { code: "not_allowlisted", userId: r.userId } : r.off || r.status === 503 ? { code: "unavailable" } : { code: "failed" },
      );
      // A silent try that failed stays silent; the sheet shows why if it is opened.
      setDoor((d) => (d === "auto" ? null : d));
    },
    [accept, closeDoor],
  );

  /** Clerk loaded and nobody is signed in. Only a silent try cares. */
  const noSession = useCallback(() => setDoor((d) => (d === "auto" ? null : d)), []);

  const signOut = useCallback(async () => {
    await goodbye();
    if (!alive.current) return;
    sent.current = new Set();
    // Don't sign straight back in from the Clerk session that is about to be ended.
    autoTried.current = true;
    doorFlag(false);
    setState(OUT);
    setDoor(clerkHint() ? "signout" : null);
  }, []);

  return {
    status: state.status,
    me: state.me,
    players: state.players,
    days: state.days,
    problem: state.problem,
    /** Someone has signed in on this device before (so a missing board is worth a word). */
    remembered: Boolean(store.owner),
    door,
    doorProblem,
    doorBusy,
    openDoor,
    closeDoor,
    enter,
    noSession,
    signOut,
    peek,
  };
}
