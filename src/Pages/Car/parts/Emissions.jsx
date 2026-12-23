import { emissionVerdict } from "../core/emissions.mjs";
import { Button, Fact, Facts, Node, Notice, Panel, Verdict, Working, useGarage, useGarageState } from "./bits";

/* What an emission test asks the car, and what the engine computer measured for it. Only reads. */

const number = (v) => (Number.isInteger(v) ? String(v) : v.toFixed(1));
const SINCE = [
  ["km", "km"],
  ["warmups", "warm-ups"],
  ["minutes", "minutes with the engine running"],
];

const Results = ({ result: r }) => {
  const garage = useGarage();
  const car = useGarageState("car");
  const ran = r.results.filter((t) => t.ran);
  const since = SINCE.filter(([key]) => r.since[key] !== undefined).map(([key, unit]) => `${r.since[key]} ${unit}`);
  const { names, checks } = r.software;
  return (
    <>
      <Verdict verdict={emissionVerdict(r)} />
      <Panel>
        <h2>Self-tests</h2>
        <ul className="tb-tests" aria-label="Self-tests">
          {r.readiness.tests.map((t) => (
            <li key={t.name}>
              <Node state={t.done ? "good" : "warn"} />
              <span>{t.name}</span>
              <small>{t.done ? "Done" : "Not done"}</small>
            </li>
          ))}
        </ul>
        {since.length > 0 && <p className="tb-muted">Since the codes were cleared: {since.join(", ")}.</p>}
      </Panel>
      {r.frozen.code && (
        <Panel>
          <h2>When {r.frozen.code} was stored</h2>
          <p className="tb-muted">{garage.texts.describe(r.frozen.code, car)}</p>
          <Facts>
            {r.frozen.values.map((v) => (
              <Fact key={v.name} label={v.name} value={`${number(v.value)} ${v.unit}`} />
            ))}
          </Facts>
        </Panel>
      )}
      {ran.length > 0 && (
        <Panel>
          <h2>Measured results</h2>
          <p className="tb-muted">In the computer&apos;s own numbers, with the limits it allows.</p>
          <Facts>
            {ran.map((t, i) => (
              <Fact key={i} bad={!t.passed} label={`${t.name} (${t.test})`} value={`${t.value}, allowed ${t.low} to ${t.high}`} />
            ))}
          </Facts>
        </Panel>
      )}
      {names.length + checks.length > 0 && (
        <Panel>
          <h2>Engine software</h2>
          <Facts>
            {names.map((n) => (
              <Fact key={n} label="Name" value={n} />
            ))}
            {checks.map((c) => (
              <Fact key={c} label="Checksum" value={c} />
            ))}
          </Facts>
          <p className="tb-muted">The checksum changes with the software, for example after a tune.</p>
        </Panel>
      )}
    </>
  );
};

const Emissions = ({ ready }) => {
  const garage = useGarage();
  const { running, step, message, result } = useGarageState("emissions");
  return (
    <>
      <p className="tb-muted">Reads the engine computer&apos;s own tests and changes nothing. Ignition on is enough.</p>
      <Button kind="main" disabled={!ready} onClick={() => garage.readEmissions()}>
        Read
      </Button>
      {running && <Working text={step} onStop={() => garage.stop()} />}
      {message && <Notice>{message}</Notice>}
      {result && <Results result={result} />}
    </>
  );
};

export default Emissions;
