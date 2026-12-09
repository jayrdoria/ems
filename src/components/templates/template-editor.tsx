"use client";

import { AlertTriangleIcon, MonitorIcon, SmartphoneIcon, Trash2Icon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { cn } from "cn";
import { BrandSelect } from "@/components/audience/brand-select";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { BackLink, PageHeader } from "@/components/page";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import type { Template } from "@/hooks/types";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import {
  useCreateTemplate,
  useDeleteTemplate,
  useTemplatePreview,
  useTemplateTestSend,
  useUpdateTemplate,
} from "@/hooks/use-templates";
import { errorMessage, fieldError } from "@/lib/api-client";
import { fmtBytes } from "@/lib/format";
import { TestSendDialog } from "./test-send-dialog";

type TextMode = "auto" | "custom";

const sameText = (a: string, b: string) => a.trim() === b.trim();

/**
 * Create or edit a template. The preview is the server's sanitized HTML (exactly what is
 * sent), rendered in a fully sandboxed iframe: no scripts, no same-origin access.
 */
export function TemplateEditor({ template }: { template: Template | null }) {
  const router = useRouter();
  const [name, setName] = useState(template?.name ?? "");
  const [brandId, setBrandId] = useState<string | null>(template?.brandId ?? null);
  const [html, setHtml] = useState(template?.html ?? "");
  const [customText, setCustomText] = useState(template?.text ?? "");
  const [modeOverride, setModeOverride] = useState<TextMode | null>(template ? null : "auto");

  // Was the stored text generated from the HTML, or written by hand? Ask the server what it
  // would generate for the stored HTML; until it answers, keep the stored text ("custom").
  const storedAuto = useTemplatePreview(template?.html ?? "", "");
  const detected: TextMode | null =
    template && storedAuto.data
      ? sameText(storedAuto.data.text, template.text)
        ? "auto"
        : "custom"
      : null;
  const textMode: TextMode = modeOverride ?? detected ?? "custom";

  const debouncedHtml = useDebouncedValue(html, 500);
  const debouncedText = useDebouncedValue(textMode === "custom" ? customText : "", 500);
  const preview = useTemplatePreview(debouncedHtml, debouncedText);

  const create = useCreateTemplate();
  const update = useUpdateTemplate(template?.id ?? "");
  const del = useDeleteTemplate();
  const testSend = useTemplateTestSend(template?.id ?? "");
  const saving = create.isPending || update.isPending;
  const saveError = create.error ?? update.error;

  const patch = template
    ? {
        ...(name.trim() !== template.name ? { name: name.trim() } : {}),
        ...(html !== template.html ? { html } : {}),
        ...(textMode === "custom" && !sameText(customText, template.text)
          ? { text: customText }
          : {}),
        // Switching back to generated text: resend the HTML so the server regenerates it.
        ...(textMode === "auto" && detected === "custom" ? { html } : {}),
      }
    : null;
  const dirty = template ? Object.keys(patch ?? {}).length > 0 : true;

  function save(e: FormEvent) {
    e.preventDefault();
    if (!template) {
      if (!brandId) return void toast.error("Choose a brand");
      create.mutate(
        { name, brandId, html, ...(textMode === "custom" ? { text: customText } : {}) },
        {
          onSuccess: ({ template: created }) => {
            toast.success("Template saved");
            router.replace(`/templates/${created.id}`);
          },
          onError: (error) => toast.error(errorMessage(error)),
        },
      );
      return;
    }
    if (!patch || !dirty) return;
    update.mutate(patch, {
      onSuccess: () => {
        toast.success("Template saved");
        // Keep the chosen mode: detection for the new HTML would briefly fall back to "custom".
        setModeOverride(textMode);
      },
      onError: (error) => toast.error(errorMessage(error)),
    });
  }

  const warnings = html.trim() ? (preview.data?.warnings ?? []) : [];
  const previewHtml = html.trim() ? preview.data?.html : undefined;
  const previewText = textMode === "custom" ? customText : (preview.data?.text ?? "");

  return (
    <form onSubmit={save}>
      <PageHeader
        back={<BackLink href="/templates" label="Templates" />}
        title={template ? template.name : "New template"}
        description={
          template ? (
            <span className="flex flex-wrap items-center gap-2">
              <Badge variant="outline">{template.brand.name}</Badge>
              {dirty ? <Badge variant="secondary">Unsaved changes</Badge> : null}
            </span>
          ) : (
            "Paste the HTML of a Mailcraft email. You can send a test once it is saved."
          )
        }
        actions={
          <>
            {template ? (
              <>
                <TestSendDialog
                  defaultSubject={template.name}
                  askSubject
                  send={(input) =>
                    testSend.mutateAsync({ ...input, subject: input.subject ?? template.name })
                  }
                  disabledReason={dirty ? "Save your changes first" : undefined}
                />
                <ConfirmDialog
                  trigger={
                    <Button type="button" variant="outline" aria-label="Delete template">
                      <Trash2Icon />
                      <span className="hidden sm:inline">Delete</span>
                    </Button>
                  }
                  title={`Delete "${template.name}"?`}
                  description="Templates used by a campaign cannot be deleted."
                  confirmLabel="Delete template"
                  onConfirm={() =>
                    del.mutateAsync(template.id).then(
                      () => {
                        toast.success("Template deleted");
                        router.push("/templates");
                      },
                      (error: unknown) => {
                        toast.error(errorMessage(error));
                        throw error;
                      },
                    )
                  }
                />
              </>
            ) : null}
            <Button type="submit" disabled={saving || !dirty || !name.trim() || !html.trim()}>
              {saving ? "Saving…" : "Save"}
            </Button>
          </>
        }
      />

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="min-w-0 space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="tpl-name">Name</Label>
              <Input
                id="tpl-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={120}
                required
                aria-invalid={fieldError(saveError, "name") ? true : undefined}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="tpl-brand">Brand</Label>
              <BrandSelect
                id="tpl-brand"
                value={brandId}
                onChange={setBrandId}
                disabled={Boolean(template)}
              />
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="tpl-html">HTML</Label>
              <span className="text-muted-foreground text-xs tabular-nums">
                {fmtBytes(new Blob([html]).size)}
              </span>
            </div>
            <Textarea
              id="tpl-html"
              value={html}
              onChange={(e) => setHtml(e.target.value)}
              placeholder="<!DOCTYPE html>…"
              spellCheck={false}
              className="h-80 resize-y font-mono text-xs lg:h-[28rem]"
              aria-invalid={fieldError(saveError, "html") ? true : undefined}
            />
            <p className="text-muted-foreground text-xs">
              Merge tags: {"{{first_name}}"}, {"{{last_name}}"}, {"{{email}}"},{" "}
              {"{{unsubscribe_url}}"}, {"{{brand_name}}"}, {"{{postal_address}}"}. Add a fallback
              with {"{{first_name|there}}"}.
            </p>
          </div>

          <div className="space-y-2 rounded-xl border p-3">
            <div className="flex items-start gap-3">
              <Switch
                id="tpl-custom-text"
                checked={textMode === "custom"}
                onCheckedChange={(on) => {
                  setModeOverride(on ? "custom" : "auto");
                  if (on && !customText.trim()) setCustomText(preview.data?.text ?? "");
                }}
              />
              <div className="space-y-1">
                <Label htmlFor="tpl-custom-text">Write the plain-text version myself</Label>
                <p className="text-muted-foreground text-xs">
                  Off: generated from the HTML on every save. Shown by mail apps that don&apos;t
                  display HTML.
                </p>
              </div>
            </div>
            {textMode === "custom" ? (
              <Textarea
                value={customText}
                onChange={(e) => setCustomText(e.target.value)}
                className="h-40 font-mono text-xs"
                aria-label="Plain-text version"
              />
            ) : null}
          </div>
        </div>

        <div className="min-w-0 space-y-4">
          {warnings.length ? (
            <Alert>
              <AlertTriangleIcon />
              <AlertTitle>Check before sending</AlertTitle>
              <AlertDescription>
                <ul className="list-disc space-y-1 pl-4">
                  {warnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              </AlertDescription>
            </Alert>
          ) : null}
          {preview.isError && html.trim() ? (
            <Alert variant="destructive">
              <AlertDescription>{errorMessage(preview.error)}</AlertDescription>
            </Alert>
          ) : null}

          <Tabs defaultValue="desktop">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <TabsList>
                <TabsTrigger value="desktop">
                  <MonitorIcon />
                  Desktop
                </TabsTrigger>
                <TabsTrigger value="mobile">
                  <SmartphoneIcon />
                  Mobile
                </TabsTrigger>
                <TabsTrigger value="text">Text</TabsTrigger>
              </TabsList>
              {preview.data && html.trim() ? (
                <span className="text-muted-foreground text-xs">
                  {fmtBytes(preview.data.sizeBytes)} after cleanup · {preview.data.trackedLinks}{" "}
                  tracked link{preview.data.trackedLinks === 1 ? "" : "s"}
                  {preview.isFetching ? " · updating…" : ""}
                </span>
              ) : null}
            </div>
            <p className="text-muted-foreground text-xs">
              Merge tags are shown as written; they are filled in per recipient when sending.
            </p>
            <TabsContent value="desktop">
              <PreviewFrame
                html={previewHtml}
                loading={preview.isPending && Boolean(html.trim())}
              />
            </TabsContent>
            <TabsContent value="mobile">
              <PreviewFrame
                html={previewHtml}
                loading={preview.isPending && Boolean(html.trim())}
                mobile
              />
            </TabsContent>
            <TabsContent value="text">
              <pre className="bg-muted/40 h-[32rem] overflow-auto rounded-xl border p-4 text-xs whitespace-pre-wrap">
                {previewText || "The plain-text version appears here."}
              </pre>
            </TabsContent>
          </Tabs>
        </div>
      </div>
    </form>
  );
}

function PreviewFrame({
  html,
  loading,
  mobile = false,
}: {
  html: string | undefined;
  loading: boolean;
  mobile?: boolean;
}) {
  if (loading) return <Skeleton className="h-[32rem] w-full rounded-xl" />;
  if (!html) {
    return (
      <div className="text-muted-foreground flex h-[32rem] items-center justify-center rounded-xl border border-dashed text-sm">
        Paste HTML to see a preview
      </div>
    );
  }
  return (
    <div className={cn("bg-muted/40 rounded-xl border", mobile && "flex justify-center py-4")}>
      <iframe
        title={mobile ? "Mobile preview" : "Desktop preview"}
        // Empty sandbox: no scripts, forms, popups or same-origin access.
        sandbox=""
        referrerPolicy="no-referrer"
        srcDoc={html}
        className={cn(
          "h-[32rem] bg-white",
          mobile ? "w-[375px] rounded-lg border shadow-sm" : "w-full rounded-xl",
        )}
      />
    </div>
  );
}
