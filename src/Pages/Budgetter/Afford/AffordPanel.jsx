import { useCallback, useEffect, useMemo, useState } from "react";
import {
  fmtMoney,
  fmtMoneyExact,
  monthShort,
  monthLong,
  addMonths,
  monthDiff,
  currentMonthKey,
  fixedForMonth,
  incomeForMonth,
} from "../format";
import { niceMax } from "../chart";
import { failureText } from "../session";
import ConfirmButton from "../ConfirmButton";
import Dropdown from "../Dropdown";
import { FlowChart, LoanChart } from "./AffordCharts";
import {
  amortize,
  purchaseCosts,
  spendBaseline,
  paymentLimits,
  affordablePrice,
  verdict,
  downPaymentRunway,
} from "./loan";
import "./AffordPanel.css";

/*
 * The Afford tab: can we carry this purchase? Built for a car, but it's only
 * a price, some cash, a loan and running costs.
 *
 *   1. What it costs: the loan arithmetic, in loan.js.
 *   2. What fits: real income and spending over the last six months, from the
 *      same /api/budget/summary the dashboard uses, with the same idea of
 *      "saved", so the two can't disagree.
 *
 * Nothing here changes your numbers. A plan is saved as its inputs only
 * (budget_plans), and "Add it to your bills" is the one thing that writes a
 * bill: the payment and the insurance, not fuel and upkeep, which arrive as
 * card charges and would count twice.
 */

const WINDOW = 6; // months of history the recommendation is based on
const MAX_PROJECTED = 36; // bound the chart if the purchase is years out

const TERMS = [24, 36, 48, 60, 72, 84];
const HORIZONS = [12, 24];

// The API's ceilings (plans.js), enforced here too — so a fat-fingered extra
// zero can never render a $5.7M payment the server would refuse to save. The
// clamp is visible: saving writes the clamped value back into the form.
const MONEY_MAX = 100_000_000; // $1M
const RUNNING_MAX = 1_000_000; // $10k/month
const RUNWAY_MAX = 120; // past ten years of saving, say so in words

const nextMonthKey = () => addMonths(currentMonthKey(), 1);

const DEFAULT_FORM = {
  label: "New car",
  price: "30000",
  tax: "13",
  down: "5000",
  tradeIn: "",
  apr: "6.9",
  term: "60",
  insurance: "150",
  fuel: "200",
  maintenance: "75",
  startMonth: "",
};

// Inputs are text so a half-typed "1" never becomes a NaN chart. Anything
// unparseable reads as zero, which shows up honestly in the numbers.
const dollarsToCents = (s) => {
  const n = parseFloat(String(s).replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
};
const pctToBps = (s) => {
  const n = parseFloat(String(s).replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
};
const clampInt = (s, fallback, min, max) => {
  const n = parseInt(String(s).replace(/[^0-9]/g, ""), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
};

const formToPlan = (form) => {
  const money = (s) => Math.min(MONEY_MAX, dollarsToCents(s));
  const running = (s) => Math.min(RUNNING_MAX, dollarsToCents(s));
  return {
    label: form.label.trim() || "Purchase",
    priceCents: money(form.price),
    taxBps: Math.min(3000, pctToBps(form.tax)),
    downCents: money(form.down),
    tradeInCents: money(form.tradeIn),
    aprBps: Math.min(5000, pctToBps(form.apr)),
    termMonths: clampInt(form.term, 60, 1, 120),
    insuranceCents: running(form.insurance),
    fuelCents: running(form.fuel),
    maintenanceCents: running(form.maintenance),
    startMonth: form.startMonth || nextMonthKey(),
  };
};

const planToForm = (row) => ({
  label: row.label,
  price: String(row.price_cents / 100),
  tax: String(row.tax_bps / 100),
  down: row.down_cents ? String(row.down_cents / 100) : "",
  tradeIn: row.trade_in_cents ? String(row.trade_in_cents / 100) : "",
  apr: String(row.apr_bps / 100),
  term: String(row.term_months),
  insurance: row.insurance_cents ? String(row.insurance_cents / 100) : "",
  fuel: row.fuel_cents ? String(row.fuel_cents / 100) : "",
  maintenance: row.maintenance_cents ? String(row.maintenance_cents / 100) : "",
  startMonth: row.start_month,
});

/** Everything derived from one scenario's inputs — used by the panel and by
 *  the compare table, so a saved plan's row and the open chart always agree. */
const derive = (input) => {
  const costs = purchaseCosts(input);
  const loan = amortize(costs.financedCents, input.aprBps, input.termMonths);
  const runningCents =
    input.insuranceCents + input.fuelCents + input.maintenanceCents;
  return {
    ...input,
    ...costs,
    loan,
    runningCents,
    totalMonthlyCents: loan.payment + runningCents,
  };
};

const AffordPanel = ({ fetchJson, refreshToken, onMutate, onOpenMonthly }) => {
  const [summary, setSummary] = useState(null);
  const [plans, setPlans] = useState([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [saving, setSaving] = useState(false);
  const [activeId, setActiveId] = useState(null); // null = unsaved draft
  const [form, setForm] = useState(() => ({
    ...DEFAULT_FORM,
    startMonth: nextMonthKey(),
  }));
  const [horizon, setHorizon] = useState(12);
  const [pushed, setPushed] = useState(null); // { id, text } once it's in the bills
  const [pushError, setPushError] = useState("");

  const load = useCallback(async () => {
    setBusy(true);
    setError("");
    const [summaryRes, plansRes] = await Promise.all([
      fetchJson("/api/budget/summary"),
      fetchJson("/api/budget/plans"),
    ]);
    setBusy(false);
    if (!summaryRes.res.ok || !summaryRes.data) {
      setError(failureText(summaryRes, "Couldn't load your spending."));
    } else {
      setSummary(summaryRes.data);
    }
    if (plansRes.res.ok && plansRes.data) setPlans(plansRes.data.plans || []);
  }, [fetchJson]);

  useEffect(() => {
    load();
  }, [load, refreshToken]);

  const recurring = useMemo(() => summary?.recurring || [], [summary]);
  const incomeSources = useMemo(() => summary?.income || [], [summary]);

  // ---- what the household actually earns and spends ----

  // month key -> card charges (statement spending only, weighted by count_pct
  // upstream in SQL).
  const cardByMonth = useMemo(() => {
    const index = new Map();
    for (const row of summary?.months || []) {
      index.set(row.month, (index.get(row.month) || 0) + row.spend_cents);
    }
    return index;
  }, [summary]);

  const baselineRows = useMemo(() => {
    const keys = [...cardByMonth.keys()].sort();
    if (!keys.length) return [];
    // The current calendar month is nearly always a PARTIAL statement.
    // Counting it would understate spending and inflate the recommendation —
    // the dangerous direction to be wrong in — so drop it whenever there's
    // enough history to stand without it.
    const thisMonth = currentMonthKey();
    const usable =
      keys[keys.length - 1] === thisMonth && keys.length > 3
        ? keys.slice(0, -1)
        : keys;
    return usable.slice(-WINDOW).map((key) => ({
      key,
      income: incomeForMonth(incomeSources, key),
      card: cardByMonth.get(key) || 0,
      fixed: fixedForMonth(recurring, key),
    }));
  }, [cardByMonth, incomeSources, recurring]);

  const baseline = useMemo(() => spendBaseline(baselineRows), [baselineRows]);
  const limits = useMemo(
    () => paymentLimits({ avgIncome: baseline.avgIncome, avgSurplus: baseline.avgSurplus }),
    [baseline]
  );

  // ---- what the scenario costs ----

  const plan = useMemo(() => derive(formToPlan(form)), [form]);
  const { loan, runningCents, totalMonthlyCents } = plan;

  const call = useMemo(
    () =>
      verdict({
        totalMonthlyCents,
        limits,
        leanestSurplus: baseline.leanest?.surplus ?? null,
      }),
    [totalMonthlyCents, limits, baseline]
  );

  const maxPrice = useMemo(
    () =>
      affordablePrice({
        limitCents: limits.recommended,
        runningCents,
        aprBps: plan.aprBps,
        termMonths: plan.termMonths,
        cashCents: plan.cashDownCents,
        taxBps: plan.taxBps,
      }),
    [limits.recommended, runningCents, plan]
  );

  // Saved scenarios, costed. Memoized because it amortizes every scenario's
  // full term and the form re-renders on every keystroke.
  const comparisons = useMemo(
    () =>
      plans.map((row) => ({
        row,
        derived: derive({
          priceCents: row.price_cents,
          taxBps: row.tax_bps,
          downCents: row.down_cents,
          tradeInCents: row.trade_in_cents,
          aprBps: row.apr_bps,
          termMonths: row.term_months,
          insuranceCents: row.insurance_cents,
          fuelCents: row.fuel_cents,
          maintenanceCents: row.maintenance_cents,
        }),
      })),
    [plans]
  );

  const runway = downPaymentRunway(plan.downCents, baseline.avgSurplus);

  // ---- chart 1: monthly money out, before and after ----

  const flow = useMemo(() => {
    const history = baselineRows.map((row) => ({
      key: row.key,
      label: monthShort(row.key),
      longLabel: monthLong(row.key),
      base: row.card + row.fixed,
      payment: 0,
      running: 0,
      income: row.income,
      projected: false,
    }));

    const lastReal = baselineRows.length
      ? baselineRows[baselineRows.length - 1].key
      : null;
    const firstProjected = lastReal ? addMonths(lastReal, 1) : currentMonthKey();
    // A purchase month in the past can't be charted as future — the plan
    // keeps the user's value, the projection starts where history ends.
    const buyMonth =
      plan.startMonth > firstProjected ? plan.startMonth : firstProjected;
    const lead = Math.max(0, Math.min(MAX_PROJECTED - 1, monthDiff(firstProjected, buyMonth)));
    const count = Math.min(MAX_PROJECTED, lead + horizon);

    const projected = [];
    for (let i = 0; i < count; i++) {
      const key = addMonths(firstProjected, i);
      const since = monthDiff(buyMonth, key);
      const owned = since >= 0;
      projected.push({
        key,
        label: monthShort(key),
        longLabel: monthLong(key),
        base: baseline.avgOutflow,
        // The payment stops when the loan is paid off; the running costs
        // don't. Visible whenever the horizon outlives the term.
        payment: owned && since < plan.termMonths ? loan.payment : 0,
        running: owned ? runningCents : 0,
        income: incomeForMonth(incomeSources, key),
        projected: true,
      });
    }

    const bars = [...history, ...projected].map((b) => ({
      ...b,
      car: b.payment + b.running,
      total: b.base + b.payment + b.running,
    }));
    return {
      bars,
      buyIndex: bars.findIndex((b) => b.key === buyMonth),
      yMax: niceMax(Math.max(...bars.map((b) => Math.max(b.total, b.income)), 1)),
    };
  }, [baselineRows, baseline.avgOutflow, plan, loan.payment, runningCents, horizon, incomeSources]);

  // ---- chart 2: what's owed vs what's been paid, whole term ----

  const payoff = useMemo(() => {
    // Month 0 is the drive-away moment: you've paid the cash, you owe the
    // loan. Point n is therefore the state at the START of month
    // startMonth + n, after n payments — which is why the payoff month (the
    // month of the LAST payment) is months − 1, matching the end_month the
    // "Add it to your bills" button writes.
    const points = [
      { n: 0, key: plan.startMonth, balance: plan.financedCents, paid: plan.cashDownCents, interest: 0 },
      ...loan.rows.map((r) => ({
        n: r.n,
        key: addMonths(plan.startMonth, r.n),
        balance: r.balance,
        paid: plan.cashDownCents + r.cumPaid,
        interest: r.cumInterest,
      })),
    ];
    return {
      points,
      payoffMonth: addMonths(plan.startMonth, Math.max(0, loan.months - 1)),
    };
  }, [plan, loan]);

  // ---- saved plans ----

  const selectPlan = (row) => {
    setActiveId(row.id);
    setPushError("");
    setForm(planToForm(row));
    setSaveError("");
    setPushed(null);
  };

  const newPlan = () => {
    setActiveId(null);
    setPushError("");
    setForm({ ...DEFAULT_FORM, startMonth: nextMonthKey() });
    setSaveError("");
    setPushed(null);
  };

  const savePlan = async () => {
    setSaveError("");
    setSaving(true);
    const body = formToPlan(form);
    const reply = await fetchJson("/api/budget/plans", {
      method: activeId ? "PATCH" : "POST",
      body: JSON.stringify(activeId ? { id: activeId, ...body } : body),
    });
    const { res, data } = reply;
    setSaving(false);
    if (!res.ok || !data?.ok) {
      setSaveError(failureText(reply, "Couldn't save that plan."));
      return;
    }
    // The saved row is authoritative (the server rounds and clamps), so adopt
    // it. A response without one — the dev preview's stubbed mutations —
    // falls back to a reload rather than throwing.
    if (!data.plan) {
      await load();
      return;
    }
    setPlans((prev) =>
      activeId
        ? prev.map((p) => (p.id === data.plan.id ? data.plan : p))
        : [...prev, data.plan]
    );
    setActiveId(data.plan.id);
    setForm(planToForm(data.plan));
  };

  const deletePlan = async () => {
    if (!activeId) return;
    setSaveError("");
    setSaving(true);
    const reply = await fetchJson(`/api/budget/plans?id=${activeId}`, {
      method: "DELETE",
    });
    setSaving(false);
    if (reply.res.ok && reply.data?.ok) {
      setPlans((prev) => prev.filter((p) => p.id !== activeId));
      newPlan();
    } else {
      setSaveError(failureText(reply, "Couldn't delete that plan."));
    }
  };

  /*
   * Bought it: the loan payment and the insurance become bills. The payment
   * gets the loan's last month as its end, so it stops counting by itself
   * once it's paid off.
   */
  const pushToMonthly = async () => {
    setPushError("");
    setSaving(true);
    const name = plan.label.slice(0, 45); // a bill's name fits 60
    const bills = [
      {
        label: `${name} payment`,
        amountCents: loan.payment,
        endMonth: addMonths(plan.startMonth, Math.max(0, loan.months - 1)),
      },
      { label: `${name} insurance`, amountCents: plan.insuranceCents, endMonth: null },
    ].filter((b) => b.amountCents > 0);
    const added = [];
    let failed = "";
    for (const bill of bills) {
      const reply = await fetchJson("/api/budget/recurring", {
        method: "POST",
        body: JSON.stringify({ ...bill, category: "Transport", startMonth: plan.startMonth, onCard: false }),
      });
      if (!reply.res.ok || !reply.data?.ok) {
        failed = failureText(reply, "Couldn't add it to your bills.");
        break;
      }
      added.push(`${bill.label} (${fmtMoneyExact(bill.amountCents)} a month)`);
    }
    setSaving(false);
    if (added.length) {
      // Said even when the second one failed: trying again would add the
      // first one twice.
      const text = added.join(" and ") + (failed ? `, but not the ${name} insurance` : "");
      setPushed({ id: activeId ?? "draft", text });
      onMutate?.();
    } else {
      setPushError(failed);
    }
  };

  // ---- render ----

  if (!summary) {
    return busy ? (
      <p className="bud-empty">Working out what you can afford…</p>
    ) : (
      <div className="bud-empty">
        <p>{error}</p>
        <button type="button" className="bud-btn" onClick={load}>
          Try again
        </button>
      </div>
    );
  }

  const field = (key, label) => (
    <label className="bud-field">
      {label}
      <input
        className="bud-input"
        inputMode="decimal"
        value={form[key]}
        onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
      />
    </label>
  );
  const incomeLink = (text) => (
    <button type="button" className="bud-link" onClick={onOpenMonthly}>
      {text}
    </button>
  );
  const ofSpare = (cents) => `${Math.min(100, (cents / limits.ceiling) * 100)}%`;
  const rate = `${(plan.aprBps / 100).toFixed(2)}%`;
  const alreadyPushed = pushed && pushed.id === (activeId ?? "draft");

  return (
    <div className="bud-panel">
      {error && (
        <div className="bud-actions" role="alert">
          <p className="bud-error">{error}</p>
          <button type="button" className="bud-btn" onClick={load}>
            Try again
          </button>
        </div>
      )}

      {plans.length > 0 && (
        <div className="afp-saved" role="group" aria-label="Saved plans">
          {plans.map((p) => (
            <button
              key={p.id}
              type="button"
              className="afp-plan"
              aria-pressed={activeId === p.id}
              onClick={() => selectPlan(p)}
            >
              <span>{p.label}</span>
              <small>{fmtMoney(p.price_cents, { compact: true })}</small>
            </button>
          ))}
          <button type="button" className="afp-plan" aria-pressed={activeId === null} onClick={newPlan}>
            New plan
          </button>
        </div>
      )}

      <div className="afp-top">
        {/* ---- what you want to buy ---- */}
        <section className="bud-card" aria-label="What you want to buy">
          <div className="bud-fields afp-fields">
            <label className="bud-field afp-wide">
              What is it
              <input
                className="bud-input"
                maxLength={60}
                value={form.label}
                onChange={(e) => setForm((f) => ({ ...f, label: e.target.value }))}
              />
            </label>
            {field("price", "Price before tax")}
            {field("tax", "Sales tax %")}
            {field("down", "Cash down")}
            {field("tradeIn", "Trade-in")}
            {field("apr", "Interest %")}
            <div className="bud-field">
              Loan length
              <Dropdown
                ariaLabel="Loan length"
                value={form.term}
                onChange={(v) => setForm((f) => ({ ...f, term: v }))}
                options={TERMS.map((t) => ({ value: String(t), label: `${t} months` }))}
              />
            </div>
            <label className="bud-field afp-wide">
              Buying in
              <input
                type="month"
                className="bud-input"
                value={form.startMonth}
                onChange={(e) => setForm((f) => ({ ...f, startMonth: e.target.value }))}
              />
            </label>
          </div>

          <h3 className="afp-h3">Extra costs per month</h3>
          <div className="bud-fields afp-fields afp-fields--3">
            {field("insurance", "Insurance")}
            {field("fuel", "Fuel")}
            {field("maintenance", "Upkeep")}
          </div>

          <div className="bud-actions afp-save">
            <button type="button" className="bud-btn" onClick={savePlan} disabled={saving}>
              {activeId ? "Save changes" : "Save this plan"}
            </button>
            {activeId && (
              <ConfirmButton
                className="bud-btn--danger"
                question={`Delete the plan “${form.label}”?`}
                yes="Delete"
                disabled={saving}
                onConfirm={deletePlan}
              >
                Delete
              </ConfirmButton>
            )}
          </div>
          {saveError && (
            <p className="bud-error" role="alert">
              {saveError}
            </p>
          )}
        </section>

        {/* ---- the answer ---- */}
        <section className="bud-card" aria-label="Can you afford it">
          <p className="afp-label">{loan.months > 0 ? "Monthly payment" : "Paid in cash"}</p>
          <p className="afp-hero">{fmtMoneyExact(loan.months > 0 ? loan.payment : plan.allInCents)}</p>
          {loan.months > 0 && (
            <p className="bud-sub">
              {fmtMoney(plan.financedCents)} borrowed at {rate} for {loan.months} months
            </p>
          )}

          <p className={`afp-verdict is-${call.level}`}>
            {call.level === "fits" && (
              <>
                <strong>✓ It fits.</strong> {fmtMoney(totalMonthlyCents)} a month in all is {fmtMoney(call.room)}{" "}
                under your limit. You'd still save about{" "}
                {fmtMoney(Math.max(0, baseline.avgSurplus - totalMonthlyCents))} a month.
              </>
            )}
            {call.level === "tight" && (
              <>
                <strong>▲ It's tight.</strong> {fmtMoney(totalMonthlyCents)} a month in all is{" "}
                {fmtMoney(call.overBy)} over your limit, and{" "}
                {Math.round((totalMonthlyCents / Math.max(1, baseline.avgSurplus)) * 100)}% of what you have spare.
              </>
            )}
            {call.level === "over" && (
              <>
                <strong>▲ Too much.</strong> {fmtMoney(totalMonthlyCents)} a month in all is{" "}
                {fmtMoney(call.overBy)} more than you have spare.
              </>
            )}
            {call.level === "unknown" && <>{incomeLink("Add your income")} and this tells you whether it fits.</>}
          </p>

          {/* The whole track is every spare dollar; the mark is the limit. */}
          {limits.known && limits.ceiling > 0 && (
            <div>
              <div
                className="afp-meter"
                role="img"
                aria-label={`${fmtMoney(totalMonthlyCents)} of the ${fmtMoney(limits.ceiling)} you have spare`}
              >
                <div
                  className={`afp-meter-fill ${call.level === "over" ? "is-over" : ""}`}
                  style={{ transform: `scaleX(${Math.min(1, totalMonthlyCents / limits.ceiling)})` }}
                />
                <div className="afp-meter-mark" style={{ left: ofSpare(limits.recommended) }} />
              </div>
              <div className="afp-meter-scale">
                <span>Limit {fmtMoney(limits.recommended)}</span>
                <span>Spare {fmtMoney(limits.ceiling)}</span>
              </div>
            </div>
          )}

          <dl className="afp-facts">
            <div>
              <dt>Everything, per month</dt>
              <dd>{fmtMoney(totalMonthlyCents)}</dd>
            </div>
            {maxPrice != null && (
              <div>
                <dt>Price that would fit</dt>
                <dd>{fmtMoney(maxPrice)}</dd>
              </div>
            )}
            <div>
              <dt>Interest in total</dt>
              <dd>{fmtMoney(loan.totalInterest)}</dd>
            </div>
          </dl>

          {call.dipsInLeanMonth && baseline.leanest && (
            <p className="bud-sub">
              {baseline.leanest.surplus >= 0
                ? `In ${monthLong(baseline.leanest.key)} you only had ${fmtMoney(baseline.leanest.surplus)} spare.`
                : `In ${monthLong(baseline.leanest.key)} you were already ${fmtMoney(-baseline.leanest.surplus)} short.`}
            </p>
          )}
          {runway != null && runway > 0 && (
            <p className="bud-sub">
              Saving up the {fmtMoney(plan.downCents)} down takes{" "}
              {runway > RUNWAY_MAX
                ? "more than ten years"
                : `about ${runway} month${runway === 1 ? "" : "s"}, until ${monthLong(
                    addMonths(currentMonthKey(), runway)
                  )}`}
              .
            </p>
          )}
          {limits.known && (
            <details className="afp-details">
              <summary>Where the limit comes from</summary>
              <p className="bud-sub">
                Over the last {baseline.monthCount} month{baseline.monthCount === 1 ? "" : "s"} you had{" "}
                {fmtMoney(limits.ceiling)} a month spare. Half of that is {fmtMoney(limits.comfortable)}, and a tenth
                of your income is {fmtMoney(limits.ruleOfThumb)}. The lower one is your limit, for everything it
                costs.
              </p>
            </details>
          )}
        </section>
      </div>

      {/* ---- money out per month ---- */}
      <section className="bud-card" aria-label="Your months with it">
        <div className="bud-card-head">
          <h2 className="bud-h2">Your months with it</h2>
          <div className="bud-switch" role="group" aria-label="How far ahead">
            {HORIZONS.map((h) => (
              <button
                key={h}
                type="button"
                className={`bud-switch-btn ${horizon === h ? "is-active" : ""}`}
                aria-pressed={horizon === h}
                onClick={() => setHorizon(h)}
              >
                {h} months
              </button>
            ))}
          </div>
        </div>
        <div className="afp-legend" aria-hidden="true">
          <span>
            <i className="afp-swatch afp-swatch--base" /> Spending and bills
          </span>
          <span>
            <i className="afp-swatch afp-swatch--car" /> <b>{plan.label}</b>
          </span>
          {baseline.hasIncome && (
            <span>
              <i className="afp-swatch afp-swatch--income" /> Income
            </span>
          )}
        </div>
        <FlowChart flow={flow} name={plan.label} />
        <details className="afp-details">
          <summary>As a table</summary>
          <div className="afp-table-wrap">
            <table className="afp-table">
              <thead>
                <tr>
                  <th scope="col">Month</th>
                  <th scope="col">As usual</th>
                  <th scope="col">Payment</th>
                  <th scope="col">Extra</th>
                  <th scope="col">Total</th>
                  <th scope="col">Income</th>
                  <th scope="col">Left</th>
                </tr>
              </thead>
              <tbody>
                {flow.bars.map((b) => (
                  <tr key={b.key} className={b.projected ? "is-projected" : ""}>
                    <th scope="row">{b.longLabel}</th>
                    <td>{fmtMoney(b.base)}</td>
                    <td>{b.payment ? fmtMoney(b.payment) : "–"}</td>
                    <td>{b.running ? fmtMoney(b.running) : "–"}</td>
                    <td>{fmtMoney(b.total)}</td>
                    <td>{b.income ? fmtMoney(b.income) : "–"}</td>
                    <td className={b.income > 0 && b.income < b.total ? "is-bad" : ""}>
                      {b.income > 0
                        ? `${b.income < b.total ? "−" : ""}${fmtMoney(Math.abs(b.income - b.total))}`
                        : "–"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      </section>

      {/* ---- the loan ---- */}
      {loan.months > 0 && (
        <section className="bud-card" aria-label="The loan">
          <div className="bud-card-head">
            <h2 className="bud-h2">Paid off in {monthLong(payoff.payoffMonth)}</h2>
            <div className="afp-legend" aria-hidden="true">
              <span>
                <i className="afp-swatch afp-swatch--base" /> Still owed
              </span>
              <span>
                <i className="afp-swatch afp-swatch--car" /> Paid so far
              </span>
            </div>
          </div>
          <LoanChart points={payoff.points} />
          <details className="afp-details">
            <summary>Every payment</summary>
            <div className="afp-table-wrap">
              <table className="afp-table">
                <thead>
                  <tr>
                    <th scope="col">Month</th>
                    <th scope="col">Payment</th>
                    <th scope="col">Interest</th>
                    <th scope="col">Off the loan</th>
                    <th scope="col">Still owed</th>
                  </tr>
                </thead>
                <tbody>
                  {loan.rows.map((r) => (
                    <tr key={r.n}>
                      {/* The first payment lands in the month you buy it. */}
                      <th scope="row">{monthLong(addMonths(plan.startMonth, r.n - 1))}</th>
                      <td>{fmtMoneyExact(r.payment)}</td>
                      <td>{fmtMoneyExact(r.interest)}</td>
                      <td>{fmtMoneyExact(r.principal)}</td>
                      <td>{fmtMoneyExact(r.balance)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </section>
      )}

      {/* ---- saved plans side by side ---- */}
      {plans.length > 1 && (
        <section className="bud-card" aria-label="Saved plans compared">
          <h2 className="bud-h2">Side by side</h2>
          <div className="afp-table-wrap">
            <table className="afp-table">
              <thead>
                <tr>
                  <th scope="col">Plan</th>
                  <th scope="col">Price</th>
                  <th scope="col">Down</th>
                  <th scope="col">Months</th>
                  <th scope="col">Payment</th>
                  <th scope="col">Per month in all</th>
                  <th scope="col">Interest</th>
                  <th scope="col">Fits?</th>
                </tr>
              </thead>
              <tbody>
                {comparisons.map(({ row, derived: d }) => {
                  const { level } = verdict({
                    totalMonthlyCents: d.totalMonthlyCents,
                    limits,
                    leanestSurplus: baseline.leanest?.surplus ?? null,
                  });
                  return (
                    <tr key={row.id} className={activeId === row.id ? "is-active" : ""}>
                      <th scope="row">
                        <button type="button" className="bud-link afp-clip" onClick={() => selectPlan(row)}>
                          {row.label}
                        </button>
                      </th>
                      <td>{fmtMoney(row.price_cents)}</td>
                      <td>{fmtMoney(row.down_cents + row.trade_in_cents)}</td>
                      <td>{row.term_months}</td>
                      <td>{fmtMoneyExact(d.loan.payment)}</td>
                      <td>{fmtMoney(d.totalMonthlyCents)}</td>
                      <td>{fmtMoney(d.loan.totalInterest)}</td>
                      <td className={{ fits: "is-good", tight: "is-bad", over: "is-bad" }[level]}>
                        {{ fits: "Yes", tight: "Tight", over: "No", unknown: "–" }[level]}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* ---- bought it ---- */}
      {(loan.payment > 0 || plan.insuranceCents > 0) && (
        <section className="bud-card" aria-label="Bought it">
          {alreadyPushed ? (
            <p className="bud-done" role="status">
              ✓ Added {pushed.text}. {incomeLink("See your bills")}
            </p>
          ) : (
            <>
              <div className="bud-card-head afp-bought">
                <h2 className="bud-h2">Bought it?</h2>
                <button type="button" className="bud-btn" onClick={pushToMonthly} disabled={saving}>
                  Add it to your bills
                </button>
              </div>
              <p className="bud-sub">
                Adds the payment and the insurance. Fuel and upkeep show up on your statements by themselves.
              </p>
              {pushError && (
                <p className="bud-error" role="alert">
                  {pushError}
                </p>
              )}
            </>
          )}
        </section>
      )}
    </div>
  );
};

export default AffordPanel;
