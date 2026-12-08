import fs from "node:fs";
import path from "node:path";

export type LogLevel = "debug" | "info" | "warn" | "error";

const SENSITIVE_KEY_RE =
  /(token|secret|password|passwd|passcode|cookie|authorization|signature|api[_-]?key|credential|bypass)/i;

export function redactSensitiveText(input: string): string {
  return input
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, "Bearer [REDACTED]")
    .replace(
      /("?(?:token|secret|password|passcode|cookie|authorization|x-ultron-signature|apiKey|approvalMac|approvalHash)"?\s*[:=]\s*"?)([^",\s}]{4,})/gi,
      "$1[REDACTED]"
    )
    .replace(/\b[A-Fa-f0-9]{48,}\b/g, "[REDACTED_HEX]")
    .replace(/\b[A-Za-z0-9_-]{32,}\.[A-Za-z0-9_-]{16,}\b/g, "[REDACTED_TOKEN]");
}

export function redactLogData(value: unknown, depth = 0): unknown {
  if (depth > 5) {
    return "[TRUNCATED]";
  }
  if (value === null || value === undefined) {
    return value;
  }
  if (typeof value === "string") {
    const redacted = redactSensitiveText(value);
    return redacted.length > 500 ? `${redacted.slice(0, 500)}...[truncated]` : redacted;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => redactLogData(item, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_RE.test(k)) {
        out[k] = "[REDACTED]";
      } else if (k === "screenshotDataUrl" && typeof v === "string") {
        out[k] = `[IMAGE_DATA_URL len=${v.length}]`;
      } else {
        out[k] = redactLogData(v, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

export class AgentLogger {
  private readonly logFilePath: string | null;
  private readonly silent: boolean;

  constructor(options?: { logFilePath?: string | null; silent?: boolean }) {
    this.logFilePath = options?.logFilePath ?? null;
    this.silent = Boolean(options?.silent);
    if (this.logFilePath) {
      fs.mkdirSync(path.dirname(this.logFilePath), { recursive: true, mode: 0o700 });
    }
  }

  log(level: LogLevel, message: string, meta?: Record<string, unknown>): void {
    const entry = {
      ts: new Date().toISOString(),
      level,
      msg: redactSensitiveText(message),
      ...(meta ? { meta: redactLogData(meta) } : {}),
    };
    const line = JSON.stringify(entry);
    if (!this.silent) {
      if (level === "error") {
        console.error(line);
      } else {
        console.log(line);
      }
    }
    if (this.logFilePath) {
      try {
        // Keep log file bounded under ~512 KB for low-disk/low-memory environments
        if (fs.existsSync(this.logFilePath)) {
          const stat = fs.statSync(this.logFilePath);
          if (stat.size > 512 * 1024) {
            const tail = fs.readFileSync(this.logFilePath, "utf8").slice(-128 * 1024);
            fs.writeFileSync(this.logFilePath, tail, { mode: 0o600 });
          }
        }
        fs.appendFileSync(this.logFilePath, `${line}\n`, { mode: 0o600 });
      } catch {
        // Never crash agent on log write errors
      }
    }
  }

  info(message: string, meta?: Record<string, unknown>): void {
    this.log("info", message, meta);
  }
  warn(message: string, meta?: Record<string, unknown>): void {
    this.log("warn", message, meta);
  }
  error(message: string, meta?: Record<string, unknown>): void {
    this.log("error", message, meta);
  }
  debug(message: string, meta?: Record<string, unknown>): void {
    this.log("debug", message, meta);
  }
}
