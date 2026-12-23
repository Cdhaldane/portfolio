import { memo, useEffect, useState } from "react";
import { PIDS, PID_BY_KEY } from "../core/obd.mjs";
import { Button, Notice, Row, Sheet, Sparkline, useGarage, useGarageState, useRunning } from "./bits";

/* Gauges, as fast as the adapter manages, and recording them. */

const gaugeOf = (car, key) => PID_BY_KEY[key] || car.signals.find((s) => s.key === key);

const WHOLE = new Set(["rpm", "km/h", "°C", "km", "s", "kPa"]);
const digits = (unit, v) => v.toFixed(WHOLE.has(unit) ? 0 : unit === "V" || unit === "" ? 2 : 1);

const ALARMING = {
  ect: (v) => v >= 110,
  oil: (v) => v >= 135,
  vpwr: (v) => v < 12 || v > 15,
  batv: (v) => v < 12 || v > 15,
  ltft1: (v) => Math.abs(v) > 12,
  ltft2: (v) => Math.abs(v) > 12,
};

const NONE = [];

const Gauge = memo(({ gauge: g, value, past, asked }) => (
  <li className="tb-panel tb-gauge">
    <h3>{g.name}</h3>
    <p className={value != null && ALARMING[g.key]?.(value) ? "is-bad" : ""}>
      <b>{value == null ? "–" : digits(g.unit, value)}</b> <small>{g.unit}</small>
    </p>
    <Sparkline values={past} minSpan={(g.high - g.low) / 40} />
    <small>{past.length ? `${digits(g.unit, Math.min(...past))} to ${digits(g.unit, Math.max(...past))}` : asked ? "Not reported" : "\u00a0"}</small>
  </li>
));

const Choose = ({ onClose }) => {
  const garage = useGarage();
  const car = useGarageState("car");
  const gauges = useGarageState("gauges");
  const supported = useGarageState("supported");
  const list = [...PIDS.filter((p) => !supported.size || supported.has(p.id)), ...car.signals];
  return (
    <Sheet title="Values to show" onClose={onClose}>
      <p className="tb-muted">{supported.size ? "Only what this car reports." : "Connect to hide what the car does not report."}</p>
      <ul className="tb-checks" tabIndex={0} aria-label="Values">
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
      <ul className="tb-gauges">
        {gauges.map((key) => {
          const g = gaugeOf(car, key);
          return g && <Gauge key={key} gauge={g} value={live.values[key]} past={live.history[key] || NONE} asked={live.running && key in live.values} />;
        })}
      </ul>
      {choosing && <Choose onClose={() => setChoosing(false)} />}
    </>
  );
};

export default LiveTab;
