import { useMemo } from "react";
import { ICONS, SHAPES, arc, place, point, scaleOf, ticks, zones } from "./shapes.mjs";

/*
 * What the page borrows from the cars' own instrument clusters. The Golf has a
 * digital one: a short needle that runs along the rim, the number in the
 * middle. The Cayenne has real dials: a long needle on a hub, the number below.
 */

const fine = () => false;

/**
 * A dial. The number itself is page text, handed in as children: a <b> for the
 * reading and a <small> for its unit.
 *
 * @param carId whose cluster it belongs to
 * @param isBad which readings are bad: they make the red on the rim
 * @param numbered every step has its number, not only the two ends
 * @param sweep the needle runs to the end and back once, as at ignition
 */
export const Dial = ({ carId, low, high, value = null, isBad = fine, numbered = false, sweep = false, children }) => {
  const digital = carId === "golf";
  const height = numbered ? 154 : 170;
  const face = useMemo(() => {
    const scale = scaleOf(low, high);
    const { marks, steps } = scale;
    const at = numbered ? marks.map((m, i) => [m, ...point(i / steps, 62)]) : [[marks[0], 32, 166], [marks[steps], 168, 166]];
    return {
      scale,
      drawing: (
        <>
          <path className="tb-dial-rim" d={arc(0, 1, 95)} />
          {zones(scale, isBad).map(([from, to]) => (
            <path key={from} className="tb-dial-red" d={arc(from, to, 95)} />
          ))}
          <path className="tb-dial-minor" d={ticks(steps * 5, 84, 88, 5)} />
          <path className="tb-dial-major" d={ticks(steps, 79, 88)} />
          {at.map(([mark, x, y]) => (
            <text key={mark} x={x} y={numbered ? y + 4 : y}>
              {mark}
            </text>
          ))}
        </>
      ),
    };
  }, [low, high, isBad, numbered]);

  return (
    <div className={`tb-dial ${digital ? "is-digital" : ""} ${numbered ? "is-large" : ""} ${value === null ? "is-off" : ""}`} style={{ "--h": height }}>
      <svg viewBox={`0 0 200 ${height}`} aria-hidden="true">
        {face.drawing}
        <g className={`tb-needle ${sweep ? "is-sweep" : ""}`} style={{ "--p": value === null ? 0 : place(face.scale, value) }}>
          {digital ? <path d="M100 5V31" /> : <path d="M100 20V112" />}
        </g>
        {!digital && <circle className="tb-dial-hub" cx="100" cy="100" r="7" />}
      </svg>
      {children}
    </div>
  );
};

/** One of the two cars from the side. Its lamp is lit when it is the chosen one, its beam when it is connected. */
export const CarShape = ({ id }) => {
  const { body, glass, lamp, beam, wheels } = SHAPES[id];
  const [rear, front, r] = wheels;
  return (
    <svg className="tb-shape" viewBox="0 0 140 44" aria-hidden="true">
      <linearGradient id={`tb-beam-${id}`}>
        <stop offset="0" stopColor="currentColor" stopOpacity="0.55" />
        <stop offset="1" stopColor="currentColor" stopOpacity="0" />
      </linearGradient>
      <path className="tb-beam" d={beam} fill={`url(#tb-beam-${id})`} />
      <path d={body} />
      <path d={glass} />
      <path className="tb-lamp" d={lamp} />
      {[rear, front].map((x) => (
        <g key={x}>
          <circle cx={x} cy="33" r={r} />
          <circle cx={x} cy="33" r={r * 0.5} />
        </g>
      ))}
    </svg>
  );
};

/** The drawing of a job, in a tile. */
export const JobIcon = ({ job }) =>
  ICONS[job] ? (
    <span className="tb-icon" aria-hidden="true">
      <svg viewBox="0 0 24 24">
        <path d={ICONS[job]} />
      </svg>
    </span>
  ) : null;
