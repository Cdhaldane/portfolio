import { useCallback, useEffect, useRef, useState } from "react";
import { failureText, useSession } from "./session";
import { activeMembers } from "./members";
import SpendingDashboard from "./Dashboard/SpendingDashboard";
import UploadPanel from "./Upload/UploadPanel";
import TransactionsList from "./Transactions/TransactionsList";
import RecurringPanel from "./Recurring/RecurringPanel";
import IncomePanel from "./Recurring/IncomePanel";
import AskPanel from "./Ask/AskPanel";
import AffordPanel from "./Afford/AffordPanel";
import HouseholdPanel from "./Household/HouseholdPanel";
import BudBackground from "./BudBackground";
import "./Budgetter.css";

const TABS = [
  ["dashboard", "Dashboard"],
  ["upload", "Upload"],
  ["ask", "Ask"],
  ["transactions", "Transactions"],
  ["monthly", "Income & bills"],
  ["afford", "Afford"],
  ["household", "Household"],
];

/*
 * /budgetter. Each tab shows its own panel and nothing else.
 *
 * All tabs stay mounted (toggled via `hidden`) so each keeps its state when
 * you flip between them. Because of that, a write in one has to tell the
 * others, which is what the two tokens are for:
 *   - refreshToken   the dashboard and Afford refetch
 *   - monthlyToken   the Income & bills lists refetch. Separate, so they don't
 *                    fetch twice after their own edits
 * The household is fetched here because nearly every panel needs its members.
 */
const Budgetter = () => {
  const { user, api, signOut } = useSession();
  const [tab, setTab] = useState("dashboard");
  const [refreshToken, setRefreshToken] = useState(0);
  const [monthlyToken, setMonthlyToken] = useState(0);
  const [household, setHousehold] = useState({ data: null, loading: true, error: "" });
  const listRef = useRef(null);

  const loadHousehold = useCallback(async () => {
    setHousehold((prev) => ({ ...prev, loading: true, error: "" }));
    const reply = await api("/api/budget/household");
    setHousehold(
      reply.res.ok && reply.data
        ? { data: reply.data, loading: false, error: "" }
        : { data: null, loading: false, error: failureText(reply, "Couldn't load the household.") }
    );
  }, [api]);

  useEffect(() => {
    loadHousehold();
  }, [loadHousehold]);

  // Shared = 2+ active members. Drives the dashboard's person switch and the
  // Transactions default of "your accounts"; alone, there's nothing to scope.
  const members = household.data?.members;
  const youUserId = household.data?.you?.userId || user.id;
  const shared = activeMembers(members || []).length > 1;

  const refreshDashboard = () => setRefreshToken((t) => t + 1);
  const refreshMonthly = () => setMonthlyToken((t) => t + 1);
  const refreshSpending = () => {
    refreshDashboard();
    listRef.current?.refresh();
  };

  const panels = {
    dashboard: (
      <SpendingDashboard
        refreshToken={refreshToken}
        fetchJson={api}
        shared={shared}
        youUserId={youUserId}
        members={members}
        onMutate={() => {
          // "Track" writes a bill, which the Income & bills lists must hear of.
          listRef.current?.refresh();
          refreshMonthly();
        }}
        onOpenTransactions={(category) => {
          listRef.current?.setFilters({ category });
          setTab("transactions");
        }}
      />
    ),
    upload: (
      <UploadPanel
        members={members}
        youUserId={youUserId}
        onChanged={() => {
          refreshSpending();
          loadHousehold(); // a new account shows up in the Household tab
        }}
      />
    ),
    ask: <AskPanel members={members} youUserId={youUserId} />,
    transactions: (
      <TransactionsList
        ref={listRef}
        onMutate={refreshDashboard}
        members={members}
        youUserId={youUserId}
      />
    ),
    monthly: (
      <div className="bud-stack">
        <IncomePanel
          onMutate={refreshDashboard}
          refreshToken={monthlyToken}
          members={members}
          youUserId={youUserId}
        />
        <RecurringPanel
          onMutate={refreshDashboard}
          refreshToken={monthlyToken}
          members={members}
          youUserId={youUserId}
        />
      </div>
    ),
    afford: (
      <AffordPanel
        refreshToken={refreshToken}
        fetchJson={api}
        onMutate={() => {
          refreshDashboard();
          refreshMonthly();
        }}
        onOpenMonthly={() => setTab("monthly")}
      />
    ),
    household: (
      <HouseholdPanel
        data={household.data}
        loading={household.loading}
        error={household.error}
        onReload={loadHousehold}
        onMutate={() => {
          // Joining swaps the whole ledger under us.
          refreshSpending();
          refreshMonthly();
        }}
      />
    ),
  };

  return (
    <div className="bud">
      <BudBackground />
      <div className="bud-inner">
        <header className="bud-head">
          <h1 className="bud-title">Budgetter</h1>
          <p className="bud-who">
            {user.name}
            <button type="button" className="bud-signout" onClick={signOut}>
              Sign out
            </button>
          </p>
        </header>

        <nav className="bud-tabs" aria-label="Budgetter sections">
          {TABS.map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`bud-tab ${tab === key ? "is-active" : ""}`}
              aria-current={tab === key ? "page" : undefined}
              onClick={() => setTab(key)}
            >
              {label}
            </button>
          ))}
        </nav>

        {TABS.map(([key]) => (
          <div key={key} hidden={tab !== key} data-tab={key}>
            {panels[key]}
          </div>
        ))}
      </div>
    </div>
  );
};

export default Budgetter;
