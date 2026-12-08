"use server";

import { AuthError, CredentialsSignin } from "next-auth";
import { signIn } from "@/auth";
import { safeCallbackPath } from "@/lib/paths";

export type LoginState = { error?: string };

export async function loginWithGoogle(formData: FormData): Promise<void> {
  await signIn("google", { redirectTo: safeCallbackPath(formData.get("callbackUrl")) });
}

export async function loginWithPassword(
  _prev: LoginState,
  formData: FormData,
): Promise<LoginState> {
  try {
    await signIn("credentials", {
      email: formData.get("email"),
      password: formData.get("password"),
      redirectTo: safeCallbackPath(formData.get("callbackUrl")),
    });
    return {};
  } catch (error) {
    // Success throws NEXT_REDIRECT, which must propagate.
    if (error instanceof CredentialsSignin) {
      return { error: error.code === "rate_limited" ? "rate_limited" : "CredentialsSignin" };
    }
    if (error instanceof AuthError) return { error: "Default" };
    throw error;
  }
}
