/**
 * After a deploy (or a dev rebuild) a page that was already open still holds the old server
 * action ids; submitting it fails with "Server Action … was not found on the server". The fix
 * is a reload, once: the guard stops a loop if the error has another cause.
 */
const KEY = "ems:stale-action-reload";

export function isStaleActionError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    error.name === "UnrecognizedActionError" ||
    /Server Action .* was not found on the server|Failed to find Server Action/i.test(error.message)
  );
}

/** Reloads once per minute at most. Returns false when it already tried. */
export function reloadForStaleAction(): boolean {
  const last = Number(sessionStorage.getItem(KEY) ?? 0);
  if (Date.now() - last < 60_000) return false;
  sessionStorage.setItem(KEY, String(Date.now()));
  window.location.reload();
  return true;
}
