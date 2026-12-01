import React, { useEffect, useRef, useState } from "react";
import { Monogram, firstName, suspectHue } from "./bits";
import { QuestionMeter } from "./Board";

/*
 * One suspect, across the table. The detective's questions and the suspect's
 * answers, with what each answer put in the notebook. Asking costs one of the
 * night's questions; a failed answer is refunded by the server.
 */

const MAX = 200;

const starters = (c, s) => [
  "Where were you when it happened?",
  `How well did you know ${firstName(c.victim.name)}?`,
  "Did you notice anything strange tonight?",
  "Who do you think did it?",
];

const Interrogation = ({ c, suspect, me, onAsk, onBack, onAccuse }) => {
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(null);
  const [error, setError] = useState("");
  const endRef = useRef(null);
  const inputRef = useRef(null);
  const turns = me.turns.filter((t) => t.suspect === suspect.id);
  const noted = new Map(me.notebook.map((f) => [f.id, f]));
  const closed = Boolean(me.verdict);
  const out = me.left <= 0;
  const first = firstName(suspect.name);

  useEffect(() => {
    if (endRef.current && endRef.current.scrollIntoView) endRef.current.scrollIntoView({ block: "end", behavior: "smooth" });
  }, [turns.length, pending]);

  const ask = async (text) => {
    const question = text.trim();
    if (!question || pending || closed || out) return;
    setPending(question);
    setDraft("");
    setError("");
    try {
      await onAsk(suspect.id, question);
    } catch (e) {
      setError(e.message);
      setDraft(question);
    } finally {
      setPending(null);
      if (inputRef.current) inputRef.current.focus();
    }
  };

  const onKeyDown = (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      ask(draft);
    }
  };

  return (
    <div className="nc-room" style={{ "--hue": suspectHue(c, suspect.id) }}>
      <div className="nc-room-head">
        <button type="button" className="nc-icon-btn" onClick={onBack} aria-label="Back to the case file">
          <i className="fa-solid fa-arrow-left" />
        </button>
        <Monogram c={c} id={suspect.id} size="lg" />
        <div className="nc-room-who">
          <h2>{suspect.name}</h2>
          <span>{suspect.role}</span>
        </div>
      </div>
      <p className="nc-room-look">{suspect.look}</p>

      <ol className="nc-transcript" aria-live="polite" aria-label={`Your questions to ${suspect.name}`}>
        {turns.length === 0 && !pending && (
          <li className="nc-empty">
            {first} sits down across from you and waits.
          </li>
        )}
        {turns.map((t, i) => (
          <li key={i} className="nc-exchange">
            <p className="nc-bubble nc-bubble--q">{t.question}</p>
            <div className="nc-bubble nc-bubble--a">
              <span className="nc-speaker">{first.toUpperCase()}</span>
              <p>{t.answer}</p>
              {t.revealed.filter((id) => noted.has(id)).map((id) => (
                <p key={id} className="nc-noted">
                  <i className="fa-solid fa-pen-nib" aria-hidden="true" /> Noted: {noted.get(id).text}
                </p>
              ))}
            </div>
          </li>
        ))}
        {pending && (
          <li className="nc-exchange">
            <p className="nc-bubble nc-bubble--q">{pending}</p>
            <div className="nc-bubble nc-bubble--a nc-typing" aria-label={`${first} is answering`}>
              <span />
              <span />
              <span />
            </div>
          </li>
        )}
        <li ref={endRef} className="nc-end" aria-hidden="true" />
      </ol>

      {closed ? (
        <p className="nc-fine nc-room-closed">You've made your accusation. The interview room is closed for tonight.</p>
      ) : out ? (
        <div className="nc-room-closed">
          <p className="nc-fine">That was your last question. Time to name the killer.</p>
          <button type="button" className="nc-primary" onClick={onAccuse}>
            <i className="fa-solid fa-gavel" aria-hidden="true" /> MAKE YOUR ACCUSATION
          </button>
        </div>
      ) : (
        <form
          className="nc-ask"
          onSubmit={(e) => {
            e.preventDefault();
            ask(draft);
          }}
        >
          {turns.length === 0 && !pending && (
            <div className="nc-starters" aria-label="Question ideas">
              {starters(c, suspect).map((s) => (
                <button key={s} type="button" className="nc-chip" onClick={() => setDraft(s)}>
                  {s}
                </button>
              ))}
            </div>
          )}
          <div className="nc-ask-box">
            <textarea
              ref={inputRef}
              className="nc-input nc-textarea"
              value={draft}
              maxLength={MAX}
              rows={2}
              placeholder={`Ask ${first} something…`}
              aria-label={`Your question for ${suspect.name}`}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={onKeyDown}
              disabled={Boolean(pending)}
            />
            <button type="submit" className="nc-primary nc-ask-btn" disabled={!draft.trim() || Boolean(pending)}>
              ASK
            </button>
          </div>
          <div className="nc-ask-foot">
            <QuestionMeter left={me.left} total={c.questions} />
            <span>
              {me.left} LEFT · {draft.length}/{MAX}
            </span>
          </div>
          {error && (
            <p className="nc-error" role="alert">
              {error}
            </p>
          )}
        </form>
      )}
    </div>
  );
};

export default Interrogation;
