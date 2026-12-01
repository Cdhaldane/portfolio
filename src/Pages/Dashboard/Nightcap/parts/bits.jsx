import React from "react";

/* Small shared pieces: suspect colours and monograms, facts, dates. */

const HUES = ["#ffb347", "#ff5c7a", "#5ce1ff", "#a58bff", "#7dffb0"];

export const suspectHue = (c, id) => HUES[Math.max(0, c.suspects.findIndex((s) => s.id === id)) % HUES.length];
export const suspectOf = (c, id) => c.suspects.find((s) => s.id === id) || null;
export const firstName = (name) => String(name || "").split(" ")[0];

/** First and last name's first letters: "Henrietta 'Hattie' Lark" is HL. */
export const initials = (name) => {
  const words = String(name || "")
    .split(/\s+/)
    .map((w) => w.replace(/[^\p{L}]/gu, ""))
    .filter(Boolean);
  if (!words.length) return "?";
  return (words[0][0] + (words.length > 1 ? words[words.length - 1][0] : "")).toUpperCase();
};

export const caseLabel = (number) => `CASE ${String(number).padStart(3, "0")}`;

export const nightLabel = (night) =>
  new Date(`${night}T12:00:00Z`)
    .toLocaleDateString("en-CA", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" })
    .toUpperCase();

/** F2 before F10: fact ids sort by their number. */
export const byFactId = (a, b) => Number(a.id.replace(/\D/g, "")) - Number(b.id.replace(/\D/g, ""));

export const Monogram = ({ c, id, size = "md" }) => {
  const s = suspectOf(c, id);
  return (
    <span className={`nc-mono nc-mono--${size}`} style={{ "--hue": suspectHue(c, id) }} aria-hidden="true">
      {s ? initials(s.name) : "?"}
    </span>
  );
};

/** One notebook line: who it came from, then the fact in the detective's hand. */
export const FactLine = ({ c, fact, fresh = false, mark = null }) => (
  <li className={`nc-fact ${fresh ? "is-fresh" : ""}`}>
    {fact.source === "file" ? (
      <span className="nc-fact-src nc-fact-src--file" aria-label="From the case file">
        FILE
      </span>
    ) : (
      <span className="nc-fact-src" aria-label={`From ${suspectOf(c, fact.source)?.name || "a suspect"}`}>
        <Monogram c={c} id={fact.source} size="sm" />
      </span>
    )}
    <span className="nc-fact-text">{fact.text}</span>
    {mark}
  </li>
);

export const Paragraphs = ({ text, className }) =>
  String(text || "")
    .split(/\n{2,}/)
    .filter(Boolean)
    .map((p, i) => (
      <p key={i} className={className}>
        {p}
      </p>
    ));
