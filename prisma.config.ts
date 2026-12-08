import { defineConfig } from "prisma/config";

// Env vars come from docker compose (`env_file: .env`); this file does not load .env itself.
export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    seed: "tsx prisma/seed.ts",
  },
});
