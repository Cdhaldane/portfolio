import { useCallback, useEffect, useState } from "react";
import { failureText, useApi } from "../session";
import { memberInitials } from "../members";
import ConfirmButton from "../ConfirmButton";
import Dropdown from "../Dropdown";
import "./AdminPanel.css";

/*
 * The Admin tab: who can sign in to Budgetter. Only the admin has it, and the
 * server checks that again on every call (api/_lib/handlers/people.js). It is
 * about access; nobody's spending is in here.
 */

const day = (iso) =>
  new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });

const standing = (p) => {
  if (p.status === "off") return "Access is off";
  if (p.status === "invited") return "Hasn't signed in yet";
  return p.lastSignIn ? `Signed in ${day(p.lastSignIn)}` : "Has signed in";
};

const EMPTY = { name: "", email: "", share: "no" };

const AdminPanel = () => {
  const api = useApi();
  const [data, setData] = useState(null); // { people, household }
  const [form, setForm] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null); // { text, bad }

  const load = useCallback(async () => {
    const reply = await api("/api/budget/people");
    if (reply.res.ok && reply.data?.people) setData(reply.data);
    else setMessage({ bad: true, text: failureText(reply, "Couldn't load the list.") });
  }, [api]);
  useEffect(() => {
    load();
  }, [load]);

  /** One change, then the list as it is now. `said` turns the reply into a line. */
  const change = async (path, method, body, said) => {
    setBusy(true);
    setMessage(null);
    const reply = await api(path, { method, ...(body ? { body: JSON.stringify(body) } : {}) });
    if (reply.res.ok && reply.data?.ok) {
      setMessage({ text: said(reply.data) });
      await load();
    } else {
      setMessage({ bad: true, text: failureText(reply) });
    }
    setBusy(false);
    return reply.res.ok;
  };

  const mailed = (name) => (reply) =>
    reply.emailed
      ? `Invitation sent to ${name}. It works for 7 days.`
      : `${name} is on the list, but the email didn't go out. They can still open Budgetter and tap "First time here".`;

  const invite = async (e) => {
    e.preventDefault();
    const name = form.name.trim();
    const ok = await change(
      "/api/budget/people",
      "POST",
      { action: "invite", name, email: form.email, share: form.share === "yes" },
      mailed(name)
    );
    if (ok) setForm(EMPTY);
  };

  const people = data?.people || [];
  return (
    <div className="bud-panel">
      <form className="bud-card adm-form" onSubmit={invite}>
        <h2 className="bud-h2">Invite someone</h2>
        <div className="bud-fields">
          <label className="bud-field">
            Name
            <input
              className="bud-input"
              required
              maxLength={40}
              autoComplete="off"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
            />
          </label>
          <label className="bud-field">
            Email
            <input
              className="bud-input"
              type="email"
              required
              maxLength={120}
              autoComplete="off"
              value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
            />
          </label>
          {data?.household.canShare && (
            <div className="bud-field">
              What they see
              <Dropdown
                ariaLabel="What they see"
                value={form.share}
                onChange={(share) => setForm({ ...form, share })}
                options={[
                  { value: "no", label: "Only their own money" },
                  { value: "yes", label: `Everything in ${data.household.name}` },
                ]}
              />
            </div>
          )}
        </div>
        <button type="submit" className="bud-btn bud-btn--main" disabled={busy}>
          Send invitation
        </button>
      </form>

      {message && (
        <p className={message.bad ? "bud-error" : "bud-done"} role={message.bad ? "alert" : "status"}>
          {message.text}
        </p>
      )}

      <section className="bud-card" aria-label="People">
        <h2 className="bud-h2">Who can sign in</h2>
        {!data && !message && <p className="bud-sub">Loading…</p>}
        <ul className="adm-people">
          {people.map((p) => (
            <li key={p.id} className={p.status === "off" ? "is-off" : ""}>
              <span className="bud-avatar" aria-hidden="true">
                {memberInitials(p.name)}
              </span>
              <div className="adm-who">
                <strong>
                  {p.name}
                  {p.isYou && " (you)"}
                </strong>
                <span>{p.email}</span>
                <span>
                  {standing(p)}
                  {!p.isYou && p.sharesYours && ` · shares ${data.household.name}`}
                </span>
              </div>
              {!p.isYou && (
                <div className="bud-actions">
                  {p.status === "invited" && (
                    <button
                      type="button"
                      className="bud-btn"
                      disabled={busy}
                      onClick={() =>
                        change("/api/budget/people", "POST", { action: "resend", id: p.id }, mailed(p.name))
                      }
                    >
                      Email invitation
                    </button>
                  )}
                  {p.status === "off" ? (
                    <button
                      type="button"
                      className="bud-btn"
                      disabled={busy}
                      onClick={() =>
                        change("/api/budget/people", "PATCH", { id: p.id, off: false }, () => `${p.name} can sign in again.`)
                      }
                    >
                      Turn on
                    </button>
                  ) : p.canCancel ? (
                    <ConfirmButton
                      question={`Take back ${p.name}'s invitation? They come off the list.`}
                      yes="Take it back"
                      disabled={busy}
                      onConfirm={() =>
                        change(
                          `/api/budget/people?id=${encodeURIComponent(p.id)}`,
                          "DELETE",
                          null,
                          () => `${p.name}'s invitation is gone.`
                        )
                      }
                    >
                      Cancel invitation
                    </ConfirmButton>
                  ) : (
                    <ConfirmButton
                      question={`Turn off ${p.name}'s access? They're signed out right away. Nothing is deleted.`}
                      yes="Turn off"
                      disabled={busy}
                      onConfirm={() =>
                        change("/api/budget/people", "PATCH", { id: p.id, off: true }, () => `${p.name}'s access is off.`)
                      }
                    >
                      Turn off
                    </ConfirmButton>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
};

export default AdminPanel;
