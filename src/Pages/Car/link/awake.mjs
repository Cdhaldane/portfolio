/**
 * Keeps the screen on until the returned function is called. A web page stops working when the phone locks,
 * so a drive log depends on this. The browser drops the lock whenever the page is hidden, hence asking again.
 */
export function keepAwake() {
  if (typeof document === "undefined" || !navigator.wakeLock) return () => {};
  let wanted = true;
  let lock = null;
  const ask = async () => {
    if (!wanted || document.visibilityState !== "visible") return;
    try {
      const got = await navigator.wakeLock.request("screen");
      if (wanted) lock = got;
      else got.release();
    } catch {
      // Battery saver refuses it. The page says to keep the screen on.
    }
  };
  document.addEventListener("visibilitychange", ask);
  ask();
  return () => {
    wanted = false;
    document.removeEventListener("visibilitychange", ask);
    lock?.release().catch(() => {});
  };
}
