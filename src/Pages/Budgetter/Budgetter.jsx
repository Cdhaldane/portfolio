import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { failureText, useSession } from "./session";
import { activeMembers } from "./members";
// Before the panels: their own rules have to come after the shared ones.
import "./Budgetter.css";
import "./ui.css";
import SpendingDashboard from "./Dashboard/SpendingDashboard";
import UploadPanel from "./Upload/UploadPanel";
import TransactionsList from "./Transactions/TransactionsList";
import MoneyPanel from "./Recurring/MoneyPanel";
import AskPanel from "./Ask/AskPanel";
import AffordPanel from "./Afford/AffordPanel";
import HouseholdPanel from "./Household/HouseholdPanel";
import AdminPanel from "./Admin/AdminPanel";
import BudBackground from "./BudBackground";

const TABS = [
  ["dashboard", "Dashboard"],
  ["upload", "Upload"],
  ["ask", "Ask"],
  ["transactions", "Transactions"],
  ["monthly", "Income & bills"],
  ["afford", "Afford"],
  ["household", "Household"],
];
const ADMIN_TAB = ["admin", "Admin"];

/**
 * The open tab, kept in the address (/budgetter#upload): a reload stays where
 * you were, and a phone's back button goes to the last tab instead of leaving.
 */
const useTab = (tabs) => {
  const read = useCallback(() => {
    const key = window.location.hash.slice(1);
    return tabs.some(([k]) => k === key) ? key : tabs[0][0];
  }, [tabs]);
  const [tab, setTab] = useState(read);
  useEffect(() => {
    const onBack = () => setTab(read());
    window.addEventListener("popstate", onBack);
    return () => window.removeEventListener("popstate", onBack);
  }, [read]);
  const openTab = (key) => {
    if (key === tab) return;
    // The router's own state goes along, or it loses count of the history.
    window.history.pushState(window.history.state, "", `#${key}`);
    setTab(key);
    if (window.scrollY > 0) window.scrollTo(0, 0);
  };
  return [tab, openTab];
};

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
 * The Admin tab exists only for the admin; the server decides who that is.
 */
const Budgetter = () => {
  const { user, api, signOut } = useSession();
  const tabs = useMemo(() => (user.isAdmin ? [...TABS, ADMIN_TAB] : TABS), [user.isAdmin]);
  const [tab, openTab] = useTab(tabs);
  const tabRefs = useRef({});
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

  // The row of tabs scrolls sideways on a phone: keep the open one in sight.
  useEffect(() => {
    tabRefs.current[tab]?.scrollIntoView?.({ block: "nearest", inline: "center" });
  }, [tab]);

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
          // "Add to bills" writes a bill, which the Income & bills tab must hear of.
          listRef.current?.refresh();
          refreshMonthly();
        }}
        onOpenTransactions={(filters) => {
          listRef.current?.setFilters(filters);
          openTab("transactions");
        }}
        onOpenUpload={() => openTab("upload")}
        onOpenMonthly={() => openTab("monthly")}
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
        onOpenUpload={() => openTab("upload")}
        members={members}
        youUserId={youUserId}
      />
    ),
    monthly: (
      <div className="bud-panel">
        {["income", "bills"].map((kind) => (
          <MoneyPanel
            key={kind}
            kind={kind}
            onMutate={refreshDashboard}
            refreshToken={monthlyToken}
            members={members}
            youUserId={youUserId}
          />
        ))}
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
        onOpenMonthly={() => openTab("monthly")}
      />
    ),
    household: (
      <HouseholdPanel
        data={household.data}
        loading={household.loading}
        error={household.error}
        isAdmin={user.isAdmin}
        onOpenAdmin={() => openTab("admin")}
        onReload={loadHousehold}
        onMutate={() => {
          // Joining swaps the whole ledger under us.
          refreshSpending();
          refreshMonthly();
        }}
      />
    ),
    admin: user.isAdmin && <AdminPanel />,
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
          {tabs.map(([key, label]) => (
            <button
              key={key}
              ref={(el) => {
                tabRefs.current[key] = el;
              }}
              type="button"
              className={`bud-tab ${tab === key ? "is-active" : ""}`}
              aria-current={tab === key ? "page" : undefined}
              onClick={() => openTab(key)}
            >
              {label}
            </button>
          ))}
        </nav>

        {tabs.map(([key]) => (
          <div key={key} hidden={tab !== key} data-tab={key}>
            {panels[key]}
          </div>
        ))}
      </div>
    </div>
  );
};

export default Budgetter;
