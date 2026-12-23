import { memo, useEffect, useState } from "react";
import { PIDS, PID_BY_KEY } from "../core/obd.mjs";
import { Button, Node, Notice, Row, Sheet, Sparkline, useGarage, useGarageState, useRunning } from "./bits";
import { Dial } from "./cluster";

/* Gauges, as fast as the adapter manages, and recording them. The first two of a set are dials. */

const gaugeOf = (car, key) => PID_BY_KEY[key] || car.signals.find((s) => s.key === key);

const WHOLE = new Set(["rpm", "krpm", "km/h", "°C", "km", "s", "kPa", "Nm", "hp", "kg/h", "mA"]);
const show = (g, v) => v.toFixed(g.digits ?? (WHOLE.has(g.unit) ? 0 : g.unit === "V" || g.unit === "" ? 2 : 1));

const ALARMING = {
  ect: (v) => v >= 110,
  oil: (v) => v >= 135,
  oilt: (v) => v >= 135,
  dtemp: (v) => v >= 130,
  kn1: (v) => v <= -5,
  kn2: (v) => v <= -5,
  kn3: (v) => v <= -5,
  kn4: (v) => v <= -5,
  vpwr: (v) => v < 12 || v > 15,
  batv: (v) => v < 12 || v > 15,
  ltft1: (v) => Math.abs(v) > 12,
  ltft2: (v) => Math.abs(v) > 12,
};

const NONE = [];
const DIALS = 2;

/** @param dialOf the car whose cluster draws it as a dial, or null for a number over its line */
const Gauge = memo(({ gauge: g, value, past, asked, dialOf }) => {
  const bad = value != null && Boolean(ALARMING[g.key]?.(value));
  const reading = (
    <p className={bad ? "is-bad" : ""}>
      <b>{value == null ? "–" : show(g, value)}</b> <small>{g.unit}</small>
    </p>
  );
  return (
    <li className={`tb-panel tb-gauge ${dialOf ? "is-dial" : ""}`}>
      <h3>
        {g.name}
        {bad && <Node state="bad" />}
      </h3>
      {dialOf ? (
        <Dial carId={dialOf} low={g.low} high={g.high} isBad={ALARMING[g.key]} value={value ?? null}>
          {reading}
        </Dial>
      ) : (
        <>
          {reading}
          <Sparkline values={past} minSpan={(g.high - g.low) / 40} />
        </>
      )}
      <small>{past.length ? `${show(g, Math.min(...past))} to ${show(g, Math.max(...past))}` : asked ? "Not reported" : "\u00a0"}</small>
    </li>
  );
});

const Choose = ({ onClose }) => {
  const garage = useGarage();
  const car = useGarageState("car");
  const gauges = useGarageState("gauges");
  const supported = useGarageState("supported");
  const [filter, setFilter] = useState("");
  const all = [...PIDS.filter((p) => !supported.size || supported.has(p.id)), ...car.signals.filter((s) => !s.hidden)];
  const groups = new Map();
  for (const g of all) {
    const group = g.group || "Standard";
    if (`${g.name} ${group}`.toLowerCase().includes(filter.trim().toLowerCase())) groups.set(group, [...(groups.get(group) || []), g]);
  }
  return (
    <Sheet title="Values to show" onClose={onClose}>
      <p className="tb-muted">{supported.size ? "Only what this car reports." : "Connect to hide what the car does not report."}</p>
      <input className="tb-input is-words" type="search" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter" aria-label="Filter values" autoComplete="off" />
      <div className="tb-checks" tabIndex={0} aria-label="Values" role="group">
        {[...groups].map(([group, list]) => (
          <section key={group}>
            <h3>{group}</h3>
            <ul>
              {list.map((g) => (
                <li key={g.key}>
                  <label>
                    <input
                      type="checkbox"
                      checked={gauges.includes(g.key)}
                      onChange={(e) => garage.setGauges(e.target.checked ? [...gauges, g.key] : gauges.filter((k) => k !== g.key))}
                    />
                    <span>{g.name}</span>
                    <small>{g.unit}</small>
                  </label>
                </li>
              ))}
            </ul>
          </section>
        ))}
        {!groups.size && <p className="tb-muted">Nothing by that name.</p>}
      </div>
      <Button kind="main" data-first onClick={onClose}>
        Done
      </Button>
    </Sheet>
  );
};

const LiveTab = () => {
  const garage = useGarage();
  const car = useGarageState("car");
  const conn = useGarageState("conn");
  const live = useGarageState("live");
  const gauges = useGarageState("gauges");
  const running = useRunning();
  const [choosing, setChoosing] = useState(false);
  const connected = conn.state === "on";
  const busy = running !== null && running !== "live";

  // Opening this screen must not end a drive log that is running.
  useEffect(() => {
    if (connected && !busy) garage.startLive();
  }, [garage, connected, busy]);
  useEffect(() => () => garage.leaveLive(), [garage]);

  return (
    <>
      <header className="tb-title">
        <h1>Live values</h1>
        {live.recording ? (
          <p className="is-bad" role="status">
            Recording, {live.rows} rows
          </p>
        ) : (
          <p className="tb-muted">
            {!connected ? "Connect on the Car tab to see readings." : live.running ? `${live.rounds.toFixed(1)} updates a second. Fewer values update faster.` : "Paused"}
          </p>
        )}
      </header>
      {connected && busy && <Notice>Something else is running. Live values start when it is done.</Notice>}
      <Row>
        {live.recording ? (
          <Button kind="danger" onClick={() => garage.record(false)}>
            Stop recording
          </Button>
        ) : (
          <Button kind="main" disabled={!live.running} onClick={() => garage.record(true)}>
            Record
          </Button>
        )}
        <Button disabled={live.recording !== null} onClick={() => setChoosing(true)}>
          Choose values
        </Button>
      </Row>
      <div className="tb-sets" role="group" aria-label="Sets of values">
        {car.sets.map((s) => (
          <button key={s.name} type="button" disabled={live.recording !== null} aria-pressed={s.keys.join() === gauges.join()} onClick={() => garage.setGauges(s.keys)}>
            {s.name}
          </button>
        ))}
      </div>
      <ul className="tb-gauges">
        {gauges.map((key, i) => {
          const g = gaugeOf(car, key);
          return g && <Gauge key={key} gauge={g} value={live.values[key]} past={live.history[key] || NONE} asked={live.running && key in live.values} dialOf={i < DIALS ? car.id : null} />;
        })}
      </ul>
      {choosing && <Choose onClose={() => setChoosing(false)} />}
    </>
  );
};

export default LiveTab;
