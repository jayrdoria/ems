import { testDatabaseUrl, testRedisUrl } from "./test-db";

// Runs before each integration test file is imported, so `@/lib/db`, `@/lib/redis` and BullMQ
// connect to the test database and the test Redis database.
process.env.DATABASE_URL = testDatabaseUrl();
process.env.REDIS_URL = testRedisUrl();
// The dev container sets NODE_ENV=development; integration tests run as "test".
// (Prisma "prisma:error" lines in the output are expected: some tests trigger constraint errors.)
Object.assign(process.env, { NODE_ENV: "test" });
