import { createContext, useContext, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { FAULTS, OK, PROBLEM } from "../core/carLink.mjs";
import { codes, stamp } from "../core/report.mjs";
import { JobIcon } from "./cluster";

/* Small shared pieces: the engine's hook, panels, buttons, the bus and its nodes. */

export const GarageContext = createContext(null);
export const useGarage = () => useContext(GarageContext);

/** One part of the engine's state, such as "scan" or "watch". */
export function useGarageState(part) {
  const garage = useGarage();
  return useSyncExternalStore(garage.subscribe, () => garage.state[part]);
}

/** Which job is running right now, or null. */
export function useRunning() {
  const garage = useGarage();
  return useSyncExternalStore(garage.subscribe, () => garage.running);
}

export const Panel = ({ tone, className = "", children }) => (
  <section className={`tb-panel ${tone ? `is-${tone}` : ""} ${className}`}>{children}</section>
);

const Chevron = () => (
  <svg className="tb-chevron" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M9 5l7 7-7 7" />
  </svg>
);

/** A panel that leads somewhere, to a job with its icon. */
export const LinkPanel = ({ title, text, job, onClick, ...rest }) => (
  <button type="button" className="tb-panel tb-link" onClick={onClick} {...rest}>
    <JobIcon job={job} />
    <span>
      <strong>{title}</strong>
      <small>{text}</small>
    </span>
    <Chevron />
  </button>
);

/** The head of a panel that opens: its arrow turns with it. */
export const Opener = ({ open, onToggle, className = "", children }) => (
  <button type="button" className={`tb-opener ${className}`} aria-expanded={open} onClick={onToggle}>
    {children}
    <Chevron />
  </button>
);

/** @param kind main | side | danger | text */
export const Button = ({ kind = "side", className = "", ...rest }) => <button type="button" className={`tb-btn is-${kind} ${className}`} {...rest} />;

export const Row = ({ children }) => <div className="tb-row">{children}</div>;

/** State is told by the shape as well as by the colour. */
export const Node = ({ state }) => <i className={`tb-node is-${state}`} aria-hidden="true" />;

export const Notice = ({ tone = "warn", children }) => (
  <div className={`tb-notice is-${tone}`}>
    <Node state={tone === "bad" ? "bad" : "warn"} />
    <p>{children}</p>
  </div>
);

export const Progress = ({ value = null, label }) => (
  <div
    className={`tb-progress ${value === null ? "is-open" : ""}`}
    role="progressbar"
    aria-label={label}
    aria-valuemin={0}
    aria-valuemax={100}
    aria-valuenow={value === null ? undefined : Math.round(value * 100)}
  >
    <i style={value === null ? undefined : { "--p": value }} />
  </div>
);

export const Facts = ({ children }) => <dl className="tb-facts">{children}</dl>;
export const Fact = ({ label, value, bad = false }) => (
  <div className={bad ? "is-bad" : ""}>
    <dt>{label}</dt>
    <dd>{value}</dd>
  </div>
);

export const Steps = ({ children }) => (
  <ol className="tb-steps">
    {children.map((s) => (
      <li key={s}>{s}</li>
    ))}
  </ol>
);

/** What a running job says, with a bar, and optionally a way out. */
export const Working = ({ text, value = null, onStop }) => (
  <Panel>
    <p className="tb-muted" role="status">
      {text}
    </p>
    <Progress value={value} label={text} />
    {onStop && (
      <Button kind="danger" onClick={onStop}>
        Stop
      </Button>
    )}
  </Panel>
);

/** @param options [value, text] */
export const Select = ({ label, value, onChange, options }) => (
  <select className="tb-input" aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
    {options.map(([v, text]) => (
      <option key={v} value={v}>
        {text}
      </option>
    ))}
  </select>
);

export const Verdict = ({ verdict: v }) => {
  const tone = v.good === true ? "good" : v.good === false ? "bad" : "warn";
  return (
    <Panel key={v.title} tone={tone} className="tb-verdict">
      <h3>
        <Node state={tone} />
        {v.title}
      </h3>
      <p>{v.text}</p>
    </Panel>
  );
};

/** A line through the last readings, scaled to what they span. The numbers stand beside it. */
export const Sparkline = ({ values, minSpan = 0 }) => {
  if (values.length < 2) return <div className="tb-spark" aria-hidden="true" />;
  let low = Math.min(...values);
  let high = Math.max(...values);
  if (high - low < minSpan) {
    const middle = (high + low) / 2;
    low = middle - minSpan / 2;
    high = middle + minSpan / 2;
  }
  const span = high - low || 1;
  const points = values.map((v, i) => `${((100 * i) / (values.length - 1)).toFixed(2)},${(30 - (28 * (v - low)) / span).toFixed(2)}`);
  return (
    <svg className="tb-spark" viewBox="0 0 100 32" preserveAspectRatio="none" aria-hidden="true">
      <polyline points={points.join(" ")} />
    </svg>
  );
};

// --- The bus ----------------------------------------------------------------------------------

/** What a module result looks like on the bus. */
export const nodeOf = (m) => {
  if (m.state === FAULTS) return m.faults.some((f) => f.active) ? "bad" : "warn";
  return m.state === OK ? "good" : m.state === PROBLEM ? "warn" : "silent";
};

const twist = (phase) => {
  const points = [];
  for (let x = 0; x <= 400; x += 5) points.push(`${x},${(10 + 5 * Math.sin((x / 400) * Math.PI * 24 + phase)).toFixed(1)}`);
  return points.join(" ");
};
const WIRES = [twist(0), twist(Math.PI)];

/**
 * The car's data bus: a twisted pair with every module on it.
 *
 * @param units [{ id, state }]: good, warn, bad, silent or waiting
 */
export const Bus = ({ units, busy = false, label }) => (
  <div className={`tb-bus ${busy ? "is-busy" : ""}`} role="img" aria-label={label}>
    <svg viewBox="0 0 400 20" preserveAspectRatio="none">
      {WIRES.map((points) => (
        <polyline key={points} points={points} />
      ))}
    </svg>
    {busy && (
      <span className="tb-bus-pulse">
        <i />
      </span>
    )}
    <ol>
      {units.map((u, i) => (
        <li key={u.id} className={`is-${u.state}`} style={{ "--i": i }}>
          <Node state={u.state} />
          <span>{u.id}</span>
        </li>
      ))}
    </ol>
  </div>
);

// --- Over the page ----------------------------------------------------------------------------

/** A sheet from the bottom edge. Closes with Escape, the backdrop or its own buttons. */
export const Sheet = ({ title, onClose, alert = false, children }) => {
  const box = useRef(null);
  const id = useId();
  const close = useRef(onClose);
  close.current = onClose;
  const garage = useGarage();
  const { id: carId } = garage.state.car;

  useEffect(() => {
    const before = document.activeElement;
    const inside = () => [...box.current.querySelectorAll("button, input, [tabindex='0']")].filter((e) => !e.disabled);
    (box.current.querySelector("[data-first]") || box.current).focus();
    const onKey = (e) => {
      if (e.key === "Escape") close.current();
      if (e.key !== "Tab") return;
      const list = inside();
      const edge = e.shiftKey ? list[0] : list[list.length - 1];
      if (document.activeElement === edge || document.activeElement === box.current) {
        e.preventDefault();
        (e.shiftKey ? list[list.length - 1] : list[0])?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      before?.focus?.();
    };
  }, []);

  return createPortal(
    <div className="tb-over" data-car={carId}>
      <div className="tb-backdrop" onClick={onClose} />
      <div ref={box} className="tb-sheet" role={alert ? "alertdialog" : "dialog"} aria-modal="true" aria-labelledby={id} tabIndex={-1}>
        <h2 id={id}>{title}</h2>
        {children}
      </div>
    </div>,
    document.body,
  );
};

/** Asks before something changes the car. */
export const Confirm = ({ title, go, kind = "main", disabled = false, onGo, onClose, stay = "Cancel", children }) => (
  <Sheet title={title} onClose={onClose} alert>
    {children}
    <Row>
      <Button data-first onClick={onClose}>
        {stay}
      </Button>
      <Button
        kind={kind}
        disabled={disabled}
        onClick={() => {
          onClose();
          onGo();
        }}
      >
        {go}
      </Button>
    </Row>
  </Sheet>
);

/** Every way to clear codes goes through this. */
export const ConfirmClear = ({ modules, onClose, onClear }) => {
  const found = [...new Set(modules.flatMap((m) => m.faults.map((f) => f.code)))];
  return (
    <Confirm title={`Clear ${codes(found.length)}?`} stay="Keep them" go="Clear" kind="danger" onGo={onClear} onClose={onClose}>
      <p>
        {modules.map((m) => m.name).join(", ")}: <span className="tb-mono">{found.join(", ")}</span>
      </p>
      <p className="tb-muted">
        The scan stays saved, but the car forgets the codes, including clues about when they happened. Real faults come back.
        {modules.some((m) => m.id === "OBD") && " The emission self-tests start over."}
      </p>
    </Confirm>
  );
};

/** "3 Dec 2026, 14:20 · 15 of 17 modules answered · brakes" */
export const scanLine = (r, answered) => [stamp(r.at), `${answered} of ${r.modules.length} modules answered`, r.label].filter(Boolean).join(" · ");

/** Puts text on the clipboard. Returns whether that worked. */
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Not allowed or not there, as in some app views: the old way needs a selected field.
    const field = Object.assign(document.createElement("textarea"), { value: text, readOnly: true });
    field.style.cssText = "position:fixed;top:0;opacity:0";
    const before = document.activeElement;
    document.body.append(field);
    try {
      field.focus({ preventScroll: true });
      field.select();
      return document.execCommand("copy");
    } catch {
      return false;
    } finally {
      field.remove();
      before?.focus?.({ preventScroll: true });
    }
  }
}

/** Says on itself for two seconds how it went. @param text gets the text once it is needed */
export const CopyButton = ({ text, label = "Copy", ...rest }) => {
  const [said, setSaid] = useState(null);
  useEffect(() => {
    if (!said) return undefined;
    const timer = setTimeout(() => setSaid(null), 2000);
    return () => clearTimeout(timer);
  }, [said]);
  return (
    <Button {...rest} onClick={async () => setSaid({ ok: await copyText(text()) })}>
      <span aria-live="polite">{!said ? label : said.ok ? "Copied" : "Failed"}</span>
    </Button>
  );
};

/** The session log, under what it takes to make sense of it. */
export const logText = ({ state: { conn, car }, log }) =>
  [
    `TwoBay web, ${car.name}, ${conn.state === "on" ? conn.adapter : "not connected"}${conn.simulated ? ", SIMULATED" : ""}`,
    navigator.userAgent,
    log.text(),
  ].join("\n");

/** Hands a text file to the phone's share menu, or downloads it where there is none. */
export async function shareText(name, text) {
  const file = new File([text], name, { type: name.endsWith(".csv") ? "text/csv" : "text/plain" });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return;
    } catch (e) {
      if (e.name === "AbortError") return; // closed without sharing
    }
  }
  const url = URL.createObjectURL(file);
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
