import { useState } from "react";
import { useWidth } from "../chart";
import { fmtMoney } from "../format";

/*
 * One bar per month (or year): the frame both dashboard charts share. It draws
 * the scale, the labels, the tooltip and the part you can tap; `draw` puts the
 * marks in. It is drawn at the size it has on screen, so twelve months fit a
 * phone and the text never shrinks.
 */

const PAD = { l: 46, r: 4, t: 22, b: 26 };
const TIP_HALF = 90; // half the widest tooltip, so it stays inside the card

const PeriodChart = ({
  series,
  selected,
  onSelect,
  height,
  label,
  high, // top of the scale, in cents
  low = 0, // how far it goes below zero, in cents
  ticks,
  draw, // (item, { x, barW, y }) => marks
  peak, // (item) => the amount the label and tooltip sit on
  tag, // (item) => the text over the selected bar
  describe, // (item) => { value, rows, sub, spoken }
}) => {
  const [ref, width] = useWidth(720);
  const [tip, setTip] = useState(null);

  const bandW = (width - PAD.l - PAD.r) / series.length;
  const barW = Math.min(24, bandW * 0.6);
  const scale = (height - PAD.t - PAD.b) / (high + low || 100);
  const y = (cents) => PAD.t + (high - cents) * scale;

  return (
    <div className="bdb-chartwrap" ref={ref}>
      <svg viewBox={`0 0 ${width} ${height}`} className="bdb-chart" role="group" aria-label={label}>
        {ticks.map((cents) => (
          <g key={cents}>
            <line className="bdb-grid" x1={PAD.l} x2={width - PAD.r} y1={y(cents)} y2={y(cents)} />
            {(cents === 0 || Math.abs(cents) * scale >= 14) && (
              <text className="bdb-tick" x={PAD.l - 6} y={y(cents) + 3}>
                {cents < 0 ? "−" : ""}
                {fmtMoney(Math.abs(cents), { compact: true })}
              </text>
            )}
          </g>
        ))}

        {series.map((s, i) => {
          const x = PAD.l + i * bandW + (bandW - barW) / 2;
          const cx = x + barW / 2;
          const top = peak(s);
          const text = describe(s);
          const show = () =>
            setTip({
              ...text,
              title: s.longLabel,
              left: `${(Math.min(width - TIP_HALF, Math.max(TIP_HALF, cx)) / width) * 100}%`,
              top: `${(y(Math.max(top, 0)) / height) * 100}%`,
            });
          return (
            <g key={s.key} className={s.key === selected ? "is-selected" : ""}>
              {draw(s, { x, barW, y })}
              {s.key === selected && tag(s) && (
                <text
                  className="bdb-bar-label"
                  x={Math.min(width - 24, cx)}
                  y={top < 0 ? Math.min(height - PAD.b + 4, y(top) + 13) : y(top) - 6}
                >
                  {tag(s)}
                </text>
              )}
              <text className="bdb-xlabel" x={cx} y={height - 6}>
                {s.label}
              </text>
              <rect
                className="bdb-hit"
                x={PAD.l + i * bandW}
                y={0}
                width={bandW}
                height={height}
                tabIndex={0}
                role="button"
                aria-pressed={s.key === selected}
                aria-label={`${s.longLabel}: ${text.spoken}`}
                onMouseEnter={show}
                onMouseLeave={() => setTip(null)}
                onFocus={show}
                onBlur={() => setTip(null)}
                onClick={() => onSelect(s.key)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelect(s.key);
                  }
                }}
              />
            </g>
          );
        })}
      </svg>

      {tip && (
        <div className="bdb-tip" style={{ left: tip.left, top: tip.top }}>
          <strong>{tip.value}</strong>
          <span>{tip.title}</span>
          {tip.rows.map((r) => (
            <span key={r.key} className="bdb-tip-row">
              <i className={`bdb-tip-key bdb-tip-key--${r.key}`} />
              {fmtMoney(r.cents)} {r.label}
            </span>
          ))}
          {tip.sub && <span>{tip.sub}</span>}
        </div>
      )}
    </div>
  );
};

export default PeriodChart;
