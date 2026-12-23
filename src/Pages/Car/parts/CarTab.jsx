import { useState } from "react";
import { CARS } from "../core/cars.mjs";
import { answered, codes, faultCount } from "../core/report.mjs";
import { hasBluetooth, pickAdapter } from "../link/ble.mjs";
import { Bus, Button, LinkPanel, Node, Notice, Panel, Progress, Row, nodeOf, scanLine, useGarage, useGarageState, useRunning } from "./bits";

/* Which car, the connection, and what is worth doing next. */

const Connection = () => {
  const garage = useGarage();
  const conn = useGarageState("conn");
  const volts = useGarageState("volts");
  const known = useGarageState("known");
  const [problem, setProblem] = useState(null);
  const [unlisted, setUnlisted] = useState(false);
  const possible = hasBluetooth();

  // The browser only opens its list of devices straight from a tap.
  const choose = async (all) => {
    setProblem(null);
    try {
      const device = await pickAdapter(all);
      if (device) garage.connect(device);
      else setUnlisted(true);
    } catch (e) {
      setProblem(e.message);
    }
  };

  if (conn.state === "on") {
    return (
      <Panel tone={conn.ignition ? "good" : "warn"}>
        <div className="tb-conn">
          <div>
            <h2>
              <Node state={conn.ignition ? "good" : "warn"} />
              {conn.simulated ? "Simulated car" : conn.label}
            </h2>
            <p className="tb-muted">{conn.ignition ? "The engine computer answers" : "No answer from the car. Turn the ignition on."}</p>
          </div>
          {volts !== null && (
            <p className={`tb-volts ${volts < 11.8 ? "is-bad" : ""}`}>
              {volts.toFixed(1)}
              <small> V</small>
            </p>
          )}
        </div>
        <Button onClick={() => garage.disconnect()}>Disconnect</Button>
      </Panel>
    );
  }
  if (conn.state === "connecting") {
    return (
      <Panel>
        <h2>{conn.step}</h2>
        <Progress label={conn.step} />
        <Button onClick={() => garage.disconnect()}>Cancel</Button>
      </Panel>
    );
  }
  return (
    <Panel>
      <h2>{conn.state === "failed" ? "Not connected" : "Connect to the car"}</h2>
      {conn.state === "failed" ? (
        <Notice>{conn.message}</Notice>
      ) : (
        <p className="tb-muted">Plug the Veepeak in and turn the ignition on. Close Car Scanner first: the adapter talks to one app at a time.</p>
      )}
      {!possible && (
        <Notice>This browser can't talk to Bluetooth adapters. Open this page in Chrome on Android, Windows or a Mac. The simulator works here too.</Notice>
      )}
      {problem && <Notice>{problem}</Notice>}
      <Row>
        <Button kind="main" disabled={!possible} onClick={() => (known ? garage.reconnect() : choose(false))}>
          {known ? "Connect" : "Find adapter"}
        </Button>
        <Button onClick={() => garage.connectSimulator()}>Simulator</Button>
      </Row>
      {possible && known && (
        <Button kind="text" onClick={() => choose(false)}>
          Use another adapter than {known}
        </Button>
      )}
      {possible && unlisted && (
        <Button kind="text" onClick={() => choose(true)}>
          Not in the list? Show every Bluetooth device
        </Button>
      )}
    </Panel>
  );
};

/** Jobs that are a plain scan, so they start right here and need a connection. */
const SCANS = { faultNow: (garage) => garage.scanFaultNow(), level: (garage) => garage.scanSome(["34"], "air suspension") };

const CarTab = ({ onJob, onTab }) => {
  const garage = useGarage();
  const car = useGarageState("car");
  const history = useGarageState("history");
  const running = useRunning();
  const last = history[0];
  const lastFull = history.find((r) => r.modules.length > 5);
  const byId = Object.fromEntries((lastFull?.modules || []).map((m) => [m.id, nodeOf(m)]));

  const start = (job) => {
    if (!SCANS[job]) {
      onJob(job);
    } else if (!garage.connected) {
      garage.say("Connect to the adapter first.");
    } else if (running) {
      garage.say("Something else is running. Stop it first.");
    } else {
      SCANS[job](garage);
      onTab("scan");
    }
  };

  return (
    <>
      <div className="tb-cars" role="group" aria-label="Car">
        {CARS.map((c) => (
          <button key={c.id} type="button" data-car={c.id} aria-pressed={c.id === car.id} disabled={running !== null && c.id !== car.id} onClick={() => garage.choose(c)}>
            <strong>{c.name}</strong>
            <small>{c.detail}</small>
          </button>
        ))}
      </div>

      <Bus
        units={car.modules.map((m) => ({ id: m.id, state: byId[m.id] || "waiting" }))}
        label={lastFull ? `Last full scan: ${answered(lastFull)} of ${lastFull.modules.length} modules answered, ${faultCount(lastFull)} codes` : `${car.modules.length} modules, not scanned yet`}
      />

      {car.warning && <Notice tone="bad">{car.warning}</Notice>}
      <Connection />

      <h2 className="tb-heading">Next on this car</h2>
      <div className="tb-list">
        {car.tasks.map((t) => (
          <LinkPanel key={t.job} title={t.title} text={t.why} onClick={() => start(t.job)} />
        ))}
      </div>

      {last && (
        <>
          <h2 className="tb-heading">Last scan</h2>
          <LinkPanel
            title={codes(faultCount(last))}
            text={scanLine(last, answered(last))}
            onClick={() => {
              if (running !== "scan") garage.showReport(last);
              onTab("scan");
            }}
          />
        </>
      )}
    </>
  );
};

export default CarTab;
