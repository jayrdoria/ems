import { create } from "zustand";
import type { ContactField } from "@/server/import/normalize";

export interface UploadResult {
  import: { id: string; fileName: string; fileSize: number };
  columns: string[];
  sample: Record<string, string>[];
  suggestedMapping: Partial<Record<ContactField, string>>;
}

/** Draft state of the import wizard: survives step changes, reset after start. */
interface ImportWizardState {
  listId: string | null;
  upload: UploadResult | null;
  mapping: Partial<Record<ContactField, string>>;
  rejectRoleAccounts: boolean;
  defaultBrand: string | null;
  setList: (listId: string | null) => void;
  setUpload: (upload: UploadResult) => void;
  setMapping: (field: ContactField, column: string | null) => void;
  setRejectRoleAccounts: (value: boolean) => void;
  setDefaultBrand: (slug: string | null) => void;
  reset: () => void;
}

const initial = {
  listId: null,
  upload: null,
  mapping: {},
  rejectRoleAccounts: true,
  defaultBrand: null,
};

export const useImportWizard = create<ImportWizardState>((set) => ({
  ...initial,
  setList: (listId) => set({ listId }),
  setUpload: (upload) => set({ upload, mapping: { ...upload.suggestedMapping } }),
  setMapping: (field, column) =>
    set((s) => {
      const mapping = { ...s.mapping };
      if (column) mapping[field] = column;
      else delete mapping[field];
      return { mapping };
    }),
  setRejectRoleAccounts: (rejectRoleAccounts) => set({ rejectRoleAccounts }),
  setDefaultBrand: (defaultBrand) => set({ defaultBrand }),
  reset: () => set(initial),
}));
