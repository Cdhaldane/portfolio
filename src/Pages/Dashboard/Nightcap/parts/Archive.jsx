import React, { useEffect, useState } from "react";
import { api } from "../api";
import { CaseHeader } from "./Board";
import { SolutionBody, BoardTable } from "./Solution";
import { caseLabel, nightLabel } from "./bits";

/* Cold cases: past nights, their solutions, and who cracked them. */

const useFetch = (fn, key) => {
  const [state, setState] = useState({ status: "loading" });
  useEffect(() => {
    let live = true;
    setState({ status: "loading" });
    fn()
      .then((data) => live && setState({ status: "ready", data }))
      .catch((e) => live && setState({ status: "error", error: e.message }));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return state;
};

const Back = ({ onBack, label }) => (
  <button type="button" className="nc-ghost nc-back-row" onClick={onBack}>
    <i className="fa-solid fa-arrow-left" aria-hidden="true" /> {label}
  </button>
);

export const Archive = ({ onOpen, onBack }) => {
  const state = useFetch(() => api.archive(), "archive");
  return (
    <div className="nc-archive">
      <Back onBack={onBack} label="TONIGHT'S CASE" />
      <h2 className="nc-section-title">Cold cases</h2>
      {state.status === "loading" && <p className="nc-fine">Pulling the files…</p>}
      {state.status === "error" && (
        <p className="nc-error" role="alert">
          {state.error}
        </p>
      )}
      {state.status === "ready" &&
        (state.data.entries.length === 0 ? (
          <p className="nc-fine">No closed cases yet. Tonight's is the first.</p>
        ) : (
          <ul className="nc-cold">
            {state.data.entries.map((e) => (
              <li key={e.night}>
                <button type="button" className="nc-cold-case" onClick={() => onOpen(e.night)}>
                  <span className="nc-cold-meta">
                    {caseLabel(e.number)} · {nightLabel(e.night)}
                  </span>
                  <strong>{e.title}</strong>
                  <span className="nc-cold-tag">{e.tagline}</span>
                  <span className="nc-cold-stats">
                    {e.played ? `${e.solved} of ${e.played} solved it` : "Nobody took this one"}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ))}
    </div>
  );
};

export const ClosedCase = ({ night, onBack }) => {
  const state = useFetch(() => api.closed(night), night);
  return (
    <div className="nc-closed">
      <Back onBack={onBack} label="COLD CASES" />
      {state.status === "loading" && <p className="nc-fine">Opening the file…</p>}
      {state.status === "error" && (
        <p className="nc-error" role="alert">
          {state.error}
        </p>
      )}
      {state.status === "ready" && (
        <>
          <CaseHeader c={state.data.case} />
          <SolutionBody c={state.data.case} solution={state.data.solution} />
          <BoardTable entries={state.data.board} title="WHO TOOK THE CASE" />
        </>
      )}
    </div>
  );
};
