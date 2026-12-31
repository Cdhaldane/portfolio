import { useState } from "react";
import { CARS } from "../core/cars.mjs";
import { answered, codes, faultCount } from "../core/report.mjs";
import { hasBluetooth, pickAdapter } from "../link/ble.mjs";
import { Bus, Button, CopyButton, LinkPanel, Node, Notice, Panel, Progress, Row, logText, nodeOf, scanLine, useGarage, useGarageState, useRunning } from "./bits";
import { CarShape, Dial } from "./cluster";

/* Which car, the connection, and what is worth doing next. */

const isLow = (volts) => volts < 11.8;

/** The voltage at the plug. When the car wakes up on this screen, the needle sweeps the dial once. */
const Voltage = () => {
  const car = useGarageState("car");
  const conn = useGarageState("conn");
  const volts = useGarageState("volts");
  const awake = conn.state === "on" && conn.ignition;
  const [seen, setSeen] = useState({ awake, woke: false });
  if (seen.awake !== awake) setSeen({ awake, woke: awake });
  const value = conn.state === "on" ? volts : null;
  return (
    <Dial key={car.id} carId={car.id} low={10} high={16} numbered isBad={isLow} value={value} sweep={seen.woke}>
      <p className={value !== null && isLow(value) ? "is-bad" : ""}>
        <b>{value === null ? "–" : value.toFixed(1)}</b> <small>V</small>
      </p>
    </Dial>
  );
};

const Link = () => {
  const garage = useGarage();
  const conn = useGarageState("conn");
  const known = useGarageState("known");
  const [problem, setProblem] = useState(null);
  const [unlisted, setUnlisted] = useState(false);
  const possible = hasBluetooth();

  // The browser only opens its list of devices straight from a tap.
  const choose = async (all) => {
    setProblem(null);
    setUnlisted(false);
    try {
      const device = await pickAdapter(all, garage.log);
      if (device) garage.connect(device);
      else setUnlisted(true);
    } catch (e) {
      setProblem(e.message);
    }
  };

  if (conn.state === "on") {
    return (
      <div key="on" className="tb-hero-text">
        <h2>
          <Node state={conn.ignition ? "good" : "warn"} />
          {conn.simulated ? "Simulated car" : conn.label}
        </h2>
        <p className="tb-muted">{conn.ignition ? "The engine computer answers" : "No answer from the car. Turn the ignition on."}</p>
        <Button onClick={() => garage.disconnect()}>Disconnect</Button>
      </div>
    );
  }
  if (conn.state === "connecting") {
    return (
      <div key="connecting" className="tb-hero-text">
        <h2>{conn.step}</h2>
        <Progress label={conn.step} />
        <Button onClick={() => garage.disconnect()}>Cancel</Button>
      </div>
    );
  }
  return (
    <div key="off" className="tb-hero-text">
      <h2>{conn.state === "failed" ? "Not connected" : "Connect to the car"}</h2>
      {conn.state === "failed" ? (
        <Notice>{conn.message}</Notice>
      ) : (
        <p className="tb-muted">Plug the Veepeak in and turn the ignition on. Close every other car app first, on every phone: the adapter talks to one at a time.</p>
      )}
      {!possible && (
        <Notice>This browser can't talk to Bluetooth adapters. Open this page in Chrome on Android, Windows or a Mac. The simulator works here too.</Notice>
      )}
      {problem && <Notice>{problem}</Notice>}
      {unlisted && (
        <Notice>
          Was the adapter missing from the list? Another app or phone may still hold it: close that app, or unplug the adapter for ten seconds. This
          browser also needs the phone's permission for nearby devices, and on older phones location has to be on.
        </Notice>
      )}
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
      {possible && (
        <Button kind="text" onClick={() => choose(true)}>
          Not in the list? Show every Bluetooth device
        </Button>
      )}
      {(conn.state === "failed" || problem || unlisted) && <CopyButton kind="text" label="Copy what went wrong" text={() => logText(garage)} />}
    </div>
  );
};

const Connection = () => {
  const { state, ignition } = useGarageState("conn");
  return (
    <Panel tone={state !== "on" ? undefined : ignition ? "good" : "warn"} className="tb-hero">
      <Voltage />
      <Link />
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
  const conn = useGarageState("conn");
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
      <div className={`tb-cars ${conn.state === "on" ? "is-lit" : ""}`} role="group" aria-label="Car">
        {CARS.map((c) => (
          <button key={c.id} type="button" data-car={c.id} aria-pressed={c.id === car.id} disabled={running !== null && c.id !== car.id} onClick={() => garage.choose(c)}>
            <CarShape id={c.id} />
            <strong>{c.name}</strong>
            <small>{c.detail}</small>
          </button>
        ))}
      </div>

      {car.warning && <Notice tone="bad">{car.warning}</Notice>}
      <Connection />

      <Bus
        units={car.modules.map((m) => ({ id: m.id, state: byId[m.id] || "waiting" }))}
        label={lastFull ? `Last full scan: ${answered(lastFull)} of ${lastFull.modules.length} modules answered, ${faultCount(lastFull)} codes` : `${car.modules.length} modules, not scanned yet`}
      />

      <h2 className="tb-heading">Next on this car</h2>
      <div className="tb-list">
        {car.tasks.map((t) => (
          <LinkPanel key={t.job} job={t.job} title={t.title} text={t.why} onClick={() => start(t.job)} />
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
