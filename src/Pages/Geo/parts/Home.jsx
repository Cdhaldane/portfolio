import { motion, useReducedMotion } from "framer-motion";
import { REGIONS } from "../data/countries.mjs";
import { DAILY_LENGTH, MAX_DAILY, scoreOf, squares } from "../core/game.mjs";
import { deckNoun } from "../core/copy.mjs";
import { Countdown, EASE, IconNext, Kinetic } from "./bits";
import Board from "./Board";

/*
 * The front of Geo: the title beside a turning globe, and the two ways in.
 * 01 is the daily ten; 02 is training, with its deck and region chosen here.
 * Picking a region lights it on the globe behind (Geo.jsx does the lighting).
 * 03 is the scoreboard, once someone has signed in (parts/Board.jsx).
 */

const DECKS = [
  { key: "countries", name: "Countries" },
  { key: "capitals", name: "Capitals" },
  { key: "mixed", name: "Both" },
];

const Home = ({ number, today, record, stats, deck, region, mastered, nextAt, ready, account, board, onDaily, onTrain, onDeck, onRegion, onNewDay, onSignIn, onSignOut }) => {
  const reduce = useReducedMotion();
  const done = Boolean(record?.done);
  const started = !done && Boolean(record?.marks.length || record?.picks.length);

  const rise = (i) => ({
    initial: { opacity: 0, y: reduce ? 0 : 26 },
    animate: { opacity: 1, y: 0 },
    transition: { duration: reduce ? 0.15 : 0.7, ease: EASE, delay: reduce ? 0 : 0.25 + i * 0.09 },
  });

  return (
    <motion.section
      className="geo-home"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, x: reduce ? 0 : -24 }}
      transition={{ duration: 0.35, ease: EASE }}
    >
      <div className="geo-home-inner">
        <motion.p className="geo-kicker" {...rise(0)}>
          Geo <span className="geo-dot" /> № {number}
        </motion.p>

        <h1 className="geo-hero">
          <span className="geo-hero-line">
            <Kinetic text="Know your" delay={0.1} />
          </span>
          <span className="geo-hero-line is-brand">
            <Kinetic text="world." delay={0.34} />
          </span>
        </h1>

        <motion.p className="geo-lede" {...rise(1)}>
          197 countries and their capitals, on a globe you can spin. Miss one and it comes back until it sticks.
        </motion.p>

        <div className="geo-cards">
          <motion.article className="geo-card" {...rise(2)}>
            <header className="geo-card-head">
              <span className="geo-index">01</span>
              <h2>Today's ten</h2>
              {stats.streak > 0 && (
                <span className="geo-chip is-fire" title="Days in a row">
                  🔥 {stats.streak}
                </span>
              )}
            </header>

            {done ? (
              <>
                <p className="geo-card-score">
                  <b>{scoreOf(record.marks)}</b>
                  <span>/{MAX_DAILY}</span>
                </p>
                <p className="geo-squares" aria-hidden="true">
                  {squares(record.marks)}
                </p>
                <p className="geo-card-text">
                  Next ten in <Countdown until={nextAt} onDone={onNewDay} />
                </p>
              </>
            ) : (
              <p className="geo-card-text">
                Ten places, three tries each. The same ten for everyone, and a new set at midnight.
              </p>
            )}

            <button type="button" className="geo-btn is-primary" onClick={onDaily} disabled={!ready}>
              <span>{done ? "See today's result" : started ? `Carry on · ${record.marks.length + 1} of ${DAILY_LENGTH}` : "Play today's ten"}</span>
              <IconNext />
            </button>
          </motion.article>

          <motion.article className="geo-card" {...rise(3)}>
            <header className="geo-card-head">
              <span className="geo-index">02</span>
              <h2>Training</h2>
              <span className="geo-chip">No limit</span>
            </header>

            <div className="geo-seg" role="group" aria-label="What to practise">
              {DECKS.map((d) => (
                <button type="button" key={d.key} className={deck === d.key ? "is-on" : ""} aria-pressed={deck === d.key} onClick={() => onDeck(d.key)}>
                  {d.name}
                </button>
              ))}
            </div>

            <div className="geo-regions" role="group" aria-label="Where">
              {REGIONS.map((r) => (
                <button type="button" key={r.key} className={region === r.key ? "is-on" : ""} aria-pressed={region === r.key} onClick={() => onRegion(r.key)}>
                  {r.name}
                </button>
              ))}
            </div>

            <div className="geo-meter" style={{ "--fill": mastered.of ? mastered.have / mastered.of : 0 }}>
              <div className="geo-meter-track">
                <div className="geo-meter-fill" />
              </div>
              <p className="geo-meter-text">
                <b>{mastered.have}</b> of {mastered.of} {deckNoun(deck)} learned
              </p>
            </div>

            <button type="button" className="geo-btn" onClick={onTrain} disabled={!ready}>
              <span>Start training</span>
              <IconNext />
            </button>
          </motion.article>
        </div>

        <Board account={account} board={board} today={today} onSignIn={onSignIn} onSignOut={onSignOut} motionProps={rise(4)} />

        {stats.played > 0 && (
          <motion.dl className="geo-stats" {...rise(5)}>
            <div>
              <dt>Dailies</dt>
              <dd>{stats.played}</dd>
            </div>
            <div>
              <dt>Average</dt>
              <dd>{stats.average.toFixed(1)}</dd>
            </div>
            <div>
              <dt>Best streak</dt>
              <dd>{stats.best}</dd>
            </div>
          </motion.dl>
        )}
      </div>
    </motion.section>
  );
};

export default Home;
