const MESSAGES: Record<string, string> = {
  GoogleDomain: "Use your company Google Workspace account.",
  GoogleNoAccount:
    "There is no active EMS account for this Google account. Ask an admin to invite you.",
  CredentialsSignin: "Email or password is incorrect.",
  rate_limited: "Too many sign-in attempts. Wait 15 minutes and try again.",
  AccessDenied: "Access denied.",
  stale: "This page was updated. Reloading…",
};

export function loginErrorMessage(code: string | undefined): string | null {
  if (!code) return null;
  return MESSAGES[code] ?? "Sign-in failed. Please try again.";
}
