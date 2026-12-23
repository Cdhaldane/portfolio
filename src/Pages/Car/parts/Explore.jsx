import { useState } from "react";
import { EXPLORE_PART } from "../garage.mjs";
import { Button, Notice, Panel, Progress, useGarage, useGarageState } from "./bits";

/*
 * Finding values nobody has written down: ask a module for every number of a
 * part, then watch which answers change while something in the car changes.
 */

const PARTS = [0x0000, 0x1000, 0x2000, 0x3000, 0x4000];
const SHOWN = 40;
const name = (did) => did.toString(16).toUpperCase().padStart(4, "0");

/** The bytes, and the number they make when there are one or two of them. */
const reading = (h) => (h.length <= 4 ? `${h} = ${parseInt(h, 16)}` : h);

const Explore = ({ free }) => {
  const garage = useGarage();
  useGarageState("extra"); // modules the search finds can be explored too
  const car = useGarageState("car");
  const e = useGarageState("explore");
  const modules = garage.explorable();
  const [picked, setPicked] = useState("22");
  const [part, setPart] = useState(0x1000);
  const module = modules.find((m) => m.id === picked) || modules[0];
  if (!module) return null;

  const watched = e.rounds > 0;
  const shown = (watched ? e.found.filter((f) => f.changes).sort((a, b) => b.changes - a.changes) : e.found).slice(0, SHOWN);
  return (
    <Panel>
      <h2>Explore a module</h2>
      <p className="tb-muted">
        Finds values nobody has published, for example of the all-wheel drive. It asks for every number in a part and keeps what answers. It only reads. Do it parked with the ignition on; one part takes several minutes.
      </p>
      {e.running ? (
        <>
          <p className="tb-muted" role="status">
            {e.step}
            {watched ? `, round ${e.rounds}` : `, ${e.found.length} found`}
          </p>
          <Progress value={e.progress} label={e.step} />
          <Button kind="danger" onClick={() => garage.stop()}>
            Stop
          </Button>
        </>
      ) : (
        <>
          <select className="tb-input" aria-label="Module" value={module.id} onChange={(x) => setPicked(x.target.value)}>
            {modules.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
          <select className="tb-input" aria-label="Part" value={part} onChange={(x) => setPart(Number(x.target.value))}>
            {PARTS.map((p) => (
              <option key={p} value={p}>
                {name(p)} to {name(p + EXPLORE_PART - 1)}
              </option>
            ))}
          </select>
          <Button kind="main" disabled={!free} onClick={() => garage.explore(module, part)}>
            Explore
          </Button>
        </>
      )}
      {e.message && <Notice>{e.message}</Notice>}
      {!e.running && e.found.length > 0 && (
        <>
          <p className="tb-muted">
            {e.found.length} values answer. Now change one thing in the car, such as steering, throttle or a door, and see which numbers follow. Recordings below has the files; share them to have them worked out.
          </p>
          <Button disabled={!free || e.unit === null} onClick={() => garage.watchFound()}>
            Watch for changes
          </Button>
        </>
      )}
      {watched && !shown.length && <p className="tb-muted">Nothing has changed yet.</p>}
      {shown.length > 0 && (
        <ul className="tb-found" aria-label={`${car.name}: values found`}>
          {shown.map((f) => (
            <li key={f.did}>
              <b>{name(f.did)}</b>
              <span>{reading(f.hex)}</span>
              {watched && <small>×{f.changes}</small>}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
};

export default Explore;
