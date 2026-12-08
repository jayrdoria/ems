import type { Metadata } from "next";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { maskEmail, resolveUnsubscribe } from "@/server/events/unsubscribe";
import { tokenSecrets } from "@/server/mail/tokens";
import { confirmUnsubscribe } from "./actions";

export const metadata: Metadata = { title: "Unsubscribe", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

export default async function UnsubscribePage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ done?: string }>;
}) {
  const { token } = await params;
  const { done } = await searchParams;
  const target =
    token.length <= 120 ? await resolveUnsubscribe(prisma, token, tokenSecrets(env())) : null;

  return (
    <main className="bg-muted/40 flex min-h-dvh items-center justify-center p-4">
      <Card className="w-full max-w-md">
        {!target ? (
          <CardHeader>
            <CardTitle>Link not valid</CardTitle>
            <CardDescription>
              This unsubscribe link is incomplete or was changed. Use the link from the original
              email.
            </CardDescription>
          </CardHeader>
        ) : target.alreadySuppressed || done ? (
          <CardHeader>
            <CardTitle>You are unsubscribed</CardTitle>
            <CardDescription>
              {maskEmail(target.email)} will not receive marketing email from {target.brandName}{" "}
              again.
            </CardDescription>
          </CardHeader>
        ) : (
          <>
            <CardHeader>
              <CardTitle>Unsubscribe from {target.brandName}?</CardTitle>
              <CardDescription>
                {maskEmail(target.email)} will stop receiving marketing email from us.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form action={confirmUnsubscribe}>
                <input type="hidden" name="token" value={token} />
                <Button type="submit" className="w-full">
                  Unsubscribe
                </Button>
              </form>
            </CardContent>
          </>
        )}
      </Card>
    </main>
  );
}
