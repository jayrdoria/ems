"use client";

import { FileUpIcon, PlusIcon, XIcon } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type DragEvent } from "react";
import { toast } from "sonner";
import { cn } from "cn";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useCancelImport, useLists, useStartImport } from "@/hooks/use-audience";
import { errorMessage } from "@/lib/api-client";
import { fmtBytes } from "@/lib/format";
import { FIELD_INFO, fieldForColumn, MAPPABLE_FIELDS, mappingProblems } from "@/lib/import-mapping";
import { uploadFile } from "@/lib/upload";
import { useImportWizard, type UploadResult } from "@/stores/import-wizard";
import { BrandSelect } from "./brand-select";
import { CreateListDialog } from "./create-list-dialog";

const NONE = "__none__";

function Steps({ step }: { step: 1 | 2 }) {
  const items = ["Upload file", "Map columns"];
  return (
    <ol className="mb-6 flex gap-4 text-sm" aria-label="Import steps">
      {items.map((label, i) => {
        const n = i + 1;
        const state = n < step ? "done" : n === step ? "current" : "todo";
        return (
          <li
            key={label}
            aria-current={state === "current" ? "step" : undefined}
            className={cn(
              "flex items-center gap-2",
              state === "todo" ? "text-muted-foreground" : "font-medium",
            )}
          >
            <span
              className={cn(
                "flex size-6 items-center justify-center rounded-full border text-xs",
                state !== "todo" && "bg-primary text-primary-foreground border-primary",
              )}
            >
              {n}
            </span>
            {label}
          </li>
        );
      })}
    </ol>
  );
}

function UploadStep() {
  const lists = useLists();
  const listId = useImportWizard((s) => s.listId);
  const setList = useImportWizard((s) => s.setList);
  const setUpload = useImportWizard((s) => s.setUpload);
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function upload(file: File) {
    setError(null);
    if (!listId) return setError("Choose a list first.");
    if (!/\.(csv|txt)$/i.test(file.name)) return setError("Choose a .csv file.");
    setProgress(0);
    try {
      const params = new URLSearchParams({ listId, fileName: file.name });
      const result = await uploadFile<UploadResult>(`/api/v1/imports?${params}`, file, setProgress);
      setUpload(result);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setProgress(null);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files[0];
    if (file) void upload(file);
  }

  const uploading = progress !== null;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Upload a CSV</CardTitle>
        <CardDescription>
          The first row must be a header. Duplicates, invalid and suppressed addresses are skipped
          and reported.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="space-y-2">
          <Label htmlFor="import-list">Import into list</Label>
          <div className="flex gap-2">
            <Select value={listId ?? ""} onValueChange={setList} disabled={uploading}>
              <SelectTrigger id="import-list" className="w-full sm:w-80">
                <SelectValue placeholder={lists.isPending ? "Loading lists…" : "Choose a list"} />
              </SelectTrigger>
              <SelectContent>
                {lists.data?.map((l) => (
                  <SelectItem key={l.id} value={l.id}>
                    {l.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <CreateListDialog
              onCreated={(list) => setList(list.id)}
              trigger={
                <Button variant="outline" disabled={uploading}>
                  <PlusIcon />
                  New list
                </Button>
              }
            />
          </div>
        </div>

        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          className={cn(
            "flex flex-col items-center gap-3 rounded-xl border-2 border-dashed px-6 py-10 text-center transition-colors",
            dragging ? "border-primary bg-primary/5" : "border-border",
            !listId && "opacity-60",
          )}
        >
          <FileUpIcon className="text-muted-foreground size-8" />
          {uploading ? (
            <div className="w-full max-w-xs space-y-2">
              <Progress value={Math.round(progress * 100)} />
              <p className="text-muted-foreground text-sm">
                Uploading… {Math.round(progress * 100)}%
              </p>
            </div>
          ) : (
            <>
              <p className="text-sm">
                Drag a CSV file here, or{" "}
                <button
                  type="button"
                  className="text-primary font-medium underline-offset-4 hover:underline disabled:no-underline"
                  onClick={() => inputRef.current?.click()}
                  disabled={!listId}
                >
                  choose a file
                </button>
              </p>
              <p className="text-muted-foreground text-xs">
                Up to 100 MB · UTF-8 · comma separated
              </p>
            </>
          )}
          <input
            ref={inputRef}
            type="file"
            accept=".csv,text/csv"
            className="sr-only"
            aria-label="CSV file"
            disabled={!listId || uploading}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void upload(file);
            }}
          />
        </div>

        {error ? (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
      </CardContent>
    </Card>
  );
}

function MappingStep({ upload }: { upload: UploadResult }) {
  const router = useRouter();
  const { mapping, setMapping, rejectRoleAccounts, setRejectRoleAccounts } = useImportWizard();
  const defaultBrand = useImportWizard((s) => s.defaultBrand);
  const setDefaultBrand = useImportWizard((s) => s.setDefaultBrand);
  const reset = useImportWizard((s) => s.reset);
  const start = useStartImport();
  const cancel = useCancelImport();
  const problems = mappingProblems(mapping, upload.columns);
  const first = upload.sample[0];

  function chooseAnotherFile() {
    // The uploaded file is useless without a mapping: cancel it so the server deletes it.
    cancel.mutate(upload.import.id, { onSettled: () => reset() });
  }

  function submit() {
    start.mutate(
      {
        id: upload.import.id,
        mapping,
        options: { rejectRoleAccounts, ...(defaultBrand ? { defaultBrand } : {}) },
      },
      {
        onSuccess: (job) => {
          reset();
          toast.success("Import started");
          router.push(`/imports/${job.id}`);
        },
        onError: (e) => toast.error(errorMessage(e)),
      },
    );
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            <span className="truncate">{upload.import.fileName}</span>
            <span className="text-muted-foreground text-sm font-normal">
              {fmtBytes(upload.import.fileSize)} · {upload.columns.length} columns
            </span>
          </CardTitle>
          <CardDescription>
            Match each contact field to a column. Unmapped columns are ignored.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="divide-y rounded-xl border">
            {MAPPABLE_FIELDS.map((field) => {
              const column = mapping[field];
              const sampleValue = column && first ? first[column] : undefined;
              return (
                <div
                  key={field}
                  className="grid gap-2 p-3 sm:grid-cols-[minmax(0,1fr)_16rem_minmax(0,1fr)] sm:items-center"
                >
                  <div>
                    <Label htmlFor={`map-${field}`}>
                      {FIELD_INFO[field].label}
                      {field === "email" ? <span className="text-destructive">*</span> : null}
                    </Label>
                    <p className="text-muted-foreground text-xs">{FIELD_INFO[field].hint}</p>
                  </div>
                  <Select
                    value={column ?? NONE}
                    onValueChange={(v) => setMapping(field, v === NONE ? null : v)}
                  >
                    <SelectTrigger id={`map-${field}`} className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NONE}>Don&apos;t import</SelectItem>
                      {upload.columns.map((c) => {
                        const takenBy = fieldForColumn(mapping, c);
                        return (
                          <SelectItem key={c} value={c} disabled={takenBy && takenBy !== field}>
                            {c}
                            {takenBy && takenBy !== field ? ` (${FIELD_INFO[takenBy].label})` : ""}
                          </SelectItem>
                        );
                      })}
                    </SelectContent>
                  </Select>
                  <p
                    className="text-muted-foreground truncate text-sm"
                    title={sampleValue || undefined}
                  >
                    {column ? sampleValue || <em>empty in first row</em> : "—"}
                  </p>
                </div>
              );
            })}
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="flex items-start gap-3 rounded-xl border p-3">
              <Switch
                id="reject-role"
                checked={rejectRoleAccounts}
                onCheckedChange={setRejectRoleAccounts}
              />
              <div className="space-y-1">
                <Label htmlFor="reject-role">Skip role accounts</Label>
                <p className="text-muted-foreground text-xs">
                  info@, sales@, support@ and similar shared inboxes rarely belong to a person who
                  opted in.
                </p>
              </div>
            </div>
            <div className="space-y-2 rounded-xl border p-3">
              <Label htmlFor="default-brand">Brand for rows without one</Label>
              <BrandSelect
                id="default-brand"
                by="slug"
                value={defaultBrand}
                onChange={setDefaultBrand}
                allowAny
                anyLabel="None"
              />
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">First rows of the file</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto rounded-xl border">
            <Table>
              <TableHeader>
                <TableRow>
                  {upload.columns.map((c) => (
                    <TableHead key={c} className="whitespace-nowrap">
                      {c}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {upload.sample.map((row, i) => (
                  <TableRow key={i}>
                    {upload.columns.map((c) => (
                      <TableCell key={c} className="max-w-48 truncate">
                        {row[c]}
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      {problems.length ? (
        <Alert>
          <AlertDescription>
            <ul className="list-disc pl-4">
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
        <Button variant="outline" onClick={chooseAnotherFile} disabled={cancel.isPending}>
          <XIcon />
          Choose another file
        </Button>
        <Button onClick={submit} disabled={problems.length > 0 || start.isPending}>
          {start.isPending ? "Starting…" : "Start import"}
        </Button>
      </div>
    </div>
  );
}

export function ImportWizard() {
  const searchParams = useSearchParams();
  const upload = useImportWizard((s) => s.upload);
  const setList = useImportWizard((s) => s.setList);
  const presetList = searchParams.get("listId");

  // "Import CSV" from a list page preselects that list (unless a file is already uploaded).
  useEffect(() => {
    if (presetList && !useImportWizard.getState().upload) setList(presetList);
  }, [presetList, setList]);

  return (
    <>
      <Steps step={upload ? 2 : 1} />
      {upload ? <MappingStep upload={upload} /> : <UploadStep />}
    </>
  );
}
