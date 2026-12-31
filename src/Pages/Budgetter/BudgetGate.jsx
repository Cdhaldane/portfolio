import { useCallback, useEffect, useMemo, useState } from "react";
import { Helmet } from "react-helmet-async";
import { Link, Outlet } from "react-router-dom";
import AppIdentity from "../../Components/AppIdentity/AppIdentity";
import BudBackground from "./BudBackground";
import { SessionContext, failureText, sessionFetch } from "./session";
import "./BudgetGate.css";

/*
 * The front door of the private /budgetter tree, on our own user table
 * (api/_lib/app-auth.js). Every /api/budget/* call checks the session cookie
 * again on the server; this only decides what to draw.
 *
 * There is no sign-up. The admin invites people (the Admin tab), and they
 * choose their own password with a code sent to their email, which is also how
 * a forgotten one is replaced. The link in an invitation ends in #invite: it
 * opens this form ready for the code, and carries nothing about the person.
 *
 * It also carries Budgetter's home-screen identity, so installing from here
 * (signed in or not) gives an app that opens straight to /budgetter.
 */

const useSiteTheme = () => {
  const read = () =>
    document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
  const [theme, setTheme] = useState(read);
  useEffect(() => {
    const observer = new MutationObserver(() => setTheme(read()));
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    return () => observer.disconnect();
  }, []);
  return theme;
};

// Page surfaces from Budgetter.css, so the status bar matches the page.
const CHROME = {
  light: { themeColor: "#eef2e9", statusBar: "default" },
  dark: { themeColor: "#121310", statusBar: "black" },
};

const Field = ({ label, hint, ...input }) => (
  <label className="bud-gate-field">
    <span>{label}</span>
    <input {...input} />
    {hint && <small>{hint}</small>}
  </label>
);

/** Sign in, or choose a password with an emailed code. */
export const SignInForm = ({ onSignedIn, request = sessionFetch }) => {
  // "in" (email + password) → "email" (ask for a code) → "code" (use it)
  const [step, setStep] = useState(() => (window.location.hash === "#invite" ? "code" : "in"));
  const [codeSent, setCodeSent] = useState(false); // from here, so the address is known
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const go = (next) => {
    setStep(next);
    setPassword("");
    setCode("");
    setError("");
  };

  const send = async (path, body) => {
    setBusy(true);
    setError("");
    const reply = await request(path, { method: "POST", body: JSON.stringify(body) });
    setBusy(false);
    if (reply.res.ok && reply.data?.ok) return reply.data;
    setError(failureText(reply));
    return null;
  };

  const submit = async (e) => {
    e.preventDefault();
    if (step === "in") {
      const data = await send("/api/budget/session", { email, password });
      if (data) onSignedIn(data.user);
    } else if (step === "email") {
      const data = await send("/api/budget/password", { action: "code", email });
      if (data) {
        setCodeSent(true);
        go("code");
      }
    } else {
      const data = await send("/api/budget/password", { action: "set", email, code, password });
      if (data) onSignedIn(data.user);
    }
  };

  return (
    <form className="bud-gate-card bud-gate-form" onSubmit={submit}>
      {step === "email" && (
        <p>We'll email you a code to choose your password with.</p>
      )}
      {step === "code" &&
        (codeSent ? (
          <p>
            If <strong>{email}</strong> has an account, a code is on its way. It works for 30 minutes.
          </p>
        ) : (
          <p>Welcome. Fill in the code from your invitation and choose a password.</p>
        ))}

      {!(step === "code" && codeSent) && (
        <Field
          label="Email"
          type="email"
          name="email"
          autoComplete="username"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      )}
      {step === "code" && (
        <Field
          label="Code"
          name="code"
          autoComplete="one-time-code"
          autoCapitalize="characters"
          spellCheck={false}
          required
          value={code}
          onChange={(e) => setCode(e.target.value)}
        />
      )}
      {step !== "email" && (
        <Field
          label={step === "code" ? "New password" : "Password"}
          hint={step === "code" ? "At least 10 characters." : null}
          type="password"
          name="password"
          autoComplete={step === "code" ? "new-password" : "current-password"}
          minLength={step === "code" ? 10 : undefined}
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      )}

      {error && (
        <p className="bud-gate-error" role="alert">
          {error}
        </p>
      )}

      <button type="submit" className="bud-gate-submit" disabled={busy}>
        {busy
          ? "One moment…"
          : { in: "Sign in", email: "Email me a code", code: "Save and sign in" }[step]}
      </button>
      <button
        type="button"
        className="bud-gate-link"
        onClick={() => go(step === "in" ? "email" : step === "code" ? "email" : "in")}
      >
        {
          {
            in: "First time here, or forgot your password?",
            email: "Back to sign in",
            code: codeSent ? "Send another code" : "The code doesn't work? Get a new one",
          }[step]
        }
      </button>
    </form>
  );
};

const BudgetGate = () => {
  const theme = useSiteTheme();
  // checking → in | out | offline
  const [state, setState] = useState({ status: "checking", user: null, error: "" });

  const check = useCallback(async () => {
    setState((s) => ({ ...s, status: "checking" }));
    const reply = await sessionFetch("/api/budget/session");
    if (reply.res.ok && reply.data?.user) {
      setState({ status: "in", user: reply.data.user, error: "" });
    } else if (reply.res.status === 401) {
      setState({ status: "out", user: null, error: "" });
    } else {
      setState({ status: "offline", user: null, error: failureText(reply, "The server isn't answering.") });
    }
  }, []);

  useEffect(() => {
    check();
  }, [check]);

  const session = useMemo(
    () => ({
      user: state.user,
      api: async (path, options) => {
        const reply = await sessionFetch(path, options);
        // Signed out elsewhere, or the session ran out: back to the door.
        if (reply.res.status === 401) setState({ status: "out", user: null, error: "" });
        return reply;
      },
      signOut: async () => {
        await sessionFetch("/api/budget/session", { method: "DELETE" });
        setState({ status: "out", user: null, error: "" });
      },
    }),
    [state.user]
  );

  return (
    <>
      <AppIdentity
        title="Budgetter"
        scope="/budgetter"
        manifest="/budgetter.webmanifest"
        icon="/budgetter-icon-180.png"
        {...CHROME[theme]}
      />
      <Helmet>
        <title>Budgetter | Charlie Haldane</title>
        {/* Private tool — never indexed, never previewed. */}
        <meta name="robots" content="noindex, nofollow" />
      </Helmet>
      {state.status === "in" ? (
        <SessionContext.Provider value={session}>
          <Outlet />
        </SessionContext.Provider>
      ) : (
        <div className="bud-gate">
          <BudBackground />
          <div className="bud-gate-inner">
            <h1 className="bud-gate-title">Budgetter</h1>
            {state.status === "checking" && <p className="bud-gate-sub">One moment…</p>}
            {state.status === "out" && (
              <SignInForm onSignedIn={(user) => setState({ status: "in", user, error: "" })} />
            )}
            {state.status === "offline" && (
              <div className="bud-gate-card">
                <p className="bud-gate-error">{state.error}</p>
                <button type="button" className="bud-gate-submit" onClick={check}>
                  Try again
                </button>
              </div>
            )}
            <Link to="/" className="bud-gate-back">
              ← Back to the site
            </Link>
          </div>
        </div>
      )}
    </>
  );
};

export default BudgetGate;
