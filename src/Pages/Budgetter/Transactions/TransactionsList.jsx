import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { failureText, useApi } from "../session";
import { CATEGORIES } from "../categories";
import { fmtDay, fmtMoneyExact, monthLong } from "../format";
import { activeMembers, memberLabel, labelForUserId } from "../members";
import Dropdown from "../Dropdown";
import "./TransactionsList.css";

const PAGE_SIZE = 100;
const EXPORT_PAGE = 500;
const NO_CATEGORY = "uncategorized";

// How much of a charge counts: 100 is all of it, 0 leaves it out of every total.
const COUNTS = [
  [100, "All of it"],
  [75, "75%"],
  [50, "Half"],
  [25, "25%"],
  [0, "Nothing"],
];

const signed = (cents) => `${cents < 0 ? "+" : ""}${fmtMoneyExact(Math.abs(cents))}`;
const nameOf = (category) => (category === NO_CATEGORY ? "No category" : category);

// Merchant names come from outside: a spreadsheet would run "=SUM(...)".
const csvCell = (value) => {
  let s = String(value ?? "");
  if (/^[=+\-@\t]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};

/*
 * Every charge, newest first. Tapping one opens the only editor there is: its
 * category, and how much of it counts. Both save as soon as they're picked.
 * onMutate then lets the dashboard refetch. The dashboard steers this list
 * through the ref: refresh() and setFilters().
 */
const TransactionsList = forwardRef(({ onMutate, onOpenUpload, members, youUserId }, ref) => {
  const api = useApi();
  const [rows, setRows] = useState([]);
  const [months, setMonths] = useState([]); // the ones that have any
  const [loading, setLoading] = useState(true);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState("");

  const [q, setQ] = useState("");
  const [category, setCategory] = useState("");
  const [period, setPeriod] = useState(""); // "", "2026-08" or "2026"
  // Whose: "" (everybody), "card:<id>" (on their account) or "added:<id>" (they
  // imported it, a different question). null = not touched yet, so "your
  // accounts" can become the default once the household has loaded.
  const [who, setWho] = useState(null);
  const [exporting, setExporting] = useState(false);

  const [openId, setOpenId] = useState(null);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState(""); // what the last "do the same" did

  const memberList = useMemo(() => activeMembers(members || []), [members]);
  const shared = memberList.length > 1;
  const effectiveWho = who ?? (shared && youUserId ? `card:${youUserId}` : "");

  const query = useMemo(() => {
    const params = {};
    if (q) params.q = q;
    if (category) params.category = category;
    if (period) params[period.length === 7 ? "month" : "year"] = period;
    const [kind, id] = effectiveWho.split(/:(.*)/);
    if (id) params[kind === "card" ? "cardOf" : "addedBy"] = id;
    return params;
  }, [q, category, period, effectiveWho]);
  const queryRef = useRef(query);
  queryRef.current = query;

  // An answer only counts if nothing newer was asked since, so a slow page
  // can't land on top of a fresh list.
  const loadSeq = useRef(0);
  const load = useCallback(
    async (offset = 0) => {
      const seq = ++loadSeq.current;
      setLoading(true);
      setError("");
      const params = new URLSearchParams({ ...queryRef.current, limit: PAGE_SIZE, offset });
      const reply = await api(`/api/budget/transactions?${params}`);
      if (seq !== loadSeq.current) return;
      setLoading(false);
      if (!reply.res.ok || !reply.data) {
        setError(failureText(reply, "Couldn't load the transactions."));
        return;
      }
      const page = reply.data.transactions;
      setRows((prev) => (offset === 0 ? page : [...prev, ...page]));
      if (reply.data.months) setMonths(reply.data.months);
      setHasMore(page.length === PAGE_SIZE);
    },
    [api]
  );

  useEffect(() => {
    const t = setTimeout(() => load(0), query.q ? 350 : 0);
    return () => clearTimeout(t);
  }, [load, query]);

  useImperativeHandle(
    ref,
    () => ({
      refresh: () => load(0),
      setFilters: (next) => {
        setQ("");
        setCategory(next.category || "");
        setPeriod(next.period || "");
        setWho(next.who ?? null);
        setOpenId(null);
      },
    }),
    [load]
  );

  const exportCsv = async () => {
    setExporting(true);
    setError("");
    const all = [];
    for (let more = true; more; ) {
      const params = new URLSearchParams({ ...query, limit: EXPORT_PAGE, offset: all.length });
      const reply = await api(`/api/budget/transactions?${params}`);
      if (!reply.res.ok || !reply.data) {
        // Half a file would look like a whole one.
        setExporting(false);
        setError(failureText(reply, "Couldn't make the file."));
        return;
      }
      all.push(...reply.data.transactions);
      more = reply.data.transactions.length === EXPORT_PAGE;
    }
    setExporting(false);
    const lines = all.map((r) => {
      const pct = r.count_pct ?? 100;
      return [
        csvCell(String(r.posted_date).slice(0, 10)),
        csvCell(r.merchant_clean),
        csvCell(r.account_label),
        csvCell(r.category),
        (r.amount_cents / 100).toFixed(2),
        String(pct),
        (Math.round((r.amount_cents * pct) / 100) / 100).toFixed(2),
        csvCell(r.added_by_name || labelForUserId(r.added_by, memberList, youUserId)),
      ].join(",");
    });
    const header = "Date,Merchant,Account,Category,Amount,CountedPct,CountedAmount,AddedBy";
    const url = URL.createObjectURL(new Blob([`${header}\n${lines.join("\n")}\n`], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "budgetter-transactions.csv";
    a.click();
    URL.revokeObjectURL(url);
  };

  const open = (id) => {
    setOpenId(id === openId ? null : id);
    setNote("");
  };

  const save = async (row, change) => {
    setSaving(true);
    setError("");
    setNote("");
    const reply = await api("/api/budget/transactions", {
      method: "PATCH",
      body: JSON.stringify({ id: row.id, ...change }),
    });
    setSaving(false);
    if (!reply.res.ok || !reply.data?.ok) {
      setError(failureText(reply, "Couldn't save that change."));
      return;
    }
    setRows((prev) =>
      prev.map((r) =>
        r.id === row.id
          ? { ...r, category: change.category ?? r.category, count_pct: change.countPct ?? r.count_pct }
          : r
      )
    );
    if (change.applyToFuture) {
      const others = reply.data.backfilled || 0;
      setNote(
        others ? `Done, and sorted ${others} more that had no category.` : "Done. New ones will be sorted the same way."
      );
      if (others) load(0);
    }
    onMutate?.();
  };

  const periods = [
    ...months.map((m) => ({ value: m, label: monthLong(m) })),
    ...[...new Set(months.map((m) => m.slice(0, 4)))].map((y) => ({ value: y, label: `All of ${y}` })),
  ];
  const filtered = Boolean(q || category || period || effectiveWho);

  return (
    <div className="txl">
      <div className="txl-filters">
        <input
          type="search"
          className="bud-input txl-search"
          placeholder="Search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          aria-label="Search by name"
        />
        <Dropdown
          variant="pill"
          ariaLabel="Which month"
          value={period}
          onChange={setPeriod}
          options={[{ value: "", label: "Any time" }, ...periods]}
        />
        <Dropdown
          variant="pill"
          ariaLabel="Which category"
          value={category}
          onChange={setCategory}
          options={[
            { value: "", label: "All categories" },
            { value: NO_CATEGORY, label: "No category" },
            ...CATEGORIES.map((c) => ({ value: c, label: c })),
          ]}
        />
        {shared && (
          <Dropdown
            variant="pill"
            ariaLabel="Whose"
            value={effectiveWho}
            onChange={setWho}
            groups={[
              { label: "", options: [{ value: "", label: "Everybody's" }] },
              {
                label: "Whose account",
                options: memberList.map((m) => ({
                  value: `card:${m.userId}`,
                  label: m.userId === youUserId ? "Your accounts" : `${memberLabel(m, youUserId)}'s accounts`,
                })),
              },
              {
                label: "Who uploaded it",
                options: memberList.map((m) => ({
                  value: `added:${m.userId}`,
                  label: `Uploaded by ${m.userId === youUserId ? "you" : memberLabel(m, youUserId)}`,
                })),
              },
            ]}
          />
        )}
        <button type="button" className="bud-btn" onClick={exportCsv} disabled={exporting || !rows.length}>
          {exporting ? "Preparing…" : "Download"}
        </button>
      </div>

      {error && (
        <div className="txl-error" role="alert">
          <p className="bud-error">{error}</p>
          {!rows.length && (
            <button type="button" className="bud-btn" onClick={() => load(0)}>
              Try again
            </button>
          )}
        </div>
      )}

      {!rows.length ? (
        !error && (
          <div className="bud-empty">
            <p>{loading ? "Loading…" : filtered ? "Nothing matches that." : "No transactions yet."}</p>
            {!loading && !filtered && (
              <button type="button" className="bud-btn bud-btn--main bud-btn--big" onClick={onOpenUpload}>
                Upload statements
              </button>
            )}
          </div>
        )
      ) : (
        <>
          <ul className="txl-list" aria-label="Transactions">
            {rows.map((row, i) => {
              const month = String(row.posted_date).slice(0, 7);
              const newMonth = month !== String(rows[i - 1]?.posted_date).slice(0, 7);
              const pct = row.count_pct ?? 100;
              const isOpen = openId === row.id;
              const known = row.category === NO_CATEGORY || CATEGORIES.includes(row.category);
              return (
                <li key={row.id} className={isOpen ? "is-open" : ""}>
                  {newMonth && <h2 className="txl-month">{monthLong(month)}</h2>}
                  <button type="button" className="txl-row" aria-expanded={isOpen} onClick={() => open(row.id)}>
                    <span className="txl-date">{fmtDay(row.posted_date)}</span>
                    <span className="txl-what">
                      <span className="txl-merchant">{row.merchant_clean}</span>
                      <span className="txl-account">{row.account_label}</span>
                    </span>
                    <span className={`txl-category ${row.category === NO_CATEGORY ? "is-missing" : ""}`}>
                      {nameOf(row.category)}
                    </span>
                    <span
                      className={`txl-amount ${pct === 0 ? "is-out" : row.amount_cents < 0 ? "is-credit" : ""}`}
                    >
                      <b>{signed(pct === 0 ? row.amount_cents : Math.round((row.amount_cents * pct) / 100))}</b>
                      {pct < 100 && <small>{pct === 0 ? "doesn't count" : `${pct}% counts`}</small>}
                    </span>
                  </button>

                  {isOpen && (
                    <div className="txl-edit">
                      <div className="bud-field">
                        Category
                        <Dropdown
                          ariaLabel={`Category for ${row.merchant_clean}`}
                          value={row.category}
                          disabled={saving}
                          onChange={(next) => next !== row.category && save(row, { category: next })}
                          options={[
                            ...(known ? [] : [{ value: row.category, label: row.category }]),
                            ...CATEGORIES.map((c) => ({ value: c, label: c })),
                            { value: NO_CATEGORY, label: "No category" },
                          ]}
                        />
                      </div>
                      <div className="bud-field">
                        How much of it counts
                        <div className="bud-switch" role="group" aria-label="How much of it counts">
                          {COUNTS.map(([value, label]) => (
                            <button
                              key={value}
                              type="button"
                              className={`bud-switch-btn ${pct === value ? "is-active" : ""}`}
                              aria-pressed={pct === value}
                              disabled={saving}
                              onClick={() => pct !== value && save(row, { countPct: value })}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                      </div>
                      {row.category !== NO_CATEGORY && (
                        <button
                          type="button"
                          className="bud-link txl-same"
                          disabled={saving}
                          onClick={() => save(row, { category: row.category, applyToFuture: true })}
                        >
                          Always use {row.category} for {row.merchant_clean}
                        </button>
                      )}
                      {note && (
                        <p className="bud-done txl-same" role="status">
                          {note}
                        </p>
                      )}
                      {(pct < 100 || (shared && row.added_by)) && (
                        <p className="bud-sub txl-same">
                          {[
                            pct < 100 && `Full amount ${signed(row.amount_cents)}`,
                            shared &&
                              row.added_by &&
                              `Uploaded by ${labelForUserId(row.added_by, memberList, youUserId)}`,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </p>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>

          {(hasMore || loading) && (
            <button type="button" className="bud-btn txl-more" disabled={loading} onClick={() => load(rows.length)}>
              {loading ? "Loading…" : "Show more"}
            </button>
          )}
        </>
      )}
    </div>
  );
});

TransactionsList.displayName = "TransactionsList";

export default TransactionsList;
