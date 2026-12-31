import { useState } from "react";
import { fmtMoney, monthLong, monthShort } from "../format";
import { niceMax, topRoundedBar, useWidth } from "../chart";

/*
 * The two charts of the Afford tab, drawn at the size they have on screen.
 *
 * Two data colours only, both from the blue ramp: --blue for money that leaves
 * anyway, --blue-deep for the new purchase. Income is a neutral ink mark, not
 * a third series. AffordPanel's tables hold the same numbers as text.
 */

const SEG_GAP = 2;
const TIP_HALF = 104; // half the widest tooltip, so it stays inside the card

/**
 * One axis, one unit: picked from the top of the axis and used for every
 * tick, or "$10K" ends up sitting above "$5,000".
 */
const axisFormat = (maxCents) => {
  const max = Math.abs(maxCents) / 100;
  const step = (n, digits) => n.toLocaleString(undefined, { maximumFractionDigits: digits });
  if (max >= 1000000) return (cents) => `$${step(cents / 100 / 1000000, 1)}M`;
  if (max >= 10000) return (cents) => `$${step(cents / 100 / 1000, 1)}K`;
  return (cents) => `$${step(Math.round(cents / 100), 0)}`;
};

const tipLeft = (x, width) => Math.min(width - TIP_HALF, Math.max(TIP_HALF, x));

const Grid = ({ pad, width, y, max }) => {
  const tick = axisFormat(max);
  return [0, 0.5, 1].map((f) => (
    <g key={f}>
      <line className="afp-grid" x1={pad.l} x2={width - pad.r} y1={y(max * f)} y2={y(max * f)} />
      {f > 0 && (
        <text className="afp-tick" x={pad.l - 6} y={y(max * f) + 3}>
          {tick(max * f)}
        </text>
      )}
    </g>
  ));
};

const Tip = ({ left, top, hang, title, sub, rows }) => (
  <div className={`afp-tip ${hang ? "afp-tip--hang" : ""}`} style={{ left, top }}>
    <strong>{title}</strong>
    {sub && <span>{sub}</span>}
    {rows.map((r) => (
      <span key={r.label} className="afp-tip-row">
        <i className={`afp-tip-key afp-tip-key--${r.key}`} />
        {fmtMoney(r.cents)} {r.label}
      </span>
    ))}
  </div>
);

/** Money out per month: what was, then the average with the purchase on top. */
export const FlowChart = ({ flow, name }) => {
  const [ref, width] = useWidth(720);
  const [tip, setTip] = useState(null);
  const pad = { l: 46, r: 4, t: 24, b: 26 };
  const height = 230;
  const { bars, buyIndex } = flow;

  const base = height - pad.b;
  const y = (cents) => base - (cents / flow.yMax) * (base - pad.t);
  const bandW = (width - pad.l - pad.r) / bars.length;
  const barW = Math.min(24, Math.max(3, bandW * 0.6));
  // As many month names as fit, and always the month it's bought in.
  const every = Math.max(1, Math.ceil(30 / bandW));
  const named = (i) =>
    i === buyIndex || (i % every === 0 && (buyIndex < 0 || Math.abs(i - buyIndex) >= every));

  return (
    <div className="afp-chartwrap" ref={ref}>
      <svg viewBox={`0 0 ${width} ${height}`} className="afp-chart" role="group" aria-label="Money out per month">
        <Grid pad={pad} width={width} y={y} max={flow.yMax} />
        {buyIndex > 0 && (
          <line
            className="afp-divider"
            x1={pad.l + buyIndex * bandW}
            x2={pad.l + buyIndex * bandW}
            y1={pad.t}
            y2={base}
          />
        )}
        {bars.map((b, i) => {
          const x = pad.l + i * bandW + (bandW - barW) / 2;
          const cx = x + barW / 2;
          const hBase = base - y(b.base);
          const hNew = base - y(b.car);
          const top = Math.min(y(b.total), b.income > 0 ? y(b.income) : base);
          const show = () =>
            setTip({
              left: tipLeft(cx, width),
              top: y(b.total),
              title: fmtMoney(b.total),
              sub: `${b.longLabel}${b.projected ? ", estimated" : ""}`,
              rows: [
                { key: "base", label: b.projected ? "as usual" : "spent and bills", cents: b.base },
                { key: "car", label: "payment", cents: b.payment },
                { key: "car", label: "extra costs", cents: b.running },
                { key: "income", label: "income", cents: b.income },
                ...(b.income > 0
                  ? [
                      {
                        key: "income",
                        label: b.income >= b.total ? "left over" : "short",
                        cents: Math.abs(b.income - b.total),
                      },
                    ]
                  : []),
              ].filter((r) => r.cents > 0),
            });
          return (
            <g key={b.key}>
              {hBase > 0 &&
                (hNew > 0 ? (
                  <rect className="afp-seg--base" x={x} y={base - hBase} width={barW} height={hBase} />
                ) : (
                  <path className="afp-seg--base" d={topRoundedBar(x, base - hBase, barW, hBase)} />
                ))}
              {hNew > 0 && (
                <path
                  className="afp-seg--car"
                  d={topRoundedBar(
                    x,
                    y(b.total),
                    barW,
                    Math.max(1, hNew - (hBase > 0 && hNew > SEG_GAP + 4 ? SEG_GAP : 0))
                  )}
                />
              )}
              {b.income > 0 && (
                <line className="afp-income" x1={x - 2} x2={x + barW + 2} y1={y(b.income)} y2={y(b.income)} />
              )}
              {i === buyIndex && (
                <text className="afp-bar-label" x={Math.min(width - 28, cx)} y={Math.max(11, top - 7)}>
                  {fmtMoney(b.total)}
                </text>
              )}
              {named(i) && (
                <text className={`afp-xlabel ${i === buyIndex ? "is-buy" : ""}`} x={cx} y={height - 7}>
                  {b.label}
                </text>
              )}
              <rect
                className="afp-hit"
                x={pad.l + i * bandW}
                y={0}
                width={bandW}
                height={height}
                tabIndex={0}
                role="img"
                aria-label={`${b.longLabel}${b.projected ? ", estimated" : ""}: ${fmtMoney(b.total)} out${
                  b.car > 0 ? `, ${fmtMoney(b.car)} of it for ${name}` : ""
                }${b.income > 0 ? `, ${fmtMoney(b.income)} income` : ""}`}
                onMouseEnter={show}
                onMouseLeave={() => setTip(null)}
                onFocus={show}
                onBlur={() => setTip(null)}
              />
            </g>
          );
        })}
      </svg>
      {tip && <Tip {...tip} />}
    </div>
  );
};

/** What's still owed against what's been paid, over the whole loan. */
export const LoanChart = ({ points }) => {
  const [ref, width] = useWidth(720);
  const [at, setAt] = useState(null);
  const pad = { l: 46, r: 52, t: 16, b: 26 };
  const height = 200;

  const last = points[points.length - 1];
  const max = niceMax(Math.max(points[0].balance, last.paid, 1));
  const x = (n) => pad.l + ((width - pad.l - pad.r) * n) / Math.max(1, points.length - 1);
  const y = (cents) => height - pad.b - (cents / max) * (height - pad.b - pad.t);
  const line = (key) => points.map((p) => `${x(p.n)},${y(p[key])}`).join(" ");
  const years = Math.max(1, Math.ceil(46 / (x(12) - x(0)))); // years between names

  const point = (e) => {
    const box = e.currentTarget.getBoundingClientRect();
    const share = (((e.clientX - box.left) / box.width) * width - pad.l) / (width - pad.l - pad.r);
    setAt(points[Math.min(last.n, Math.max(0, Math.round(share * last.n)))]);
  };

  return (
    <div className="afp-chartwrap" ref={ref}>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="afp-chart"
        role="img"
        aria-label={`${fmtMoney(points[0].balance)} owed at the start, nothing by ${monthLong(
          last.key
        )}. By then ${fmtMoney(last.paid)} has been paid.`}
        onPointerDown={point}
        onPointerMove={point}
        onPointerLeave={() => setAt(null)}
      >
        <Grid pad={pad} width={width} y={y} max={max} />
        <path className="afp-area" d={`M ${x(0)},${y(0)} L ${line("balance")} L ${x(last.n)},${y(0)} Z`} />
        <polyline className="afp-line afp-line--owed" points={line("balance")} />
        <polyline className="afp-line afp-line--paid" points={line("paid")} />
        {points
          .filter((p) => p.n % (12 * years) === 0)
          .map((p) => (
            <text key={p.n} className="afp-xlabel" x={x(p.n)} y={height - 7}>
              {monthShort(p.key)} ’{p.key.slice(2, 4)}
            </text>
          ))}
        <text className="afp-end-label" x={x(last.n) + 8} y={y(last.paid) + 4}>
          {fmtMoney(last.paid, { compact: true })}
        </text>
        <text className="afp-end-label" x={x(last.n) + 8} y={y(0) + 4}>
          $0
        </text>
        {at && (
          <g aria-hidden="true">
            <line className="afp-cross" x1={x(at.n)} x2={x(at.n)} y1={pad.t} y2={y(0)} />
            <circle className="afp-dot afp-dot--owed" cx={x(at.n)} cy={y(at.balance)} r="4" />
            <circle className="afp-dot afp-dot--paid" cx={x(at.n)} cy={y(at.paid)} r="4" />
          </g>
        )}
      </svg>
      {at && (
        <Tip
          hang
          left={tipLeft(x(at.n), width)}
          top={12}
          title={monthLong(at.key)}
          sub={at.n === 0 ? "the day you buy" : `after ${at.n} payment${at.n === 1 ? "" : "s"}`}
          rows={[
            { key: "base", label: "still owed", cents: at.balance },
            { key: "car", label: "paid", cents: at.paid },
            { key: "income", label: "of that interest", cents: at.interest },
          ]}
        />
      )}
    </div>
  );
};
