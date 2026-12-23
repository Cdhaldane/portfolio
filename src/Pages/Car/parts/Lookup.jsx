import { useEffect, useState } from "react";
import { Panel, useGarage, useGarageState } from "./bits";

/* What a code means, without a car: the whole table, by code or by words. */

const Lookup = () => {
  const garage = useGarage();
  const car = useGarageState("car");
  const [query, setQuery] = useState("");
  const [ready, setReady] = useState(garage.texts.loaded);

  useEffect(() => {
    let here = true;
    garage.textsReady().then(() => here && setReady(garage.texts.loaded));
    return () => {
      here = false;
    };
  }, [garage]);

  const asked = query.trim().length >= 2;
  const { found, total } = garage.lookUp(query);
  return (
    <Panel>
      <h2>Look up a code</h2>
      <p className="tb-muted">Type a code, its first characters, or words such as &quot;boost&quot;. Works without the car.</p>
      <input
        className="tb-input is-words"
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={car.id === "golf" ? "P0299" : "P1373"}
        aria-label="Code or words"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
      />
      {asked && !ready && <p className="tb-muted">The list of codes has not loaded yet.</p>}
      {asked && ready && !total && <p className="tb-muted">Not on the list.</p>}
      {found.length > 0 && (
        <ul className="tb-codes" aria-label="Codes found">
          {found.map((f) => (
            <li key={f.code}>
              <b className="tb-mono">{f.code}</b>
              <span>{f.text}</span>
              {f.note && <small className="tb-note">{f.note}</small>}
            </li>
          ))}
        </ul>
      )}
      {total > found.length && (
        <p className="tb-muted">
          {found.length} of {total} shown. Type more to narrow it down.
        </p>
      )}
    </Panel>
  );
};

export default Lookup;
