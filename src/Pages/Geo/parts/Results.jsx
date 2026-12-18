import { useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { COUNTRY_BY_ID } from "../data/countries.mjs";
import { MAX_DAILY, clock, scoreOf, shareText } from "../core/game.mjs";
import { duelLine, verdict } from "../core/copy.mjs";
import { CountUp, Countdown, EASE, IconNext, IconShare } from "./bits";
import { Join, Versus } from "./Board";

/*
 * The daily, done: the score counting up, the ten squares, and the ten places
 * themselves. The globe behind wears all ten at once; tapping a row flies to
 * that one (Geo.jsx), so a miss can be looked at properly before tomorrow.
 * Signed in, the day's head to head sits under the score: this is the moment
 * the other player's result turns face up.
 */

const MARK_CLASS = ["is-miss", "is-first", "is-second", "is-third"];
const MARK_TEXT = ["Missed", "First try", "Second try", "Third try"];

const Results = ({ dayNumber, record, questions, stats, nextAt, focused, account, board, onFocus, onHome, onTrain, onNewDay, onSignIn }) => {
  const reduce = useReducedMotion();
  const [shared, setShared] = useState("");
  const score = scoreOf(record.marks);
  const duel = board ? duelLine(board, record.key) : "";

  const share = async () => {
    const text = `${shareText({ key: record.key, marks: record.marks, streak: stats.streak, ms: record.ms })}\n${window.location.origin}/geo`;
    try {
      if (navigator.share && window.matchMedia?.("(pointer: coarse)").matches) {
        await navigator.share({ text });
        return;
      }
      await navigator.clipboard.writeText(text);
      setShared("Copied");
    } catch (err) {
      // Closing the share sheet is not a failure worth a message.
      if (err?.name !== "AbortError") setShared("Couldn't copy");
    }
    setTimeout(() => setShared(""), 2200);
  };

  return (
    <motion.section
      className="geo-done"
      initial={{ opacity: 0, y: reduce ? 0 : 28 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0 }}
      transition={{ duration: reduce ? 0.15 : 0.6, ease: EASE }}
    >
      <div className="geo-done-inner">
        <p className="geo-kicker">
          Daily № {dayNumber} <span className="geo-dot" /> done
        </p>

        <p className="geo-score" aria-label={`${score} out of ${MAX_DAILY}`}>
          <CountUp value={score} className="geo-score-num" />
          <span className="geo-score-of">/{MAX_DAILY}</span>
        </p>
        <h1 className="geo-verdict">{verdict(score)}</h1>

        <ol className="geo-marks" aria-hidden="true">
          {record.marks.map((m, i) => (
            <motion.li
              key={i}
              className={MARK_CLASS[m]}
              initial={{ opacity: 0, scale: reduce ? 1 : 0.4 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.4, ease: EASE, delay: reduce ? 0 : 0.35 + i * 0.07 }}
            />
          ))}
        </ol>

        <dl className="geo-stats">
          <div>
            <dt>Time</dt>
            <dd>{clock(record.ms)}</dd>
          </div>
          <div>
            <dt>Streak</dt>
            <dd>{stats.streak}</dd>
          </div>
          <div>
            <dt>Average</dt>
            <dd>{stats.average.toFixed(1)}</dd>
          </div>
        </dl>

        {board && (
          <section className="geo-duel" aria-label="Head to head">
            <p className="geo-kicker">Head to head</p>
            <Versus board={board} day={record.key} delay={1.1} />
            {duel && <p className="geo-duel-line">{duel}</p>}
          </section>
        )}
        {!board && account.status === "out" && <Join account={account} onSignIn={onSignIn} />}

        <ol className="geo-recap">
          {questions.map((q, i) => {
            const country = COUNTRY_BY_ID.get(q.id);
            const mark = record.marks[i];
            return (
              <li key={q.id}>
                <button type="button" className={`geo-recap-row ${focused === i ? "is-on" : ""}`} aria-pressed={focused === i} onClick={() => onFocus(focused === i ? null : i)}>
                  <span className="geo-index">{String(i + 1).padStart(2, "0")}</span>
                  <span className="geo-recap-name">
                    <b>{country.name}</b>
                    <small>{q.kind === "capital" ? `Asked by capital · ${country.capital}` : country.capital}</small>
                  </span>
                  <span className={`geo-recap-mark ${MARK_CLASS[mark]}`}>{MARK_TEXT[mark]}</span>
                </button>
              </li>
            );
          })}
        </ol>

        <div className="geo-done-actions">
          <button type="button" className="geo-btn is-primary" onClick={share}>
            <span>{shared || "Share"}</span>
            <IconShare />
          </button>
          <button type="button" className="geo-btn" onClick={onTrain}>
            <span>Train</span>
            <IconNext />
          </button>
          <button type="button" className="geo-btn is-ghost" onClick={onHome}>
            Menu
          </button>
        </div>

        <p className="geo-card-text">
          Next ten in <Countdown until={nextAt} onDone={onNewDay} />
        </p>
      </div>
    </motion.section>
  );
};

export default Results;
