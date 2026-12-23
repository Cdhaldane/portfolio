import { useState } from "react";
import { hexToBytes } from "../core/bytes.mjs";
import { blockText } from "../core/kwp.mjs";
import { EXPLORE_PART } from "../garage.mjs";
import { Button, Confirm, Fact, Facts, Notice, Panel, Select, Working, useGarage, useGarageState } from "./bits";

/*
 * Output tests. Old modules lead through their own list, one part after the
 * other. New ones have a number for each output, and nobody has published them
 * for the Golf: the page finds the numbers, and the user says what they do.
 */

const PARTS = Array.from({ length: 15 }, (_, i) => i * EXPLORE_PART);
const name = (did) => did.toString(16).toUpperCase().padStart(4, "0");

const Said = ({ message, done }) => (
  <>
    {message && <Notice>{message}</Notice>}
    {done && (
      <Panel tone="good">
        <p role="status">{done}</p>
      </Panel>
    )}
  </>
);

const Try = ({ module, did, label, onClose }) => {
  const garage = useGarage();
  const [state, setState] = useState("01");
  const bytes = hexToBytes(state);
  return (
    <Confirm title={`Try ${label || name(did)}?`} go="Try 3 seconds" disabled={!bytes} onClose={onClose} onGo={() => garage.tryOutput(module, did, bytes)}>
      <p>
        {label
          ? "Something in the car moves or lights up."
          : "Nobody knows yet what this one does. It can be a lamp, the horn, a lock, a window or a wiper. Keep hands, children and pets clear of all of them."}
      </p>
      <label className="tb-field">
        Value, up to 3 bytes in hex
        <input className="tb-input" value={state} maxLength={6} autoComplete="off" spellCheck={false} onChange={(e) => setState(e.target.value.toUpperCase())} />
      </label>
      <p className="tb-muted">01 usually means on. An output that wants a percentage takes 64 for 100.</p>
    </Confirm>
  );
};

const Found = ({ modules, ready }) => {
  const garage = useGarage();
  const o = useGarageState("outputs");
  const [picked, setPicked] = useState(modules[0].id);
  const [part, setPart] = useState(0);
  const [trying, setTrying] = useState(null);
  const module = modules.find((m) => m.id === picked) || modules[0];
  const mine = o.unit === module.id;
  const list = garage.outputs(module);
  return (
    <>
      <p className="tb-muted">
        Finds which outputs a module has by handing each number back to it, which moves nothing. Then try them one at a time and write down what each did. Only modules for lights, comfort and displays are offered.
      </p>
      <Panel>
        <Select label="Module" value={module.id} onChange={setPicked} options={modules.map((m) => [m.id, m.name])} />
        <Select label="Part" value={part} onChange={(v) => setPart(Number(v))} options={PARTS.map((p) => [p, `${name(p)} to ${name(p + EXPLORE_PART - 1)}`])} />
        <Button kind="main" disabled={!ready} onClick={() => garage.findOutputs(module, part)}>
          Find outputs
        </Button>
      </Panel>
      {mine && o.running && (
        <Working text={o.trying === null ? `${o.step}, ${list.length} found` : `${name(o.trying)} is on. ${o.step}`} value={o.progress} onStop={() => garage.stop()} />
      )}
      {mine && <Said {...o} />}
      {list.length > 0 && (
        <ul className="tb-files" aria-label="Outputs">
          {list.map(([did, label]) => (
            <li key={`${module.id}/${did}`} className="tb-panel">
              <b className="tb-mono">{name(did)}</b>
              <input
                className="tb-input is-words"
                aria-label={`What ${name(did)} does`}
                defaultValue={label}
                maxLength={60}
                placeholder="What it did"
                onBlur={(e) => e.target.value.trim() !== label && garage.nameOutput(module, did, e.target.value.trim())}
              />
              <Button kind="text" disabled={!ready} onClick={() => setTrying([did, label])}>
                Try
              </Button>
            </li>
          ))}
        </ul>
      )}
      {trying && <Try module={module} did={trying[0]} label={trying[1]} onClose={() => setTrying(null)} />}
    </>
  );
};

const NeedsScan = () => <Notice>Scan the car first, so the page knows which modules answer and how. Only modules that speak the older protocol, KWP2000, can do this.</Notice>;
const Unproven = () => <Notice>These requests come from kw1281test, an open source tool for VW modules of the same age. They are not confirmed on a Cayenne, so a module may refuse them.</Notice>;

/** What can happen, for the modules where it is more than a lamp or a flap. */
const DANGER = {
  "03": "The brake unit moves its valves and its pump. A wheel can come free or lock. Do this only with the car secured on a lift.",
  "02": "The gearbox switches its valves. Chock the wheels, and leave the lever in P.",
  34: "The suspension can raise or lower the car. Nobody may be under it or reach into the wheel arches.",
};

const Guided = ({ modules, ready }) => {
  const garage = useGarage();
  const o = useGarageState("outputs");
  const [picked, setPicked] = useState(modules[0].id);
  const [asking, setAsking] = useState(false);
  const module = modules.find((m) => m.id === picked) || modules[0];
  const mine = o.group === null;
  const busy = mine && o.running;
  return (
    <>
      <p className="tb-muted">The module says which part is next, and switches it on when you tap. The order is its own.</p>
      <Unproven />
      {!busy && (
        <Panel>
          <Select label="Module" value={module.id} onChange={setPicked} options={modules.map((m) => [m.id, m.name])} />
          <Button kind="main" disabled={!ready} onClick={() => setAsking(true)}>
            Start
          </Button>
        </Panel>
      )}
      {busy && !o.current && <Working text={o.step} onStop={() => garage.stop()} />}
      {busy && o.current && (
        <Panel tone={o.on ? "good" : undefined}>
          <h2 role="status">{o.on ? "On" : "Next"}</h2>
          <p>
            <b className="tb-mono">{o.current.code}</b> {o.current.text}
          </p>
          <Button kind="main" onClick={() => garage.goOn()}>
            {o.on ? "Go to the next one" : "Switch it on"}
          </Button>
          <Button kind="danger" onClick={() => garage.stop()}>
            Stop
          </Button>
        </Panel>
      )}
      {mine && <Said {...o} />}
      {asking && (
        <Confirm title={`Test the outputs of ${module.name}?`} go="Start" kind={DANGER[module.id] ? "danger" : "main"} onClose={() => setAsking(false)} onGo={() => garage.guideOutputs(module)}>
          <p>{DANGER[module.id] || "Parts of the car start moving. Keep hands and tools away from fans, belts and flaps."}</p>
          <p className="tb-muted">Engine off, ignition on.</p>
        </Confirm>
      )}
    </>
  );
};

export const Outputs = ({ ready }) => {
  const garage = useGarage();
  useGarageState("extra");
  useGarageState("history"); // a scan is what tells which modules can do it
  const car = useGarageState("car");
  const { found, guided } = garage.outputModules();
  if (car.id === "golf") return <Found modules={found} ready={ready} />;
  return guided.length ? <Guided modules={guided} ready={ready} /> : <NeedsScan />;
};

export const Basic = ({ ready }) => {
  const garage = useGarage();
  const o = useGarageState("outputs");
  useGarageState("history");
  const [picked, setPicked] = useState(null);
  const [group, setGroup] = useState("");
  const [asking, setAsking] = useState(false);
  const { guided } = garage.outputModules();
  if (!guided.length) return <NeedsScan />;
  const module = guided.find((m) => m.id === picked) || guided[0];
  const n = Number(group);
  const mine = o.group !== null;
  return (
    <>
      <p className="tb-muted">Modules have numbered procedures, such as calibrating a sensor. The numbers are in the repair manual. The page runs one until you stop it.</p>
      <Unproven />
      <Panel>
        <Select label="Module" value={module.id} onChange={setPicked} options={guided.map((m) => [m.id, m.name])} />
        <label className="tb-field">
          Group, 1 to 255
          <input className="tb-input" inputMode="numeric" maxLength={3} value={group} autoComplete="off" onChange={(e) => setGroup(e.target.value.replace(/\D/g, ""))} />
        </label>
        <Button kind="main" disabled={!ready || n < 1 || n > 255} onClick={() => setAsking(true)}>
          Start
        </Button>
      </Panel>
      {mine && o.running && <Working text={o.step} onStop={() => garage.stop()} />}
      {mine && o.values?.length > 0 && (
        <Panel>
          <Facts>
            {o.values.map((v, i) => (
              <Fact key={i} label={`Value ${i + 1}`} value={blockText(v)} />
            ))}
          </Facts>
        </Panel>
      )}
      {mine && <Said {...o} />}
      {asking && (
        <Confirm title={`Run group ${n} on ${module.name}?`} go="Run" kind="danger" onClose={() => setAsking(false)} onGo={() => garage.basicSetting(module, n)}>
          {DANGER[module.id] && <p>{DANGER[module.id]}</p>}
          <p>A group can also overwrite a calibration, and there is no backup of that: the way back is to calibrate properly. Run only a group you have from the repair manual of this car.</p>
        </Confirm>
      )}
    </>
  );
};
