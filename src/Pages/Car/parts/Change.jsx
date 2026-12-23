import { useState } from "react";
import { hex, hex2, hexToBytes } from "../core/bytes.mjs";
import { stamp } from "../core/report.mjs";
import { CHANNELS, CODING, LOGINS, changedBytes, switchesFor } from "../core/services.mjs";
import { Button, Confirm, Fact, Facts, Notice, Panel, Row, Select, Working, shareText, useGarage, useGarageState } from "./bits";

/* Coding and adaptations: read what a module holds, change bytes of it, write it back. */

const BITS = [7, 6, 5, 4, 3, 2, 1, 0];
/** Modules the car drives, steers or brakes with. */
const DRIVING = new Set(["01", "02", "03", "13", "22", "44"]);
const didText = (did) => did.toString(16).toUpperCase().padStart(4, "0");
const numberOf = (bytes) => bytes.reduce((n, b) => n * 256 + b, 0);

const Diff = ({ changes }) => (
  <Facts>
    {changes.map(([i, a, b]) => (
      <Fact key={i} label={`Byte ${i}`} value={`${hex2(a)} → ${hex2(b)}`} />
    ))}
  </Facts>
);

const Bytes = ({ data, draft, at, onPick }) => (
  <div className="tb-bytes" role="group" aria-label="Bytes">
    {Array.from(draft, (b, i) => (
      <button key={i} type="button" className={b === data[i] ? "" : "is-changed"} aria-pressed={i === at} aria-label={`Byte ${i}: ${hex2(b)}`} onClick={() => onPick(i)}>
        <small>{i}</small>
        {hex2(b)}
      </button>
    ))}
  </div>
);

const Editor = ({ kind, module, ready }) => {
  const garage = useGarage();
  const { did, data, info, next } = useGarageState("change");
  const [draft, setDraft] = useState(next || data);
  const [at, setAt] = useState(() => changedBytes(data, next || data)[0]?.[0] ?? 0);
  const [code, setCode] = useState("");
  const [asking, setAsking] = useState(false);

  const flip = (byte, bit) => setDraft((d) => d.map((b, i) => (i === byte ? b ^ (1 << bit) : b)));
  const isSet = (byte, bit) => (draft[byte] & (1 << bit)) !== 0;
  const setNumber = (n) => {
    if (!Number.isInteger(n) || n < 0 || n >= 256 ** data.length) return;
    setDraft(Uint8Array.from(data, (_, i) => Math.floor(n / 256 ** (data.length - 1 - i)) % 256));
  };
  const changes = changedBytes(data, draft);
  const switches = kind === "coding" ? switchesFor(module.id, data, info.odx) : [];
  const logins = LOGINS[module.id] || [];
  const writable = garage.canWrite(module, did);
  const driving = DRIVING.has(module.id);

  return (
    <>
      <Panel>
        <h2>
          {module.name}
          {kind === "adapt" && <span className="tb-mono">{didText(did)}</span>}
        </h2>
        <p className="tb-muted">{[info.name, info.part, info.software && `software ${info.software}`].filter(Boolean).join(", ") || "This module does not name itself."}</p>
        <Bytes data={data} draft={draft} at={at} onPick={setAt} />
        {writable ? (
          <>
            <h3>Byte {at}</h3>
            <div className="tb-bits" role="group" aria-label={`Bits of byte ${at}`}>
              {BITS.map((bit) => (
                <button key={bit} type="button" aria-pressed={isSet(at, bit)} aria-label={`Bit ${bit}`} onClick={() => flip(at, bit)}>
                  <small>{bit}</small>
                  {isSet(at, bit) ? 1 : 0}
                </button>
              ))}
            </div>
            {kind === "adapt" && data.length <= 4 && (
              <label className="tb-field">
                As a number
                <input className="tb-input" type="number" inputMode="numeric" min={0} max={256 ** data.length - 1} value={numberOf(draft)} onChange={(e) => setNumber(Number(e.target.value))} />
              </label>
            )}
          </>
        ) : (
          <p>This one can only be read here. It belongs to the odometer or to keys.</p>
        )}
      </Panel>

      {switches.length > 0 && (
        <Panel>
          <h2>Known switches</h2>
          <div className="tb-switches">
            {switches.map((s) => (
              <label key={s.name}>
                <span>
                  {s.name}
                  <small>
                    Byte {s.byte}, bit {s.bit}, from {s.from}
                  </small>
                </span>
                <input type="checkbox" checked={isSet(s.byte, s.bit)} onChange={() => flip(s.byte, s.bit)} />
              </label>
            ))}
          </div>
          <p className="tb-muted">Not from VW, and not the same in every model year. If one does nothing on this car, write the backup back.</p>
        </Panel>
      )}

      {changes.length > 0 && (
        <Panel>
          <h2>What changes</h2>
          <Diff changes={changes} />
          <label className="tb-field">
            Login, if the module asks for one
            <input className="tb-input" inputMode="numeric" autoComplete="off" maxLength={7} value={code} placeholder="None" onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
          </label>
          {logins.length > 0 && <p className="tb-muted">Published for this module: {logins.map(([n, use]) => `${n} (${use})`).join(", ")}.</p>}
          <Row>
            <Button onClick={() => setDraft(data)}>Undo</Button>
            <Button kind="main" disabled={!ready} onClick={() => setAsking(true)}>
              Write
            </Button>
          </Row>
        </Panel>
      )}

      {asking && (
        <Confirm title={`Write to ${module.name}?`} go="Write" kind={driving ? "danger" : "main"} onClose={() => setAsking(false)} onGo={() => garage.writeChange(draft, code ? Number(code) : null)}>
          <Diff changes={changes} />
          {driving && (
            <p>The car drives, steers or brakes with this module, and a wrong value can switch a safety function off. Write only what you have from a source you trust, and try it slowly afterwards.</p>
          )}
          <p className="tb-muted">Engine off, ignition on, and leave both alone until it is done. The old data is saved first, so it can be written back.</p>
        </Confirm>
      )}
    </>
  );
};

const Backups = ({ kind, ready }) => {
  const garage = useGarage();
  const car = useGarageState("car");
  const all = garage.backups();
  const modules = garage.changeable();
  const list = all.filter((b) => (b.did === CODING) === (kind === "coding"));
  if (!list.length) return null;
  const share = () => {
    const line = (b) => [new Date(b.at).toISOString(), b.unit, b.name, didText(b.did), b.data, b.part, b.software].join("\t");
    shareText(`${car.id}-backups.txt`, `Saved\tModule\tName\tNumber\tData\tPart\tSoftware\n${all.map(line).join("\n")}\n`);
  };
  return (
    <>
      <h2 className="tb-heading">Backups</h2>
      <p className="tb-muted">What modules held before. They are in this browser only: share them once, so they survive when its data is cleared.</p>
      <Button onClick={share}>Share all backups</Button>
      <ul className="tb-files" aria-label="Backups">
        {list.map((b) => {
          const module = modules.find((m) => m.id === b.unit);
          return (
            <li key={`${b.at}/${b.unit}/${b.did}`} className="tb-panel">
              <span>
                <b>
                  {b.name}
                  {kind === "adapt" && ` ${didText(b.did)}`}
                </b>
                <small>{stamp(b.at)}</small>
                <small className="tb-mono">{b.data}</small>
              </span>
              <Button kind="text" disabled={!ready || !module} onClick={() => garage.readChange(kind, module, b.did, b.data)}>
                Load
              </Button>
            </li>
          );
        })}
      </ul>
    </>
  );
};

const Change = ({ kind, ready }) => {
  const garage = useGarage();
  useGarageState("extra"); // modules the search finds can be changed too
  const c = useGarageState("change");
  const modules = garage.changeable();
  const [picked, setPicked] = useState(kind === "adapt" ? "17" : "09");
  const [number, setNumber] = useState("22A4");
  const module = modules.find((m) => m.id === picked) || modules[0];
  const mine = c.kind === kind;
  const shown = mine && c.data && !c.running ? modules.find((m) => m.id === c.unit) : null;

  const known = CHANNELS[module.id] || {};
  const typed = number.length === 4 ? hexToBytes(number) : null;
  const did = kind === "coding" ? CODING : typed && numberOf(typed);
  const pick = (id) => {
    setPicked(id);
    const [first] = Object.keys(CHANNELS[id] || {});
    if (first) setNumber(didText(Number(first)));
  };

  return (
    <>
      <p className="tb-muted">
        {kind === "coding"
          ? "The coding tells a module which features the car has. Read it, change single bits, and write it back. Change one thing at a time, and look at what it did before the next."
          : "Single settings of a module, each under its own number. Diagnostic programs often show that number in decimal: 8868 there is 22A4 here."}
      </p>
      <Panel>
        <Select label="Module" value={module.id} onChange={pick} options={modules.map((m) => [m.id, m.name])} />
        {kind === "adapt" && (
          <>
            {Object.keys(known).length > 0 && (
              <Select
                label="Known numbers"
                value={known[did] ? did : ""}
                onChange={(v) => v && setNumber(didText(Number(v)))}
                options={[["", "Another number"], ...Object.entries(known).map(([n, text]) => [n, `${didText(Number(n))} ${text}`])]}
              />
            )}
            <label className="tb-field">
              Number, four digits in hex
              <input className="tb-input" value={number} maxLength={4} autoComplete="off" autoCorrect="off" spellCheck={false} onChange={(e) => setNumber(e.target.value.toUpperCase())} />
            </label>
          </>
        )}
        <Button kind="main" disabled={!ready || did === null || did >= 0xf000} onClick={() => garage.readChange(kind, module, did)}>
          Read
        </Button>
        {kind === "coding" && (
          <Button disabled={!ready} onClick={() => garage.saveCodings()}>
            Save the coding of every module
          </Button>
        )}
      </Panel>
      {mine && c.running && <Working text={c.step} />}
      {mine && c.message && <Notice>{c.message}</Notice>}
      {mine && c.done && (
        <Panel tone="good">
          <p role="status">{c.done}</p>
        </Panel>
      )}
      {shown && <Editor key={`${c.unit}/${c.did}/${hex(c.data)}/${c.next ? hex(c.next) : ""}`} kind={kind} module={shown} ready={ready} />}
      <Backups kind={kind} ready={ready} />
    </>
  );
};

export default Change;
