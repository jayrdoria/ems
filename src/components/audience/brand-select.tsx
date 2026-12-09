"use client";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useBrands } from "@/hooks/use-audience";

const ANY = "__any__";

/** Brand picker by id (or by slug with `by="slug"`). `allowAny` adds a "no brand" option. */
export function BrandSelect({
  id,
  value,
  onChange,
  allowAny = false,
  anyLabel = "Any brand",
  by = "id",
  disabled,
}: {
  id?: string;
  value: string | null;
  onChange: (value: string | null) => void;
  allowAny?: boolean;
  anyLabel?: string;
  by?: "id" | "slug";
  disabled?: boolean;
}) {
  const brands = useBrands();
  return (
    <Select
      value={value ?? (allowAny ? ANY : "")}
      onValueChange={(v) => onChange(v === ANY ? null : v)}
      disabled={disabled || brands.isPending}
    >
      <SelectTrigger id={id} className="w-full">
        <SelectValue placeholder={brands.isPending ? "Loading brands…" : "Choose a brand"} />
      </SelectTrigger>
      <SelectContent>
        {allowAny ? <SelectItem value={ANY}>{anyLabel}</SelectItem> : null}
        {brands.data?.map((b) => (
          <SelectItem key={b.id} value={by === "id" ? b.id : b.slug}>
            {b.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
