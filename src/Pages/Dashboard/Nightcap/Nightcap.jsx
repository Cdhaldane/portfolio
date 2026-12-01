import React, { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api, clearCreds, loadCreds, saveCreds } from "./api";
import { BoardActions, Briefing, CaseHeader, Notebook, SignIn, Suspects } from "./parts/Board";
import Interrogation from "./parts/Interrogation";
import Accuse from "./parts/Accuse";
import Solution from "./parts/Solution";
import { Archive, ClosedCase } from "./parts/Archive";
import { caseLabel, nightLabel } from "./parts/bits";
import "./Nightcap.css";

/*
 * NIGHTCAP — a new murder every night. Claude writes the case a few nights
 * ahead and plays every suspect; the detective reads the file, spends 20
 * questions, and gets one accusation. The rules and the truth live on the
 * server (api/_lib/mystery-*.js); this page only ever sees the case file,
 * its own interviews, and the solution once it has accused.
 */

const Frame = ({ subtitle, left, total, scrollRef, children }) => (
  <div className="nc" ref={scrollRef}>
    <div className="nc-rain" aria-hidden="true" />
    <div className="nc-shell">
      <div className="nc-grain" aria-hidden="true" />
      <header className="nc-titlebar">
        <Link to="/dashboard" className="nc-icon-btn" aria-label="Back to dashboard">
          <i className="fa-solid fa-chevron-left" />
        </Link>
        <div className="nc-titlebar-text">
          <h1>NIGHTCAP</h1>
          <span>{subtitle}</span>
        </div>
        {left !== null && (
          <span className="nc-left" aria-label={`${left} of ${total} questions left`}>
            <strong>{left}</strong>
            <em>LEFT</em>
          </span>
        )}
      </header>
      <div className="nc-body">{children}</div>
    </div>
  </div>
);

const Nightcap = () => {
  const [load, setLoad] = useState({ status: "loading" });
  const [night, setNight] = useState(null); // { night, source, case }
  const [me, setMe] = useState(null);
  const [view, setView] = useState({ name: "file" });
  const [fresh, setFresh] = useState([]);
  const [board, setBoard] = useState(null);
  const credsRef = useRef(loadCreds());
  const scrollRef = useRef(null);

  const fetchTonight = useCallback(async () => {
    setLoad({ status: "loading" });
    try {
      const d = await api.tonight(credsRef.current);
      setNight({ night: d.night, source: d.source, case: d.case });
      if (d.player) {
        setMe(d.player);
      } else {
        setMe(null);
        // Yesterday's detective, or a secret the server doesn't know: start fresh.
        if (credsRef.current) {
          clearCreds();
          credsRef.current = null;
        }
      }
      setLoad({ status: "ready" });
    } catch (e) {
      setLoad({ status: "error", error: e.message });
    }
  }, []);

  useEffect(() => {
    fetchTonight();
  }, [fetchTonight]);

  const go = useCallback((next) => {
    setView(next);
    const el = scrollRef.current;
    if (el && typeof el.scrollTo === "function") el.scrollTo({ top: 0 });
  }, []);

  const join = async (name) => {
    const r = await api.join(name);
    credsRef.current = r.player;
    saveCreds(r.player);
    setMe(r.state);
  };

  const ask = async (suspect, question) => {
    const r = await api.ask(credsRef.current, suspect, question);
    setFresh(r.fresh.map((f) => f.id));
    setMe((m) => ({ ...m, asked: r.asked, left: r.left, notebook: r.notebook, turns: [...m.turns, r.turn] }));
  };

  const accuse = async (suspect, motive) => {
    const r = await api.accuse(credsRef.current, suspect, motive);
    setMe((m) => ({ ...m, verdict: r.verdict, solution: r.solution }));
    setBoard(r.board);
    go({ name: "solution" });
  };

  const openSolution = async () => {
    go({ name: "solution" });
    try {
      setBoard((await api.board(night.night)).entries);
    } catch {
      setBoard([]);
    }
  };

  if (load.status !== "ready") {
    return (
      <Frame subtitle="THE NIGHT DESK" left={null} scrollRef={scrollRef}>
        {load.status === "loading" ? (
          <p className="nc-loading">
            <span className="nc-loading-bar" aria-hidden="true" />
            Pulling tonight's file…
          </p>
        ) : (
          <div className="nc-panel nc-down" role="alert">
            <p>{load.error}</p>
            <button type="button" className="nc-ghost" onClick={fetchTonight}>
              <i className="fa-solid fa-rotate" aria-hidden="true" /> TRY AGAIN
            </button>
          </div>
        )}
      </Frame>
    );
  }

  const c = night.case;
  const subtitle = `${caseLabel(c.number)} · ${nightLabel(c.night)}`;
  const left = me && !me.verdict ? me.left : null;
  let body;

  switch (view.name) {
    case "suspect": {
      const suspect = c.suspects.find((s) => s.id === view.id);
      body = (
        <Interrogation
          c={c}
          suspect={suspect}
          me={me}
          onAsk={ask}
          onBack={() => go({ name: "file" })}
          onAccuse={() => go({ name: "accuse" })}
        />
      );
      break;
    }
    case "accuse":
      body = <Accuse c={c} me={me} onAccuse={accuse} onBack={() => go({ name: "file" })} />;
      break;
    case "solution":
      body = (
        <Solution
          c={c}
          me={me}
          board={board}
          onBack={() => go({ name: "file" })}
          onArchive={() => go({ name: "archive" })}
        />
      );
      break;
    case "archive":
      body = <Archive onOpen={(n) => go({ name: "closed", night: n })} onBack={() => go({ name: "file" })} />;
      break;
    case "closed":
      body = <ClosedCase night={view.night} onBack={() => go({ name: "archive" })} />;
      break;
    default:
      body = (
        <>
          <CaseHeader c={c} source={night.source} />
          <Briefing c={c} />
          {!me && <SignIn onJoin={join} questions={c.questions} />}
          <Suspects c={c} me={me} onPick={(id) => go({ name: "suspect", id })} />
          <Notebook c={c} me={me} fresh={fresh} />
          <BoardActions
            me={me}
            onAccuse={() => go({ name: "accuse" })}
            onSolution={openSolution}
            onArchive={() => go({ name: "archive" })}
          />
        </>
      );
  }

  return (
    <Frame subtitle={subtitle} left={left} total={c.questions} scrollRef={scrollRef}>
      {body}
    </Frame>
  );
};

export default Nightcap;
