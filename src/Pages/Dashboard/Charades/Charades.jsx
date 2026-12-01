import React, { useEffect, useReducer, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { DECKS, SIGNALS } from "./prompts";
import {
  MAX_TEAMS,
  MIN_TEAMS,
  PHASE,
  SKIP_MODES,
  TIMER_OPTIONS,
  TURN_OPTIONS,
  activeTeam,
  bestTurn,
  buildDeck,
  initState,
  leaders,
  reducer,
  roundOf,
  turnPoints,
  wordCount,
} from "./game";
import { isMuted, play, setMuted } from "./sfx";
import "./Charades.css";

/* ============================================================
   CHARADES — pass-the-phone party charades for 2-4 teams.
   One actor per turn holds the phone, mimes what's on the card,
   and taps GOT IT / SKIP. Rules live in game.js; this file is
   the stage. Self-contained cyberpunk node, namespaced .ch-*.
   ============================================================ */

const RING_R = 52;
const RING_C = 2 * Math.PI * RING_R;
const TEAM_COLORS = ["#22f0ff", "#ff2bd6", "#ffb000", "#38ff9c"];
const DEFAULT_NAMES = ["TEAM ALPHA", "TEAM BRAVO", "TEAM CHARLIE", "TEAM DELTA"];
const DECK_BY_ID = Object.fromEntries(DECKS.map((d) => [d.id, d]));

const SKIP_OPTIONS = [
  { id: SKIP_MODES.FREE, label: "FREE" },
  { id: SKIP_MODES.PENALTY, label: "−1 PT" },
  { id: SKIP_MODES.OFF, label: "OFF" },
];

const teamColor = (i) => TEAM_COLORS[i] || "#6f8aa3";
const teamAccent = (i) => ({ "--team": teamColor(i) });
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "S"}`;

const buzz = (pattern) => {
  try {
    navigator.vibrate?.(pattern);
  } catch {
    /* no vibration motor, no problem */
  }
};

/** Keep the screen awake while the actor is miming instead of tapping. */
function useWakeLock() {
  useEffect(() => {
    let lock = null;
    let done = false;
    navigator.wakeLock
      ?.request("screen")
      .then((l) => {
        if (done) l.release().catch(() => {});
        else lock = l;
      })
      .catch(() => {
        /* denied or unsupported: the screen may dim, the clock still runs */
      });
    return () => {
      done = true;
      lock?.release().catch(() => {});
    };
  }, []);
}

/** Whole seconds left on a running clock; fires TIME_UP once at zero. */
function useCountdown(state, dispatch) {
  const { endsAt, pausedLeft } = state;
  const paused = pausedLeft !== null;
  const [left, setLeft] = useState(() => Math.max(0, Math.ceil((endsAt - Date.now()) / 1000)));
  const lastSecond = useRef(left);
  const fired = useRef(false);

  useEffect(() => {
    if (paused) return undefined;
    const tick = () => {
      const ms = endsAt - Date.now();
      const s = Math.max(0, Math.ceil(ms / 1000));
      setLeft(s);
      if (s !== lastSecond.current) {
        lastSecond.current = s;
        if (s > 0 && s <= 5) play("tick");
      }
      if (ms <= 0 && !fired.current) {
        fired.current = true;
        play("timesUp");
        buzz([180, 90, 180]);
        dispatch({ type: "TIME_UP" });
      }
    };
    tick();
    const id = setInterval(tick, 200);
    return () => clearInterval(id);
  }, [endsAt, paused, dispatch]);

  return paused ? Math.ceil(pausedLeft / 1000) : left;
}

const Charades = () => {
  const [state, dispatch] = useReducer(reducer, undefined, initState);
  const [muted, setMutedState] = useState(isMuted);

  const toggleMute = () => {
    setMuted(!muted);
    setMutedState(!muted);
  };

  const start = (teams, settings) => {
    dispatch({ type: "START", teams, settings, deck: buildDeck(settings.decks) });
  };
  const rematch = () => dispatch({ type: "REMATCH", deck: buildDeck(state.settings.decks) });

  let body;
  let subtitle;
  switch (state.phase) {
    case PHASE.READY:
      subtitle = `ROUND ${roundOf(state)} OF ${state.settings.turns}`;
      body = <Ready state={state} dispatch={dispatch} />;
      break;
    case PHASE.PLAYING:
      subtitle = `${state.teams[activeTeam(state)].name} · ON STAGE`;
      body = <Playing state={state} dispatch={dispatch} />;
      break;
    case PHASE.REVIEW:
      subtitle = `ROUND ${roundOf(state)} · REVIEW`;
      body = <Review state={state} dispatch={dispatch} />;
      break;
    case PHASE.OVER:
      subtitle = "FINAL TALLY";
      body = <Over state={state} onRematch={rematch} onNewGame={() => dispatch({ type: "RESET" })} />;
      break;
    default:
      subtitle = "SILENT TRANSMISSION";
      body = <Setup state={state} onStart={start} />;
  }

  return (
    <div className="ch">
      <ChFrame subtitle={subtitle} muted={muted} onMute={toggleMute}>
        {body}
      </ChFrame>
    </div>
  );
};

/* ---------- SETUP ---------- */
const Setup = ({ state, onStart }) => {
  const [names, setNames] = useState(() =>
    state.teams.length ? state.teams.map((t) => t.name) : DEFAULT_NAMES.slice(0, MIN_TEAMS)
  );
  const [decks, setDecks] = useState(() => new Set(state.settings.decks));
  const [seconds, setSeconds] = useState(state.settings.seconds);
  const [turns, setTurns] = useState(state.settings.turns);
  const [skips, setSkips] = useState(state.settings.skips);
  const [error, setError] = useState("");

  const cards = DECKS.filter((d) => decks.has(d.id)).reduce((n, d) => n + d.prompts.length, 0);

  const setName = (i, value) => setNames((list) => list.map((n, j) => (j === i ? value : n)));
  const addTeam = () =>
    setNames((list) => (list.length >= MAX_TEAMS ? list : [...list, DEFAULT_NAMES[list.length] || ""]));
  const dropTeam = (i) => setNames((list) => (list.length <= MIN_TEAMS ? list : list.filter((_, j) => j !== i)));
  const toggleDeck = (id) =>
    setDecks((set) => {
      const next = new Set(set);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const go = () => {
    const teams = names.map((n) => n.trim());
    if (teams.some((n) => !n)) return setError("Every team needs a name.");
    if (new Set(teams.map((n) => n.toLowerCase())).size !== teams.length) {
      return setError("Two teams have the same name.");
    }
    if (!decks.size) return setError("Pick at least one deck.");
    setError("");
    // Keep the decks in their listed order so the setting reads the same next time.
    const chosen = DECKS.map((d) => d.id).filter((id) => decks.has(id));
    play("start");
    return onStart(teams, { decks: chosen, seconds, turns, skips });
  };

  return (
    <>
      <section className="ch-hero">
        <span className="ch-hero-kicker">NO TALKING. NO SOUNDS. NO POINTING.</span>
        <p className="ch-hero-sub">
          Split into teams. Each turn, one actor takes the phone and mimes as many cards as they can before
          the clock runs out. Their own team guesses.
        </p>
      </section>

      <section className="ch-panel">
        <header className="ch-panel-head">
          <span className="ch-num">01</span>
          <h2>TEAMS</h2>
          <span className="ch-count">
            {names.length} / {MAX_TEAMS}
          </span>
        </header>
        <div className="ch-teams">
          {names.map((name, i) => (
            <div className="ch-team-row" key={i} style={teamAccent(i)}>
              <span className="ch-team-dot" aria-hidden="true" />
              <input
                className="ch-input"
                value={name}
                maxLength={20}
                aria-label={`Team ${i + 1} name`}
                onChange={(e) => setName(i, e.target.value)}
              />
              <button
                type="button"
                className="ch-x"
                onClick={() => dropTeam(i)}
                disabled={names.length <= MIN_TEAMS}
                aria-label={`Remove team ${i + 1}`}
              >
                <i className="fa-solid fa-xmark" />
              </button>
            </div>
          ))}
        </div>
        <button type="button" className="ch-mini" onClick={addTeam} disabled={names.length >= MAX_TEAMS}>
          <i className="fa-solid fa-plus" /> ADD TEAM
        </button>
      </section>

      <section className="ch-panel">
        <header className="ch-panel-head">
          <span className="ch-num">02</span>
          <h2>DECKS</h2>
          <span className="ch-count">{cards} CARDS</span>
        </header>
        <div className="ch-decks">
          {DECKS.map((d) => {
            const on = decks.has(d.id);
            return (
              <button
                key={d.id}
                type="button"
                className={`ch-deck ${on ? "is-on" : ""}`}
                aria-pressed={on}
                onClick={() => toggleDeck(d.id)}
              >
                <i className={`fa-solid ${d.icon}`} aria-hidden="true" />
                <span>{d.name}</span>
              </button>
            );
          })}
        </div>
        <div className="ch-deck-bulk">
          <button type="button" className="ch-mini" onClick={() => setDecks(new Set(DECKS.map((d) => d.id)))}>
            ALL DECKS
          </button>
          <button type="button" className="ch-mini" onClick={() => setDecks(new Set())}>
            CLEAR
          </button>
        </div>
      </section>

      <section className="ch-panel ch-config">
        <header className="ch-panel-head">
          <span className="ch-num">03</span>
          <h2>RULES</h2>
        </header>
        <Segmented
          label="TURN TIMER"
          options={TIMER_OPTIONS.map((t) => ({ id: t, label: `${t}s` }))}
          value={seconds}
          onChange={setSeconds}
        />
        <Segmented
          label="TURNS EACH"
          options={TURN_OPTIONS.map((t) => ({ id: t, label: String(t) }))}
          value={turns}
          onChange={setTurns}
        />
        <Segmented label="SKIPS" options={SKIP_OPTIONS} value={skips} onChange={setSkips} />
      </section>

      <Signals />

      {error && (
        <p className="ch-error" role="alert">
          {`// ${error}`}
        </p>
      )}

      <button type="button" className="ch-deploy" onClick={go}>
        <span>SHUFFLE &amp; START</span>
        <i className="fa-solid fa-angles-right" />
      </button>
    </>
  );
};

const Segmented = ({ label, options, value, onChange }) => {
  const id = `ch-${label.toLowerCase().replace(/\s+/g, "-")}`;
  return (
    <div className="ch-config-row">
      <span className="ch-config-label" id={id}>
        {label}
      </span>
      <div className="ch-segmented" role="radiogroup" aria-labelledby={id}>
        {options.map((o) => (
          <button
            key={o.id}
            type="button"
            role="radio"
            aria-checked={value === o.id}
            className={`ch-seg ${value === o.id ? "is-on" : ""}`}
            onClick={() => onChange(o.id)}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
};

/* ---------- READY (hand the phone to an actor) ---------- */
const Ready = ({ state, dispatch }) => {
  const team = activeTeam(state);
  const begin = () => {
    play("start");
    dispatch({ type: "BEGIN", now: Date.now() });
  };
  return (
    <>
      <section className="ch-upteam" style={teamAccent(team)}>
        <span className="ch-upteam-label">ON STAGE</span>
        <h2 className="ch-upteam-name">{state.teams[team].name}</h2>
        <p className="ch-upteam-sub">
          Pick an actor. Only they look at the screen; everyone on {state.teams[team].name} guesses.
        </p>
      </section>

      <Scoreboard teams={state.teams} active={team} />

      <Signals />

      <button type="button" className="ch-deploy" onClick={begin}>
        <i className="fa-solid fa-play" />
        <span>I&apos;M THE ACTOR &middot; START {state.settings.seconds}s</span>
      </button>
    </>
  );
};

/* ---------- PLAYING ---------- */
const Playing = ({ state, dispatch }) => {
  useWakeLock();
  const secondsLeft = useCountdown(state, dispatch);
  const { card, log, settings } = state;
  const paused = state.pausedLeft !== null;
  const frac = settings.seconds ? secondsLeft / settings.seconds : 0;
  const ring = frac > 0.5 ? "ok" : frac > 0.25 ? "warn" : "low";
  const got = log.filter((c) => c.got).length;
  const skipped = log.length - got;
  const deck = card ? DECK_BY_ID[card.deck] : null;
  const words = card ? wordCount(card.text) : 0;

  const onGot = () => {
    play("got");
    buzz(30);
    dispatch({ type: "GOT" });
  };
  const onSkip = () => {
    play("skip");
    dispatch({ type: "SKIP" });
  };

  return (
    <>
      <div className="ch-play-top">
        <div className={`ch-timer ch-timer--${ring} ${secondsLeft <= 10 && !paused ? "is-low" : ""}`}>
          <svg viewBox="0 0 120 120" aria-hidden="true">
            <circle className="ch-timer-track" cx="60" cy="60" r={RING_R} />
            <circle
              className="ch-timer-fill"
              cx="60"
              cy="60"
              r={RING_R}
              style={{ strokeDasharray: RING_C, strokeDashoffset: RING_C * (1 - frac) }}
            />
          </svg>
          <span className="ch-timer-num" role="timer" aria-label={`${secondsLeft} seconds left`}>
            {secondsLeft}
          </span>
        </div>
        <div className="ch-play-meta">
          <span className="ch-tally ch-tally--got">
            <i className="fa-solid fa-check" /> GOT {got}
          </span>
          <span className="ch-tally">
            <i className="fa-solid fa-forward" /> SKIPPED {skipped}
          </span>
        </div>
        <button
          type="button"
          className="ch-pause"
          onClick={() => dispatch({ type: paused ? "RESUME" : "PAUSE", now: Date.now() })}
          aria-label={paused ? "Resume" : "Pause"}
        >
          <i className={`fa-solid ${paused ? "fa-play" : "fa-pause"}`} />
        </button>
      </div>

      <div className={`ch-stage ${paused ? "is-paused" : ""}`}>
        <div className="ch-spot" aria-hidden="true" />
        {paused || !card ? (
          <div className="ch-paused">
            <i className="fa-solid fa-pause" aria-hidden="true" />
            <h2>PAUSED</h2>
            <p>Card hidden. The clock is frozen.</p>
          </div>
        ) : (
          <div className="ch-card" key={log.length}>
            <span className="ch-card-tag">
              <i className={`fa-solid ${deck.icon}`} aria-hidden="true" /> {deck.name.toUpperCase()}
            </span>
            <h2 className="ch-card-text" data-testid="card-text">
              {card.text}
            </h2>
            <span className="ch-card-words">{plural(words, "WORD")}</span>
            <p className="ch-card-sign">
              <strong>SIGN</strong> {deck.sign || "None. Just act it out."}
            </p>
          </div>
        )}
      </div>

      <div className="ch-play-actions">
        {settings.skips !== SKIP_MODES.OFF && (
          <button type="button" className="ch-skip" onClick={onSkip} disabled={paused}>
            <i className="fa-solid fa-forward" />
            <span>SKIP{settings.skips === SKIP_MODES.PENALTY ? " −1" : ""}</span>
          </button>
        )}
        <button type="button" className="ch-got" onClick={onGot} disabled={paused}>
          <i className="fa-solid fa-check" />
          <span>GOT IT</span>
        </button>
      </div>
    </>
  );
};

/* ---------- REVIEW (fix mis-taps, bank the points) ---------- */
const rowState = (c) => {
  if (c.got) return { cls: "got", icon: "fa-check", label: c.missed ? "BUZZER BEATER" : "GOT IT" };
  if (c.missed) return { cls: "time", icon: "fa-hourglass-end", label: "TIME RAN OUT" };
  return { cls: "skip", icon: "fa-forward", label: "SKIPPED" };
};

const Review = ({ state, dispatch }) => {
  const team = activeTeam(state);
  const points = turnPoints(state.log, state.settings.skips);
  const last = state.turn + 1 >= state.teams.length * state.settings.turns;
  const next = state.teams[(team + 1) % state.teams.length];

  return (
    <>
      <section className="ch-timeup" style={teamAccent(team)}>
        <i className="fa-solid fa-hourglass-end ch-timeup-glyph" aria-hidden="true" />
        <h2 className="ch-glitch" data-text={state.reason === "deck" ? "OUT OF CARDS" : "TIME!"}>
          {state.reason === "deck" ? "OUT OF CARDS" : "TIME!"}
        </h2>
        <p>
          <strong style={{ color: teamColor(team) }}>{state.teams[team].name}</strong> banks{" "}
          <strong>
            {points > 0 ? "+" : ""}
            {points}
          </strong>{" "}
          this turn.
        </p>
      </section>

      {state.log.length > 0 ? (
        <section className="ch-panel">
          <header className="ch-panel-head">
            <span className="ch-num">{String(state.log.length).padStart(2, "0")}</span>
            <h2>THIS TURN</h2>
            <span className="ch-count">TAP TO FIX</span>
          </header>
          <ul className="ch-log">
            {state.log.map((c, i) => {
              const row = rowState(c);
              return (
                <li key={i}>
                  <button
                    type="button"
                    className={`ch-log-row ch-log-row--${row.cls}`}
                    onClick={() => dispatch({ type: "FLIP", index: i })}
                    aria-label={`${c.text}: ${row.label}. Tap to change.`}
                  >
                    <span className="ch-log-icon">
                      <i className={`fa-solid ${row.icon}`} aria-hidden="true" />
                    </span>
                    <span className="ch-log-text">{c.text}</span>
                    <span className="ch-log-state">{row.label}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ) : (
        <p className="ch-rule">No cards this turn. Tough crowd.</p>
      )}

      <Scoreboard teams={state.teams} active={team} pending={points} />

      <button type="button" className="ch-deploy" onClick={() => dispatch({ type: "CONFIRM" })}>
        <i className={`fa-solid ${last ? "fa-flag-checkered" : "fa-people-arrows"}`} />
        <span>{last ? "FINAL SCORES" : `PASS TO ${next.name}`}</span>
      </button>
    </>
  );
};

/* ---------- GAME OVER ---------- */
const Over = ({ state, onRematch, onNewGame }) => {
  const top = leaders(state.teams);
  const tie = top.length > 1;
  const winner = state.teams[top[0]];
  const standings = state.teams.map((t, i) => ({ ...t, i })).sort((a, b) => b.score - a.score);
  const best = bestTurn(state.played);

  return (
    <>
      <section className="ch-banner" style={teamAccent(tie ? -1 : top[0])}>
        <span className="ch-banner-tag">CURTAIN CALL</span>
        {tie ? (
          <h2 className="ch-glitch" data-text="DEAD HEAT">
            DEAD HEAT
          </h2>
        ) : (
          <h2 className="ch-glitch ch-banner-win" data-text={`${winner.name} WINS`}>
            {winner.name} WINS
          </h2>
        )}
        {best && best.points > 0 && (
          <p className="ch-banner-sub">
            Best turn: {state.teams[best.team].name} with {best.points} in {state.settings.seconds}s.
          </p>
        )}
      </section>

      <ol className="ch-standings">
        {standings.map((t, rank) => (
          <li key={t.i} className={top.includes(t.i) ? "is-top" : ""} style={teamAccent(t.i)}>
            <span className="ch-standings-rank">{String(rank + 1).padStart(2, "0")}</span>
            <span className="ch-standings-name">{t.name}</span>
            <span className="ch-standings-score">{t.score}</span>
          </li>
        ))}
      </ol>

      <div className="ch-actions">
        <button type="button" className="ch-deploy" onClick={onRematch}>
          <i className="fa-solid fa-rotate" />
          <span>REMATCH</span>
        </button>
        <button type="button" className="ch-ghost" onClick={onNewGame}>
          <i className="fa-solid fa-sliders" />
          <span>NEW GAME</span>
        </button>
      </div>
    </>
  );
};

/* ---------- shared pieces ---------- */
const Scoreboard = ({ teams, active, pending = null }) => (
  <div className={`ch-scoreboard ch-scoreboard--${teams.length}`}>
    {teams.map((t, i) => (
      <div
        key={i}
        role="group"
        aria-label={`${t.name} score`}
        className={`ch-score-card ${active === i ? "is-active" : ""}`}
        style={teamAccent(i)}
      >
        <span className="ch-score-name">{t.name}</span>
        <span className="ch-score-val">{t.score}</span>
        {active === i && pending !== null && pending !== 0 && (
          <span className="ch-score-pending">
            {pending > 0 ? "+" : ""}
            {pending}
          </span>
        )}
      </div>
    ))}
  </div>
);

const Signals = () => (
  <details className="ch-signals">
    <summary>
      <i className="fa-solid fa-hands" aria-hidden="true" /> THE SIGNALS
      <i className="fa-solid fa-chevron-down ch-signals-caret" aria-hidden="true" />
    </summary>
    <div className="ch-signals-body">
      <p className="ch-signals-label">WHAT KIND OF TITLE</p>
      <ul className="ch-signals-list">
        {DECKS.filter((d) => d.sign).map((d) => (
          <li key={d.id}>
            <i className={`fa-solid ${d.icon}`} aria-hidden="true" />
            <strong>{d.name}</strong>
            <span>{d.sign}</span>
          </li>
        ))}
      </ul>
      <p className="ch-signals-label">ON ANY CARD</p>
      <ul className="ch-signals-list">
        {SIGNALS.map((s) => (
          <li key={s.name}>
            <i className={`fa-solid ${s.icon}`} aria-hidden="true" />
            <strong>{s.name}</strong>
            <span>{s.how}</span>
          </li>
        ))}
      </ul>
    </div>
  </details>
);

const ChFrame = ({ subtitle, muted, onMute, children }) => (
  <div className="ch-shell">
    <div className="ch-scan" aria-hidden="true" />
    <span className="ch-corner ch-corner--tl" aria-hidden="true" />
    <span className="ch-corner ch-corner--tr" aria-hidden="true" />
    <span className="ch-corner ch-corner--bl" aria-hidden="true" />
    <span className="ch-corner ch-corner--br" aria-hidden="true" />

    <header className="ch-titlebar">
      <Link to="/dashboard" className="ch-back" aria-label="Back to dashboard">
        <i className="fa-solid fa-chevron-left" />
      </Link>
      <div className="ch-titlebar-text">
        <h1>CHARADES</h1>
        <span>{subtitle}</span>
      </div>
      <button
        type="button"
        className="ch-mute"
        onClick={onMute}
        aria-label={muted ? "Turn sound on" : "Mute sound"}
        aria-pressed={muted}
      >
        <i className={`fa-solid ${muted ? "fa-volume-xmark" : "fa-volume-high"}`} />
      </button>
    </header>

    <div className="ch-body">{children}</div>
  </div>
);

export default Charades;
