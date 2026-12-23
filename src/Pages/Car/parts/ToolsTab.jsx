import { useEffect, useState, useSyncExternalStore } from "react";
import { hex, hex3 } from "../core/bytes.mjs";
import { broadcastSpeeds } from "../core/verdicts.mjs";
import Explore from "./Explore";
import Lookup from "./Lookup";
import { Button, Panel, Progress, Row, shareText, useGarage, useGarageState, useRunning } from "./bits";

/* For when something doesn't answer: searching, listening, typing requests, and the log of it all. */

function describeHeard(heard) {
  if (!heard.length) return "Silence";
  const lines = heard.map(([id, frames]) => `${hex3(id)}  ×${frames.length}  ${hex(frames[frames.length - 1].data).replace(/(..)(?=.)/g, "$1 ")}`);
  const wheels = heard.find(([id]) => id === 0x4a0);
  const speeds = wheels && broadcastSpeeds(wheels[1][wheels[1].length - 1].data);
  if (speeds) lines.push("", "4A0 as VW wheel speeds (a guess):", `${speeds.map((v) => v.toFixed(1)).join("  ")} km/h`);
  return lines.join("\n");
}

const Recordings = () => {
  const garage = useGarage();
  const version = useGarageState("files");
  const [list, setList] = useState([]);
  const [changes, setChanges] = useState(0);

  useEffect(() => {
    let here = true;
    garage.store.recordings().then((found) => here && setList(found));
    return () => {
      here = false;
    };
  }, [garage, version, changes]);

  if (!list.length) return null;
  return (
    <>
      <h2 className="tb-heading">Recordings</h2>
      <ul className="tb-files">
        {list.map((f) => (
          <li key={f.name} className="tb-panel">
            <span>
              <b className="tb-mono">{f.name}</b>
              <small>{Math.ceil(f.text.length / 1024)} KB</small>
            </span>
            <Button kind="text" onClick={() => shareText(f.name, f.text)}>
              Share
            </Button>
            <Button kind="text" className="is-quiet" onClick={() => garage.store.deleteRecording(f.name).then(() => setChanges((n) => n + 1))}>
              Delete
            </Button>
          </li>
        ))}
      </ul>
    </>
  );
};

const Log = () => {
  const garage = useGarage();
  const { log } = garage;
  useSyncExternalStore(log.subscribe, () => log.version);
  const tail = log.tail(8);
  const share = () => {
    const { conn, car } = garage.state;
    const head = `TwoBay web, ${car.name}, ${conn.state === "on" ? conn.adapter : "not connected"}${conn.simulated ? ", SIMULATED" : ""}\n`;
    shareText("twobay-session.txt", head + log.text());
  };
  return (
    <Panel>
      <h2>Session log</h2>
      <p className="tb-muted">Everything the page and the adapter said to each other. If something doesn't work, share this: it shows why.</p>
      {tail.length > 0 && <pre className="tb-log">{tail.join("\n")}</pre>}
      <Row>
        <Button kind="main" disabled={!tail.length} onClick={share}>
          Share log
        </Button>
        <Button disabled={!tail.length} onClick={() => log.clear()}>
          Empty it
        </Button>
      </Row>
    </Panel>
  );
};

const ToolsTab = () => {
  const garage = useGarage();
  const car = useGarageState("car");
  const conn = useGarageState("conn");
  const extra = useGarageState("extra");
  const { working, result } = useGarageState("tool");
  const running = useRunning();
  const [line, setLine] = useState("");
  const free = conn.state === "on" && running === null;

  const send = (e) => {
    e.preventDefault();
    if (!free || !line.trim()) return;
    garage.terminal(line.trim());
    setLine("");
  };

  return (
    <>
      <header className="tb-title">
        <h1>Tools</h1>
      </header>
      {working && (
        <Panel>
          <p className="tb-muted" role="status">
            {working}
          </p>
          <Progress label={working} />
          <Button onClick={() => garage.stop()}>Stop</Button>
        </Panel>
      )}
      {result && <pre className="tb-panel tb-result">{result}</pre>}

      <Lookup />

      <Panel>
        <h2>Find more modules</h2>
        <p className="tb-muted">
          {car.id === "golf"
            ? "Asks the remaining diagnostic addresses who is there, for example the KESSY unit. Parked only, about a minute."
            : "Asks the remaining diagnostic addresses who is there. Use it if the scan can't find the brake unit. Parked only, engine off, about two minutes. Warning lights may flash."}
        </p>
        {extra.length > 0 && <p className="tb-muted">Found so far: {extra.map((m) => m.name).join(", ")}</p>}
        <Button disabled={!free} onClick={() => garage.findUnits()}>
          Search
        </Button>
      </Panel>

      <Explore free={free} />

      <Panel>
        <h2>Listen to the car</h2>
        <p className="tb-muted">Shows what the car sends to the OBD plug by itself. Nothing is sent. Most cars with a gateway send nothing here.</p>
        <Button disabled={!free} onClick={() => garage.listen(describeHeard)}>
          Listen for 5 seconds
        </Button>
      </Panel>

      <Panel>
        <h2>Terminal</h2>
        <p className="tb-muted">
          Read requests in hex, such as 0105 or 22F187. They go to the engine until you name another module: ATSH713 is the Golf's brake unit. Anything that writes to the car is blocked here.
        </p>
        <form className="tb-row" onSubmit={send}>
          <input
            className="tb-input"
            value={line}
            onChange={(e) => setLine(e.target.value)}
            placeholder="ATRV"
            aria-label="Request"
            autoCapitalize="characters"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="send"
            disabled={conn.state !== "on"}
          />
          <Button type="submit" disabled={!free || !line.trim()}>
            Send
          </Button>
        </form>
      </Panel>

      <Log />
      <Recordings />

      <h2 className="tb-heading">About</h2>
      <p className="tb-muted">
        By itself TwoBay only reads. Clearing codes, coding, resets and tests start when you confirm them, one at a time. Scans, backups and recordings stay in this browser; nothing is uploaded.
      </p>
      <p className="tb-muted">
        Fault texts and module addresses: <a href="https://github.com/SenseiIssei/Caruspex">Caruspex</a> (MIT). Golf identifiers: <a href="https://github.com/OBDb">OBDb</a> (
        <a href="https://creativecommons.org/licenses/by-sa/4.0/">CC BY-SA 4.0</a>), rewritten and shortened. Engine and gearbox values: worked out by <a href="https://github.com/Switchleg1/SimosTools">SimosTools</a> and{" "}
        <a href="https://github.com/bri3d/MQBSimosLogVariables">MQBSimosLogVariables</a>. Service numbers: the documentation of <a href="https://carport-obd.com/en/wiki">CarPort</a>. Output tests of older modules:{" "}
        <a href="https://github.com/gmenounos/kw1281test">kw1281test</a> (MIT). It is a hobby tool, not a replacement for checking brakes and steering on the car itself.
      </p>
    </>
  );
};

export default ToolsTab;
