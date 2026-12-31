import { useCallback, useEffect, useRef, useState } from "react";
import { failureText, useApi } from "../session";
import { activeMembers, memberLabel } from "../members";
import "./AskPanel.css";

/*
 * The Ask tab: questions about the household's money, answered by Claude from
 * what's been uploaded (api/_lib/budget-ask.js looks things up and does the
 * sums). The conversation is only kept here, in memory: closing the page
 * forgets it.
 */

/** The little formatting an answer uses: paragraphs, "- " lists, **bold**. */
export const Answer = ({ text }) => {
  const bold = (line) =>
    line.split(/\*\*(.+?)\*\*/g).map((part, i) => (i % 2 ? <strong key={i}>{part}</strong> : part));
  const blocks = [];
  for (const raw of String(text).split("\n")) {
    const line = raw.trim();
    const item = line.match(/^(?:[-*•]|\d+\.)\s+(.*)$/);
    const last = blocks[blocks.length - 1];
    if (!line) blocks.push(null);
    else if (item && last?.list) last.list.push(item[1]);
    else if (item) blocks.push({ list: [item[1]] });
    else blocks.push({ line });
  }
  return blocks.filter(Boolean).map((b, i) =>
    b.list ? (
      <ul key={i}>
        {b.list.map((l, j) => (
          <li key={j}>{bold(l)}</li>
        ))}
      </ul>
    ) : (
      <p key={i}>{bold(b.line)}</p>
    )
  );
};

const AskPanel = ({ members, youUserId }) => {
  const api = useApi();
  const [turns, setTurns] = useState([]); // { role, content }
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [usage, setUsage] = useState(null); // { configured, monthCents }
  const endRef = useRef(null);

  const other = activeMembers(members || []).find((m) => m.userId !== youUserId);
  const examples = [
    "How much did we spend last weekend?",
    "What did we spend on groceries this month?",
    other ? `What did ${memberLabel(other, youUserId)} buy at Costco this year?` : "What are my biggest purchases this year?",
    "Is anything wrong or missing?",
  ];

  const loadUsage = useCallback(async () => {
    const { res, data } = await api("/api/budget/ask");
    if (res.ok && data) setUsage(data);
  }, [api]);
  useEffect(() => {
    loadUsage();
  }, [loadUsage]);

  useEffect(() => {
    if (!turns.length) return;
    const calm = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    endRef.current?.scrollIntoView?.({ block: "nearest", behavior: calm ? "auto" : "smooth" });
  }, [turns, busy]);

  const ask = async (question) => {
    const content = question.trim();
    if (!content || busy) return;
    const next = [...turns, { role: "user", content }];
    setTurns(next);
    setDraft("");
    setError("");
    setBusy(true);
    const reply = await api("/api/budget/ask", {
      method: "POST",
      body: JSON.stringify({ messages: next }),
    });
    setBusy(false);
    if (reply.res.ok && reply.data?.answer) {
      setTurns([...next, { role: "assistant", content: reply.data.answer }]);
      loadUsage();
    } else {
      // Put the question back so it can be sent again.
      setTurns(turns);
      setDraft(content);
      setError(failureText(reply, "Claude couldn't answer that. Try again."));
    }
  };

  if (usage && !usage.configured) {
    return <p className="bud-empty">Claude isn't connected on this server, so there's nobody to ask.</p>;
  }

  return (
    <div className="bud-panel">
      {turns.length === 0 && !busy ? (
        <div className="ask-examples">
          <h2 className="bud-h2">Ask about your spending</h2>
          {examples.map((e) => (
            <button key={e} type="button" onClick={() => ask(e)}>
              {e}
            </button>
          ))}
        </div>
      ) : (
        <ol className="ask-turns" aria-live="polite">
          {turns.map((t, i) => (
            <li key={i} className={`is-${t.role}`}>
              {t.role === "user" ? <p>{t.content}</p> : <Answer text={t.content} />}
            </li>
          ))}
          {busy && (
            <li className="is-assistant is-busy">
              <p>Looking it up…</p>
            </li>
          )}
        </ol>
      )}

      {error && (
        <p className="bud-error" role="alert">
          {error}
        </p>
      )}

      <form
        className="ask-form"
        ref={endRef}
        onSubmit={(e) => {
          e.preventDefault();
          ask(draft);
        }}
      >
        <input
          className="bud-input"
          value={draft}
          maxLength={1000}
          placeholder="How much did I spend on December 12?"
          aria-label="Your question"
          onChange={(e) => setDraft(e.target.value)}
        />
        <button type="submit" className="bud-btn bud-btn--main bud-btn--big" disabled={busy || !draft.trim()}>
          Ask
        </button>
      </form>

      <div className="ask-foot">
        {turns.length > 0 && (
          <button type="button" className="bud-link" onClick={() => setTurns([])} disabled={busy}>
            Start over
          </button>
        )}
        {usage?.monthCents > 0 && (
          <span>Claude has cost about ${(usage.monthCents / 100).toFixed(2)} US this month.</span>
        )}
      </div>
    </div>
  );
};

export default AskPanel;
