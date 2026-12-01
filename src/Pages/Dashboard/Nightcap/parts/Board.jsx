import React, { useState } from "react";
import { FactLine, Monogram, Paragraphs, byFactId, caseLabel, firstName, nightLabel, suspectHue } from "./bits";

/* The case file: header, briefing, the sign-in, suspects and the notebook. */

export const CaseHeader = ({ c, source }) => (
  <header className="nc-case-head">
    <div className="nc-case-meta">
      <span className="nc-stamp-small">{caseLabel(c.number)}</span>
      <span>{nightLabel(c.night)}</span>
      {source === "seed" && <span className="nc-house">HOUSE CASE</span>}
    </div>
    <h2 className="nc-case-title">{c.title}</h2>
    <p className="nc-case-tagline">{c.tagline}</p>
    <p className="nc-case-place">
      <i className="fa-solid fa-location-dot" aria-hidden="true" /> {c.setting.place}
      <span className="nc-dot" aria-hidden="true">
        ·
      </span>
      {c.setting.when}
    </p>
  </header>
);

export const Briefing = ({ c }) => (
  <section className="nc-panel nc-briefing" aria-labelledby="nc-briefing-h">
    <h3 id="nc-briefing-h" className="nc-label">
      <span className="nc-num">01</span> BRIEFING
    </h3>
    <Paragraphs text={c.briefing} className="nc-prose" />
    <div className="nc-victim">
      <span className="nc-victim-tag">THE VICTIM</span>
      <strong>
        {c.victim.name}, {c.victim.age}
      </strong>
      <span className="nc-victim-role">{c.victim.role}</span>
      <p>{c.victim.description}</p>
    </div>
    <h4 className="nc-sublabel">THE SCENE</h4>
    <Paragraphs text={c.scene} className="nc-prose" />
    <p className="nc-setting">{c.setting.description}</p>
  </section>
);

export const SignIn = ({ onJoin, questions }) => {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async (e) => {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      await onJoin(name.trim());
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };
  return (
    <form className="nc-panel nc-signin" onSubmit={submit}>
      <h3 className="nc-label">
        <span className="nc-num">02</span> SIGN THE CASE LOG
      </h3>
      <p className="nc-fine">
        You get {questions} questions tonight, across every suspect, and one accusation. Fewer questions, higher score.
      </p>
      <div className="nc-signin-row">
        <input
          className="nc-input"
          value={name}
          maxLength={20}
          placeholder="Detective…"
          aria-label="Your detective name"
          onChange={(e) => setName(e.target.value)}
        />
        <button type="submit" className="nc-primary" disabled={!name.trim() || busy}>
          {busy ? "SIGNING…" : "TAKE THE CASE"}
        </button>
      </div>
      {error && (
        <p className="nc-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
};

export const QuestionMeter = ({ left, total }) => (
  <div className="nc-meter" role="meter" aria-valuemin={0} aria-valuemax={total} aria-valuenow={left} aria-label={`${left} of ${total} questions left`}>
    {Array.from({ length: total }, (_, i) => (
      <span key={i} className={`nc-pip ${i < left ? "is-on" : ""}`} />
    ))}
  </div>
);

export const Suspects = ({ c, me, onPick }) => (
  <section className="nc-panel" aria-labelledby="nc-suspects-h">
    <h3 id="nc-suspects-h" className="nc-label">
      <span className="nc-num">03</span> THE SUSPECTS
      {me && <span className="nc-label-aside">TAP ONE TO QUESTION</span>}
    </h3>
    <ul className="nc-suspects">
      {c.suspects.map((s) => {
        const asked = me ? me.turns.filter((t) => t.suspect === s.id).length : 0;
        return (
          <li key={s.id}>
            <button
              type="button"
              className="nc-suspect"
              style={{ "--hue": suspectHue(c, s.id) }}
              onClick={() => onPick(s.id)}
              disabled={!me}
              aria-label={`Question ${s.name}, ${s.role}`}
            >
              <Monogram c={c} id={s.id} size="lg" />
              <span className="nc-suspect-body">
                <strong>
                  {s.name}
                  <em>{s.age}</em>
                </strong>
                <span className="nc-suspect-role">{s.role}</span>
                <span className="nc-suspect-rel">{s.relation}</span>
                <span className="nc-suspect-look">{s.look}</span>
              </span>
              {asked > 0 && <span className="nc-suspect-asked">{asked} ASKED</span>}
            </button>
          </li>
        );
      })}
    </ul>
    {!me && <p className="nc-fine">Sign the case log to start questioning.</p>}
  </section>
);

export const Notebook = ({ c, me, fresh }) => {
  const facts = [...c.file, ...(me ? me.notebook : [])].sort(byFactId);
  const testimony = me ? me.notebook.length : 0;
  return (
    <section className="nc-panel nc-notebook" aria-labelledby="nc-notebook-h">
      <h3 id="nc-notebook-h" className="nc-label">
        <span className="nc-num">04</span> NOTEBOOK
        <span className="nc-label-aside">
          {testimony ? `${testimony} FROM TESTIMONY` : "CASE FILE ONLY"}
        </span>
      </h3>
      <ul className="nc-facts" aria-live="polite">
        {facts.map((f) => (
          <FactLine key={f.id} c={c} fact={f} fresh={fresh.includes(f.id)} />
        ))}
      </ul>
      {me && !testimony && (
        <p className="nc-fine">When a suspect tells you something that matters, it's written down here.</p>
      )}
    </section>
  );
};

export const BoardActions = ({ me, onAccuse, onSolution, onArchive }) => (
  <div className="nc-actions">
    {me && !me.verdict && (
      <button type="button" className="nc-primary nc-accuse-cta" onClick={onAccuse}>
        <i className="fa-solid fa-gavel" aria-hidden="true" /> MAKE YOUR ACCUSATION
      </button>
    )}
    {me && me.verdict && (
      <button type="button" className="nc-primary" onClick={onSolution}>
        <i className="fa-solid fa-folder-open" aria-hidden="true" /> READ THE SOLUTION
      </button>
    )}
    <button type="button" className="nc-ghost" onClick={onArchive}>
      <i className="fa-solid fa-box-archive" aria-hidden="true" /> COLD CASES
    </button>
    {me && !me.verdict && me.left === 0 && (
      <p className="nc-fine">
        You're out of questions, {firstName(me.name)}. Time to name the killer.
      </p>
    )}
  </div>
);
