import { useCallback, useEffect, useMemo, useState } from "react";
import { CATEGORIES } from "../categories";
import { niceMax, topRoundedBar, bottomRoundedBar } from "../chart";
import {
  fmtDay,
  fmtMoney,
  fmtMoneyExact,
  monthShort,
  monthLong,
  monthsIn,
  addMonths,
  fixedForMonth,
  incomeForMonth,
  recurringActiveIn,
} from "../format";
import { activeMembers, memberLabel, memberInitials, rowsFor } from "../members";
import Dropdown from "../Dropdown";
import PeriodChart from "./PeriodChart";
import "./SpendingDashboard.css";

/*
 * Spending dashboard: what the uploaded statements say PLUS the bills and
 * income from the Income & bills tab, month by month.
 *
 * Everything on this page answers for two choices at the top: whose money (the
 * household, or one member) and which month or year. A member's numbers are
 * real, not estimates: their own accounts plus an even 1/N share of joint
 * ones, their own bills plus the same share of shared bills, and their own
 * income. Budgets are the one exception: a household cap tracked against one
 * person would under-report, so that card says it's the whole household.
 *
 * The charts: spending is a magnitude, so it uses one blue ramp (--blue on
 * --blue-deep, told apart by lightness and a 2px gap, with a legend). Saved is
 * a polarity: the POSITION around $0 carries the sign, and sage or coral only
 * repeat it, always beside words.
 */

const SEG_GAP = 2; // between stacked segments, in px

const titleCase = (s) =>
  s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());

// month key -> { card, txCount, byCategory: Map } (statement spending only).
// The summary splits rows by whose account it is; rowsFor() keeps one person's.
// Always sums with += — several rows can share a (month, category).
const buildMonthIndex = (rows) => {
  const index = new Map();
  for (const row of rows) {
    let entry = index.get(row.month);
    if (!entry) {
      entry = { card: 0, txCount: 0, byCategory: new Map() };
      index.set(row.month, entry);
    }
    entry.card += row.spend_cents;
    entry.txCount += row.tx_count;
    entry.byCategory.set(row.category, (entry.byCategory.get(row.category) || 0) + row.spend_cents);
  }
  return index;
};

const SpendingDashboard = ({
  refreshToken,
  onMutate,
  fetchJson,
  onOpenTransactions,
  onOpenUpload,
  onOpenMonthly,
  shared,
  youUserId,
  members,
}) => {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [granularity, setGranularity] = useState("months");
  // Whose money is on screen: "household", "mine" (the signed-in caller — a
  // sentinel rather than an id so the stored preference means "me" for
  // whoever opens this browser), or another member's user id. Defaults to
  // your own view; solo households are always effectively household.
  const [scope, setScope] = useState(() => {
    try {
      return localStorage.getItem("bud-dash-scope") || "mine";
    } catch {
      return "mine";
    }
  });
  const setScopePersist = (next) => {
    setScope(next);
    try {
      localStorage.setItem("bud-dash-scope", next);
    } catch {
      /* storage blocked — the toggle still works for this session */
    }
  };
  const memberList = useMemo(() => activeMembers(members || []), [members]);
  const memberCount = Math.max(1, memberList.length);
  // The member whose money is on screen, or null for the whole household.
  // A stored id whose member has since left falls back to household.
  const scopeMember = useMemo(() => {
    if (!shared || scope === "household") return null;
    const id = scope === "mine" ? youUserId : scope;
    return id && memberList.some((m) => m.userId === id) ? id : null;
  }, [shared, scope, youUserId, memberList]);
  const personal = scopeMember != null;
  const scopeLabel = personal
    ? memberLabel(
        memberList.find((m) => m.userId === scopeMember),
        youUserId
      )
    : null;
  const [selected, setSelected] = useState(null);
  const [catBusy, setCatBusy] = useState(false);
  const [sortNote, setSortNote] = useState("");
  const [trackBusy, setTrackBusy] = useState(null);

  const [editingCat, setEditingCat] = useState(null);
  const [editValue, setEditValue] = useState("");
  const [newBudget, setNewBudget] = useState({ category: "", amount: "" });
  const [budgetError, setBudgetError] = useState("");

  // Category drill-down: which breakdown row is expanded, and its charges.
  const [drill, setDrill] = useState(null); // { category, loading, rows, error }

  const load = useCallback(async () => {
    setBusy(true);
    setError("");
    const { res, data: body } = await fetchJson("/api/budget/summary");
    setBusy(false);
    if (!res.ok || !body) {
      setError(body?.error || "Couldn't load your spending.");
      return;
    }
    setData(body);
  }, [fetchJson]);

  useEffect(() => {
    load();
  }, [load, refreshToken]);

  const recurring = useMemo(() => data?.recurring || [], [data]);
  const income = useMemo(() => data?.income || [], [data]);

  // The active scope's bills and income. A member's bills are the ones they
  // own in full plus an even 1/N share of shared (unowned) bills — marked
  // _share so the UI can say so; their income is whatever sources they own.
  // Household scope passes both lists through untouched, so every formula
  // downstream is scope-agnostic.
  const scopedRecurring = useMemo(() => {
    if (!scopeMember) return recurring;
    const out = [];
    for (const r of recurring) {
      if (r.member_user_id === scopeMember) out.push(r);
      else if (!r.member_user_id)
        out.push({ ...r, amount_cents: Math.round(r.amount_cents / memberCount), _share: true });
    }
    return out;
  }, [recurring, scopeMember, memberCount]);
  const scopedIncome = useMemo(
    () => (scopeMember ? income.filter((s) => s.member_user_id === scopeMember) : income),
    [income, scopeMember]
  );

  // Two parallel indexes: monthIndexAll is ALWAYS the whole household — the
  // budgets card reads it, and it anchors the month window so the chart's
  // x-axis doesn't shift when the scope flips. monthIndex is the active
  // scope everything else reads.
  const monthIndexAll = useMemo(() => buildMonthIndex(data?.months || []), [data]);
  const monthIndex = useMemo(
    () =>
      scopeMember
        ? buildMonthIndex(rowsFor(data?.months || [], scopeMember, memberCount))
        : monthIndexAll,
    [data, scopeMember, memberCount, monthIndexAll]
  );

  // Merchant rows aggregated to (month, merchant) in the active scope. The
  // API splits rows per card owner, so this ALWAYS re-aggregates — the
  // subscription detector's "exactly once a month" test needs true totals,
  // not one member's slice clobbering another's.
  const merchantRows = useMemo(() => {
    const acc = new Map();
    for (const r of rowsFor(data?.merchants || [], scopeMember, memberCount)) {
      const k = `${r.month} ${r.merchant_clean}`;
      const cur = acc.get(k);
      if (cur) {
        cur.spend_cents += r.spend_cents;
        cur.tx_count += r.tx_count;
      } else {
        acc.set(k, {
          month: r.month,
          merchant_clean: r.merchant_clean,
          spend_cents: r.spend_cents,
          tx_count: r.tx_count,
        });
      }
    }
    return [...acc.values()].filter((r) => r.spend_cents > 0 || r.tx_count > 0);
  }, [data, scopeMember, memberCount]);

  const monthKeys = useMemo(() => [...monthIndexAll.keys()].sort(), [monthIndexAll]);
  const latestMonth = monthKeys[monthKeys.length - 1] || null;

  // Every month or year there is to pick, newest first. The charts show the
  // last twelve; older ones are still in the list.
  const periodOptions = useMemo(() => {
    if (!latestMonth) return [];
    if (granularity === "years") {
      return [...new Set(monthKeys.map((k) => k.slice(0, 4)))].sort().reverse();
    }
    const out = [];
    for (let key = latestMonth; key >= monthKeys[0]; key = addMonths(key, -1)) out.push(key);
    return out;
  }, [granularity, monthKeys, latestMonth]);

  // One period's numbers in the active scope.
  const entryFor = useCallback(
    (period) => {
      const sum = { card: 0, fixed: 0, income: 0, txCount: 0 };
      for (const key of monthsIn(period, latestMonth)) {
        const entry = monthIndex.get(key);
        sum.card += entry?.card || 0;
        sum.txCount += entry?.txCount || 0;
        sum.fixed += fixedForMonth(scopedRecurring, key);
        sum.income += incomeForMonth(scopedIncome, key);
      }
      const total = sum.card + sum.fixed;
      const isMonth = period.length === 7;
      return {
        ...sum,
        key: period,
        label: isMonth ? monthShort(period) : period,
        longLabel: isMonth ? monthLong(period) : period,
        total,
        saved: sum.income > 0 ? sum.income - total : null,
      };
    },
    [latestMonth, monthIndex, scopedRecurring, scopedIncome]
  );

  const series = useMemo(
    () => periodOptions.slice(0, granularity === "months" ? 12 : undefined).reverse().map(entryFor),
    [periodOptions, granularity, entryFor]
  );

  useEffect(() => {
    if (!periodOptions.length) return;
    if (!periodOptions.includes(selected)) {
      setSelected(periodOptions[0]);
    }
  }, [periodOptions, selected]);

  // Changing period, granularity or scope invalidates an open drill-down.
  useEffect(() => {
    setDrill(null);
  }, [selected, granularity, scopeMember]);

  const toggleDrill = useCallback(
    async (category) => {
      if (drill?.category === category) {
        setDrill(null);
        return;
      }
      if (!selected) return;
      setDrill({ category, loading: true, rows: [], error: "" });
      const params = new URLSearchParams({ category, limit: "200" });
      if (selected.length === 7) params.set("month", selected);
      else params.set("year", selected);
      // A member scope drills into that member's cards only, matching the
      // rows that produced the number being drilled.
      if (scopeMember) params.set("cardOf", scopeMember);
      const { res, data: body } = await fetchJson(`/api/budget/transactions?${params}`);
      setDrill((cur) => {
        if (!cur || cur.category !== category) return cur; // superseded
        if (!res.ok || !body) {
          return { ...cur, loading: false, error: "Couldn't load those charges." };
        }
        return { ...cur, loading: false, rows: body.transactions || [] };
      });
    },
    [drill, selected, fetchJson, scopeMember]
  );

  // Fixed (recurring) items that contribute to a category in the selected
  // period — shown at the top of the drill-down, since they aren't card
  // transactions and won't come back from the API. In a member scope the
  // scoped list already carries their share of shared bills (_share).
  const drillFixedItems = useMemo(() => {
    if (!drill || !selected) return [];
    return scopedRecurring
      .filter((item) => item.category === drill.category && !item.on_card)
      .map((item) => ({
        ...item,
        monthsActive: monthsIn(selected, latestMonth).filter((key) => recurringActiveIn(item, key)).length,
      }))
      .filter((item) => item.monthsActive > 0);
  }, [drill, selected, scopedRecurring, latestMonth]);

  const selectedEntry = useMemo(() => (selected ? entryFor(selected) : null), [selected, entryFor]);
  // The month or year before it, when there is one to compare with.
  const before = useMemo(() => {
    if (!selected) return null;
    const key = selected.length === 7 ? addMonths(selected, -1) : String(Number(selected) - 1);
    return periodOptions.includes(key) ? entryFor(key) : null;
  }, [selected, periodOptions, entryFor]);

  // Card + fixed spending by category for a period, from a given month
  // index and recurring list — the scoped analytics and the always-household
  // budget math share this shape.
  const categoryTotalsFor = useCallback(
    (periodKey, index, recurringList) => {
      const sums = new Map();
      const add = (category, cents) => sums.set(category, (sums.get(category) || 0) + cents);
      if (!periodKey) return sums;
      for (const key of monthsIn(periodKey, latestMonth)) {
        for (const [category, cents] of index.get(key)?.byCategory || []) add(category, cents);
        for (const item of recurringList) {
          // On a card: its real charges are already in the statements.
          if (!item.on_card && recurringActiveIn(item, key)) add(item.category, item.amount_cents);
        }
      }
      return sums;
    },
    [latestMonth]
  );

  // Active-scope merge: categories fold in the scope's bills (a member's own
  // plus their share of shared ones) alongside their cards.
  const mergedByCategory = useCallback(
    (periodKey) => categoryTotalsFor(periodKey, monthIndex, scopedRecurring),
    [categoryTotalsFor, monthIndex, scopedRecurring]
  );

  // Budgets keep score against the WHOLE household in either scope — a
  // household cap tracked against one person's charges would under-report.
  const householdSpentByCategory = useMemo(
    () => categoryTotalsFor(selected, monthIndexAll, recurring),
    [categoryTotalsFor, selected, monthIndexAll, recurring]
  );

  const breakdown = useMemo(() => {
    const sums = mergedByCategory(selected);
    const total = [...sums.values()].reduce((a, b) => a + b, 0);
    return [...sums.entries()]
      .map(([category, cents]) => ({
        category,
        cents,
        pct: total ? (cents / total) * 100 : 0,
      }))
      .sort((a, b) => b.cents - a.cents);
  }, [selected, mergedByCategory]);

  const maxBreakdown = breakdown.length ? breakdown[0].cents : 0;

  // Top merchants for the selected period (card data only — fixed items are
  // already itemized by name in the Income & bills tab).
  const topMerchants = useMemo(() => {
    if (!selected) return [];
    const isMonth = selected.length === 7;
    const sums = new Map();
    for (const row of merchantRows) {
      const inPeriod = isMonth ? row.month === selected : row.month.startsWith(selected);
      if (!inPeriod) continue;
      const cur = sums.get(row.merchant_clean) || { cents: 0, count: 0 };
      cur.cents += row.spend_cents;
      cur.count += row.tx_count;
      sums.set(row.merchant_clean, cur);
    }
    return [...sums.entries()]
      .map(([merchant, v]) => ({ merchant, ...v }))
      .filter((m) => m.cents > 0)
      .sort((a, b) => b.cents - a.cents)
      .slice(0, 6);
  }, [selected, merchantRows]);

  const maxMerchant = topMerchants.length ? topMerchants[0].cents : 0;

  // Month-over-month category movers (months mode only).
  const movers = useMemo(() => {
    if (granularity !== "months" || !before) return [];
    const cur = mergedByCategory(selected);
    const prev = mergedByCategory(before.key);
    return [...new Set([...cur.keys(), ...prev.keys()])]
      .map((category) => ({ category, delta: (cur.get(category) || 0) - (prev.get(category) || 0) }))
      .filter((m) => Math.abs(m.delta) >= 500)
      .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))
      .slice(0, 3);
  }, [granularity, selected, before, mergedByCategory]);

  // Subscription detector: merchant charged EXACTLY ONCE per month in >=2
  // of the last 3 data months, with stable amounts, and not already tracked
  // under Bills. The once-per-month requirement is what separates a
  // Netflix from a grocery store — stable monthly grocery totals are a
  // habit, not a subscription.
  const detectedSubs = useMemo(() => {
    const recent = monthKeys.slice(-3);
    if (recent.length < 2) return [];
    const byMerchant = new Map();
    for (const row of merchantRows) {
      if (!recent.includes(row.month)) continue;
      const entry = byMerchant.get(row.merchant_clean) || new Map();
      entry.set(row.month, { cents: row.spend_cents, count: row.tx_count });
      byMerchant.set(row.merchant_clean, entry);
    }
    const out = [];
    for (const [merchant, months] of byMerchant) {
      if (months.size < 2) continue;
      const entries = [...months.values()];
      if (entries.some((e) => e.count !== 1)) continue;
      const amounts = entries.map((e) => e.cents);
      const max = Math.max(...amounts);
      const min = Math.min(...amounts);
      if (max - min > Math.max(300, max * 0.2)) continue;
      const alreadyTracked = recurring.some((r) => {
        const label = r.label.toUpperCase();
        return label.includes(merchant) || merchant.includes(label);
      });
      if (alreadyTracked) continue;
      out.push({ merchant, amountCents: amounts[amounts.length - 1], months: months.size });
    }
    return out.sort((a, b) => b.amountCents - a.amountCents).slice(0, 4);
  }, [monthKeys, merchantRows, recurring]);

  const autoCategorize = async () => {
    setCatBusy(true);
    setError("");
    const { res, data: body } = await fetchJson("/api/budget/categorize", {
      method: "POST",
      body: JSON.stringify({}),
    });
    setCatBusy(false);
    if (res.ok && body?.ok) {
      setSortNote(
        body.aiError || (body.remaining > 0 ? `Sorted ${body.updated}. The rest aren't clear from their names.` : "")
      );
      await load();
      onMutate?.();
    } else {
      setError(body?.error || "Couldn't sort those. Try again.");
    }
  };

  const trackSubscription = async (sub) => {
    setTrackBusy(sub.merchant);
    setError("");
    // onCard: detected subs come FROM statement data, so their charges are
    // already counted — tracking is for visibility, never double-counting.
    const { res, data: body } = await fetchJson("/api/budget/recurring", {
      method: "POST",
      body: JSON.stringify({
        label: titleCase(sub.merchant),
        category: "Subscriptions",
        amountCents: sub.amountCents,
        onCard: true,
      }),
    });
    setTrackBusy(null);
    if (res.ok && body?.ok) {
      await load();
      onMutate?.();
    } else {
      setError(body?.error || "Couldn't add that to the bills list.");
    }
  };

  const saveBudget = async (category, dollarsStr, { allowRemove = false } = {}) => {
    setBudgetError("");
    const dollars = parseFloat(String(dollarsStr).replace(/[^0-9.]/g, ""));
    // Only the explicit Remove button may submit 0 — a fat-fingered
    // non-numeric edit must NOT silently delete the budget (0 means delete
    // server-side).
    if (!Number.isFinite(dollars) || (dollars <= 0 && !allowRemove)) {
      setBudgetError("Enter a dollar amount, e.g. 400.");
      return;
    }
    const monthlyCents = allowRemove && dollars <= 0 ? 0 : Math.round(dollars * 100);
    const { res, data: body } = await fetchJson("/api/budget/budgets", {
      method: "PUT",
      body: JSON.stringify({ category, monthlyCents }),
    });
    if (res.ok && body?.ok) {
      setEditingCat(null);
      setNewBudget({ category: "", amount: "" });
      await load();
    } else {
      setBudgetError(body?.error || "Couldn't save that budget.");
    }
  };


  // Per-person comparison for the selected period — always BOTH members,
  // whatever scope is active (it's the side-by-side the scope pills switch
  // between). Card spend attributes by card owner; bills by owner + even
  // share of shared; income by owner.
  const peopleStats = useMemo(() => {
    if (!shared || !selected || memberList.length < 2) return [];
    const keys = monthsIn(selected, latestMonth);
    // member userId -> their months, joint accounts shared out like the scope does
    const cardBy = new Map(
      memberList.map((m) => [
        m.userId,
        buildMonthIndex(rowsFor(data?.months || [], m.userId, memberCount)),
      ])
    );
    // Per-bill share rounding, EXACTLY like scopedRecurring builds a member's
    // list — round(sum/N) instead would disagree with the member's own tiles
    // by a cent per bill.
    const sharedShares = recurring
      .filter((r) => !r.member_user_id)
      .map((r) => ({ ...r, amount_cents: Math.round(r.amount_cents / memberCount) }));
    return memberList.map((m) => {
      const bills = [
        ...recurring.filter((r) => r.member_user_id === m.userId),
        ...sharedShares,
      ];
      const ownIncome = income.filter((s) => s.member_user_id === m.userId);
      let out = 0;
      let inc = 0;
      for (const k of keys) {
        out += cardBy.get(m.userId)?.get(k)?.card || 0;
        out += fixedForMonth(bills, k);
        inc += incomeForMonth(ownIncome, k);
      }
      return {
        userId: m.userId,
        label: memberLabel(m, youUserId),
        out,
        income: inc,
        saved: inc > 0 ? inc - out : null,
      };
    });
  }, [shared, selected, memberList, latestMonth, data, recurring, income, memberCount, youUserId]);
  const maxPersonOut = peopleStats.reduce((mx, p) => Math.max(mx, p.out), 0);

  // ----- render -----

  if (!data) {
    return error ? (
      <div className="bud-empty">
        <p>{error}</p>
        <button type="button" className="bud-btn" onClick={load}>
          Try again
        </button>
      </div>
    ) : (
      <p className="bud-empty">Loading…</p>
    );
  }
  if (!series.length) {
    return (
      <div className="bud-empty">
        <p>Add your first statements and this page fills itself in.</p>
        <button type="button" className="bud-btn bud-btn--main bud-btn--big" onClick={onOpenUpload}>
          Upload statements
        </button>
      </div>
    );
  }

  const now = selectedEntry || series[series.length - 1];
  const change = before && before.total > 0 ? now.total - before.total : null;
  const average = Math.round(series.reduce((sum, s) => sum + s.total, 0) / series.length);
  const per = granularity === "months" ? "month" : "year";
  const whose = !personal ? "" : scopeMember === youUserId ? "Your " : `${scopeLabel}'s `;
  const titled = (text) => (whose ? whose + text : text[0].toUpperCase() + text.slice(1));

  const chartHasFixed = scopedRecurring.length > 0;
  const chartHasIncome = series.some((s) => s.income > 0);
  const spendHigh = niceMax(Math.max(...series.map((s) => Math.max(s.total, s.income))));
  // Saved and overspent share one scale, so a dollar is as tall above zero as below.
  const mostSaved = Math.max(0, ...series.map((s) => s.saved ?? 0));
  const mostOver = Math.max(0, ...series.map((s) => -(s.saved ?? 0)));
  const savedHigh = mostSaved > 0 ? niceMax(mostSaved) : 0;
  const savedLow = mostOver > 0 ? niceMax(mostOver) : 0;
  const savedWord = (cents) => (cents >= 0 ? "saved" : "overspent");

  const budgets = data.budgets || [];
  const freeCategories = CATEGORIES.filter((c) => !budgets.some((b) => b.category === c));
  const monthIncome = incomeForMonth(income, now.key);
  const billsNow = fixedForMonth(recurring, now.key);
  const budgetsTotal = budgets.reduce((sum, b) => sum + b.monthly_cents, 0);
  const unplanned = monthIncome - billsNow - budgetsTotal;

  return (
    <div className={`bdb bud-panel ${busy ? "is-refreshing" : ""}`}>
      {/* The numbers on screen may be old now, so say so. */}
      {error && (
        <div className="bdb-banner" role="alert">
          <span>{error}</span>
          <button type="button" className="bud-btn" onClick={load}>
            Try again
          </button>
        </div>
      )}

      {/* Whose money, and when: everything below answers for these. */}
      <div className="bdb-controls">
        {shared && (
          <div className="bud-switch" role="group" aria-label="Whose money">
            <button
              type="button"
              aria-pressed={!personal}
              className={`bud-switch-btn ${!personal ? "is-active" : ""}`}
              onClick={() => setScopePersist("household")}
            >
              Household
            </button>
            {memberList.map((m) => {
              const label = memberLabel(m, youUserId);
              const active = scopeMember === m.userId;
              return (
                <button
                  key={m.userId}
                  type="button"
                  aria-pressed={active}
                  className={`bud-switch-btn ${active ? "is-active" : ""}`}
                  onClick={() => setScopePersist(m.userId === youUserId ? "mine" : m.userId)}
                >
                  {label}
                </button>
              );
            })}
          </div>
        )}
        <div className="bud-switch" role="group" aria-label="Months or years">
          {["months", "years"].map((g) => (
            <button
              key={g}
              type="button"
              aria-pressed={granularity === g}
              className={`bud-switch-btn ${granularity === g ? "is-active" : ""}`}
              onClick={() => {
                if (g === granularity) return;
                setGranularity(g);
                setSelected(null);
              }}
            >
              {g === "months" ? "Months" : "Years"}
            </button>
          ))}
        </div>
        <Dropdown
          variant="pill"
          ariaLabel={`Which ${per}`}
          value={selected || ""}
          onChange={(v) => setSelected(v)}
          options={periodOptions.map((k) => ({ value: k, label: k.length === 7 ? monthLong(k) : k }))}
        />
      </div>

      {/* ---- the period in a few numbers ---- */}
      <div className="bdb-tiles">
        <div className="bdb-tile">
          <p className="bdb-tile-label">Spent</p>
          <p className="bdb-tile-value">{fmtMoney(now.total)}</p>
          {change != null && change !== 0 && (
            <p className={`bdb-tile-sub ${change > 0 ? "is-bad" : "is-good"}`}>
              {fmtMoney(Math.abs(change))} {change > 0 ? "more" : "less"} than {before.label}
            </p>
          )}
          {now.fixed > 0 && <p className="bdb-tile-sub">{fmtMoney(now.fixed)} of it is bills</p>}
        </div>

        <div className="bdb-tile">
          <p className="bdb-tile-label">Income</p>
          <p className="bdb-tile-value">{now.income > 0 ? fmtMoney(now.income) : "—"}</p>
          {now.income > 0 ? (
            granularity === "months" && <p className="bdb-tile-sub">an average month</p>
          ) : (
            <button type="button" className="bud-link bdb-tile-link" onClick={onOpenMonthly}>
              Add income to see what you save
            </button>
          )}
        </div>

        {now.saved != null ? (
          <div className="bdb-tile">
            <p className="bdb-tile-label">{now.saved >= 0 ? "Saved" : "Overspent"}</p>
            <p className={`bdb-tile-value ${now.saved >= 0 ? "is-good" : "is-bad"}`}>
              {fmtMoney(Math.abs(now.saved))}
            </p>
            <p className="bdb-tile-sub">{Math.round((Math.abs(now.saved) / now.income) * 100)}% of income</p>
          </div>
        ) : (
          series.length > 1 && (
            <div className="bdb-tile">
              <p className="bdb-tile-label">Average {per}</p>
              <p className="bdb-tile-value">{fmtMoney(average)}</p>
              <p className="bdb-tile-sub">
                over {series.length} {per}s
              </p>
            </div>
          )
        )}

        {data.uncategorizedCount > 0 && (
          <div className="bdb-tile">
            <p className="bdb-tile-label">Without a category</p>
            <p className="bdb-tile-value">{data.uncategorizedCount}</p>
            <button type="button" className="bud-btn" onClick={autoCategorize} disabled={catBusy}>
              {catBusy ? "Sorting…" : "Sort them"}
            </button>
            {sortNote && <p className="bdb-tile-sub">{sortNote}</p>}
          </div>
        )}
      </div>

      {/* ---- spending ---- */}
      <section className="bud-card">
        <div className="bud-card-head">
          <h2 className="bud-h2">
            {titled("spending")} by {per}
          </h2>
          {(chartHasFixed || chartHasIncome) && (
            <div className="bdb-legend" aria-hidden="true">
              <span className="bdb-legend-item">
                <span className="bdb-swatch bdb-swatch--card" /> Accounts
              </span>
              {chartHasFixed && (
                <span className="bdb-legend-item">
                  <span className="bdb-swatch bdb-swatch--fixed" /> Bills
                </span>
              )}
              {chartHasIncome && (
                <span className="bdb-legend-item">
                  <span className="bdb-swatch bdb-swatch--income" /> Income
                </span>
              )}
            </div>
          )}
        </div>
        <PeriodChart
          series={series}
          selected={selected}
          onSelect={setSelected}
          height={240}
          label={`Spending by ${per}`}
          high={spendHigh}
          ticks={[spendHigh, spendHigh / 2, 0]}
          peak={(s) => s.total}
          tag={(s) => (s.total > 0 ? fmtMoney(s.total, { compact: true }) : "")}
          describe={(s) => ({
            value: fmtMoney(s.total),
            rows: [
              ...(chartHasFixed
                ? [
                    { key: "card", label: "from your accounts", cents: s.card },
                    { key: "fixed", label: "bills", cents: s.fixed },
                  ]
                : []),
              ...(s.income > 0 ? [{ key: "income", label: "income", cents: s.income }] : []),
            ],
            sub: `${s.txCount} transaction${s.txCount === 1 ? "" : "s"}`,
            spoken: `${fmtMoney(s.total)} spent${chartHasFixed ? `, ${fmtMoney(s.fixed)} of it bills` : ""}${
              s.income > 0 ? `, ${fmtMoney(s.income)} income` : ""
            }`,
          })}
          draw={(s, { x, barW, y }) => {
            // Bills sit on the baseline; what the accounts paid stacks on top
            // behind a 2px gap. Whichever is on top gets the rounded end.
            const base = y(0);
            const hFixed = base - y(s.fixed);
            const hCard = base - y(s.card);
            const gap = hFixed > 0 && hCard > SEG_GAP + 4 ? SEG_GAP : 0;
            return (
              <>
                {hFixed > 0 &&
                  (hCard > 0 ? (
                    <rect className="bdb-seg bdb-seg--fixed" x={x} y={base - hFixed} width={barW} height={hFixed} />
                  ) : (
                    <path className="bdb-seg bdb-seg--fixed" d={topRoundedBar(x, base - hFixed, barW, hFixed)} />
                  ))}
                {hCard > 0 && (
                  <path
                    className="bdb-seg bdb-seg--card"
                    d={topRoundedBar(x, base - hFixed - hCard, barW, Math.max(1, hCard - gap))}
                  />
                )}
                {/* A bar taller than this line spent more than came in. */}
                {s.income > 0 && (
                  <line className="bdb-income-tick" x1={x - 3} x2={x + barW + 3} y1={y(s.income)} y2={y(s.income)} />
                )}
              </>
            );
          }}
        />
      </section>

      {/* ---- saved ---- */}
      {chartHasIncome && (
        <section className="bud-card">
          <div className="bud-card-head">
            <h2 className="bud-h2">
              {titled("savings")} by {per}
            </h2>
            <span className="bdb-note">income minus spending</span>
          </div>
          <PeriodChart
            series={series}
            selected={selected}
            onSelect={setSelected}
            height={190}
            label={`Savings by ${per}. Bars above zero are money saved, below zero overspent.`}
            high={savedHigh}
            low={savedLow}
            ticks={[...(savedHigh ? [savedHigh] : []), 0, ...(savedLow ? [-savedLow] : [])]}
            peak={(s) => s.saved ?? 0}
            tag={(s) =>
              s.saved == null ? "" : `${s.saved < 0 ? "−" : ""}${fmtMoney(Math.abs(s.saved), { compact: true })}`
            }
            describe={(s) =>
              s.saved == null
                ? { value: "No income added", rows: [], spoken: "no income added" }
                : {
                    value: `${fmtMoney(Math.abs(s.saved))} ${savedWord(s.saved)}`,
                    rows: [
                      { key: "income", label: "income", cents: s.income },
                      { key: "out", label: "spent", cents: s.total },
                    ],
                    spoken: `${fmtMoney(Math.abs(s.saved))} ${savedWord(s.saved)} of ${fmtMoney(s.income)} income`,
                  }
            }
            draw={(s, { x, barW, y }) => {
              if (s.saved == null) return null; // unknown isn't the same as $0
              const h = Math.abs(y(s.saved) - y(0));
              if (h <= 0.5) return <line className="bdb-sav-zero" x1={x} x2={x + barW} y1={y(0)} y2={y(0)} />;
              return s.saved >= 0 ? (
                <path className="bdb-sav bdb-sav--pos" d={topRoundedBar(x, y(s.saved), barW, h)} />
              ) : (
                <path className="bdb-sav bdb-sav--neg" d={bottomRoundedBar(x, y(0), barW, h)} />
              );
            }}
          />
        </section>
      )}

      {/* ---- per person ---- */}
      {peopleStats.length > 1 && (
        <section className="bud-card">
          <div className="bud-card-head">
            <h2 className="bud-h2">Per person</h2>
            <span className="bdb-note">{now.longLabel}</span>
          </div>
          <div className="bdb-people">
            {peopleStats.map((p) => {
              const active = scopeMember === p.userId;
              return (
                <button
                  key={p.userId}
                  type="button"
                  className={`bdb-person ${active ? "is-active" : ""}`}
                  aria-pressed={active}
                  onClick={() =>
                    setScopePersist(active ? "household" : p.userId === youUserId ? "mine" : p.userId)
                  }
                >
                  <span className="bdb-person-head">
                    <span className="bud-avatar" aria-hidden="true">
                      {memberInitials(p.label)}
                    </span>
                    {p.label}
                  </span>
                  <span className="bdb-person-row">
                    Spent <b>{fmtMoney(p.out)}</b>
                  </span>
                  <span className="bdb-person-bar" aria-hidden="true">
                    <span
                      className="bdb-cat-fill"
                      style={{ width: `${maxPersonOut ? (p.out / maxPersonOut) * 100 : 0}%` }}
                    />
                  </span>
                  {p.saved != null && (
                    <>
                      <span className="bdb-person-row">
                        Income <b>{fmtMoney(p.income)}</b>
                      </span>
                      <span className="bdb-person-row">
                        {p.saved < 0 ? "Overspent" : "Saved"}{" "}
                        <b className={p.saved >= 0 ? "is-good" : "is-bad"}>{fmtMoney(Math.abs(p.saved))}</b>
                      </span>
                    </>
                  )}
                </button>
              );
            })}
          </div>
          <p className="bdb-foot">Joint accounts and shared bills are split evenly.</p>
        </section>
      )}

      <div className="bdb-grid2">
        {/* ---- categories ---- */}
        <section className="bud-card">
          <div className="bud-card-head">
            <h2 className="bud-h2">Categories</h2>
            <span className="bdb-note">{now.longLabel}</span>
          </div>
          {breakdown.length === 0 ? (
            <p className="bud-sub">Nothing was spent.</p>
          ) : (
            <div className="bdb-cats">
              {breakdown.map((b) => {
                const isOpen = drill?.category === b.category;
                const muted = b.category === "uncategorized" ? "is-muted" : "";
                return (
                  <div key={b.category}>
                    <button
                      type="button"
                      className={`bdb-cat bdb-cat--btn ${isOpen ? "is-open" : ""}`}
                      aria-expanded={isOpen}
                      onClick={() => toggleDrill(b.category)}
                    >
                      <span className={`bdb-cat-name ${muted}`}>
                        <span className="bdb-cat-caret" aria-hidden="true">
                          ›
                        </span>
                        {muted ? "Without a category" : b.category}
                      </span>
                      <span className="bdb-cat-bar">
                        <span
                          className={`bdb-cat-fill ${muted}`}
                          style={{ width: `${maxBreakdown ? (b.cents / maxBreakdown) * 100 : 0}%` }}
                        />
                      </span>
                      <span className="bdb-cat-value">{fmtMoney(b.cents)}</span>
                      <span className="bdb-cat-pct">{Math.round(b.pct)}%</span>
                    </button>

                    {isOpen && (
                      <div className="bdb-drill">
                        {drillFixedItems.map((item) => (
                          <div className="bdb-drill-row" key={`fixed-${item.id}`}>
                            <span className="bdb-drill-date">Bill</span>
                            <span className="bdb-drill-merchant">
                              {item.label}
                              {item._share && <em> 1/{memberCount} of a shared bill</em>}
                            </span>
                            <span className="bdb-drill-amount">
                              {fmtMoneyExact(item.amount_cents)}
                              {item.monthsActive > 1 && ` × ${item.monthsActive}`}
                            </span>
                          </div>
                        ))}

                        {drill.loading || drill.error ? (
                          <p className="bud-sub">{drill.error || "Loading…"}</p>
                        ) : (
                          drill.rows.map((row) => {
                            const pct = row.count_pct ?? 100;
                            // One person's view holds their share of a joint account.
                            const joint = scopeMember && row.account_shared ? memberCount : 1;
                            const counted = Math.round((row.amount_cents * pct) / 100 / joint);
                            return (
                              <div className={`bdb-drill-row ${pct === 0 ? "is-excluded" : ""}`} key={row.id}>
                                <span className="bdb-drill-date">{fmtDay(row.posted_date)}</span>
                                <span className="bdb-drill-merchant" title={row.merchant_clean}>
                                  {titleCase(row.merchant_clean)}
                                  {pct === 0 && <em> doesn't count</em>}
                                  {pct > 0 && pct < 100 && <em> {pct}% counts</em>}
                                  {pct > 0 && joint > 1 && <em> 1/{joint} of a joint account</em>}
                                </span>
                                <span className="bdb-drill-amount">
                                  {fmtMoneyExact(pct === 0 ? row.amount_cents : counted)}
                                </span>
                              </div>
                            );
                          })
                        )}

                        {!drill.loading && !drill.error && drill.rows.length > 0 && (
                          <button
                            type="button"
                            className="bud-link"
                            onClick={() =>
                              onOpenTransactions?.({
                                category: b.category,
                                period: selected,
                                who: scopeMember ? `card:${scopeMember}` : "",
                              })
                            }
                          >
                            Change these in Transactions
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* ---- budgets ---- */}
        <section className="bud-card">
          <div className="bud-card-head">
            <h2 className="bud-h2">Budgets</h2>
            {granularity === "months" && (
              <span className="bdb-note">
                {now.longLabel}
                {personal && ", whole household"}
              </span>
            )}
          </div>

          {granularity === "years" ? (
            <p className="bud-sub">Budgets are per month. Pick Months above to see them.</p>
          ) : (
            <>
              {budgets.length === 0 && (
                <p className="bud-sub bdb-gap">Pick a category and the most you want to spend on it in a month.</p>
              )}
              <div className="bdb-budgets">
                {budgets.map((b) => {
                  const spent = householdSpentByCategory.get(b.category) || 0;
                  const over = spent > b.monthly_cents;
                  return (
                    <div key={b.category}>
                      {editingCat === b.category ? (
                        <form
                          className="bdb-budget-form"
                          onSubmit={(e) => {
                            e.preventDefault();
                            saveBudget(b.category, editValue);
                          }}
                        >
                          <label className="bud-field">
                            {b.category}, per month
                            <input
                              className="bud-input"
                              autoFocus
                              inputMode="decimal"
                              value={editValue}
                              onChange={(e) => setEditValue(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === "Escape") setEditingCat(null);
                              }}
                            />
                          </label>
                          <div className="bud-actions">
                            <button type="submit" className="bud-btn bud-btn--main">
                              Save
                            </button>
                            <button type="button" className="bud-btn" onClick={() => setEditingCat(null)}>
                              Cancel
                            </button>
                            <button
                              type="button"
                              className="bud-btn bud-btn--danger"
                              onClick={() => saveBudget(b.category, "0", { allowRemove: true })}
                            >
                              Remove
                            </button>
                          </div>
                        </form>
                      ) : (
                        <>
                          <div className="bdb-budget-top">
                            <span className="bdb-cat-name">{b.category}</span>
                            <span className="bdb-cat-value">
                              {fmtMoney(spent)} of {fmtMoney(b.monthly_cents)}
                            </span>
                            <button
                              type="button"
                              className="bud-link"
                              aria-label={`Edit the ${b.category} budget`}
                              onClick={() => {
                                setEditingCat(b.category);
                                setEditValue(String(b.monthly_cents / 100));
                              }}
                            >
                              Edit
                            </button>
                          </div>
                          <div className="bdb-meter">
                            <div
                              className={`bdb-meter-fill ${over ? "is-over" : ""}`}
                              style={{
                                width: `${b.monthly_cents ? Math.min(100, (spent / b.monthly_cents) * 100) : 0}%`,
                              }}
                            />
                          </div>
                          {over && <p className="bdb-over">{fmtMoney(spent - b.monthly_cents)} over</p>}
                        </>
                      )}
                    </div>
                  );
                })}
              </div>

              <form
                className="bdb-budget-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  saveBudget(newBudget.category, newBudget.amount);
                }}
              >
                <Dropdown
                  ariaLabel="Budget category"
                  value={newBudget.category}
                  onChange={(v) => setNewBudget((b) => ({ ...b, category: v }))}
                  options={[
                    { value: "", label: "Category" },
                    ...freeCategories.map((c) => ({ value: c, label: c })),
                  ]}
                />
                <input
                  className="bud-input"
                  aria-label="Dollars per month"
                  placeholder="$ per month"
                  inputMode="decimal"
                  value={newBudget.amount}
                  onChange={(e) => setNewBudget((v) => ({ ...v, amount: e.target.value }))}
                />
                <button type="submit" className="bud-btn" disabled={!newBudget.category || !newBudget.amount}>
                  Add budget
                </button>
              </form>
              {budgetError && <p className="bud-error bdb-foot">{budgetError}</p>}

              {budgets.length > 0 && monthIncome > 0 && (
                <p className="bdb-foot">
                  Bills {fmtMoney(billsNow)} + budgets {fmtMoney(budgetsTotal)}, out of {fmtMoney(monthIncome)} income:{" "}
                  {fmtMoney(Math.abs(unplanned))} {unplanned >= 0 ? "left over" : "too much"}.
                </p>
              )}
            </>
          )}
        </section>
      </div>

      <div className="bdb-grid2">
        {/* ---- places ---- */}
        {topMerchants.length > 0 && (
          <section className="bud-card">
            <div className="bud-card-head">
              <h2 className="bud-h2">Where you spent most</h2>
              <span className="bdb-note">{now.longLabel}</span>
            </div>
            <div className="bdb-cats">
              {topMerchants.map((m) => (
                <div className="bdb-cat" key={m.merchant}>
                  <span className="bdb-cat-name" title={m.merchant}>
                    {titleCase(m.merchant)}
                  </span>
                  <span className="bdb-cat-bar">
                    <span
                      className="bdb-cat-fill"
                      style={{ width: `${maxMerchant ? (m.cents / maxMerchant) * 100 : 0}%` }}
                    />
                  </span>
                  <span className="bdb-cat-value">{fmtMoney(m.cents)}</span>
                  <span className="bdb-cat-pct">×{m.count}</span>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* ---- worth a look ---- */}
        {(movers.length > 0 || detectedSubs.length > 0) && (
          <section className="bud-card bdb-look">
            {movers.length > 0 && (
              <div>
                <h2 className="bud-h2">Biggest changes since {before.label}</h2>
                {movers.map((m) => (
                  <p key={m.category} className="bdb-look-row">
                    {m.category === "uncategorized" ? "Without a category" : m.category}
                    <b className={m.delta > 0 ? "is-bad" : "is-good"}>
                      {fmtMoney(Math.abs(m.delta))} {m.delta > 0 ? "more" : "less"}
                    </b>
                  </p>
                ))}
              </div>
            )}

            {detectedSubs.length > 0 && (
              <div>
                <h2 className="bud-h2">Looks like a subscription</h2>
                {detectedSubs.map((sub) => (
                  <div key={sub.merchant} className="bdb-look-row">
                    <span className="bdb-cat-name" title={sub.merchant}>
                      {titleCase(sub.merchant)}
                    </span>
                    <span className="bdb-cat-value">{fmtMoney(sub.amountCents)} a month</span>
                    <button
                      type="button"
                      className="bud-btn"
                      disabled={trackBusy === sub.merchant}
                      onClick={() => trackSubscription(sub)}
                    >
                      Add to bills
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}
      </div>
    </div>
  );
};

export default SpendingDashboard;
