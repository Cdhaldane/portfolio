// NIGHTCAP case files (/dashboard/nightcap). NOT an endpoint.
//
// A case is one JSON document holding the whole truth: the public case file,
// every suspect's sheet, the facts the detective can collect, and the
// solution. Claude writes it to CASE_SCHEMA; sanitizeCase() decides whether
// a draft is fit to go live; publicCase() and revealCase() are the only views
// that ever leave the server, so a suspect's secrets and the solution can't
// leak through a field someone forgot to strip.

const SUSPECT_IDS = ["A", "B", "C", "D", "E"];
const QUESTIONS = 20; // per detective per night
const ZONE = "America/Toronto";
// A party at 1 am is still playing tonight's case, so nights turn over at 4 am.
const ROLLOVER_HOURS = 4;
const FIRST_NIGHT = "2026-12-01"; // case #1

const DAY_MS = 86400000;

/** Tonight's key, YYYY-MM-DD, in Toronto with the 4 am rollover. */
function nightOf(now = Date.now()) {
  const shifted = new Date(now - ROLLOVER_HOURS * 3600000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(shifted);
}

const isNight = (v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T12:00:00Z`));

function addDays(night, n) {
  const d = new Date(`${night}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const caseNumber = (night) => Math.round((Date.parse(`${night}T12:00:00Z`) - Date.parse(`${FIRST_NIGHT}T12:00:00Z`)) / DAY_MS) + 1;

/** Killer named: 500, motive too: +250, and 10 for every question left unasked. Wrong killer: 0. */
const scoreFor = ({ solved, motiveRight, asked }) =>
  solved ? 500 + (motiveRight ? 250 : 0) + 10 * Math.max(0, QUESTIONS - asked) : 0;

// Settings rotate nightly so the cases don't all happen in the same drawing
// room. The writer gets one as a starting point, not a script.
const THEMES = [
  "a snowed-in ski lodge in the Laurentians",
  "a lighthouse on the Bay of Fundy during an autumn storm",
  "a harvest-weekend wine tasting at a Niagara vineyard",
  "the closing night of a travelling circus",
  "an ocean liner crossing the Atlantic in 1926",
  "the banquet at the end of a curling bonspiel",
  "a TV baking competition, the night before the finale",
  "an after-hours auction at an antiquarian bookshop",
  "a sleeper train crossing the Rockies",
  "a junior hockey team's end-of-season banquet",
  "a jazz club in 1950s Montreal",
  "a research station in the high Arctic",
  "the orchid show gala at a botanical garden",
  "a film-festival afterparty in a hotel penthouse",
  "a 1930s English country house on a shooting weekend",
  "a Muskoka marina on the Canada Day long weekend",
  "a twenty-year high-school reunion in a prairie town",
  "a chess tournament in a grand old railway hotel",
  "a fashion house the night before a runway show",
  "a family cottage weekend when the will is read",
  "opening night backstage at a small theatre",
  "a museum gala beside a brand-new dinosaur exhibit",
  "a sugar-shack party at the end of maple season",
  "a start-up's launch party in a converted warehouse",
  "a monastery that makes award-winning cheese",
  "a vintage car rally's overnight stop at a country inn",
  "a karaoke bar's tenth-anniversary night",
  "a small-town bakery contest for the best butter tart",
  "a Victorian seance in a Toronto mansion, with no real ghosts",
  "a 1960s radio station during an all-night telethon",
  "a houseboat party on the Ottawa River",
  "a perfume launch at a boutique hotel in Quebec City",
];

const themeFor = (night, attempt = 0) => {
  const n = caseNumber(night);
  return THEMES[(((n * 7 + attempt * 5) % THEMES.length) + THEMES.length) % THEMES.length];
};

// ---------------------------------------------------------------------------
// The schema Claude writes to (structured outputs: no length or count
// constraints in the schema itself, so sanitizeCase() enforces those).

const str = { type: "string" };
const obj = (properties) => ({
  type: "object",
  additionalProperties: false,
  required: Object.keys(properties),
  properties,
});
const list = (items) => ({ type: "array", items });

const CASE_SCHEMA = obj({
  title: str,
  tagline: str,
  setting: obj({ place: str, when: str, description: str }),
  victim: obj({ name: str, age: { type: "integer" }, role: str, description: str }),
  briefing: str,
  scene: str,
  commonKnowledge: list(str),
  suspects: list(
    obj({
      id: { type: "string", enum: SUSPECT_IDS },
      name: str,
      age: { type: "integer" },
      role: str,
      relation: str,
      look: str,
      voice: str,
      claim: str,
      truth: str,
      hiding: str,
      pressure: str,
    })
  ),
  facts: list(
    obj({
      id: str,
      text: str,
      source: { type: "string", enum: ["file", ...SUSPECT_IDS] },
      trigger: str,
      key: { type: "boolean" },
    })
  ),
  motives: list(str),
  // The story comes before the proof and timeline: written last, after a long
  // draft, it once came back empty.
  solution: obj({
    killer: { type: "string", enum: SUSPECT_IDS },
    motive: { type: "integer" },
    method: str,
    story: str,
    proof: list(obj({ fact: str, why: str })),
    timeline: list(obj({ time: str, event: str })),
  }),
});

// ---------------------------------------------------------------------------
// Validation

// Model output is plain text: control characters are stripped on purpose.
const clean = (v, max) =>
  // eslint-disable-next-line no-control-regex
  typeof v === "string" ? v.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").replace(/[ \t]+/g, " ").trim().slice(0, max) : "";
const int = (v, min, max) => (Number.isInteger(v) ? Math.min(Math.max(v, min), max) : null);

/**
 * Check a written case and normalise it. Returns { ok: true, value } or
 * { ok: false, errors } naming every problem, so a rejected draft says why.
 */
function sanitizeCase(raw) {
  const errors = [];
  const need = (cond, msg) => {
    if (!cond) errors.push(msg);
    return cond;
  };
  if (!raw || typeof raw !== "object") return { ok: false, errors: ["Not an object."] };

  const setting = raw.setting || {};
  const victim = raw.victim || {};
  const c = {
    title: clean(raw.title, 80),
    tagline: clean(raw.tagline, 160),
    setting: { place: clean(setting.place, 160), when: clean(setting.when, 160), description: clean(setting.description, 1200) },
    victim: {
      name: clean(victim.name, 60),
      age: int(victim.age, 18, 110),
      role: clean(victim.role, 160),
      description: clean(victim.description, 900),
    },
    briefing: clean(raw.briefing, 1800),
    scene: clean(raw.scene, 1400),
    commonKnowledge: (Array.isArray(raw.commonKnowledge) ? raw.commonKnowledge : []).map((s) => clean(s, 700)).filter(Boolean).slice(0, 14),
  };
  need(c.title && c.tagline, "Missing title or tagline.");
  need(c.setting.place && c.setting.when, "Missing setting.");
  need(c.victim.name && c.victim.role && c.victim.age !== null, "Missing victim details.");
  need(c.briefing && c.scene, "Missing briefing or scene.");
  need(c.commonKnowledge.length >= 2, "Too little common knowledge for the suspects to agree on.");

  const suspects = (Array.isArray(raw.suspects) ? raw.suspects : []).map((s) => ({
    id: SUSPECT_IDS.includes(s && s.id) ? s.id : null,
    name: clean(s && s.name, 80),
    age: int(s && s.age, 18, 110),
    role: clean(s && s.role, 160),
    relation: clean(s && s.relation, 300),
    look: clean(s && s.look, 400),
    voice: clean(s && s.voice, 400),
    claim: clean(s && s.claim, 1600),
    truth: clean(s && s.truth, 3000),
    hiding: clean(s && s.hiding, 1200),
    pressure: clean(s && s.pressure, 1200),
  }));
  need(suspects.length >= 4 && suspects.length <= 5, `Needs 4 or 5 suspects, got ${suspects.length}.`);
  const ids = suspects.map((s) => s.id);
  need(ids.every(Boolean) && new Set(ids).size === ids.length, "Suspect ids must be unique letters A-E.");
  suspects.forEach((s) => {
    need(s.name && s.role && s.relation && s.look && s.voice && s.claim && s.truth && s.age !== null, `Suspect ${s.id || "?"} is missing a field.`);
  });
  need(new Set(suspects.map((s) => s.name.toLowerCase())).size === suspects.length, "Two suspects share a name.");
  c.suspects = suspects;

  const sources = new Set(["file", ...ids.filter(Boolean)]);
  const facts = (Array.isArray(raw.facts) ? raw.facts : []).map((f) => ({
    id: clean(f && f.id, 8).toUpperCase(),
    text: clean(f && f.text, 700),
    source: sources.has(f && f.source) ? f.source : null,
    trigger: clean(f && f.trigger, 500),
    key: Boolean(f && f.key === true),
  }));
  need(facts.length >= 10 && facts.length <= 26, `Needs 10-26 facts, got ${facts.length}.`);
  need(facts.every((f) => /^[A-Z0-9]{1,8}$/.test(f.id)) && new Set(facts.map((f) => f.id)).size === facts.length, "Fact ids must be unique.");
  need(facts.every((f) => f.text && f.source), "Every fact needs text and a valid source.");
  need(facts.filter((f) => f.source && f.source !== "file").every((f) => f.trigger), "Every suspect fact needs a trigger.");
  const fileFacts = facts.filter((f) => f.source === "file");
  need(fileFacts.length >= 2 && fileFacts.length <= 6, `Needs 2-6 case-file facts, got ${fileFacts.length}.`);
  suspects.forEach((s) => need(facts.some((f) => f.source === s.id), `Suspect ${s.id} knows nothing.`));
  c.facts = facts;

  const motives = (Array.isArray(raw.motives) ? raw.motives : []).map((m) => clean(m, 300));
  need(motives.length === 4 && motives.every(Boolean), "Needs exactly four motives.");
  need(new Set(motives.map((m) => m.toLowerCase())).size === motives.length, "Motives repeat.");
  c.motives = motives;

  const sol = raw.solution || {};
  const factIds = new Set(facts.map((f) => f.id));
  const solution = {
    killer: ids.includes(sol.killer) ? sol.killer : null,
    motive: int(sol.motive, 0, 3),
    method: clean(sol.method, 1200),
    timeline: (Array.isArray(sol.timeline) ? sol.timeline : [])
      .map((t) => ({ time: clean(t && t.time, 60), event: clean(t && t.event, 600) }))
      .filter((t) => t.time && t.event)
      .slice(0, 24),
    proof: (Array.isArray(sol.proof) ? sol.proof : [])
      .map((p) => ({ fact: clean(p && p.fact, 8).toUpperCase(), why: clean(p && p.why, 700) }))
      .filter((p) => factIds.has(p.fact) && p.why),
    story: clean(sol.story, 4000),
  };
  need(solution.killer, "The killer isn't one of the suspects.");
  need(solution.motive !== null && sol.motive === solution.motive, "The motive index isn't 0-3.");
  need(solution.method && solution.story, "Missing method or story.");
  need(solution.timeline.length >= 4, "The timeline is too thin.");
  need(solution.proof.length >= 2, "The proof needs at least two real facts.");
  c.solution = solution;

  // Fair play: the detective must be able to prove it without the killer's help.
  const keys = facts.filter((f) => f.key);
  need(keys.length >= 3, `Needs at least 3 key facts, got ${keys.length}.`);
  need(keys.filter((f) => f.source !== solution.killer).length >= 3, "Too much of the proof depends on the killer talking.");
  need(keys.some((f) => f.source !== "file"), "The proof can't sit entirely in the case file.");

  return errors.length ? { ok: false, errors } : { ok: true, value: c };
}

// ---------------------------------------------------------------------------
// Views

const fileFactsOf = (c) => c.facts.filter((f) => f.source === "file");

/** Everything the detective sees before asking anything. No truth, no secrets. */
function publicCase(c, night) {
  return {
    night,
    number: caseNumber(night),
    title: c.title,
    tagline: c.tagline,
    setting: { ...c.setting },
    victim: { ...c.victim },
    briefing: c.briefing,
    scene: c.scene,
    suspects: c.suspects.map(({ id, name, age, role, relation, look }) => ({ id, name, age, role, relation, look })),
    file: fileFactsOf(c).map(({ id, text }) => ({ id, text, source: "file" })),
    motives: [...c.motives],
    questions: QUESTIONS,
  };
}

/** Facts by id, as the notebook shows them. Unknown ids are dropped. */
function notebookFacts(c, ids) {
  const want = new Set(ids);
  return c.facts.filter((f) => want.has(f.id) && f.source !== "file").map(({ id, text, source }) => ({ id, text, source }));
}

/** The solution, for after an accusation or once the night is over. */
function revealCase(c) {
  const byId = new Map(c.facts.map((f) => [f.id, f]));
  return {
    killer: c.solution.killer,
    motive: c.solution.motive,
    method: c.solution.method,
    timeline: c.solution.timeline.map((t) => ({ ...t })),
    proof: c.solution.proof.map((p) => ({ fact: p.fact, text: byId.get(p.fact).text, source: byId.get(p.fact).source, why: p.why })),
    story: c.solution.story,
    secrets: c.suspects.map(({ id, hiding }) => ({ id, hiding })),
    facts: c.facts.map(({ id, text, source, key }) => ({ id, text, source, key })),
  };
}

module.exports = {
  SUSPECT_IDS,
  QUESTIONS,
  THEMES,
  CASE_SCHEMA,
  nightOf,
  isNight,
  addDays,
  caseNumber,
  scoreFor,
  themeFor,
  sanitizeCase,
  publicCase,
  notebookFacts,
  revealCase,
};
