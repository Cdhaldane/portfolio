import { useState } from "react";
import { FAULTS, OK, PROBLEM, SILENT } from "../core/carLink.mjs";
import { blockText } from "../core/kwp.mjs";
import { codes, watchText } from "../core/report.mjs";
import { CORNERS, wheelVerdict } from "../core/verdicts.mjs";
import { LOW_VOLTS, duration } from "../core/watch.mjs";
import Change from "./Change";
import Emissions from "./Emissions";
import { JobIcon } from "./cluster";
import { Basic, Outputs } from "./Outputs";
import { Battery, Pads, Reminder, Steering, Throttle } from "./Service";
import { Bus, Button, ConfirmClear, Fact, Facts, Notice, Panel, Progress, Row, Sparkline, Steps, Verdict, shareText, useGarage, useGarageState, useRunning } from "./bits";

/* The guided tests: one screen each, with what to do beside what the car says. */

const Step = ({ n, children }) => (
  <p className="tb-step">
    <b>{n}</b>
    {children}
  </p>
);

/** Readings, progress and verdict of a test. */
const Outcome = ({ job }) => {
  const t = useGarageState("test");
  if (t.job !== job) return null;
  return (
    <>
      {t.running && (
        <>
          <p className="tb-muted" role="status">
            {t.step}
          </p>
          <Progress value={t.progress} label={t.step} />
        </>
      )}
      {t.readings.length > 0 && (
        <Panel>
          <Facts>
            {t.readings.map((r) => (
              <Fact key={r.label} {...r} />
            ))}
          </Facts>
        </Panel>
      )}
      {t.message && <Notice>{t.message}</Notice>}
      {t.verdict && <Verdict verdict={t.verdict} />}
    </>
  );
};

// --- Dropout watcher --------------------------------------------------------------------------

const shortName = (name) => name.split(" (")[0];

const Events = ({ watch: w }) => (
  <>
    {w.events.length > 0 && (
      <>
        <h2 className="tb-heading">What happened</h2>
        <ol className="tb-events">
          {w.events
            .map((e, i) => (
              <li key={i} className={e.bad ? "is-bad" : ""}>
                <time>{duration(e.elapsedMs)}</time>
                {e.text}
              </li>
            ))
            .reverse()}
        </ol>
      </>
    )}
    {w.drops.map((d) => (
      <Panel key={d.elapsedMs}>
        <h3>Read at {duration(d.elapsedMs)}, fault live</h3>
        <Facts>
          {d.results.map((m) => (
            <Fact key={m.id} label={m.name} value={m.state === SILENT ? "no answer" : codes(m.faults.length)} />
          ))}
        </Facts>
        {d.results
          .flatMap((m) => m.faults)
          .map((f) => (
            <p key={f.code + f.raw} className="tb-muted">
              <span className="tb-mono">{f.code}</span> {f.text}
            </p>
          ))}
      </Panel>
    ))}
  </>
);

const Watch = ({ ready }) => {
  const garage = useGarage();
  const car = useGarageState("car");
  const w = useGarageState("watch");
  if (!w.running && !w.verdict) {
    return (
      <>
        <Steps>
          {[
            "Plug the phone into power, start the engine, then start this.",
            "Leave this page open with the screen on. It keeps the screen awake by itself, but a locked phone or another app pauses the log.",
            "Drive until the fault shows, usually after about an hour. Then leave the engine running for another minute: the page reads the modules by itself while the fault is live.",
          ]}
        </Steps>
        <p className="tb-muted">Mount the phone before you drive, there is nothing to press on the way. It only asks each module whether it is there. Unplug the adapter when you park for longer.</p>
        {w.note && <Notice>{w.note}</Notice>}
        <Button kind="main" disabled={!ready} onClick={() => garage.startWatch()}>
          Start watching
        </Button>
      </>
    );
  }
  const gone = Object.keys(w.down);
  const present = Object.entries(w.present);
  const volts = w.last?.gatewayVolts ?? w.last?.plugVolts;
  const units = present.map(([id, ok]) => ({ id, state: ok === null ? "silent" : ok ? "good" : "bad" }));
  return (
    <>
      {w.running ? (
        <>
          <Panel tone={gone.length ? "bad" : "good"} className="tb-watch">
            <h2 role="status">
              {!present.length
                ? "Asking every module"
                : gone.length === 0
                  ? `All ${present.filter(([, ok]) => ok !== null).length} modules answer`
                  : gone.length === 1
                    ? `${w.names[gone[0]]} is gone`
                    : `${gone.length} modules are gone`}
            </h2>
            <p className="tb-big">
              <span>{duration(w.elapsedMs)}</span>
              {volts != null && (
                <span className={volts < LOW_VOLTS ? "is-bad" : ""}>
                  {volts.toFixed(1)}
                  <small> V</small>
                </span>
              )}
            </p>
            <Sparkline values={w.volts} minSpan={1.5} />
            <small>Battery voltage{w.volts.length > 1 && `, ${Math.min(...w.volts).toFixed(1)} to ${Math.max(...w.volts).toFixed(1)} V`}</small>
          </Panel>
          {w.note && <Notice>{w.note}</Notice>}
          <Button kind="danger" onClick={() => garage.stop()}>
            Stop
          </Button>
        </>
      ) : (
        <>
          {w.simulated && <Notice>Simulated car. This drive is made up.</Notice>}
          {w.note && <Notice>{w.note}</Notice>}
          <Verdict verdict={{ good: !w.events.some((e) => e.bad), title: "Result", text: w.verdict }} />
          <Row>
            <Button kind="main" onClick={() => shareText(`${car.id}-dropouts.txt`, watchText(car, w))}>
              Share result
            </Button>
            <Button disabled={!w.file} onClick={() => shareText(w.file.name, w.file.text)}>
              Share data
            </Button>
          </Row>
          <Button disabled={!ready} onClick={() => garage.startWatch()}>
            Watch again
          </Button>
        </>
      )}
      {units.length > 0 && (
        <>
          <Bus units={units} busy={w.running} label={gone.length ? `Not answering: ${gone.map((id) => w.names[id]).join(", ")}` : "Every module that was heard still answers"} />
          <ul className="tb-chips">
            {units.map((u) => (
              <li key={u.id} className={`is-${u.state}`}>
                <b className="tb-mono">{u.id}</b> {shortName(w.names[u.id] || u.id)}
              </li>
            ))}
          </ul>
          {units.some((u) => u.state === "silent") && <p className="tb-muted">Dashed ones never answered. They may not be fitted.</p>}
        </>
      )}
      <Events watch={w} />
    </>
  );
};

// --- Short tests ------------------------------------------------------------------------------

const Charge = ({ ready }) => {
  const garage = useGarage();
  return (
    <>
      <Steps>{["Start the engine and let it idle for a minute.", "Measure once with everything off, then again with lights, blower and rear defroster on."]}</Steps>
      <p className="tb-muted">Normal is 13.8 to 14.5 V. It should stay above 13.2 V with the loads on.</p>
      <Button kind="main" disabled={!ready} onClick={() => garage.testCharging()}>
        Measure
      </Button>
      <Outcome job="charge" />
    </>
  );
};

const Trims = ({ ready }) => {
  const garage = useGarage();
  const running = useRunning() === "trims";
  return (
    <>
      <p className="tb-muted">P1373 points at the valve lift of bank 1. If that bank also needs different fuel than bank 2, uneven breathing is more likely than a bad solenoid.</p>
      <Steps>{["Warm the engine up fully. Park outside, in P.", "Measure at idle.", "Hold 2500 rpm and measure again."]}</Steps>
      <Row>
        <Button kind="main" disabled={!ready} onClick={() => garage.testTrims(false)}>
          At idle
        </Button>
        <Button kind="main" disabled={!ready} onClick={() => garage.testTrims(true)}>
          At 2500 rpm
        </Button>
      </Row>
      {running && <Button onClick={() => garage.stop()}>Stop</Button>}
      <Outcome job="trims" />
    </>
  );
};

const Thermostat = ({ ready }) => {
  const garage = useGarage();
  const car = useGarageState("car");
  const running = useRunning() === "thermostat";
  return (
    <>
      {car.warning && <Notice tone="bad">{car.warning}</Notice>}
      <Steps>
        {["Start from cold, with the phone mounted and plugged into power.", "Drive 20 minutes, at least 5 of them above 80 km/h, with this page open.", "Stop the log when you are parked."]}
      </Steps>
      <p className="tb-muted">A good thermostat holds about 85 to 95 °C. One that is stuck open lets it drop at speed.</p>
      {running ? (
        <Button kind="danger" onClick={() => garage.stop()}>
          Stop
        </Button>
      ) : (
        <Button kind="main" disabled={!ready} onClick={() => garage.testThermostat()}>
          Start logging
        </Button>
      )}
      <Outcome job="thermostat" />
    </>
  );
};

const Engine = ({ ready }) => {
  const garage = useGarage();
  const running = useRunning() === "engine";
  return (
    <>
      <Steps>
        {[
          "Engine warm, phone mounted and plugged into power. Start the log before you drive off.",
          "Drive as usual. Where it is safe and legal, one full-throttle pull in third gear from 2500 rpm is enough to judge the boost.",
          "Park, then stop the log and read the result.",
        ]}
      </Steps>
      <p className="tb-muted">Don't look at the phone while you drive: everything is recorded, and the whole log is in Tools afterwards. A knock correction of 0 to −3° now and then is normal. The limits used here are rules of thumb, not VW&apos;s own.</p>
      {running ? (
        <Button kind="danger" onClick={() => garage.stop()}>
          Stop
        </Button>
      ) : (
        <Button kind="main" disabled={!ready} onClick={() => garage.testEngine()}>
          Start logging
        </Button>
      )}
      <Outcome job="engine" />
    </>
  );
};

const Handle = ({ ready }) => {
  const garage = useGarage();
  const found = useGarageState("handleModules");
  const [clearing, setClearing] = useState(false);
  return (
    <>
      <p className="tb-muted">When the passenger antenna reads as short to ground (B117011), this tells which side of the plug is shorted.</p>
      <Step n={1}>Ignition on, car parked. Find the module that reports it.</Step>
      <Button kind="main" disabled={!ready} onClick={() => garage.handleFind()}>
        Find the code
      </Button>
      <Step n={2}>Ignition off. Unplug the passenger outside handle. Ignition on, then clear the code.</Step>
      <Button disabled={!ready || !found.length} onClick={() => setClearing(true)}>
        Clear that module
      </Button>
      <Step n={3}>Wait 30 seconds, lock and unlock once with the key, then read.</Step>
      <Button kind="main" disabled={!ready || !found.length} onClick={() => garage.handleRead()}>
        Read again
      </Button>
      <Outcome job="handle" />
      {clearing && <ConfirmClear modules={found} onClose={() => setClearing(false)} onClear={() => garage.handleClear()} />}
    </>
  );
};

// --- Cayenne brakes ---------------------------------------------------------------------------

const BRAKES_SAY = {
  [SILENT]: "The brake unit does not answer this adapter",
  [OK]: "The brake unit has no codes",
  [PROBLEM]: "The brake unit answers, but won't be read",
  [FAULTS]: "The brake unit reports",
};
/** The wheel speed sensors, front left to rear right. */
const SENSOR_CODES = ["00283", "00285", "00287", "00290"];

const Brakes = ({ ready }) => {
  const garage = useGarage();
  const scan = useGarageState("scan");
  const w = useGarageState("wheels");
  const brakes = scan.running ? null : scan.results.find((m) => m.id === "03");
  const unread = brakes && (brakes.state === SILENT || brakes.state === PROBLEM);
  return (
    <>
      <Notice>
        Engine off, ignition on, car standing still. The PSM lights may flash while the page talks to the brake unit. If they stay on, turn the ignition off and on.
      </Notice>
      <Step n={1}>Read what the brake unit blames.</Step>
      <Button kind="main" disabled={!ready} onClick={() => garage.scanSome(["03", "02"], "brakes")}>
        Read the brake unit
      </Button>
      {scan.running && (
        <>
          <p className="tb-muted" role="status">
            {scan.step}
          </p>
          <Progress label={scan.step} />
        </>
      )}
      {scan.message && <Notice>{scan.message}</Notice>}
      {brakes && (
        <Panel tone={brakes.state === FAULTS ? "bad" : brakes.state === OK ? "good" : "warn"}>
          <h3>{BRAKES_SAY[brakes.state]}</h3>
          {brakes.faults.map((f) => (
            <p key={f.code + f.raw}>
              <b className="tb-mono">{f.code}</b> {f.text} ({f.status})
            </p>
          ))}
          {brakes.faults.some((f) => SENSOR_CODES.includes(f.code)) && (
            <p className="tb-note">
              If that corner also makes noise, check its wheel bearing for play and roughness before buying a sensor: the ring the sensor reads sits in the bearing.
            </p>
          )}
          {unread && (
            <>
              {brakes.message && <p className="tb-muted">{brakes.message}</p>}
              <p>Every way this adapter has was tried. The next option is a Porsche-capable tool such as an Autel, iCarsoft POR or Durametric.</p>
            </>
          )}
        </Panel>
      )}

      <Step n={2}>Compare the wheel sensors. Car secured on the lift with all wheels free, gearbox in N, parking brake off. Spin one wheel at a time by hand and tick it.</Step>
      {w.running ? (
        <Button kind="danger" onClick={() => garage.stop()}>
          Stop
        </Button>
      ) : (
        <Button kind="main" disabled={!ready || !brakes || brakes.state === SILENT} onClick={() => garage.startWheels()}>
          Show wheel speeds
        </Button>
      )}
      {w.searching && <p className="tb-muted">Looking for the wheel speeds, block {w.searching}</p>}
      {w.message && <Notice>{w.message}</Notice>}
      {w.speeds.length > 0 && (
        <>
          <div className="tb-wheels">
            {CORNERS.map((name, i) => (
              <button key={name} type="button" className="tb-panel" aria-pressed={w.spun.includes(i)} onClick={() => garage.markSpun(i)}>
                <small>{name}</small>
                <b>{w.speeds[i].toFixed(1)}</b>
                <small>Highest {w.peaks[i].toFixed(1)} km/h</small>
                <span>{w.spun.includes(i) ? "✓ Spun" : "Tap once spun"}</span>
              </button>
            ))}
          </div>
          <p className="tb-muted">
            From block {w.group}. The order of the corners follows the VW layout and is not confirmed on a Cayenne: check that spinning a wheel moves its own number.
          </p>
          {w.spun.length > 0 && <Verdict verdict={wheelVerdict(w.peaks, w.spun)} />}
        </>
      )}
      {w.blocks.length > 0 && (
        <Facts>
          {w.blocks.map(([group, values]) => (
            <Fact key={group} label={`Block ${group}`} value={values.map(blockText).join("  ")} />
          ))}
        </Facts>
      )}
    </>
  );
};

const Coding = ({ ready }) => <Change kind="coding" ready={ready} />;
const Adapt = ({ ready }) => <Change kind="adapt" ready={ready} />;

const JOBS = {
  watch: Watch,
  engine: Engine,
  charge: Charge,
  trims: Trims,
  thermostat: Thermostat,
  handle: Handle,
  brakes: Brakes,
  reminder: Reminder,
  battery: Battery,
  pads: Pads,
  steering: Steering,
  throttle: Throttle,
  emissions: Emissions,
  outputs: Outputs,
  basic: Basic,
  coding: Coding,
  adapt: Adapt,
};

const servicesOf = (car) => Object.values(car.services).flat();
/** Whether a job belongs to the Service tab. */
export const isService = (car, job) => servicesOf(car).some((s) => s.job === job);

const Job = ({ job, onBack }) => {
  const car = useGarageState("car");
  const conn = useGarageState("conn");
  const running = useRunning();
  const task = [...car.tasks, ...servicesOf(car)].find((t) => t.job === job);
  const Body = JOBS[job];
  const connected = conn.state === "on";
  return (
    <>
      <Button kind="text" className="tb-back" onClick={onBack}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M15 5l-7 7 7 7" />
        </svg>
        {isService(car, job) ? "Service" : car.name}
      </Button>
      <header className="tb-title is-job">
        <JobIcon job={job} />
        <h1>{task.title}</h1>
      </header>
      {!connected && conn.state !== "connecting" && <Notice>Connect on the Car tab first.</Notice>}
      <Body ready={connected && running === null} />
    </>
  );
};

/** Whether this car has a screen of its own for that job. */
export const isJob = (car, job) => Boolean(JOBS[job]) && (car.tasks.some((t) => t.job === job) || isService(car, job));

export default Job;
