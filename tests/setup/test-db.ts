/**
 * Integration tests run against a separate database whose name must end in `_test`, and a
 * separate Redis database. These guards are all that stands between a test run and the dev
 * data (and the running dev worker), so they are strict.
 */
export function testDatabaseUrl(): string {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    throw new Error("TEST_DATABASE_URL is not set (see .env.example)");
  }
  const dbName = new URL(url).pathname.replace(/^\//, "");
  if (!dbName.endsWith("_test")) {
    throw new Error(
      `Refusing to run integration tests against "${dbName}": name must end in _test`,
    );
  }
  if (url === process.env.DATABASE_URL) {
    throw new Error("TEST_DATABASE_URL must differ from DATABASE_URL");
  }
  return url;
}

export function testRedisUrl(): string {
  const url = process.env.TEST_REDIS_URL;
  if (!url) throw new Error("TEST_REDIS_URL is not set (see .env.example)");
  const dbOf = (u: string) => Number(new URL(u).pathname.replace(/^\//, "") || 0);
  const dev = process.env.REDIS_URL;
  if (dev && dbOf(url) === dbOf(dev) && new URL(url).host === new URL(dev).host) {
    throw new Error("TEST_REDIS_URL must use a different Redis database than REDIS_URL");
  }
  return url;
}
