import { useCallback, useEffect, useMemo, useState } from "react";
import { failureText, useApi } from "../session";
import { CATEGORIES } from "../categories";
import {
  fmtMoneyExact,
  fmtMoney,
  currentMonthKey,
  monthLong,
  monthlyIncomeCents,
  recurringActiveIn,
  addMonths,
  CADENCES,
} from "../format";
import { activeMembers, memberLabel, labelForUserId } from "../members";
import ConfirmButton from "../ConfirmButton";
import Dropdown from "../Dropdown";
import "./MoneyPanel.css";

/*
 * Both halves of the Income & bills tab: <MoneyPanel kind="income" /> and
 * <MoneyPanel kind="bills" />. A list, an Add button, and one form that adds
 * and changes.
 *
 * Every item has a first and a last month, and the dashboard counts it in all
 * of them. So changing an amount corrects the past too (it models the bill, it
 * doesn't log payments), and "Stop" ends it while the earlier months keep it.
 *
 * Income always belongs to one person (yours unless you say otherwise). A bill
 * is shared, split evenly, unless it's given to somebody. Whose it is only
 * comes up when there is more than one person.
 */

const KINDS = {
  income: {
    title: "Income",
    path: "/api/budget/income",
    key: "income",
    add: "Add income",
    empty: "Add your pay and the dashboard shows what you save each month.",
    namePlaceholder: "Paycheque",
  },
  bills: {
    title: "Bills",
    path: "/api/budget/recurring",
    key: "recurring",
    add: "Add a bill",
    empty: "Mortgage, insurance, hydro: the same amount every month, counted without a statement.",
    namePlaceholder: "Mortgage",
  },
};

const ordinal = (n) => {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
};

const cents = (text) => {
  const dollars = parseFloat(String(text).replace(/[^0-9.]/g, ""));
  return Number.isFinite(dollars) ? Math.round(dollars * 100) : 0;
};

/** The form's fields for an item, or for a new one. */
const fieldsOf = (item, youUserId, bills) => ({
  label: item?.label || "",
  amount: item ? String(item.amount_cents / 100) : "",
  startMonth: item?.start_month || currentMonthKey(),
  memberUserId: item ? item.member_user_id || (bills ? "" : youUserId) : bills ? "" : youUserId,
  cadence: item?.cadence || "biweekly",
  category: item?.category || "Bills",
  dueDay: item?.due_day ? String(item.due_day) : "",
  paidFrom: item?.paid_from || "",
  onCard: Boolean(item?.on_card),
});

const MoneyForm = ({ bills, item, members, youUserId, accounts, busy, error, onSave, onCancel, children }) => {
  const [form, setForm] = useState(() => fieldsOf(item, youUserId, bills));
  const set = (key) => (value) => setForm((f) => ({ ...f, [key]: value }));
  const typed = (key) => (e) => set(key)(e.target.value);
  const memberList = activeMembers(members || []);
  // Somebody who left can stay the owner of old items, but not become one.
  const left = form.memberUserId && !memberList.some((m) => m.userId === form.memberUserId);

  const submit = (e) => {
    e.preventDefault();
    onSave({
      label: form.label.trim(),
      amountCents: cents(form.amount),
      startMonth: form.startMonth || undefined,
      // Only when it changed: the server refuses to hand anything to somebody
      // who left, and would refuse to save an item that is still theirs.
      ...(form.memberUserId !== fieldsOf(item, youUserId, bills).memberUserId
        ? { memberUserId: form.memberUserId || null }
        : {}),
      ...(bills
        ? {
            category: form.category,
            dueDay: form.dueDay ? Number(form.dueDay) : null,
            paidFrom: form.paidFrom.trim() || null,
            onCard: form.onCard,
          }
        : { cadence: form.cadence }),
    });
  };

  return (
    <form className="mon-form" onSubmit={submit}>
      <div className="bud-fields">
        <label className="bud-field">
          Name
          <input
            className="bud-input"
            autoFocus
            required
            maxLength={60}
            placeholder={KINDS[bills ? "bills" : "income"].namePlaceholder}
            value={form.label}
            onChange={typed("label")}
          />
        </label>
        <label className="bud-field">
          {bills ? "Amount per month" : "Amount"}
          <input
            className="bud-input"
            required
            inputMode="decimal"
            placeholder="$"
            value={form.amount}
            onChange={typed("amount")}
          />
        </label>
        {!bills && (
          <div className="bud-field">
            How often
            <Dropdown
              ariaLabel="How often"
              value={form.cadence}
              onChange={set("cadence")}
              options={CADENCES.map((c) => ({ value: c.value, label: c.label }))}
            />
          </div>
        )}
        {bills && (
          <div className="bud-field">
            Category
            <Dropdown
              ariaLabel="Category"
              value={form.category}
              onChange={set("category")}
              options={CATEGORIES.map((c) => ({ value: c, label: c }))}
            />
          </div>
        )}
        {memberList.length > 1 && (
          <div className="bud-field">
            Whose
            <Dropdown
              ariaLabel="Whose"
              value={form.memberUserId}
              onChange={set("memberUserId")}
              options={[
                ...(bills ? [{ value: "", label: "Shared, split evenly" }] : []),
                ...(left
                  ? [
                      {
                        value: form.memberUserId,
                        label: `${labelForUserId(form.memberUserId, members, youUserId)} (left)`,
                        disabled: true,
                      },
                    ]
                  : []),
                ...memberList.map((m) => ({
                  value: m.userId,
                  label: m.userId === youUserId ? "Yours" : `${memberLabel(m, youUserId)}'s`,
                })),
              ]}
            />
          </div>
        )}
        {bills && (
          <>
            <label className="bud-field">
              Day it's due (optional)
              <input
                className="bud-input"
                inputMode="numeric"
                maxLength={2}
                placeholder="1 to 31"
                value={form.dueDay}
                onChange={(e) => set("dueDay")(e.target.value.replace(/\D/g, ""))}
              />
            </label>
            <label className="bud-field">
              Paid from (optional)
              <input
                className="bud-input"
                maxLength={40}
                list="mon-accounts"
                placeholder="Joint chequing"
                value={form.paidFrom}
                onChange={typed("paidFrom")}
              />
              <datalist id="mon-accounts">
                {accounts.map((a) => (
                  <option key={a} value={a} />
                ))}
              </datalist>
            </label>
          </>
        )}
        <label className="bud-field">
          Since
          <input className="bud-input" type="month" value={form.startMonth} onChange={typed("startMonth")} />
        </label>
      </div>
      {bills && (
        <label className="bud-check">
          <input type="checkbox" checked={form.onCard} onChange={(e) => set("onCard")(e.target.checked)} />
          It's on a statement I upload, so don't count it twice
        </label>
      )}
      {error && (
        <p className="bud-error" role="alert">
          {error}
        </p>
      )}
      <div className="bud-actions">
        <button type="submit" className="bud-btn bud-btn--main" disabled={busy}>
          {item ? "Save" : "Add"}
        </button>
        <button type="button" className="bud-btn" onClick={onCancel}>
          Cancel
        </button>
        {children}
      </div>
    </form>
  );
};

const MoneyPanel = ({ kind, onMutate, refreshToken, members, youUserId }) => {
  const api = useApi();
  const bills = kind === "bills";
  const { title, path, key, add, empty } = KINDS[kind];
  const [items, setItems] = useState(null);
  const [editing, setEditing] = useState(null); // an item's id, or "new"
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    const reply = await api(path);
    if (reply.res.ok && reply.data) setItems(reply.data[key] || []);
    else setError(failureText(reply, "Couldn't load the list."));
  }, [api, path, key]);

  // refreshToken: another tab wrote here, or joining a household swapped it all.
  useEffect(() => {
    load();
  }, [load, refreshToken]);

  const change = async (method, body, query = "") => {
    setError("");
    if (body?.label === "" || body?.amountCents === 0) {
      setError("It needs a name and an amount.");
      return;
    }
    setBusy(true);
    const reply = await api(path + query, { method, ...(body ? { body: JSON.stringify(body) } : {}) });
    if (reply.res.ok && reply.data?.ok) {
      setEditing(null);
      await load();
      onMutate?.();
    } else {
      setError(failureText(reply));
    }
    setBusy(false);
  };
  const openForm = (id) => {
    setError("");
    setEditing(id);
  };

  const thisMonth = currentMonthKey();
  const shared = activeMembers(members || []).length > 1;
  const list = useMemo(() => items || [], [items]);
  const active = useMemo(() => list.filter((i) => recurringActiveIn(i, thisMonth)), [list, thisMonth]);
  const later = list.filter((i) => i.start_month > thisMonth);
  const ended = list.filter((i) => i.end_month && i.end_month < thisMonth);

  const perMonth = (item) => (bills ? item.amount_cents : monthlyIncomeCents(item));
  const total = active.filter((i) => !i.on_card).reduce((sum, i) => sum + perMonth(i), 0);
  const accounts = [...new Set(list.map((i) => i.paid_from).filter(Boolean))].sort();

  const upcoming = useMemo(() => {
    if (!bills) return [];
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const out = [];
    for (const item of active) {
      if (!item.due_day) continue;
      for (const ahead of [0, 1]) {
        const lastDay = new Date(today.getFullYear(), today.getMonth() + ahead + 1, 0).getDate();
        const due = new Date(today.getFullYear(), today.getMonth() + ahead, Math.min(item.due_day, lastDay));
        const days = Math.round((due - today) / 86400000);
        if (days >= 0 && days <= 30) {
          out.push({ ...item, days });
          break;
        }
      }
    }
    return out.sort((a, b) => a.days - b.days);
  }, [active, bills]);

  const about = (item) =>
    [
      bills ? item.category : `${fmtMoneyExact(item.amount_cents)} ${CADENCES.find((c) => c.value === item.cadence)?.label}`,
      item.due_day && `due the ${ordinal(item.due_day)}`,
      item.paid_from && `from ${item.paid_from}`,
      shared &&
        (item.member_user_id
          ? item.member_user_id === youUserId
            ? "yours"
            : `${labelForUserId(item.member_user_id, members || [], youUserId)}'s`
          : "shared"),
      item.on_card && "counted from its statement",
      item.start_month > thisMonth && `starts ${monthLong(item.start_month)}`,
      item.end_month && `${item.end_month < thisMonth ? "ended" : "until"} ${monthLong(item.end_month)}`,
    ]
      .filter(Boolean)
      .join(" · ");

  const row = (item) => (
    <li key={item.id}>
      {editing === item.id ? (
        <MoneyForm
          bills={bills}
          item={item}
          members={members}
          youUserId={youUserId}
          accounts={accounts}
          busy={busy}
          error={error}
          onSave={(fields) => change("PATCH", { id: item.id, ...fields })}
          onCancel={() => openForm(null)}
        >
          {recurringActiveIn(item, thisMonth) && item.start_month < thisMonth && (
            <ConfirmButton
              question="Stop counting it from this month on? The months before keep it."
              yes="Stop"
              disabled={busy}
              onConfirm={() => change("PATCH", { id: item.id, endMonth: addMonths(thisMonth, -1) })}
            >
              Stop
            </ConfirmButton>
          )}
          {item.end_month && item.end_month < thisMonth && (
            <ConfirmButton
              question="Count it again, the months since it ended included?"
              yes="Bring it back"
              disabled={busy}
              onConfirm={() => change("PATCH", { id: item.id, endMonth: null })}
            >
              Bring back
            </ConfirmButton>
          )}
          <ConfirmButton
            className="bud-btn--danger"
            question={`Delete ${item.label}? It disappears from the past months too.`}
            yes="Delete"
            disabled={busy}
            onConfirm={() => change("DELETE", null, `?id=${item.id}`)}
          >
            Delete
          </ConfirmButton>
        </MoneyForm>
      ) : (
        <div className="mon-row">
          <div className="mon-what">
            <strong>{item.label}</strong>
            <span>{about(item)}</span>
          </div>
          <span className="mon-amount">{fmtMoneyExact(perMonth(item))}</span>
          <button
            type="button"
            className="bud-btn"
            aria-label={`Edit ${item.label}`}
            onClick={() => openForm(item.id)}
          >
            Edit
          </button>
        </div>
      )}
    </li>
  );

  return (
    <>
      <section className="bud-card" aria-label={title}>
        <div className="bud-card-head">
          <h2 className="bud-h2">
            {title}
            {total > 0 && <span className="mon-total"> {fmtMoney(total)} a month</span>}
          </h2>
          {items && editing !== "new" && (
            <button type="button" className="bud-btn bud-btn--main" onClick={() => openForm("new")}>
              {add}
            </button>
          )}
        </div>

        {editing === "new" && (
          <MoneyForm
            bills={bills}
            members={members}
            youUserId={youUserId}
            accounts={accounts}
            busy={busy}
            error={error}
            onSave={(fields) => change("POST", fields)}
            onCancel={() => openForm(null)}
          />
        )}

        {!items ? (
          error ? (
            <div className="bud-actions" role="alert">
              <p className="bud-error">{error}</p>
              <button
                type="button"
                className="bud-btn"
                onClick={() => {
                  setError("");
                  load();
                }}
              >
                Try again
              </button>
            </div>
          ) : (
            <p className="bud-sub">Loading…</p>
          )
        ) : (
          <>
            {error && editing === null && (
              <p className="bud-error" role="alert">
                {error}
              </p>
            )}
            {!items.length && editing !== "new" && <p className="bud-sub">{empty}</p>}
            {active.length > 0 && <ul className="mon-list">{active.map(row)}</ul>}
            {later.length > 0 && (
              <>
                <h3 className="mon-h3">Starting later</h3>
                <ul className="mon-list">{later.map(row)}</ul>
              </>
            )}
            {ended.length > 0 && (
              <>
                <h3 className="mon-h3">Ended</h3>
                <ul className="mon-list mon-list--ended">{ended.map(row)}</ul>
              </>
            )}
          </>
        )}
      </section>

      {upcoming.length > 0 && (
        <section className="bud-card" aria-label="Due soon">
          <h2 className="bud-h2">Due in the next 30 days</h2>
          <ul className="mon-list">
            {upcoming.map((u) => (
              <li key={u.id} className="mon-row">
                <div className="mon-what">
                  <strong>{u.label}</strong>
                  <span>{u.days === 0 ? "today" : u.days === 1 ? "tomorrow" : `in ${u.days} days`}</span>
                </div>
                <span className="mon-amount">{fmtMoneyExact(u.amount_cents)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
};

export default MoneyPanel;
