/** Minimal structured logger: one JSON object per line on stdout/stderr. Never log secrets or bodies. */
type Level = "debug" | "info" | "warn" | "error";
type Fields = Record<string, unknown>;

const LEVELS: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

function minLevel(): number {
  const configured = process.env.LOG_LEVEL as Level | undefined;
  if (configured && configured in LEVELS) return LEVELS[configured];
  return process.env.NODE_ENV === "test" ? LEVELS.warn : LEVELS.info;
}

function serializeError(error: unknown): Fields {
  if (error instanceof Error) {
    return { name: error.name, message: error.message, stack: error.stack };
  }
  return { message: String(error) };
}

function write(level: Level, message: string, fields: Fields = {}): void {
  if (LEVELS[level] < minLevel()) return;
  const { err, ...rest } = fields;
  const line = JSON.stringify({
    level,
    time: new Date().toISOString(),
    msg: message,
    ...rest,
    ...(err === undefined ? {} : { err: serializeError(err) }),
  });
  if (level === "error" || level === "warn") console.error(line);
  else console.log(line);
}

export const logger = {
  debug: (message: string, fields?: Fields) => write("debug", message, fields),
  info: (message: string, fields?: Fields) => write("info", message, fields),
  warn: (message: string, fields?: Fields) => write("warn", message, fields),
  error: (message: string, fields?: Fields) => write("error", message, fields),
};
