"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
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
import { Textarea } from "@/components/ui/textarea";
import type { ContactList } from "@/hooks/types";
import { useCreateList } from "@/hooks/use-audience";
import { ApiClientError, errorMessage, fieldError } from "@/lib/api-client";
import { BrandSelect } from "./brand-select";

/** New list form. `onCreated` lets the import wizard select the new list directly. */
export function CreateListDialog({
  trigger,
  onCreated,
}: {
  trigger: ReactNode;
  onCreated?: (list: ContactList) => void;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [brandId, setBrandId] = useState<string | null>(null);
  const create = useCreateList();

  function reset() {
    setName("");
    setDescription("");
    setBrandId(null);
    create.reset();
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    create.mutate(
      { name, ...(description.trim() ? { description } : {}), brandId },
      {
        onSuccess: (list) => {
          toast.success(`List "${list.name}" created`);
          setOpen(false);
          reset();
          onCreated?.({ ...list, brand: null, memberCount: 0 });
        },
        onError: (error) => {
          const shownInline =
            fieldError(error, "name") || (error instanceof ApiClientError && error.status === 409);
          if (!shownInline) toast.error(errorMessage(error));
        },
      },
    );
  }

  const nameError =
    fieldError(create.error, "name") ??
    (create.error instanceof ApiClientError && create.error.status === 409
      ? "A list with this name already exists"
      : undefined);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) reset();
      }}
    >
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>New list</DialogTitle>
            <DialogDescription>
              A list groups contacts for campaigns. A contact can be on several lists.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="list-name">Name</Label>
            <Input
              id="list-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={120}
              required
              autoFocus
              aria-invalid={nameError ? true : undefined}
            />
            {nameError ? <p className="text-destructive text-xs">{nameError}</p> : null}
          </div>
          <div className="space-y-2">
            <Label htmlFor="list-description">Description (optional)</Label>
            <Textarea
              id="list-description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              maxLength={500}
              rows={2}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="list-brand">Brand</Label>
            <BrandSelect id="list-brand" value={brandId} onChange={setBrandId} allowAny />
          </div>
          <DialogFooter>
            <Button type="submit" disabled={create.isPending || !name.trim()}>
              {create.isPending ? "Creating…" : "Create list"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
