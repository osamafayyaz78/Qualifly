export type LogLevel = "debug" | "info" | "warn" | "error";
type Ctx = Record<string, unknown>;

export interface Logger {
  debug(msg: string, ctx?: Ctx): void;
  info(msg: string, ctx?: Ctx): void;
  warn(msg: string, ctx?: Ctx): void;
  error(msg: string, ctx?: Ctx): void;
  /** A logger that adds `ctx` to every line, e.g. { job: "crawl", company: "kong" }. */
  child(ctx: Ctx): Logger;
}

const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

/** Turns Error objects into plain JSON so they survive JSON.stringify. */
function serialize(value: unknown): unknown {
  if (value instanceof Error) return { name: value.name, message: value.message, stack: value.stack };
  return value;
}

/** One JSON line per event: {"level","msg","time",...context}. */
export function createLogger(
  opts: { level?: LogLevel; base?: Ctx; write?: (line: string) => void } = {},
): Logger {
  const min = ORDER[opts.level ?? "info"];
  const write = opts.write ?? ((line: string) => console.log(line));
  const base = opts.base ?? {};

  const log = (level: LogLevel, msg: string, ctx?: Ctx) => {
    if (ORDER[level] < min) return;
    const fields: Ctx = {};
    for (const [k, v] of Object.entries({ ...base, ...ctx })) fields[k] = serialize(v);
    write(JSON.stringify({ level, msg, time: new Date().toISOString(), ...fields }));
  };

  return {
    debug: (m, c) => log("debug", m, c),
    info: (m, c) => log("info", m, c),
    warn: (m, c) => log("warn", m, c),
    error: (m, c) => log("error", m, c),
    child: (ctx) => createLogger({ ...opts, base: { ...base, ...ctx } }),
  };
}
