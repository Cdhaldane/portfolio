import { useState } from "react";
import { failureText, useApi } from "../session";
import { activeMembers, memberLabel, memberInitials } from "../members";
import ConfirmButton from "../ConfirmButton";
import Dropdown from "../Dropdown";
import "./HouseholdPanel.css";

/*
 * Household tab: who shares this money, and whose account is whose.
 *
 * The data comes from Budgetter, which needs the members everywhere; this
 * panel makes the changes and calls onReload() after each.
 *
 * Joining takes a code on purpose: the owner makes one and passes it on, the
 * other person types it in. They need a Budgetter sign-in too, which only the
 * admin can give (the Admin tab, which can also put somebody new straight into
 * the household).
 */

/** A name with a Rename button that turns into a field. */
const NameField = ({ label, start, maxLength, busy, onSave, onCancel }) => {
  const [value, setValue] = useState(start);
  return (
    <form
      className="hh-line"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(value.trim());
      }}
    >
      <input
        className="bud-input"
        autoFocus
        required
        aria-label={label}
        maxLength={maxLength}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") onCancel();
        }}
      />
      <button type="submit" className="bud-btn bud-btn--main" disabled={busy}>
        Save
      </button>
      <button type="button" className="bud-btn" onClick={onCancel}>
        Cancel
      </button>
    </form>
  );
};

const HouseholdPanel = ({ data, loading, error, isAdmin, onOpenAdmin, onReload, onMutate }) => {
  const api = useApi();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null); // { text, bad }
  const [naming, setNaming] = useState(null); // "household" or a member's id
  const [inviteLabel, setInviteLabel] = useState("");
  const [code, setCode] = useState(null); // shown once, never again
  const [copied, setCopied] = useState(false);
  const [joinCode, setJoinCode] = useState("");

  /** One change, then everything again. Answers with the reply, or null. */
  const change = async (method, { body, query = "", path = "/api/budget/household", said } = {}) => {
    setBusy(true);
    setMessage(null);
    const reply = await api(path + query, { method, ...(body ? { body: JSON.stringify(body) } : {}) });
    setBusy(false);
    if (!reply.res.ok || !reply.data?.ok) {
      setMessage({ bad: true, text: failureText(reply) });
      return null;
    }
    if (said) setMessage({ text: said });
    onReload?.();
    return reply.data;
  };

  if (!data) {
    return loading ? (
      <p className="bud-empty">Loading…</p>
    ) : (
      <div className="bud-empty">
        <p>{error}</p>
        <button type="button" className="bud-btn" onClick={onReload}>
          Try again
        </button>
      </div>
    );
  }

  const { household, members = [], invites = [], accounts = [] } = data;
  const youId = data.you?.userId;
  const active = activeMembers(members);
  const departed = members.filter((m) => m.removedAt);
  const isOwner = Boolean(household?.isOwner);
  const alone = active.length === 1;

  const makeCode = async (e) => {
    e.preventDefault();
    setCopied(false);
    const reply = await change("POST", { body: { action: "invite", label: inviteLabel.trim() || undefined } });
    if (reply) {
      setCode(reply.code);
      setInviteLabel("");
    }
  };
  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
    } catch {
      setMessage({ bad: true, text: "Couldn't copy it. Select the code and copy it yourself." });
    }
  };
  const join = async (e) => {
    e.preventDefault();
    const reply = await change("POST", { body: { action: "join", code: joinCode } });
    if (reply) {
      setMessage({ text: `You're in. Welcome to ${reply.household?.name || "the household"}.` });
      setJoinCode("");
      onMutate?.(); // everything on screen belongs to another household now
    }
  };
  const assign = async (id, whose) => {
    const body = { id, ...(whose === "joint" ? { shared: true } : { shared: false, memberUserId: whose }) };
    if (await change("PATCH", { path: "/api/budget/accounts", body })) onMutate?.();
  };

  return (
    <div className="bud-panel">
      <div>
        {naming === "household" ? (
          <NameField
            label="Household name"
            start={household?.name || ""}
            maxLength={60}
            busy={busy}
            onCancel={() => setNaming(null)}
            onSave={async (name) => {
              if (await change("PATCH", { body: { name } })) setNaming(null);
            }}
          />
        ) : (
          <h2 className="hh-title">
            {household?.name || "My household"}
            <button type="button" className="bud-link" onClick={() => setNaming("household")}>
              Rename
            </button>
          </h2>
        )}
        <p className="bud-sub">
          {alone ? "Only you see this money." : `${active.length} people see and change the same numbers.`}
        </p>
      </div>

      {message && (
        <p className={message.bad ? "bud-error" : "bud-done"} role={message.bad ? "alert" : "status"}>
          {message.text}
        </p>
      )}

      <section className="bud-card">
        <h2 className="bud-h2">People</h2>
        <ul className="hh-list">
          {active.map((member) => {
            const label = memberLabel(member, youId);
            return (
              <li key={member.userId}>
                <span className="bud-avatar" aria-hidden="true">
                  {memberInitials(label)}
                </span>
                {naming === member.userId ? (
                  <NameField
                    label="Name"
                    start={member.displayName || ""}
                    maxLength={40}
                    busy={busy}
                    onCancel={() => setNaming(null)}
                    onSave={async (displayName) => {
                      if (await change("PATCH", { body: { memberUserId: member.userId, displayName } })) setNaming(null);
                    }}
                  />
                ) : (
                  <>
                    <span className="hh-who">
                      <strong>
                        {label}
                        {member.isYou && label !== "You" && " (you)"}
                      </strong>
                      {member.role === "owner" && <span>Owner</span>}
                    </span>
                    <span className="bud-actions">
                      {(member.isYou || isOwner) && (
                        <button type="button" className="bud-btn" onClick={() => setNaming(member.userId)}>
                          Rename
                        </button>
                      )}
                      {isOwner && !member.isYou && member.role !== "owner" && (
                        <ConfirmButton
                          question={`Take ${label} out of this household? They stop seeing it right away. What they added stays.`}
                          yes="Take out"
                          disabled={busy}
                          onConfirm={() =>
                            change("DELETE", {
                              query: `?memberUserId=${encodeURIComponent(member.userId)}`,
                              said: `${label} is out of the household.`,
                            })
                          }
                        >
                          Take out
                        </ConfirmButton>
                      )}
                    </span>
                  </>
                )}
              </li>
            );
          })}
        </ul>
        {departed.length > 0 && (
          <p className="bud-sub">
            Used to be here: {departed.map((m) => memberLabel(m, youId)).join(", ")}. What they added is still counted.
          </p>
        )}
      </section>

      {!alone && accounts.length > 0 && (
        <section className="bud-card">
          <h2 className="bud-h2">Whose account is whose</h2>
          <p className="bud-sub">Joint accounts are split evenly.</p>
          <ul className="hh-list">
            {accounts.map((account) => (
              <li key={account.id}>
                <span className="hh-who">
                  <strong>{account.label}</strong>
                  {account.last4 && <span>ends in {account.last4}</span>}
                </span>
                <Dropdown
                  ariaLabel={`Who owns ${account.label}`}
                  value={account.shared ? "joint" : account.memberUserId || ""}
                  disabled={busy}
                  onChange={(whose) => assign(account.id, whose)}
                  options={[
                    ...active.map((m) => ({ value: m.userId, label: memberLabel(m, youId) })),
                    { value: "joint", label: "Joint" },
                  ]}
                />
              </li>
            ))}
          </ul>
        </section>
      )}

      {isOwner && (
        <section className="bud-card">
          <h2 className="bud-h2">Add someone to this household</h2>
          <p className="bud-sub">
            {isAdmin ? (
              <>
                Somebody new?{" "}
                <button type="button" className="bud-link" onClick={onOpenAdmin}>
                  Invite them in Admin
                </button>
                . If they already sign in to Budgetter, give them a code.
              </>
            ) : (
              "They need their own Budgetter sign-in. Then give them a code to type in here."
            )}
          </p>

          {code ? (
            <div className="hh-code" role="status">
              <strong>{code}</strong>
              <div className="bud-actions">
                <button type="button" className="bud-btn bud-btn--main" onClick={copyCode}>
                  {copied ? "Copied" : "Copy"}
                </button>
                <button type="button" className="bud-btn" onClick={() => setCode(null)}>
                  Done
                </button>
              </div>
              <p className="bud-sub">Pass it on now: it won't be shown again. It works once, for 7 days.</p>
            </div>
          ) : (
            <form className="hh-line" onSubmit={makeCode}>
              <input
                className="bud-input"
                value={inviteLabel}
                maxLength={60}
                placeholder="Who is it for? (optional)"
                aria-label="Who is it for?"
                onChange={(e) => setInviteLabel(e.target.value)}
              />
              <button type="submit" className="bud-btn" disabled={busy}>
                Make a code
              </button>
            </form>
          )}

          {invites.length > 0 && (
            <ul className="hh-list">
              {invites.map((invite) => (
                <li key={invite.id}>
                  <span className="hh-who">
                    <strong>{invite.label || "A code"}</strong>
                    <span>not used yet, works until {new Date(invite.expires_at).toLocaleDateString()}</span>
                  </span>
                  <button
                    type="button"
                    className="bud-btn"
                    disabled={busy}
                    onClick={() =>
                      change("DELETE", {
                        query: `?inviteId=${encodeURIComponent(invite.id)}`,
                        said: "That code doesn't work any more.",
                      })
                    }
                  >
                    Cancel code
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {/* The server also refuses while this household has anything in it. */}
      {isOwner && alone && (
        <section className="bud-card">
          <h2 className="bud-h2">Got a code?</h2>
          <p className="bud-sub">It moves you to their household. That only works while yours is still empty.</p>
          <form className="hh-line" onSubmit={join}>
            <input
              className="bud-input bud-num"
              value={joinCode}
              maxLength={20}
              placeholder="XXXX-XXXX"
              aria-label="Household code"
              onChange={(e) => setJoinCode(e.target.value)}
            />
            <button type="submit" className="bud-btn" disabled={busy || !joinCode.trim()}>
              Join
            </button>
          </form>
        </section>
      )}
    </div>
  );
};

export default HouseholdPanel;
