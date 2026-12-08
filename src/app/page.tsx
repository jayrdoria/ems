import { redirect } from "next/navigation";
import { Button } from "@/components/ui/button";
import { signOut } from "@/auth";
import { getSessionUser } from "@/server/auth/session";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const user = await getSessionUser();
  if (!user) redirect("/login");

  return (
    <main className="flex min-h-dvh items-center justify-center p-6">
      <div className="space-y-4 text-center">
        <h1 className="text-2xl font-semibold tracking-tight">EMS</h1>
        <p className="text-muted-foreground text-sm">
          Signed in as {user.email} ({user.role.toLowerCase()})
        </p>
        <form
          action={async () => {
            "use server";
            await signOut({ redirectTo: "/login" });
          }}
        >
          <Button type="submit" variant="outline">
            Sign out
          </Button>
        </form>
      </div>
    </main>
  );
}
