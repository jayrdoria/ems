import type { Metadata } from "next";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { env } from "@/lib/env";
import { safeCallbackPath } from "@/lib/paths";
import { authPolicy } from "@/server/auth/policy";
import { loginWithGoogle } from "./actions";
import { loginErrorMessage } from "./messages";
import { PasswordForm } from "./password-form";

export const metadata: Metadata = { title: "Sign in · EMS" };
export const dynamic = "force-dynamic";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; code?: string; callbackUrl?: string }>;
}) {
  const { error, code, callbackUrl } = await searchParams;
  const policy = authPolicy(env());
  const target = safeCallbackPath(callbackUrl);
  // Auth.js redirects put the provider-specific reason in `code` (e.g. rate_limited).
  const message = loginErrorMessage(code === "rate_limited" ? code : error);

  return (
    <main className="bg-muted/40 flex min-h-dvh items-center justify-center p-4">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle className="text-xl">Sign in to EMS</CardTitle>
          <CardDescription>Internal email marketing system</CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          {message ? (
            <Alert variant="destructive">
              <AlertDescription>{message}</AlertDescription>
            </Alert>
          ) : null}

          {policy.googleEnabled ? (
            <form action={loginWithGoogle}>
              <input type="hidden" name="callbackUrl" value={target} />
              <Button type="submit" className="w-full">
                Continue with Google Workspace
              </Button>
            </form>
          ) : null}

          {policy.googleEnabled && policy.passwordEnabled ? (
            <div className="text-muted-foreground flex items-center gap-3 text-xs">
              <span className="bg-border h-px flex-1" />
              or
              <span className="bg-border h-px flex-1" />
            </div>
          ) : null}

          {policy.passwordEnabled ? <PasswordForm callbackUrl={target} /> : null}
        </CardContent>
      </Card>
    </main>
  );
}
