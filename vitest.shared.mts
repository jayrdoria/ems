import { fileURLToPath } from "node:url";

const path = (p: string) => fileURLToPath(new URL(p, import.meta.url));

/** Shared by the unit and integration Vitest configs (arrays must not be merged between them). */
export const resolve = {
  alias: {
    "@": path("./src"),
    // "server-only" throws outside a React Server Components bundle; tests run plain Node.
    "server-only": path("./tests/setup/empty-module.ts"),
  },
};
