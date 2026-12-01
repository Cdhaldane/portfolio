import React, { useState } from "react";
import { Monogram, firstName, suspectHue } from "./bits";

/* The one accusation: a suspect, a motive, and a second tap to mean it. */

const Accuse = ({ c, me, onAccuse, onBack }) => {
  const [who, setWho] = useState(null);
  const [motive, setMotive] = useState(null);
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const suspect = c.suspects.find((s) => s.id === who);
  const ready = who !== null && motive !== null;

  const commit = async () => {
    if (!ready || busy) return;
    if (!armed) {
      setArmed(true);
      return;
    }
    setBusy(true);
    setError("");
    try {
      await onAccuse(who, motive);
    } catch (e) {
      setError(e.message);
      setBusy(false);
      setArmed(false);
    }
  };

  return (
    <div className="nc-accuse">
      <div className="nc-room-head">
        <button type="button" className="nc-icon-btn" onClick={onBack} aria-label="Back to the case file">
          <i className="fa-solid fa-arrow-left" />
        </button>
        <div className="nc-room-who">
          <h2>The accusation</h2>
          <span>
            One per night. You asked {me.asked} of {c.questions} questions.
          </span>
        </div>
      </div>

      <fieldset className="nc-panel nc-choose">
        <legend className="nc-label">
          <span className="nc-num">01</span> WHO DID IT
        </legend>
        <div className="nc-choose-grid" role="radiogroup" aria-label="The killer">
          {c.suspects.map((s) => (
            <button
              key={s.id}
              type="button"
              role="radio"
              aria-checked={who === s.id}
              className={`nc-pick ${who === s.id ? "is-on" : ""}`}
              style={{ "--hue": suspectHue(c, s.id) }}
              onClick={() => {
                setWho(s.id);
                setArmed(false);
              }}
            >
              <Monogram c={c} id={s.id} />
              <span>
                <strong>{s.name}</strong>
                <em>{s.role}</em>
              </span>
            </button>
          ))}
        </div>
      </fieldset>

      <fieldset className="nc-panel nc-choose">
        <legend className="nc-label">
          <span className="nc-num">02</span> WHY
        </legend>
        <div className="nc-motives" role="radiogroup" aria-label="The motive">
          {c.motives.map((m, i) => (
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={motive === i}
              className={`nc-motive ${motive === i ? "is-on" : ""}`}
              onClick={() => {
                setMotive(i);
                setArmed(false);
              }}
            >
              <span className="nc-motive-dot" aria-hidden="true" />
              {m}
            </button>
          ))}
        </div>
      </fieldset>

      <button
        type="button"
        className={`nc-primary nc-commit ${armed ? "is-armed" : ""}`}
        onClick={commit}
        disabled={!ready || busy}
      >
        <i className="fa-solid fa-gavel" aria-hidden="true" />
        {busy
          ? "SEALING THE FILE…"
          : armed
          ? `YES. IT WAS ${firstName(suspect.name).toUpperCase()}.`
          : ready
          ? `ACCUSE ${suspect.name.toUpperCase()}`
          : "PICK A SUSPECT AND A MOTIVE"}
      </button>
      {armed && !busy && <p className="nc-fine nc-center">No take-backs. Tap again to accuse.</p>}
      {error && (
        <p className="nc-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
};

export default Accuse;
