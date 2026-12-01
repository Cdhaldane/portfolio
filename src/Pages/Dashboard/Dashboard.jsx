import React from "react";
import { Link } from "react-router-dom";
import "./Dashboard.css";

/*
 * Hidden ops console — a private directory of small projects hosted under the
 * one personal domain. Reachable at /dashboard, unlinked from public nav.
 * Add a node here as each project comes online.
 */
const NODES = [
  {
    id: "imposter",
    name: "Word Imposter",
    tag: "PARTY · LOCAL",
    icon: "fa-user-secret",
    desc: "Pass-the-phone social deduction. Pick a category, deal secret roles, hunt the imposter.",
    to: "/dashboard/imposter",
    status: "online",
  },
  {
    id: "crossword",
    name: "Mini Crossword",
    tag: "PUZZLE · DAILY",
    icon: "fa-table-cells",
    desc: "A new 5×5 mini every day, NYT-style. Beat the clock, fill the grid, come back tomorrow.",
    to: "/dashboard/crossword",
    status: "online",
  },
  {
    id: "wavelength",
    name: "Wavelength",
    tag: "PARTY · LOCAL",
    icon: "fa-wave-square",
    desc: "Telepathy on a dial. The psychic clues a hidden target; the team turns the spectrum to match.",
    to: "/dashboard/wavelength",
    status: "online",
  },
  {
    id: "fishbowl",
    name: "Fishbowl",
    tag: "PARTY · LOCAL",
    icon: "fa-comments",
    desc: "One bowl, three rounds — describe, one word, charades. Two teams race the clock to clear it.",
    to: "/dashboard/fishbowl",
    status: "online",
  },
  {
    id: "charades",
    name: "Charades",
    tag: "PARTY · LOCAL",
    icon: "fa-masks-theater",
    desc: "Pass the phone, act it out. 520 cards across 13 decks, 2-4 teams, a turn clock and the classic signals.",
    to: "/dashboard/charades",
    status: "online",
  },
  {
    id: "nightcap",
    name: "Nightcap",
    tag: "MYSTERY · NIGHTLY",
    icon: "fa-magnifying-glass",
    desc: "A new murder every night, written by Claude. Question the suspects, fill your notebook, and name the killer in 20 questions.",
    to: "/dashboard/nightcap",
    status: "online",
  },
  {
    id: "reckoning",
    name: "Dead Reckoning",
    tag: "TRIVIA · DAILY",
    icon: "fa-map-location-dot",
    desc: "Two pins on a map — a birth and a death. Name the famous life between them. 3 dossiers a day, global leaderboard.",
    to: "/dashboard/reckoning",
    status: "online",
  },
  {
    id: "jeopardrink",
    name: "Jeopardrink!",
    tag: "PARTY · PHONES",
    icon: "fa-champagne-glasses",
    desc: "Jeopardy, but every wrong answer costs a sip. You host and read the clues; friends buzz in from their phones.",
    to: "/dashboard/jeopardrink",
    status: "online",
  },
  {
    id: "top5",
    name: "Top 5 Things",
    tag: "PERSONAL · CARD SET",
    icon: "fa-clone",
    desc: "My top fives (movies, food, games and more) sealed as booster packs. Rip one open, count down, pull the legendary holo.",
    to: "/dashboard/top5",
    status: "online",
    // Warm the route chunk on hover/focus so the hard cut never waits.
    prefetch: () => import("./TopFive/TopFive"),
  },
];

const warm = (node) => {
  node.prefetch?.().catch(() => {
    /* offline or blocked: the route still loads on click */
  });
};

const Dashboard = () => {
  const online = NODES.filter((n) => n.status === "online").length;

  return (
    <div className="dash">
      <div className="dash-scan" aria-hidden="true" />
      <div className="dash-grid-bg" aria-hidden="true" />

      <div className="dash-inner">
        <header className="dash-head">
          <div className="dash-head-main">
            <span className="dash-kicker">
              <span className="dash-led" /> PRIVATE NODE · ACCESS GRANTED
            </span>
            <h1 className="dash-title">
              OPS<span>{"//"}</span>CONSOLE
            </h1>
            <p className="dash-sub">
              Personal directory of small projects. Internal use only.
            </p>
          </div>
          <Link to="/" className="dash-exit">
            <i className="fa-solid fa-power-off" />
            <span>EXIT</span>
          </Link>
        </header>

        <div className="dash-stats">
          <div className="dash-stat">
            <span className="dash-stat-val">{NODES.length}</span>
            <span className="dash-stat-label">NODES</span>
          </div>
          <div className="dash-stat">
            <span className="dash-stat-val dash-stat-val--green">{online}</span>
            <span className="dash-stat-label">ONLINE</span>
          </div>
          <div className="dash-stat">
            <span className="dash-stat-val">v0.1</span>
            <span className="dash-stat-label">BUILD</span>
          </div>
        </div>

        <section className="dash-nodes">
          {NODES.map((n) => (
            <Link
              key={n.id}
              to={n.to}
              className="dash-node"
              onPointerEnter={n.prefetch ? () => warm(n) : undefined}
              onFocus={n.prefetch ? () => warm(n) : undefined}
            >
              <span className="dash-node-corner dash-node-corner--tl" />
              <span className="dash-node-corner dash-node-corner--br" />

              <div className="dash-node-top">
                <span className="dash-node-icon">
                  <i className={`fa-solid ${n.icon}`} />
                </span>
                <span className={`dash-node-status status-${n.status}`}>
                  <span className="dash-led dash-led--green" /> {n.status}
                </span>
              </div>

              <h2 className="dash-node-name">{n.name}</h2>
              <span className="dash-node-tag">{n.tag}</span>
              <p className="dash-node-desc">{n.desc}</p>

              <span className="dash-node-launch">
                LAUNCH <i className="fa-solid fa-angles-right" />
              </span>
            </Link>
          ))}

          {/* Empty slot placeholders — more projects dock here over time. */}
          <div className="dash-node dash-node--empty" aria-hidden="true">
            <i className="fa-solid fa-plus" />
            <span>SLOT OPEN</span>
          </div>
        </section>

        <footer className="dash-foot">
          <span>CHARLIE HALDANE</span>
          <span className="dash-foot-mono">{`// ${NODES.length} module(s) mounted`}</span>
        </footer>
      </div>
    </div>
  );
};

export default Dashboard;
