import { useMemo, useState } from "react";
import { FAULTS, OK, PROBLEM, SILENT } from "../core/carLink.mjs";
import { answered, codes, diffScans, faultCount, reportText, stamp, wiringNote } from "../core/report.mjs";
import { faulty } from "../garage.mjs";
import { Bus, Button, ConfirmClear, CopyButton, LinkPanel, Node, Notice, Opener, Panel, Progress, Row, nodeOf, scanLine, shareText, useGarage, useGarageState, useRunning } from "./bits";

/* Reading the fault codes of the whole car, and the reports that came of it. */

const ORDER = [FAULTS, PROBLEM, OK, SILENT];
const SAYS = { [PROBLEM]: "Can't read", [SILENT]: "No answer" };

const Fault = ({ fault: f }) => {
  const [raw, setRaw] = useState(false);
  return (
    <li>
      <button type="button" className="tb-fault" aria-expanded={raw} onClick={() => setRaw(!raw)}>
        <span>
          <b className="tb-mono">{f.code}</b>
          <small className={f.active ? "is-bad" : ""}>{f.status}</small>
        </span>
        <span>{f.text}</span>
        {f.note && <small className="tb-note">{f.note}</small>}
        {raw && <small className="tb-mono">{f.raw}</small>}
      </button>
    </li>
  );
};

const Module = ({ module: m, onClear }) => {
  const [open, setOpen] = useState(m.state === FAULTS);
  const state = nodeOf(m);
  return (
    <li className="tb-module">
      <Node state={state} />
      <div className="tb-panel">
        <Opener className="tb-module-head" open={open} onToggle={() => setOpen(!open)}>
          <strong>{m.name}</strong>
          <span className={`is-${state}`}>{SAYS[m.state] || codes(m.faults.length)}</span>
        </Opener>
        {open && (
          <div className="tb-module-body">
            {m.faults.length > 0 && (
              <ul>
                {m.faults.map((f) => (
                  <Fault key={f.code + f.raw} fault={f} />
                ))}
              </ul>
            )}
            {m.message && <p className="tb-muted">{m.message}</p>}
            {m.ident && <small>{m.ident}</small>}
            {m.route && (
              <small>
                Address {m.id}, {m.route}
              </small>
            )}
            {!m.faults.length && !m.message && !m.ident && !m.route && <small>Nothing to add.</small>}
            {onClear && (
              <Button kind="text" onClick={onClear}>
                Clear this module
              </Button>
            )}
          </div>
        )}
      </div>
    </li>
  );
};

const Report = ({ report: r, onClear, mayClear }) => {
  const garage = useGarage();
  const car = useGarageState("car");
  const history = useGarageState("history");
  const { message } = useGarageState("scan");
  const [deleting, setDeleting] = useState(false);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `before` looks into the history
  const previous = useMemo(() => garage.before(r), [garage, r, history]);
  const diff = useMemo(() => previous && diffScans(previous, r), [previous, r]);
  const latest = history[0]?.at === r.at;
  const withCodes = faulty(r.modules);
  const n = answered(r);
  const wiring = wiringNote(r);
  return (
    <>
      <header className="tb-title">
        <h1>{n === 0 ? "Nothing answered" : codes(faultCount(r))}</h1>
        <p className="tb-muted">
          {scanLine(r, n)}
          {r.voltage != null && ` · ${r.voltage.toFixed(1)} V`}
        </p>
      </header>
      <Bus units={r.modules.map((m) => ({ id: m.id, state: nodeOf(m) }))} label={`${n} of ${r.modules.length} modules answered`} />
      {r.simulated && <Notice>Simulated car. These codes are made up.</Notice>}
      {message && <Notice>{message}</Notice>}
      {wiring && <Notice>{wiring}</Notice>}
      {diff && (diff.added.length > 0 || diff.gone.length > 0) && (
        <Panel>
          <h3>Since {stamp(previous.at)}</h3>
          {diff.added.length > 0 && <p className="is-bad">New: {diff.added.join(", ")}</p>}
          {diff.gone.length > 0 && <p className="is-good">Gone: {diff.gone.join(", ")}</p>}
        </Panel>
      )}
      <Row>
        <Button kind="main" onClick={() => shareText(`${car.id}-scan.txt`, reportText(r, previous))}>
          Share
        </Button>
        <CopyButton text={() => reportText(r, previous)} />
        <Button onClick={() => garage.closeReport()}>Close</Button>
      </Row>
      <Row>
        {mayClear && latest && withCodes.length > 0 && (
          <Button className="is-bad" onClick={() => onClear(withCodes)}>
            Clear all codes
          </Button>
        )}
        <Button onClick={() => (deleting ? garage.deleteReport(r) : setDeleting(true))} onBlur={() => setDeleting(false)}>
          {deleting ? "Tap again to delete" : "Delete scan"}
        </Button>
      </Row>
    </>
  );
};

const Start = ({ connected, busy }) => {
  const garage = useGarage();
  const car = useGarageState("car");
  const { message } = useGarageState("scan");
  const [sure, setSure] = useState(false);
  const old = car.id === "cayenne";
  return (
    <>
      <header className="tb-title">
        <h1>Scan {car.name}</h1>
        <p className="tb-muted">Reads the fault codes of every module it can reach. Nothing is cleared.</p>
      </header>
      {old && (
        <Notice>
          Do this parked. Asking the brake unit can make the PSM lights flash; turn the ignition off and on afterwards. The first scan takes several minutes, because the page has to find out how each module answers.
        </Notice>
      )}
      {message && <Notice>{message}</Notice>}
      <Button kind="main" disabled={!connected || busy} onClick={() => garage.startScan()}>
        {connected ? "Scan all modules" : "Connect on the Car tab first"}
      </Button>
      {connected && old && (
        <Button disabled={busy} onClick={() => garage.startScan(undefined, { thorough: false })}>
          Quick scan, without the K-line
        </Button>
      )}
      {connected && car.farPin && (
        <Panel>
          <h3>Pin 3 lead</h3>
          <p className="tb-muted">
            For a lead that takes pin 3 of the car&apos;s plug to pin 7 of the adapter. Park, switch the engine off and leave the ignition on: through some leads the app can&apos;t see whether the car moves.
          </p>
          <Button disabled={busy} onClick={() => (sure ? garage.scanLead() : setSure(true))} onBlur={() => setSure(false)}>
            {sure ? "It is parked, start" : "Scan with the pin 3 lead"}
          </Button>
        </Panel>
      )}
    </>
  );
};

const Running = () => {
  const garage = useGarage();
  const car = useGarageState("car");
  const scan = useGarageState("scan");
  const extra = useGarageState("extra");
  const done = Object.fromEntries(scan.results.map((m) => [m.id, nodeOf(m)]));
  // A part of the car is scanned as well: then only what has answered shows up.
  const units = scan.total >= car.modules.length ? [...car.modules, ...extra] : scan.results;
  return (
    <>
      <header className="tb-title">
        <h1>{scan.step.startsWith("Clearing") ? "Clearing" : `Scanning ${car.name}`}</h1>
        <p className="tb-muted" role="status">
          {scan.step}
        </p>
      </header>
      <Bus busy units={units.map((m) => ({ id: m.id, state: done[m.id] || "waiting" }))} label={`${scan.results.length} of ${scan.total} modules done`} />
      <Progress value={scan.total ? scan.results.length / scan.total : 0} label="Modules done" />
      <Button onClick={() => garage.stop()}>Stop</Button>
    </>
  );
};

const ScanTab = () => {
  const garage = useGarage();
  const conn = useGarageState("conn");
  const scan = useGarageState("scan");
  const history = useGarageState("history");
  const running = useRunning();
  const [clearing, setClearing] = useState(null);
  const connected = conn.state === "on";
  const mayClear = connected && running === null;
  const shown = scan.running ? [...scan.results].reverse() : [...scan.results].sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state));

  return (
    <>
      {scan.running ? <Running /> : scan.report ? <Report key={scan.report.at} report={scan.report} mayClear={mayClear} onClear={setClearing} /> : <Start connected={connected} busy={running !== null} />}

      {scan.running || scan.report ? (
        <ul className="tb-modules">
          {shown.map((m) => (
            <Module key={m.id} module={m} onClear={mayClear && scan.report && m.state === FAULTS ? () => setClearing([m]) : null} />
          ))}
        </ul>
      ) : (
        history.length > 0 && (
          <>
            <h2 className="tb-heading">Earlier scans</h2>
            <div className="tb-list">
              {history.map((r) => (
                <LinkPanel key={r.at} title={codes(faultCount(r))} text={scanLine(r, answered(r))} onClick={() => garage.showReport(r)} />
              ))}
            </div>
          </>
        )
      )}
      {clearing && <ConfirmClear modules={clearing} onClose={() => setClearing(null)} onClear={() => garage.clear(clearing.map((m) => m.id))} />}
    </>
  );
};

export default ScanTab;
