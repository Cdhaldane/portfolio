import { useEffect, useRef } from "react";
import { ClerkProvider, SignIn, useAuth, useUser } from "@clerk/clerk-react";
import Sheet from "./Sheet";

/*
 * The door: the only part of Geo that talks to Clerk, and so the only part
 * that loads its SDK. Geo.jsx fetches this file lazily, when someone asks to
 * sign in, when a silent sign-in is worth a try, or to end the Clerk session
 * on the way out (see account/useAccount.js for the three modes).
 *
 * Its whole job is to find out who is here and hand that to the page, which
 * trades it with the server for a long-lived cookie. From then on Clerk is not
 * needed on this device, so Clerk ending its own session a week later costs
 * the player nothing.
 *
 * Same Clerk app as the other private pages, and the same allowlist behind
 * it: an account that isn't on the list is shown its own id, so adding it is
 * a copy and paste.
 */

const PUBLISHABLE_KEY = process.env.REACT_APP_CLERK_PUBLISHABLE_KEY;

// The night-atlas palette from Geo.css, for Clerk's own form.
const APPEARANCE = {
  variables: {
    colorPrimary: "#2f6bff",
    colorText: "#eef2e9",
    colorTextSecondary: "#b6bdb9",
    colorTextOnPrimaryBackground: "#ffffff",
    colorBackground: "#0b1226",
    colorInputBackground: "#060a16",
    colorInputText: "#eef2e9",
    colorNeutral: "#eef2e9",
    borderRadius: "14px",
    fontFamily: '"Space Grotesk", system-ui, sans-serif',
  },
  // The sheet is already the card: Clerk's own just fills it.
  elements: {
    rootBox: { width: "100%" },
    cardBox: { width: "100%", maxWidth: "100%", boxShadow: "none" },
  },
};

/** What to call them on the board: a first name if Clerk has one. */
const nameOf = (user) =>
  user?.firstName || user?.username || user?.primaryEmailAddress?.emailAddress?.split("@")[0] || "";

const Problem = ({ problem, onRetry, onSwitch }) => (
  <div className="geo-door-note" role="alert">
    {problem.code === "not_allowlisted" ? (
      <>
        <p>
          <b>This account isn't on Geo's list yet.</b> Its id is below: add it to <code>BUDGET_ALLOWED_USER_IDS</code> in Vercel, redeploy, and try again.
        </p>
        {problem.userId && <code className="geo-door-id">{problem.userId}</code>}
      </>
    ) : problem.code === "unavailable" ? (
      <p>
        <b>The scoreboard isn't set up on this server.</b> The game still works; scores just stay on this device for now.
      </p>
    ) : (
      <p>
        <b>That didn't go through.</b> You may be offline. Your scores are safe on this device.
      </p>
    )}
    <div className="geo-door-actions">
      <button type="button" className="geo-btn is-primary" onClick={onRetry}>
        Try again
      </button>
      <button type="button" className="geo-btn" onClick={onSwitch}>
        Use a different account
      </button>
    </div>
  </div>
);

function Bridge({ mode, problem, busy, onSession, onNoSession, onClose }) {
  const { isLoaded, isSignedIn, getToken, signOut } = useAuth();
  const { user } = useUser();
  const tokenRef = useRef(getToken);
  tokenRef.current = getToken;
  const signOutRef = useRef(signOut);
  signOutRef.current = signOut;
  const handed = useRef(null);
  const userId = user?.id || null;
  const name = nameOf(user);

  useEffect(() => {
    if (!isLoaded) return;
    if (mode === "signout") {
      // Ends the Clerk session and lands back on /geo; nothing to end means done.
      if (isSignedIn) signOutRef.current({ redirectUrl: "/geo" }).catch(() => onClose());
      else onClose();
      return;
    }
    if (!isSignedIn) {
      handed.current = null;
      if (mode === "auto") onNoSession();
      return;
    }
    // Once per person: the page decides what happens next.
    if (!userId || handed.current === userId) return;
    handed.current = userId;
    onSession(() => tokenRef.current(), name);
  }, [isLoaded, isSignedIn, userId, name, mode, onSession, onNoSession, onClose]);

  if (mode !== "signin") return null;

  const retry = () => onSession(() => tokenRef.current(), name);
  const switchAccount = () => signOutRef.current({ redirectUrl: "/geo" }).catch(() => {});

  return (
    <Sheet onClose={onClose}>
      {!isLoaded && <p className="geo-door-wait">Loading sign-in…</p>}
      {isLoaded && !isSignedIn && (
        <div className="geo-door-clerk">
          <SignIn routing="hash" forceRedirectUrl="/geo" />
        </div>
      )}
      {isLoaded && isSignedIn && (problem && !busy ? <Problem problem={problem} onRetry={retry} onSwitch={switchAccount} /> : <p className="geo-door-wait">Signing you in…</p>)}
    </Sheet>
  );
}

const Door = (props) => {
  const { mode, onClose } = props;
  const missing = !PUBLISHABLE_KEY;

  // With no key there is nobody to ask: the silent modes just stand down.
  useEffect(() => {
    if (missing && mode !== "signin") onClose();
  }, [missing, mode, onClose]);

  if (missing) {
    if (mode !== "signin") return null;
    return (
      <Sheet onClose={onClose}>
        <p className="geo-door-note">
          Sign-in isn't configured on this build. Set <code>REACT_APP_CLERK_PUBLISHABLE_KEY</code> and restart the dev server.
        </p>
      </Sheet>
    );
  }

  return (
    <ClerkProvider publishableKey={PUBLISHABLE_KEY} afterSignOutUrl="/geo" appearance={APPEARANCE}>
      <Bridge {...props} />
    </ClerkProvider>
  );
};

export default Door;
