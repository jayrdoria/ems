import { MailIcon } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";

export default function NotFound() {
  return (
    <main className="flex min-h-dvh items-center justify-center p-6">
      <div className="w-full max-w-sm space-y-6 text-center">
        <span className="bg-primary text-primary-foreground mx-auto flex size-10 items-center justify-center rounded-lg">
          <MailIcon className="size-5" />
        </span>
        <div className="space-y-2">
          <p className="text-muted-foreground text-sm font-medium">404</p>
          <h1 className="text-2xl font-semibold tracking-tight">Page not found</h1>
          <p className="text-muted-foreground text-sm">
            This page does not exist, or you do not have access to it.
          </p>
        </div>
        <Button asChild className="w-full">
          <Link href="/dashboard">Go to the dashboard</Link>
        </Button>
      </div>
    </main>
  );
}
