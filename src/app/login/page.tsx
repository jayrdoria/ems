import { BarChart3Icon, MailIcon, ShieldCheckIcon, UploadIcon } from "lucide-react";
import type { Metadata } from "next";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { env } from "@/lib/env";
import { safeCallbackPath } from "@/lib/paths";
import { authPolicy } from "@/server/auth/policy";
import { ThemeToggle } from "@/components/theme-toggle";
import { loginWithGoogle } from "./actions";
import { GoogleButton } from "./google-button";
import { loginErrorMessage } from "./messages";
import { PasswordForm } from "./password-form";

export const metadata: Metadata = { title: "Sign in · EMS" };
export const dynamic = "force-dynamic";

const FEATURES = [
  { icon: UploadIcon, text: "Import contact lists and keep suppressions in one place" },
  { icon: MailIcon, text: "Send brand campaigns through warmed-up sending pairs" },
  { icon: BarChart3Icon, text: "Follow deliveries, bounces, complaints and clicks live" },
];

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; code?: string; callbackUrl?: string }>;
}) {
  const { error, code, callbackUrl } = await searchParams;
  const config = env();
  const policy = authPolicy(config);
  const target = safeCallbackPath(callbackUrl);
  // Auth.js redirects put the provider-specific reason in `code` (e.g. rate_limited).
  const message = loginErrorMessage(code === "rate_limited" ? code : error);
  const localMode = !policy.googleEnabled && config.NODE_ENV !== "production";

  return (
    <main className="grid min-h-dvh lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      {/* Brand panel: desktop only */}
      <section className="relative hidden flex-col justify-between overflow-hidden border-r bg-zinc-950 p-10 text-zinc-50 lg:flex">
        <div className="flex items-center gap-2 text-lg font-semibold tracking-tight">
          <span className="flex size-9 items-center justify-center rounded-lg bg-white/10">
            <MailIcon className="size-5" />
          </span>
          EMS
        </div>
        <div className="max-w-md space-y-8">
          <div className="space-y-3">
            <h2 className="text-3xl leading-tight font-semibold tracking-tight">
              Email marketing, sent from our own infrastructure.
            </h2>
            <p className="text-zinc-400">
              Opt-in campaigns for every brand, with deliverability built in.
            </p>
          </div>
          <ul className="space-y-4">
            {FEATURES.map((f) => (
              <li key={f.text} className="flex items-start gap-3 text-sm">
                <f.icon className="mt-0.5 size-4 shrink-0 text-zinc-400" />
                <span className="text-zinc-200">{f.text}</span>
              </li>
            ))}
          </ul>
        </div>
        <p className="flex items-center gap-2 text-xs text-zinc-500">
          <ShieldCheckIcon className="size-3.5" />
          Authorized staff only. Every sign-in and change is recorded.
        </p>
      </section>

      {/* Sign-in */}
      <section className="bg-background relative flex items-center justify-center p-6 sm:p-10">
        <ThemeToggle className="absolute top-4 right-4" />
        <div className="w-full max-w-sm space-y-8">
          <div className="flex items-center gap-2 text-lg font-semibold tracking-tight lg:hidden">
            <span className="bg-primary text-primary-foreground flex size-9 items-center justify-center rounded-lg">
              <MailIcon className="size-5" />
            </span>
            EMS
          </div>

          <div className="space-y-2">
            <h1 className="text-2xl font-semibold tracking-tight">Sign in</h1>
            <p className="text-muted-foreground text-sm">
              {policy.googleEnabled
                ? "Use your company Google Workspace account."
                : "Sign in with the email and password you were given."}
            </p>
          </div>

          {message ? (
            <Alert variant="destructive">
              <AlertDescription>{message}</AlertDescription>
            </Alert>
          ) : null}

          <div className="space-y-6">
            {policy.googleEnabled ? (
              <form action={loginWithGoogle}>
                <input type="hidden" name="callbackUrl" value={target} />
                <GoogleButton />
              </form>
            ) : null}

            {policy.googleEnabled && policy.passwordEnabled ? (
              <div className="text-muted-foreground flex items-center gap-3 text-xs">
                <span className="bg-border h-px flex-1" />
                or with a password
                <span className="bg-border h-px flex-1" />
              </div>
            ) : null}

            {policy.passwordEnabled ? (
              <PasswordForm callbackUrl={target} primary={!policy.googleEnabled} />
            ) : null}
          </div>

          {localMode ? (
            <p className="text-muted-foreground bg-muted/60 rounded-lg border px-3 py-2 text-xs">
              <span className="text-foreground font-medium">Local mode.</span> Google sign-in is not
              configured, so password sign-in is on. Production uses Google Workspace only.
            </p>
          ) : null}

          <p className="text-muted-foreground text-xs">
            No access? Ask an EMS admin to invite you.
          </p>
        </div>
      </section>
    </main>
  );
}
