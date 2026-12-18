import { useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { MAX_DAILY } from "../core/game.mjs";
import { playerName, standingLine } from "../core/copy.mjs";
import { EASE, IconNext } from "./bits";

/*
 * Head to head: how each player did, every day.
 *
 * Versus is one day, a line per player: the ten squares and the score. Until
 * you have played a day yourself, the others' lines stay face down ("Played.
 * Finish yours to see."), so nobody's score leans on anybody's game.
 *
 * Board is the home card: today on top, the earlier days under it as a small
 * table with the day's winner lit, and who this device is signed in as. Signed
 * out, it is one line and a button instead. With no API at all (plain
 * `npm start`), it is nothing.
 *
 * Both only draw what core/sync.mjs (boardOf) worked out.
 */

const MARK_CLASS = ["is-miss", "is-first", "is-second", "is-third"];
/** Earlier days shown before "Show all". */
const SHOWN = 5;

const dateLabel = (day) =>
  new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });

export const Versus = ({ board, day, delay = 0 }) => {
  const reduce = useReducedMotion();
  const row = board.rows.find((r) => r.day === day) || null;
  const mineIn = Boolean(row?.entries[0]);

  return (
    <ul className="geo-versus" aria-label="Scores for the day">
      {board.players.map((player, i) => {
        const entry = row?.entries[i] || null;
        const faceDown = Boolean(entry) && !player.you && !mineIn;
        const lead = Boolean(entry) && !faceDown && row.winner === player.id;
        return (
          <motion.li
            key={player.id}
            className={`geo-versus-row ${player.you ? "is-you" : ""} ${lead ? "is-lead" : ""}`}
            initial={{ opacity: 0, x: reduce ? 0 : -14 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ duration: reduce ? 0.15 : 0.5, ease: EASE, delay: reduce ? 0 : delay + i * 0.08 }}
          >
            <span className="geo-versus-name">
              {playerName(player)}
              {player.streak > 1 && (
                <span className="geo-versus-streak" title="Days in a row">
                  🔥 {player.streak}
                </span>
              )}
            </span>
            {!entry ? (
              <span className="geo-versus-wait">Not played yet</span>
            ) : faceDown ? (
              <span className="geo-versus-wait">Played. Finish yours to see.</span>
            ) : (
              <>
                <span className="geo-minimarks" aria-hidden="true">
                  {entry.marks.map((m, n) => (
                    <i key={n} className={MARK_CLASS[m]} />
                  ))}
                </span>
                <b className="geo-versus-score" aria-label={`${playerName(player)}: ${entry.score} out of ${MAX_DAILY}`}>
                  {entry.score}
                </b>
              </>
            )}
          </motion.li>
        );
      })}
    </ul>
  );
};

/** The one-line invitation shown when nobody is signed in. */
export const Join = ({ account, onSignIn, motionProps }) => (
  <motion.aside className="geo-join" {...motionProps}>
    <div>
      <h2>Play it together</h2>
      {account.problem?.code === "not_allowlisted" ? (
        <p className="geo-card-text">This account isn't on Geo's list yet. Sign in for the id to add.</p>
      ) : (
        <p className="geo-card-text">Sign in and each day's score is kept, and lined up against each other's.</p>
      )}
    </div>
    <button type="button" className="geo-btn" onClick={onSignIn}>
      <span>Sign in</span>
      <IconNext />
    </button>
  </motion.aside>
);

const Board = ({ account, board, today, onSignIn, onSignOut, motionProps }) => {
  const [all, setAll] = useState(false);
  const [leaving, setLeaving] = useState(false);

  if (account.status === "off") return null;

  if (account.status === "checking" || account.status === "offline") {
    // Only worth a word on a device that has been signed in before.
    if (!account.remembered) return null;
    return (
      <motion.aside className="geo-join" {...motionProps}>
        <p className="geo-card-text">
          {account.status === "checking" ? "Fetching the scoreboard…" : "Can't reach the scoreboard right now. Your results are kept on this device and sent when you're back online."}
        </p>
      </motion.aside>
    );
  }

  if (account.status !== "in" || !board) return <Join account={account} onSignIn={onSignIn} motionProps={motionProps} />;

  const standing = standingLine(board);
  const earlier = board.rows.filter((r) => r.day !== today);
  const shown = all ? earlier : earlier.slice(0, SHOWN);

  return (
    <motion.article className="geo-card geo-board" {...motionProps}>
      <header className="geo-card-head">
        <span className="geo-index">03</span>
        <h2>Head to head</h2>
        {standing && <span className="geo-chip">{standing}</span>}
      </header>

      <Versus board={board} day={today} delay={0.5} />

      {board.players.length < 2 && <p className="geo-card-text">Nobody else has signed in yet. Send them the link and their days will line up here.</p>}

      {earlier.length > 0 && (
        <table className="geo-days">
          <caption>Earlier days</caption>
          <thead>
            <tr>
              <th scope="col">Day</th>
              {board.players.map((p) => (
                <th scope="col" key={p.id}>
                  {playerName(p)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((row) => {
              const top = Math.max(...row.entries.filter(Boolean).map((e) => e.score));
              return (
                <tr key={row.day}>
                  <th scope="row">
                    <span className="geo-index">№ {row.number}</span> {dateLabel(row.day)}
                  </th>
                  {row.entries.map((entry, i) => (
                    <td key={board.players[i].id} className={!entry ? "is-none" : row.winner === board.players[i].id ? "is-lead" : row.tied && entry.score === top ? "is-tied" : ""}>
                      {entry ? entry.score : "–"}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      )}

      {earlier.length > SHOWN && (
        <button type="button" className="geo-link" onClick={() => setAll((v) => !v)} aria-expanded={all}>
          {all ? "Show fewer" : `Show all ${earlier.length} days`}
        </button>
      )}

      {/* Signing out takes two taps: nobody wants to be signed out by a slip of the thumb. */}
      <footer className="geo-board-foot">
        {leaving ? (
          <>
            <span>Sign out on this device?</span>
            <span className="geo-board-choice">
              <button type="button" className="geo-link" onClick={onSignOut}>
                Sign out
              </button>
              <button type="button" className="geo-link" onClick={() => setLeaving(false)}>
                Stay
              </button>
            </span>
          </>
        ) : (
          <>
            <span>Signed in{account.me.name ? ` as ${account.me.name}` : ""}</span>
            <button type="button" className="geo-link" onClick={() => setLeaving(true)}>
              Sign out
            </button>
          </>
        )}
      </footer>
    </motion.article>
  );
};

export default Board;
