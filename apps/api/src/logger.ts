/**
 * Structured JSON logs to stdout (CloudWatch-friendly in week 2). Deliberately tiny: no dependency, and the
 * call sites are the same shape Powertools Logger uses so swapping later is mechanical.
 */
type Level = "debug" | "info" | "warn" | "error";
const order: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export interface Logger {
  debug(msg: string, fields?: Record<string, unknown>): void;
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
  child(fields: Record<string, unknown>): Logger;
}

export function createLogger(
  level: Level = "info",
  base: Record<string, unknown> = {},
  sink: (line: string) => void = (l) => process.stdout.write(l + "\n"),
): Logger {
  const log = (lvl: Level, msg: string, fields?: Record<string, unknown>) => {
    if (order[lvl] < order[level]) return;
    const entry: Record<string, unknown> = { level: lvl, time: new Date().toISOString(), msg, ...base, ...fields };
    if (entry.err instanceof Error) {
      entry.err = { name: entry.err.name, message: entry.err.message, stack: entry.err.stack };
    }
    sink(JSON.stringify(entry));
  };
  return {
    debug: (m, f) => log("debug", m, f),
    info: (m, f) => log("info", m, f),
    warn: (m, f) => log("warn", m, f),
    error: (m, f) => log("error", m, f),
    child: (f) => createLogger(level, { ...base, ...f }, sink),
  };
}
