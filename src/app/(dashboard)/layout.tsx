import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { AppShell } from "@/components/app-shell";
import { Providers } from "@/components/providers";
import { SessionUserProvider } from "@/components/session-user";
import { getSessionUser } from "@/server/auth/session";

export const dynamic = "force-dynamic";

/**
 * Every signed-in page. Middleware only checks that a session cookie exists; this re-reads
 * the user from the database, so a disabled user is sent back to /login on the next page.
 */
export default async function DashboardLayout({ children }: { children: ReactNode }) {
  const user = await getSessionUser();
  if (!user) redirect("/login");

  return (
    <Providers>
      <SessionUserProvider user={user}>
        <AppShell user={user}>{children}</AppShell>
      </SessionUserProvider>
    </Providers>
  );
}
