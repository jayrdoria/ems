"use client";

import { EyeIcon, EyeOffIcon, Loader2Icon } from "lucide-react";
import { useActionState, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { isStaleActionError, reloadForStaleAction } from "@/lib/stale-action";
import { loginWithPassword, type LoginState } from "./actions";
import { loginErrorMessage } from "./messages";

/** Calls the server action; a page left open across a deploy reloads instead of crashing. */
async function submit(prev: LoginState, formData: FormData): Promise<LoginState> {
  try {
    return await loginWithPassword(prev, formData);
  } catch (error) {
    if (isStaleActionError(error)) {
      return reloadForStaleAction() ? { error: "stale" } : { error: "Default" };
    }
    throw error; // includes the redirect after a successful sign-in
  }
}

export function PasswordForm({ callbackUrl, primary }: { callbackUrl: string; primary: boolean }) {
  const [state, action, pending] = useActionState<LoginState, FormData>(submit, {});
  const [show, setShow] = useState(false);
  const message = loginErrorMessage(state.error);

  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="callbackUrl" value={callbackUrl} />
      <div className="space-y-2">
        <Label htmlFor="email">Email</Label>
        <Input
          id="email"
          name="email"
          type="email"
          autoComplete="username"
          placeholder="you@company.com"
          required
          autoFocus={primary}
          className="h-10"
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="password">Password</Label>
        <div className="relative">
          <Input
            id="password"
            name="password"
            type={show ? "text" : "password"}
            autoComplete="current-password"
            required
            className="h-10 pr-10"
          />
          <button
            type="button"
            onClick={() => setShow((s) => !s)}
            className="text-muted-foreground hover:text-foreground absolute inset-y-0 right-0 flex w-10 items-center justify-center"
            aria-label={show ? "Hide password" : "Show password"}
            aria-pressed={show}
          >
            {show ? <EyeOffIcon className="size-4" /> : <EyeIcon className="size-4" />}
          </button>
        </div>
      </div>
      {message ? (
        <Alert variant={state.error === "stale" ? "default" : "destructive"} aria-live="polite">
          <AlertDescription>{message}</AlertDescription>
        </Alert>
      ) : null}
      <Button
        type="submit"
        size="lg"
        variant={primary ? "default" : "outline"}
        className="h-10 w-full"
        disabled={pending}
      >
        {pending ? <Loader2Icon className="animate-spin" /> : null}
        {pending ? "Signing in…" : "Sign in"}
      </Button>
    </form>
  );
}
