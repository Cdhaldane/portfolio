import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { REGION_NAME } from "../data/countries.mjs";
import { DAILY_LENGTH, TRIES } from "../core/game.mjs";
import { deckNoun, promptFor } from "../core/copy.mjs";
import { EASE, IconArrow, IconBack, IconNext, Kinetic } from "./bits";

/*
 * The play screen's chrome, laid round the globe: a bar across the top, the
 * question under it, and a dock at the bottom that says how the last tap went.
 * It only draws what Geo.jsx hands it; the rules live in core/game.mjs.
 *
 * `note` is the dock's message:
 *   { kind: "miss", lead, detail, turn, bearing }   a wrong pick, with its hint
 *   { kind: "info", text }                          a tap that cost nothing
 *   { kind: "win", lead, fact, points }             the answer, found
 *   { kind: "lost", lead, fact }                    the answer, shown
 *   { kind: "sure", lead, fact }                    "Show me", asking first
 */

const DECK_NAME = { countries: "Countries", capitals: "Capitals", mixed: "Countries and capitals" };
const MARK_CLASS = ["is-miss", "is-first", "is-second", "is-third"];

const Trail = ({ marks, index }) => (
  <ol className="geo-trail" aria-label={`Question ${Math.min(index + 1, DAILY_LENGTH)} of ${DAILY_LENGTH}`}>
    {Array.from({ length: DAILY_LENGTH }, (_, i) => (
      <li key={i} className={i < marks.length ? MARK_CLASS[marks[i]] : i === index ? "is-now" : ""} />
    ))}
  </ol>
);

const Note = ({ note, kind }) => {
  if (!note) {
    return <p className="geo-note-text is-quiet">{kind === "capital" ? "Tap the country that city is the capital of." : "Tap it on the map."}</p>;
  }
  if (note.kind === "miss") {
    return (
      <p className="geo-note-text is-miss">
        <b>{note.lead}</b> {note.detail}{" "}
        {note.turn && (
          <span className="geo-turn">
            {note.turn}
            <i className="geo-compass" style={{ "--deg": `${note.bearing}deg` }}>
              <IconArrow />
            </i>
          </span>
        )}
      </p>
    );
  }
  if (note.kind === "info") return <p className="geo-note-text is-info">{note.text}</p>;
  return (
    <p className={`geo-note-text is-${note.kind}`}>
      <b>{note.lead}</b> {note.fact}
      {note.kind === "win" && <span className="geo-points">+{note.points}</span>}
    </p>
  );
};

const Play = ({ play, country, note, noteId, number, marks, score, mastered, region, deck, autoMs, onNext, onAskReveal, onReveal, onKeepTrying, onQuit }) => {
  const reduce = useReducedMotion();
  const { round, mode, index } = play;
  const asking = round.status === "asking";
  const sure = asking && note?.kind === "sure";
  const daily = mode === "daily";
  const last = daily && index === DAILY_LENGTH - 1;
  const left = TRIES - round.picks.length;
  const prompt = promptFor(round.question, country);
  const questionId = `${mode}-${index}-${round.question.kind}-${round.question.id}`;

  return (
    <motion.section className="geo-play" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.3, ease: EASE }}>
      <header className="geo-bar">
        <button type="button" className="geo-round-btn" onClick={onQuit} aria-label="Back to the menu">
          <IconBack />
        </button>

        <div className="geo-bar-mid">
          {daily ? (
            <>
              <p className="geo-bar-title">Daily № {number}</p>
              <Trail marks={marks} index={index} />
            </>
          ) : (
            <>
              <p className="geo-bar-title">Training</p>
              <p className="geo-bar-sub">
                {REGION_NAME[region] || "World"} <span className="geo-dot" /> {DECK_NAME[deck]}
              </p>
            </>
          )}
        </div>

        <div className="geo-bar-end">
          {daily ? (
            <p className="geo-tally" aria-label={`${score} points`}>
              <b>{score}</b>
              <span>pts</span>
            </p>
          ) : (
            <p className="geo-tally" aria-label={`${play.session.streak} in a row`}>
              <b>{play.session.streak}</b>
              <span>in a row</span>
            </p>
          )}
        </div>
      </header>

      <div className="geo-prompt" aria-live="polite">
        <AnimatePresence mode="wait">
          <motion.div
            key={questionId}
            className="geo-prompt-inner"
            initial={{ opacity: 0 }}
            animate={reduce ? { opacity: 1 } : { opacity: 1, y: 0, filter: "blur(0px)" }}
            exit={reduce ? { opacity: 0 } : { opacity: 0, y: -14, filter: "blur(6px)" }}
            transition={{ duration: 0.28, ease: EASE }}
          >
            <p className="geo-kicker">{prompt.kicker}</p>
            <h1 className={`geo-title ${prompt.title.length > 20 ? "is-long" : ""}`}>
              <Kinetic text={prompt.title} step={0.02} />
            </h1>
          </motion.div>
        </AnimatePresence>
      </div>

      <footer className="geo-dock">
        {!daily && (
          <div className="geo-meter is-slim" style={{ "--fill": mastered.of ? mastered.have / mastered.of : 0 }}>
            <div className="geo-meter-track">
              <div className="geo-meter-fill" />
            </div>
            <p className="geo-meter-text">
              <b>{mastered.have}</b> of {mastered.of} {deckNoun(deck)} learned
            </p>
          </div>
        )}

        <div className="geo-dock-row">
          <ul className="geo-tries" aria-label={asking ? `${left} ${left === 1 ? "try" : "tries"} left` : "Round over"}>
            {Array.from({ length: TRIES }, (_, i) => (
              <li key={i} className={i < round.picks.length ? "is-spent" : round.status === "correct" && i === round.picks.length ? "is-hit" : ""} />
            ))}
          </ul>

          <div className="geo-note" aria-live="polite">
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={`${questionId}-${noteId}`}
                initial={{ opacity: 0, y: reduce ? 0 : 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: reduce ? 0 : -8 }}
                transition={{ duration: 0.22, ease: EASE }}
              >
                <Note note={note} kind={round.question.kind} />
              </motion.div>
            </AnimatePresence>
          </div>

          {/* Keep trying takes Show me's own place, so a double tap backs out instead of giving the answer away. */}
          <div className="geo-dock-actions">
            {sure && (
              <button type="button" className="geo-btn is-yes" onClick={onReveal}>
                Show it
              </button>
            )}
            {asking ? (
              <button type="button" className="geo-btn is-ghost" onClick={sure ? onKeepTrying : onAskReveal}>
                {sure ? "Keep trying" : "Show me"}
              </button>
            ) : (
              <button
                type="button"
                className={`geo-btn is-primary ${autoMs ? "is-timed" : ""}`}
                style={autoMs ? { "--auto": `${autoMs}ms` } : undefined}
                onClick={onNext}
              >
                <span>{last ? "See how you did" : "Next"}</span>
                <IconNext />
              </button>
            )}
          </div>
        </div>
      </footer>
    </motion.section>
  );
};

export default Play;
