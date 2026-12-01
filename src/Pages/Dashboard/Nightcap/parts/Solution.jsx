import React from "react";
import { FactLine, Monogram, Paragraphs, suspectOf } from "./bits";

/* The case, closed: your verdict, the story, the proof, and the night's board. */

export const Verdict = ({ c, verdict, solution, asked }) => {
  const killer = suspectOf(c, solution.killer);
  const named = suspectOf(c, verdict.accused);
  return (
    <section className={`nc-verdict ${verdict.solved ? "is-solved" : "is-wrong"}`} aria-live="polite">
      <span className="nc-stamp" aria-hidden="true">
        {verdict.solved ? "CASE CLOSED" : "WRONG SUSPECT"}
      </span>
      <h2 className="nc-verdict-title">
        {verdict.solved ? `It was ${killer.name}.` : `It wasn't ${named.name}. It was ${killer.name}.`}
      </h2>
      <p className="nc-verdict-line">
        {verdict.motiveRight
          ? "You had the motive right, too."
          : `The motive: ${c.motives[solution.motive].charAt(0).toLowerCase()}${c.motives[solution.motive].slice(1)}.`}
      </p>
      <div className="nc-score">
        <span className="nc-score-val">{verdict.score}</span>
        <span className="nc-score-label">
          POINTS · {asked} QUESTION{asked === 1 ? "" : "S"}
        </span>
      </div>
    </section>
  );
};

export const SolutionBody = ({ c, solution, notebook = null }) => {
  const known = notebook ? new Set([...c.file.map((f) => f.id), ...notebook.map((f) => f.id)]) : null;
  const secrets = solution.secrets.filter((s) => s.hiding && !/^nothing\b/i.test(s.hiding));
  return (
    <>
      <section className="nc-panel">
        <h3 className="nc-label">
          <span className="nc-num">01</span> WHAT HAPPENED
        </h3>
        <Paragraphs text={solution.story} className="nc-prose" />
        <p className="nc-method">{solution.method}</p>
      </section>

      <section className="nc-panel">
        <h3 className="nc-label">
          <span className="nc-num">02</span> THE PROOF
          {known && (
            <span className="nc-label-aside">
              YOU HAD {solution.proof.filter((p) => known.has(p.fact)).length} OF {solution.proof.length}
            </span>
          )}
        </h3>
        <ul className="nc-facts nc-proof">
          {solution.proof.map((p) => (
            <FactLine
              key={p.fact}
              c={c}
              fact={{ id: p.fact, text: p.text, source: p.source }}
              mark={
                <span className="nc-why">
                  {known && (
                    <i
                      className={`fa-solid ${known.has(p.fact) ? "fa-check" : "fa-xmark"}`}
                      aria-label={known.has(p.fact) ? "In your notebook" : "You didn't find this"}
                    />
                  )}{" "}
                  {p.why}
                </span>
              }
            />
          ))}
        </ul>
      </section>

      <section className="nc-panel">
        <h3 className="nc-label">
          <span className="nc-num">03</span> THE NIGHT, MINUTE BY MINUTE
        </h3>
        <ol className="nc-timeline">
          {solution.timeline.map((t, i) => (
            <li key={i}>
              <span className="nc-time">{t.time}</span>
              <span>{t.event}</span>
            </li>
          ))}
        </ol>
      </section>

      {secrets.length > 0 && (
        <section className="nc-panel">
          <h3 className="nc-label">
            <span className="nc-num">04</span> WHAT EVERYONE WAS HIDING
          </h3>
          <ul className="nc-secrets">
            {secrets.map((s) => (
              <li key={s.id}>
                <Monogram c={c} id={s.id} size="sm" />
                <span>
                  <strong>{suspectOf(c, s.id)?.name}</strong> {s.hiding}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
};

export const BoardTable = ({ entries, title = "TONIGHT'S DETECTIVES" }) => (
  <section className="nc-panel" aria-label={title}>
    <h3 className="nc-label">
      <i className="fa-solid fa-trophy" aria-hidden="true" /> {title}
    </h3>
    {entries.length === 0 ? (
      <p className="nc-fine">Nobody has made an accusation yet.</p>
    ) : (
      <ol className="nc-board">
        {entries.map((e, i) => (
          <li key={`${e.name}-${i}`} className={e.solved ? "is-solved" : ""}>
            <span className="nc-board-rank">{String(i + 1).padStart(2, "0")}</span>
            <span className="nc-board-name">{e.name}</span>
            <span className="nc-board-q">{e.asked}Q</span>
            <span className="nc-board-score">{e.solved ? e.score : "—"}</span>
          </li>
        ))}
      </ol>
    )}
  </section>
);

const Solution = ({ c, me, board, onBack, onArchive }) => (
  <div className="nc-solution">
    <Verdict c={c} verdict={me.verdict} solution={me.solution} asked={me.asked} />
    <SolutionBody c={c} solution={me.solution} notebook={me.notebook} />
    <BoardTable entries={board || []} />
    <div className="nc-actions">
      <button type="button" className="nc-ghost" onClick={onBack}>
        <i className="fa-solid fa-arrow-left" aria-hidden="true" /> BACK TO THE FILE
      </button>
      <button type="button" className="nc-ghost" onClick={onArchive}>
        <i className="fa-solid fa-box-archive" aria-hidden="true" /> COLD CASES
      </button>
    </div>
    <p className="nc-fine nc-center">A new case opens every night at 4 am.</p>
  </div>
);

export default Solution;
