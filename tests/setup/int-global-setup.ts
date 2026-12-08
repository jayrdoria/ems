import { execFileSync } from "node:child_process";
import Redis from "ioredis";
import { testDatabaseUrl, testRedisUrl } from "./test-db";

/** Recreates the test database from migrations and empties the test Redis database, once per run. */
export default async function setup(): Promise<void> {
  const url = testDatabaseUrl();
  execFileSync(
    "pnpm",
    ["exec", "prisma", "migrate", "reset", "--force", "--skip-seed", "--skip-generate"],
    { env: { ...process.env, DATABASE_URL: url }, stdio: "pipe" },
  );
  const redis = new Redis(testRedisUrl());
  await redis.flushdb();
  redis.disconnect();
}
