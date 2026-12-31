import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { Helmet } from "react-helmet-async";
import { Link } from "react-router-dom";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { COUNTRIES, COUNTRY_BY_ID } from "./data/countries.mjs";
import {
  DAILY_LENGTH,
  TRIES,
  dailyQuestions,
  dailyStats,
  dayKey,
  dayNumber,
  giveUp,
  grade,
  guess,
  markOf,
  masteredCount,
  msUntilTomorrow,
  nextQuestion,
  pointsFor,
  questionKey,
  recordRound,
  scoreOf,
  startRound,
  startSession,
  trainingPool,
} from "./core/game.mjs";
import { factLine, missLine, repeatLine, sureLine, territoryLine, winLine } from "./core/copy.mjs";
import { load, pruned, save } from "./core/store.mjs";
import { boardOf } from "./core/sync.mjs";
import { useAccount } from "./account/useAccount";
import Sheet from "./account/Sheet";
import { EASE, GlobeContext, IconArrow, IconGlobe, IconHome, IconMap, IconMinus, IconPlus, Pinned } from "./parts/bits";
import Home from "./parts/Home";
import Play from "./parts/Play";
import Results from "./parts/Results";

import "./Geo.css";

/*
 * Geo (/geo): a geography trainer on a globe. Two ways to play, both the same
 * move: a name comes up, she taps the country.
 *   Daily     ten places a day, the same ten for everyone, three tries each.
 *   Training  no limit; what she misses comes back until it sticks.
 *
 * Hidden the way /gallows-hymn is: unlinked and noindexed, and it never asks
 * for a sign-in, so the link just works on her phone. Everything is played and
 * kept on the device (localStorage). Signing in is an extra: finished days are
 * also sent up to sit beside the other player's, which is the head to head
 * (account/useAccount.js, parts/Board.jsx).
 *
 * This file is the conductor. The rules are pure functions (core/game.mjs),
 * the globe draws and reports taps (scene/globe.mjs), and the three screens in
 * parts/ render what they are handed. The atlas, three.js and the scene load
 * behind the first paint, so the page shows at once.
 */

/*
 * The only code that touches Clerk, fetched when it is needed (see
 * account/useAccount.js). If it can't be fetched, the sheet says so and the
 * silent uses stand down, instead of the missing file taking the page with it.
 */
const DoorMissing = ({ mode, onClose }) => {
  useEffect(() => {
    if (mode !== "signin") onClose();
  }, [mode, onClose]);
  if (mode !== "signin") return null;
  return (
    <Sheet onClose={onClose}>
      <p className="geo-door-note">Sign-in couldn't load. Check your connection and try again.</p>
    </Sheet>
  );
};
const Door = lazy(() => import("./account/Door").catch(() => ({ default: DoorMissing })));

const IDS = COUNTRIES.map((c) => c.id);
/** How long a right answer is admired before the next question arrives. */
const AUTO_MS = 2400;
/** Where to turn the globe when a region is chosen. */
const REGION_AT = { AF: [19, 3], AS: [92, 32], EU: [14, 51], NA: [-96, 40], SA: [-60, -17], OC: [148, -24] };
const RESULT_STATE = ["wrong", "correct", "reveal", "reveal"];

/** The tallest the browser's own bars get. More than this hidden at the bottom is a keyboard. */
const MAX_CHROME = 160;

/** Where the globe sits on each screen: centre and radius, in px of the page's box. */
function frameFor(screen, w, h) {
  const wide = w >= 900 && w / h > 1.15;
  if (screen === "play") {
    const top = wide ? 170 : 152;
    const bottom = wide ? 130 : 172;
    const room = Math.max(160, h - top - bottom);
    return { cx: w / 2, cy: top + room / 2, r: Math.min(w * 0.47, room * 0.5) };
  }
  if (wide) return { cx: w * 0.71, cy: h * 0.5, r: Math.min(h * 0.38, w * 0.24) };
  // Phone: the globe has the top band to itself (Geo.css gives the column the rest).
  return { cx: w / 2, cy: h * 0.195, r: Math.min(w * 0.38, h * 0.16) };
}

/*
 * The room the page really has. Measured off the page's own box, not
 * window.innerHeight or vh: on an iPhone those disagree with what is on screen
 * as Safari's bars come and go, and that is how the bottom of a layout ends up
 * under the toolbar.
 *
 *   w, h      the box, less whatever of its bottom the browser is covering
 *   cut       that covered strip (px). CSS lifts the screens clear of it
 *   keyboard  everything hidden at the bottom, on-screen keyboard included;
 *             only the sign-in sheet moves for that
 */
function useStage(ref) {
  const [stage, setStage] = useState(() => ({ w: window.innerWidth, h: window.innerHeight, cut: 0, keyboard: 0 }));

  useEffect(() => {
    const el = ref.current;
    const vv = window.visualViewport || null;
    let raf = 0;
    const measure = () => {
      raf = 0;
      const w = el?.clientWidth || window.innerWidth;
      const full = el?.clientHeight || window.innerHeight;
      // The visual viewport says what can be seen, but only while the page isn't pinch-zoomed.
      const hidden = vv && Math.abs((vv.scale || 1) - 1) < 0.01 ? Math.max(0, Math.round(full - (vv.offsetTop + vv.height))) : 0;
      const cut = hidden <= MAX_CHROME ? hidden : 0;
      const h = full - cut;
      setStage((s) => (s.w === w && s.h === h && s.cut === cut && s.keyboard === hidden ? s : { w, h, cut, keyboard: hidden }));
    };
    const queue = () => {
      if (!raf) raf = requestAnimationFrame(measure);
    };
    measure();
    const sizer = el && typeof ResizeObserver !== "undefined" ? new ResizeObserver(queue) : null;
    sizer?.observe(el);
    window.addEventListener("resize", queue);
    window.addEventListener("orientationchange", queue);
    vv?.addEventListener("resize", queue);
    vv?.addEventListener("scroll", queue);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      sizer?.disconnect();
      window.removeEventListener("resize", queue);
      window.removeEventListener("orientationchange", queue);
      vv?.removeEventListener("resize", queue);
      vv?.removeEventListener("scroll", queue);
    };
  }, [ref]);

  return stage;
}

let fxId = 0;

const Geo = () => {
  const reduce = useReducedMotion();
  const rootRef = useRef(null);
  const canvasRef = useRef(null);
  const pickRef = useRef(null);
  const reduceRef = useRef(reduce);
  const size = useStage(rootRef);

  const [status, setStatus] = useState("loading"); // loading | ready | failed
  const [kit, setKit] = useState(null); // { world, between, roundKm, lift }
  const [globe, setGlobe] = useState(null);

  const [store, setStore] = useState(load);
  const [today, setToday] = useState(() => dayKey());
  const [screen, setScreen] = useState("home"); // home | play | done
  const [play, setPlay] = useState(null);
  const [note, setNote] = useState(null);
  const [noteId, setNoteId] = useState(0);
  const [wrongTag, setWrongTag] = useState(null);
  const [doneDay, setDoneDay] = useState(null);
  const [focused, setFocused] = useState(null);
  const [fx, setFx] = useState([]);

  const account = useAccount({ store, setStore });

  /* --- load the atlas and raise the globe --- */
  useEffect(() => {
    let alive = true;
    let handle = null;
    Promise.all([import("world-atlas/countries-50m.json"), import("./core/world.mjs"), import("./scene/globe.mjs")])
      .then(([atlas, worldKit, sceneKit]) => {
        if (!alive || !canvasRef.current) return;
        const world = worldKit.buildWorld(atlas.default || atlas);
        handle = sceneKit.createGlobe(canvasRef.current, {
          world,
          reducedMotion: Boolean(reduceRef.current),
          onPick: (hit) => pickRef.current?.(hit),
        });
        setKit({ world, between: worldKit.between, roundKm: worldKit.roundKm, lift: sceneKit.LABEL_LIFT });
        setGlobe(handle);
        setStatus("ready");
      })
      .catch(() => alive && setStatus("failed"));
    return () => {
      alive = false;
      handle?.dispose();
    };
  }, []);

  // The page owns the whole viewport; keep the document from scrolling behind it.
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  useEffect(() => {
    save(store);
  }, [store]);

  // A phone left open overnight should wake up on the new day.
  useEffect(() => {
    const onVisible = () => !document.hidden && setToday(dayKey());
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);

  /* --- what the screens need --- */
  const record = store.daily[today] || null;
  const stats = useMemo(() => dailyStats(store.daily, today), [store.daily, today]);
  const nextAt = useMemo(() => Date.now() + msUntilTomorrow(), [today]); // eslint-disable-line react-hooks/exhaustive-deps
  const pool = useMemo(
    () =>
      trainingPool(
        store.deck,
        COUNTRIES.filter((c) => store.region === "WORLD" || c.region === store.region).map((c) => c.id),
      ),
    [store.deck, store.region],
  );
  const mastered = useMemo(() => ({ have: masteredCount(store.mastery, pool.map(questionKey)), of: pool.length }), [store.mastery, pool]);
  const doneRecord = doneDay ? store.daily[doneDay] : null;
  const doneQuestions = useMemo(() => (doneDay ? dailyQuestions(doneDay, IDS) : []), [doneDay]);

  // The head to head: the server's days, with this device's own laid over them
  // so a result is on the board the moment it is finished.
  const { status: accountStatus, me, players, days: boardDays } = account;
  const board = useMemo(
    () =>
      accountStatus === "in"
        ? boardOf({ me: me.id, players, days: boardDays, local: store.owner === me.id ? store.daily : {}, today })
        : null,
    [accountStatus, me, players, boardDays, store.daily, store.owner, today],
  );

  // Back on the menu or the results, see whether the other player has been in.
  const { peek } = account;
  useEffect(() => {
    if (screen !== "play") peek();
  }, [screen, peek]);

  const say = (next) => {
    setNote(next);
    setNoteId((n) => n + 1);
  };
  const spark = (kind, hit, text = "") => {
    if (reduce) return;
    const id = ++fxId;
    setFx((list) => [...list.slice(-5), { id, kind, x: hit.x, y: hit.y, text }]);
  };

  /* --- starting and leaving --- */
  const showResults = (day) => {
    setDoneDay(day);
    setFocused(null);
    setPlay(null);
    setScreen("done");
  };

  const startDaily = () => {
    if (!kit) return;
    if (record?.done) return showResults(today);
    const questions = dailyQuestions(today, IDS);
    const index = record ? record.marks.length : 0;
    // Wrong picks already made on this question are kept across a reload.
    const picks = (record?.picks || []).filter((k) => COUNTRY_BY_ID.has(k) && k !== questions[index].id).slice(0, TRIES - 1);
    setPlay({ mode: "daily", day: today, questions, index, round: { ...startRound(questions[index]), picks }, since: Date.now() });
    setWrongTag(null);
    say(null);
    setScreen("play");
    return undefined;
  };

  const startTraining = () => {
    if (!kit) return;
    const step = nextQuestion(pool, store.mastery, startSession());
    setPlay({ mode: "train", pool, session: step.session, index: 0, round: startRound(step.question), since: Date.now() });
    setWrongTag(null);
    say(null);
    setScreen("play");
  };

  const goHome = () => {
    setScreen("home");
    setPlay(null);
    setWrongTag(null);
    setFocused(null);
    say(null);
  };

  /* --- a round --- */
  const finish = (round) => {
    const mark = markOf(round);
    const answer = round.question.id;
    const country = COUNTRY_BY_ID.get(answer);
    const fact = factLine(round.question, country);
    say(
      mark
        ? { kind: "win", lead: winLine(mark), fact, points: pointsFor(mark) }
        : { kind: "lost", lead: `It was ${country.name}.`, fact: round.question.kind === "capital" ? fact : `Its capital is ${country.capital}.` },
    );
    setWrongTag(null);
    globe?.focus(answer);
    if (mark) globe?.burst(answer);

    if (play.mode === "daily") {
      const spent = Date.now() - play.since;
      const { day, index } = play;
      setStore((s) => {
        const was = s.daily[day] || { marks: [], picks: [], ms: 0, done: false };
        if (was.marks.length !== index) return s; // already recorded
        const marks = [...was.marks, mark];
        const daily = { ...s.daily, [day]: { marks, picks: [], ms: was.ms + spent, done: marks.length >= DAILY_LENGTH } };
        return pruned({ ...s, daily }, day);
      });
      setPlay({ ...play, round });
    } else {
      const key = questionKey(round.question);
      const session = recordRound(play.session, key, mark);
      setStore((s) => ({ ...s, mastery: grade(s.mastery, key, mark), bestStreak: Math.max(s.bestStreak, session.bestStreak) }));
      setPlay({ ...play, round, session });
    }
  };

  const onPick = (hit) => {
    if (screen !== "play" || !play || !kit || play.round.status !== "asking") return;
    if (!hit.key) return spark("splash", hit);
    if (!hit.quiz) {
      say({ kind: "info", text: territoryLine(kit.world.byKey.get(hit.key)) });
      return spark("splash", hit);
    }
    const answer = play.round.question.id;
    const step = guess(play.round, hit.key);
    if (step.outcome === "closed") return undefined;
    if (step.outcome === "repeat") return say({ kind: "info", text: repeatLine(hit.name) });
    if (step.outcome === "correct") {
      spark("plus", hit, `+${pointsFor(markOf(step.round))}`);
      return finish(step.round);
    }
    spark("miss", hit);
    if (step.outcome === "out") return finish(step.round);

    const hint = kit.between(kit.world, hit.key, answer);
    const misses = step.round.picks.length;
    say({ kind: "miss", ...missLine({ name: hit.name, hint, misses, roundKm: kit.roundKm }), bearing: hint.bearing });
    setWrongTag({ key: hit.key, name: hit.name, at: kit.world.byKey.get(hit.key).at, bearing: misses >= 2 ? hint.bearing : null });
    setPlay({ ...play, round: step.round });
    if (play.mode === "daily") {
      const { day } = play;
      setStore((s) => {
        const was = s.daily[day] || { marks: [], picks: [], ms: 0, done: false };
        return { ...s, daily: { ...s.daily, [day]: { ...was, picks: step.round.picks } } };
      });
    }
    return undefined;
  };
  pickRef.current = onPick;

  // "Show me" asks first. The question is a note like any other, so a tap on
  // the map answers it by playing on; `back` is the hint it stood in front of.
  const sure = note?.kind === "sure";
  const askReveal = () => {
    if (play?.round.status !== "asking" || sure) return;
    say({ kind: "sure", ...sureLine({ daily: play.mode === "daily", streak: play.session?.streak }), back: note });
  };
  const keepTrying = () => {
    if (sure) say(note.back);
  };
  const reveal = () => {
    if (play?.round.status === "asking") finish(giveUp(play.round));
  };

  const next = () => {
    if (!play || play.round.status === "asking") return;
    globe?.pullBack();
    say(null);
    if (play.mode === "daily") {
      const index = play.index + 1;
      if (index >= DAILY_LENGTH) return showResults(play.day);
      setPlay({ ...play, index, round: startRound(play.questions[index]), since: Date.now() });
    } else {
      const step = nextQuestion(play.pool, store.mastery, play.session);
      setPlay({ ...play, index: play.index + 1, session: step.session, round: startRound(step.question), since: Date.now() });
    }
    return undefined;
  };
  const nextRef = useRef(next);
  nextRef.current = next;
  const escapeRef = useRef(goHome);
  escapeRef.current = sure ? keepTrying : goHome;

  // A right answer moves on by itself; a miss waits to be looked at.
  const roundStatus = play?.round.status;
  const roundId = play ? `${play.mode}:${play.index}` : "";
  useEffect(() => {
    if (screen !== "play" || roundStatus !== "correct") return undefined;
    const id = setTimeout(() => nextRef.current(), AUTO_MS);
    return () => clearTimeout(id);
  }, [screen, roundStatus, roundId]);

  /* --- keep the globe in step with the page --- */
  useEffect(() => {
    globe?.setFrame(frameFor(screen, size.w, size.h));
  }, [globe, screen, size]);

  useEffect(() => {
    globe?.setView(store.view);
  }, [globe, store.view]);

  const training = screen === "play" && play?.mode === "train";
  const lit = screen === "home" || training ? store.region : "WORLD";
  useEffect(() => {
    if (!globe) return;
    globe.setRegion(lit);
    if (lit !== "WORLD" && REGION_AT[lit]) globe.lookAt(REGION_AT[lit]);
  }, [globe, lit]);

  useEffect(() => {
    if (!globe) return;
    globe.setInteractive(screen === "play" && roundStatus === "asking");
    globe.setSpin(screen !== "play" && focused === null && lit === "WORLD");
  }, [globe, screen, roundStatus, focused, lit]);

  const round = play?.round;
  useEffect(() => {
    if (!globe) return;
    if (screen === "play" && round) {
      const answer = round.question.id;
      const list = round.picks.map((key) => ({ key, state: "wrong" }));
      if (round.status === "correct") list.push({ key: answer, state: "correct" });
      if (round.status === "revealed") list.push({ key: answer, state: "reveal" });
      globe.setMarks(list);
      globe.setPin(round.status === "asking" ? null : COUNTRY_BY_ID.get(answer).capitalAt);
    } else if (screen === "done" && doneRecord) {
      globe.setMarks(doneQuestions.map((q, i) => ({ key: q.id, state: RESULT_STATE[doneRecord.marks[i]] })));
      globe.setPin(focused === null ? null : COUNTRY_BY_ID.get(doneQuestions[focused].id).capitalAt);
    } else {
      globe.setMarks([]);
      globe.setPin(null);
    }
  }, [globe, screen, round, doneRecord, doneQuestions, focused]);

  // Results: tapping a row flies there; tapping it again lets the globe go.
  useEffect(() => {
    if (!globe || screen !== "done") return;
    if (focused === null) globe.pullBack();
    else globe.focus(doneQuestions[focused].id);
  }, [globe, screen, focused, doneQuestions]);

  /* --- keys: arrows turn, +/- zoom, Enter moves on, Escape backs out --- */
  const doorOpen = account.door === "signin";
  const { closeDoor } = account;
  useEffect(() => {
    const onKey = (e) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      // With the sign-in sheet up, the keys are its own; Escape puts it away.
      if (doorOpen) {
        if (e.key === "Escape") closeDoor();
        return undefined;
      }
      const onControl = Boolean(e.target?.closest?.("button, a, input, select, textarea"));
      if (e.key === "Escape" && screen !== "home") return escapeRef.current();
      if ((e.key === "Enter" || e.key === " ") && !onControl && screen === "play") {
        e.preventDefault();
        return nextRef.current();
      }
      if (!globe || onControl) return undefined;
      const step = 70;
      if (e.key === "ArrowLeft") globe.nudge(step, 0);
      else if (e.key === "ArrowRight") globe.nudge(-step, 0);
      else if (e.key === "ArrowUp") globe.nudge(0, step);
      else if (e.key === "ArrowDown") globe.nudge(0, -step);
      else if (e.key === "+" || e.key === "=") globe.zoomBy(0.7);
      else if (e.key === "-" || e.key === "_") globe.zoomBy(1.43);
      else return undefined;
      e.preventDefault();
      return undefined;
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [globe, screen, doorOpen, closeDoor]);

  /* --- labels pinned to the globe --- */
  const answer = round ? COUNTRY_BY_ID.get(round.question.id) : null;
  const shown =
    screen === "play" && round && round.status !== "asking"
      ? { country: answer, tone: round.status === "correct" ? "is-good" : "is-gold" }
      : screen === "done" && focused !== null && doneRecord
        ? { country: COUNTRY_BY_ID.get(doneQuestions[focused].id), tone: ["is-wrong", "is-good", "is-gold", "is-gold"][doneRecord.marks[focused]] }
        : null;

  const setView = (view) => setStore((s) => ({ ...s, view }));
  const flat = store.view === "flat";

  return (
    <div
      ref={rootRef}
      className={`geo is-${screen} ${status === "ready" ? "is-ready" : ""}`}
      style={{ "--g-vh": `${size.h / 100}px`, "--g-cut": `${size.cut}px`, "--g-kb": `${size.keyboard}px` }}
    >
      <Helmet>
        {/* Hidden route: unlinked, unindexed. Never in the sitemap. */}
        <meta name="robots" content="noindex,nofollow" />
        <title>Geo</title>
      </Helmet>

      <div className="geo-sky" aria-hidden="true">
        <span className="geo-aurora is-blue" />
        <span className="geo-aurora is-sage" />
        <span className="geo-aurora is-coral" />
      </div>

      <canvas
        ref={canvasRef}
        className="geo-canvas"
        role="img"
        aria-label={
          screen === "play"
            ? "The world. Drag to turn it, pinch or scroll to zoom, and tap a country to answer."
            : "The world, turning slowly. Drag to turn it yourself."
        }
      />

      <GlobeContext.Provider value={globe}>
        <div className="geo-labels" aria-hidden="true">
          <AnimatePresence>
            {screen === "play" && round?.status === "asking" && wrongTag && (
              <Pinned key={`wrong-${wrongTag.key}`} at={wrongTag.at} className="is-wrong">
                <b>{wrongTag.name}</b>
                {wrongTag.bearing !== null && (
                  <i className="geo-compass" style={{ "--deg": `${wrongTag.bearing}deg` }}>
                    <IconArrow />
                  </i>
                )}
              </Pinned>
            )}
            {shown && kit && (
              <Pinned key={`answer-${shown.country.id}`} at={shown.country.capitalAt} lift={kit.lift.pin} className={shown.tone}>
                <b>
                  <span className="geo-flag">{shown.country.flag}</span> {shown.country.name}
                </b>
                <small>{shown.country.capital}</small>
              </Pinned>
            )}
          </AnimatePresence>
        </div>
      </GlobeContext.Provider>

      <AnimatePresence mode="wait">
        {screen === "home" && (
          <Home
            key="home"
            number={dayNumber(today)}
            today={today}
            record={record}
            stats={stats}
            deck={store.deck}
            region={store.region}
            mastered={mastered}
            nextAt={nextAt}
            ready={status === "ready"}
            account={account}
            board={board}
            onDaily={startDaily}
            onTrain={startTraining}
            onDeck={(deck) => setStore((s) => ({ ...s, deck }))}
            onRegion={(region) => setStore((s) => ({ ...s, region }))}
            onNewDay={() => setToday(dayKey())}
            onSignIn={account.openDoor}
            onSignOut={account.signOut}
          />
        )}
        {screen === "play" && play && (
          <Play
            key="play"
            play={play}
            country={answer}
            note={note}
            noteId={noteId}
            number={dayNumber(play.day || today)}
            marks={play.mode === "daily" ? store.daily[play.day]?.marks || [] : []}
            score={play.mode === "daily" ? scoreOf(store.daily[play.day]?.marks || []) : 0}
            mastered={mastered}
            region={store.region}
            deck={store.deck}
            autoMs={roundStatus === "correct" ? AUTO_MS : 0}
            onNext={next}
            onAskReveal={askReveal}
            onReveal={reveal}
            onKeepTrying={keepTrying}
            onQuit={goHome}
          />
        )}
        {screen === "done" && doneRecord && (
          <Results
            key="done"
            dayNumber={dayNumber(doneDay)}
            record={{ ...doneRecord, key: doneDay }}
            questions={doneQuestions}
            stats={stats}
            nextAt={nextAt}
            focused={focused}
            account={account}
            board={board}
            onFocus={setFocused}
            onHome={goHome}
            onTrain={startTraining}
            onNewDay={() => setToday(dayKey())}
            onSignIn={account.openDoor}
          />
        )}
      </AnimatePresence>

      {status === "ready" && (
        <div className="geo-tools" role="group" aria-label="Map controls">
          <button type="button" className="geo-round-btn" onClick={() => setView(flat ? "globe" : "flat")} aria-label={flat ? "Roll it up into a globe" : "Unroll it into a flat map"} title={flat ? "Globe" : "Flat map"}>
            {flat ? <IconGlobe /> : <IconMap />}
          </button>
          {screen !== "home" && (
            <>
              <button type="button" className="geo-round-btn" onClick={() => globe.zoomBy(0.62)} aria-label="Zoom in">
                <IconPlus />
              </button>
              <button type="button" className="geo-round-btn" onClick={() => globe.zoomBy(1.6)} aria-label="Zoom out">
                <IconMinus />
              </button>
              <button type="button" className="geo-round-btn" onClick={() => globe.pullBack()} aria-label="Show the whole world">
                <IconHome />
              </button>
            </>
          )}
        </div>
      )}

      <div className="geo-fx" aria-hidden="true">
        {fx.map((f) => (
          <span key={f.id} className="geo-fx-at" style={{ left: f.x, top: f.y }}>
            <motion.span
              className={`geo-fx-item is-${f.kind}`}
              initial={{ opacity: 0.95, scale: f.kind === "plus" ? 0.6 : 0.2, y: 0 }}
              animate={{ opacity: 0, scale: f.kind === "plus" ? 1.15 : 1, y: f.kind === "plus" ? -64 : 0 }}
              transition={{ duration: f.kind === "plus" ? 1.1 : 0.6, ease: EASE }}
              onAnimationComplete={() => setFx((list) => list.filter((x) => x.id !== f.id))}
            >
              {f.text}
            </motion.span>
          </span>
        ))}
      </div>

      <AnimatePresence>
        {status === "loading" && (
          <motion.div key="loading" className="geo-loader" role="status" exit={{ opacity: 0 }} transition={{ duration: 0.5 }}>
            <span className="geo-loader-ring" aria-hidden="true" />
            <span>Unrolling the atlas</span>
          </motion.div>
        )}
      </AnimatePresence>

      {account.door && (
        <Suspense
          fallback={
            doorOpen ? (
              <Sheet onClose={closeDoor}>
                <p className="geo-door-wait">Loading sign-in…</p>
              </Sheet>
            ) : null
          }
        >
          <Door mode={account.door} problem={account.doorProblem} busy={account.doorBusy} onSession={account.enter} onNoSession={account.noSession} onClose={closeDoor} />
        </Suspense>
      )}

      {status === "failed" && (
        <div className="geo-failed" role="alert">
          <h2>The globe couldn't start</h2>
          <p>Geo draws the world with WebGL, and this browser wouldn't give it one. Try another browser, or turn hardware acceleration back on.</p>
          <Link className="geo-btn" to="/">
            Back to the site
          </Link>
        </div>
      )}
    </div>
  );
};

export default Geo;
