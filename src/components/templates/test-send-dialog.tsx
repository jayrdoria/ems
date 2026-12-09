"use client";

import { SendIcon } from "lucide-react";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { useTestSendAllowlist } from "@/hooks/use-templates";
import { errorMessage } from "@/lib/api-client";

const MAX_RECIPIENTS = 5;

export interface TestSendInput {
  emails: string[];
  firstName?: string;
  /** Only when the dialog asks for one (template tests); campaigns use their own subject. */
  subject?: string;
}

/** Sends the saved template/campaign, exactly as a campaign would, to allowlisted team inboxes. */
export function TestSendDialog({
  defaultSubject,
  askSubject,
  send,
  disabledReason,
}: {
  defaultSubject: string;
  askSubject: boolean;
  send: (input: TestSendInput) => Promise<{ sent: number; pair: number }>;
  /** Set when there are unsaved changes (the server sends the saved version). */
  disabledReason?: string;
}) {
  const [open, setOpen] = useState(false);
  const [subject, setSubject] = useState(defaultSubject);
  const [firstName, setFirstName] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [pending, setPending] = useState(false);
  const allowlist = useTestSendAllowlist();

  function toggle(email: string, on: boolean) {
    setSelected((s) =>
      on ? [...s, email].slice(0, MAX_RECIPIENTS) : s.filter((e) => e !== email),
    );
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setPending(true);
    try {
      const r = await send({
        emails: selected,
        ...(askSubject ? { subject } : {}),
        ...(firstName.trim() ? { firstName } : {}),
      });
      toast.success(`Sent ${r.sent} test email${r.sent === 1 ? "" : "s"} via pair ${r.pair}`);
      setOpen(false);
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setSubject((s) => s || defaultSubject);
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" disabled={Boolean(disabledReason)} title={disabledReason}>
          <SendIcon />
          Send test
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={(e) => void submit(e)} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Send a test email</DialogTitle>
            <DialogDescription>
              Goes through a real sending pair with tracking and unsubscribe links. The subject
              starts with [TEST]. Test sends are not counted in statistics.
            </DialogDescription>
          </DialogHeader>

          {askSubject ? (
            <div className="space-y-2">
              <Label htmlFor="test-subject">Subject</Label>
              <Input
                id="test-subject"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                maxLength={200}
                required
              />
            </div>
          ) : (
            <p className="text-sm">
              Subject: <span className="font-medium">[TEST] {defaultSubject}</span>
            </p>
          )}

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">
              Recipients <span className="text-muted-foreground font-normal">(up to 5)</span>
            </legend>
            {allowlist.isPending ? (
              <Skeleton className="h-16 w-full" />
            ) : allowlist.isError ? (
              <p className="text-destructive text-sm">{errorMessage(allowlist.error)}</p>
            ) : allowlist.data.length === 0 ? (
              <Alert>
                <AlertDescription>
                  No test inboxes are set up. Ask an admin to add your address to the test-send
                  allowlist.
                </AlertDescription>
              </Alert>
            ) : (
              <div className="max-h-48 space-y-2 overflow-y-auto rounded-lg border p-3">
                {allowlist.data.map((email) => {
                  const checked = selected.includes(email);
                  return (
                    <label key={email} className="flex items-center gap-2 text-sm">
                      <Checkbox
                        checked={checked}
                        disabled={!checked && selected.length >= MAX_RECIPIENTS}
                        onCheckedChange={(v) => toggle(email, v === true)}
                      />
                      <span className="truncate">{email}</span>
                    </label>
                  );
                })}
              </div>
            )}
          </fieldset>

          <div className="space-y-2">
            <Label htmlFor="test-first-name">First name for {"{{first_name}}"} (optional)</Label>
            <Input
              id="test-first-name"
              value={firstName}
              onChange={(e) => setFirstName(e.target.value)}
              maxLength={100}
            />
          </div>

          <DialogFooter>
            <Button
              type="submit"
              disabled={pending || selected.length === 0 || (askSubject && !subject.trim())}
            >
              {pending ? "Sending…" : `Send to ${selected.length || "…"}`}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
