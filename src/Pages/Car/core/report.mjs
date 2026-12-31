import { FAULTS, OK, SILENT, heard } from "./carLink.mjs";
import { carById } from "./cars.mjs";
import { duration } from "./watch.mjs";

/*
 * A finished scan, as text and compared with an earlier one.
 *
 *   { carId, carName, at, voltage, simulated, label, modules: [result] }
 */

export const codes = (n) => (n === 0 ? "No codes" : n === 1 ? "1 code" : `${n} codes`);

export const stamp = (at) =>
  new Date(at).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

/** The engine lists its emission codes a second time under its own name. They count once. */
export function faultCount(r) {
  const all = r.modules.reduce((n, m) => n + m.faults.length, 0);
  const of = (id) => r.modules.find((m) => m.id === id)?.faults.map((f) => f.code) || [];
  const engine = new Set(of("01"));
  return all - of("OBD").filter((code) => engine.has(code)).length;
}
export const answered = (r) => r.modules.filter(heard).length;

/** Why most of the car stayed silent, when the wiring explains it, or null. Only a scan that tried the K-line can tell. */
export function wiringNote(r) {
  const { farPin } = carById(r.carId);
  if (!farPin || r.simulated) return null;
  const far = r.modules.filter((m) => !farPin.near.includes(m.id));
  if (r.lead) return far.every((m) => m.state === SILENT) ? farPin.lead : null;
  const tried = far.length > 1 && far.every((m) => m.state === SILENT) && far.some((m) => /K-line/.test(m.message || ""));
  return tried && r.modules.some((m) => m.state !== SILENT) ? farPin.text : null;
}

/** What changed between two scans. A module that was silent in either one proves nothing. */
export function diffScans(before, after) {
  const ids = (r) => new Set(r.modules.filter(heard).map((m) => m.id));
  const [a, b] = [ids(before), ids(after)];
  const inBoth = (id) => a.has(id) && b.has(id);
  const nameOf = (id) => [...after.modules, ...before.modules].find((m) => m.id === id).name;
  const list = (r) => new Set(r.modules.filter((m) => inBoth(m.id)).flatMap((m) => m.faults.map((f) => `${nameOf(m.id)} ${f.code}`)));
  const [was, is] = [list(before), list(after)];
  return {
    added: [...is].filter((c) => !was.has(c)).sort(),
    gone: [...was].filter((c) => !is.has(c)).sort(),
    notComparable: [...new Set([...a, ...b])].filter((id) => !inBoth(id)).map(nameOf).sort(),
  };
}

const SIMULATED = "*** SIMULATED DATA, NOT FROM A CAR ***";

const STATE = { [OK]: () => "no codes", [FAULTS]: (m) => `${m.faults.length} code(s)`, [SILENT]: () => "no answer" };

export function reportText(r, previous = null) {
  const out = [];
  if (r.simulated) out.push(SIMULATED);
  out.push(`${r.carName}, ${stamp(r.at)}${r.label ? `, ${r.label}` : ""}`);
  if (r.voltage != null) out.push(`Voltage at the OBD plug: ${r.voltage.toFixed(1)} V`);
  out.push(`${answered(r)} of ${r.modules.length} modules answered, ${faultCount(r)} codes`);
  const wiring = wiringNote(r);
  if (wiring) out.push("", wiring);
  for (const m of r.modules) {
    out.push("", `${m.id} ${m.name}: ${STATE[m.state]?.(m) || "problem"}`);
    if (m.ident) out.push(`   ${m.ident}`);
    if (m.route) out.push(`   via ${m.route}`);
    if (m.message) out.push(`   ${m.message}`);
    if (m.trace?.length) out.push("   What it said:", ...m.trace.map((line) => `      ${line}`));
    for (const f of m.faults) out.push(`   ${f.code}  ${f.text}`, `      ${f.status}  [${f.raw}]`);
  }
  if (previous) {
    const d = diffScans(previous, r);
    out.push("", `Compared with ${stamp(previous.at)}`);
    out.push(`   new: ${d.added.join(", ") || "none"}`, `   gone: ${d.gone.join(", ") || "none"}`);
    if (d.notComparable.length) out.push(`   not comparable (silent in one scan): ${d.notComparable.join(", ")}`);
  }
  return `${out.join("\n")}\n`;
}

/** What a watched drive showed, as text. */
export function watchText(car, w) {
  const out = [];
  if (w.simulated) out.push(SIMULATED);
  out.push(`${car.name}: dropout log, ${duration(w.elapsedMs)}`);
  if (w.verdict) out.push(w.verdict);
  out.push("", ...w.events.map((e) => `${duration(e.elapsedMs)}  ${e.text}`));
  for (const d of w.drops) {
    out.push("", `Read at ${duration(d.elapsedMs)} while ${d.gone.map((id) => w.names[id] || id).join(", ")} did not answer:`);
    for (const m of d.results) {
      out.push(`  ${m.id} ${m.name}: ${m.state === SILENT ? "no answer" : codes(m.faults.length)}`);
      out.push(...m.faults.map((f) => `     ${f.code}  ${f.text} (${f.status})`));
    }
  }
  return `${out.join("\n")}\n`;
}
