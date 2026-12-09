import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { normalizePemEnv } from "@/lib/env";
import {
  computePublicKeyFingerprint,
  DEFAULT_APPROVAL_KEY_ID,
  parseEd25519PublicKey,
} from "@/lib/server/computer/approval";

export const AGENT_VERSION = "0.3.0";

export interface LocalAgentConfig {
  agentId: string;
  version: string;
  backendUrl: string;
  agentToken: string;
  agentTokenPrevious?: string;
  approvalSecret?: string;
  approvalSecretSource?: "override" | "env_var" | "config_file" | "unset";
  approvalPublicKey?: string;
  approvalPublicKeySource?: "override" | "env_var" | "config_file" | "unset";
  approvalKeyId?: string;
  approvalKeyFingerprint?: string;
  vercelBypassSecret?: string;
  stateDir: string;
  browserProfileDir: string;
  logFilePath: string;
  stopStatePath: string;
  statusFilePath: string;
  pidFilePath: string;
  idlePollMs: number;
  activePollMs: number;
  maxBackoffMs: number;
  requestTimeoutMs: number;
  leaseRenewIntervalMs: number;
  allowScreenshots: boolean;
  headlessBrowser: boolean;
  allowInsecureLocalDev: boolean;
  allowedApps: string[];
  readOnlyAuthOrigins: string[];
}

interface RawConfigFile {
  agentId?: string;
  backendUrl?: string;
  agentToken?: string;
  agentTokenPrevious?: string;
  approvalSecret?: string;
  approvalSecretSource?: "override" | "env_var" | "config_file" | "unset";
  approvalPublicKey?: string;
  approvalPublicKeySource?: "override" | "env_var" | "config_file" | "unset";
  approvalKeyId?: string;
  approvalKeyFingerprint?: string;
  approvalPrivateKey?: string;
  vercelBypassSecret?: string;
  browserProfileDir?: string;
  idlePollMs?: number;
  activePollMs?: number;
  maxBackoffMs?: number;
  requestTimeoutMs?: number;
  leaseRenewIntervalMs?: number;
  allowScreenshots?: boolean;
  headlessBrowser?: boolean;
  allowInsecureLocalDev?: boolean;
  allowedApps?: string[];
  readOnlyAuthOrigins?: string[];
}

export function defaultStateDir(): string {
  return process.env.ULTRON_AGENT_STATE_DIR?.trim() || path.join(os.homedir(), ".ultron-agent");
}

export function validateBackendUrl(rawUrl: string, allowInsecureLocalDev: boolean): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("Invalid backendUrl in ULTRON agent config.");
  }
  const isLocal =
    parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
  if (parsed.protocol === "https:") {
    return parsed.origin;
  }
  if (parsed.protocol === "http:" && isLocal && allowInsecureLocalDev) {
    return parsed.origin;
  }
  throw new Error(
    "Backend URL must use HTTPS (HTTP is only allowed for localhost when allowInsecureLocalDev is true)."
  );
}

export function loadAgentConfig(options?: {
  configPath?: string;
  overrides?: Partial<LocalAgentConfig>;
}): LocalAgentConfig {
  const stateDir = options?.overrides?.stateDir || defaultStateDir();
  const configPath =
    options?.configPath ||
    process.env.ULTRON_AGENT_CONFIG_PATH?.trim() ||
    path.join(stateDir, "config.json");

  let fileCfg: RawConfigFile = {};
  if (fs.existsSync(configPath)) {
    const raw = fs.readFileSync(configPath, "utf8");
    fileCfg = JSON.parse(raw) as RawConfigFile;
  }

  const allowInsecureLocalDev =
    options?.overrides?.allowInsecureLocalDev ??
    (process.env.ULTRON_AGENT_ALLOW_LOCALHOST_HTTP === "1" ||
      Boolean(fileCfg.allowInsecureLocalDev));

  const rawBackendUrl =
    options?.overrides?.backendUrl ||
    process.env.ULTRON_AGENT_BACKEND_URL?.trim() ||
    fileCfg.backendUrl?.trim() ||
    "";

  const backendUrl = validateBackendUrl(rawBackendUrl, allowInsecureLocalDev);

  const agentToken =
    options?.overrides?.agentToken ||
    process.env.ULTRON_AGENT_TOKEN?.trim() ||
    fileCfg.agentToken?.trim() ||
    "";

  if (!agentToken || agentToken.length < 16) {
    throw new Error(
      "ULTRON_AGENT_TOKEN is missing or too short (minimum 16 characters)."
    );
  }

  const agentId =
    options?.overrides?.agentId ||
    process.env.ULTRON_AGENT_ID?.trim() ||
    fileCfg.agentId?.trim() ||
    `mint-${os.hostname()}`.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48);

  const idlePollMs = Math.max(
    15_000,
    Math.min(120_000, Number(options?.overrides?.idlePollMs ?? fileCfg.idlePollMs ?? 25_000))
  );
  const activePollMs = Math.max(
    1_500,
    Math.min(15_000, Number(options?.overrides?.activePollMs ?? fileCfg.activePollMs ?? 2_500))
  );

  if (fileCfg.approvalPrivateKey) {
    throw new Error(
      "Local agent config must NEVER contain approvalPrivateKey. Only approvalPublicKey belongs on the local machine."
    );
  }

  const rawApprovalPublicKey =
    options?.overrides?.approvalPublicKey ??
    (normalizePemEnv(process.env.ULTRON_APPROVAL_PUBLIC_KEY) ||
      normalizePemEnv(fileCfg.approvalPublicKey) ||
      undefined);
  const approvalPublicKeySource: LocalAgentConfig["approvalPublicKeySource"] =
    options?.overrides?.approvalPublicKey !== undefined
      ? "override"
      : normalizePemEnv(process.env.ULTRON_APPROVAL_PUBLIC_KEY)
        ? "env_var"
        : normalizePemEnv(fileCfg.approvalPublicKey)
          ? "config_file"
          : "unset";

  let approvalKeyFingerprint: string | undefined;
  if (rawApprovalPublicKey) {
    const pubKeyObj = parseEd25519PublicKey(rawApprovalPublicKey);
    approvalKeyFingerprint = computePublicKeyFingerprint(pubKeyObj);
  }

  const approvalKeyId =
    options?.overrides?.approvalKeyId ??
    (process.env.ULTRON_APPROVAL_KEY_ID?.trim() ||
      fileCfg.approvalKeyId?.trim() ||
      DEFAULT_APPROVAL_KEY_ID);

  return {
    agentId,
    version: AGENT_VERSION,
    backendUrl,
    agentToken,
    agentTokenPrevious:
      options?.overrides?.agentTokenPrevious ??
      (process.env.ULTRON_AGENT_TOKEN_PREVIOUS?.trim() ||
        fileCfg.agentTokenPrevious?.trim() ||
        undefined),
    approvalSecret:
      options?.overrides?.approvalSecret ??
      (process.env.ULTRON_AGENT_APPROVAL_SECRET?.trim() ||
        fileCfg.approvalSecret?.trim() ||
        undefined),
    approvalSecretSource:
      options?.overrides?.approvalSecret !== undefined
        ? "override"
        : process.env.ULTRON_AGENT_APPROVAL_SECRET?.trim()
          ? "env_var"
          : fileCfg.approvalSecret?.trim()
            ? "config_file"
            : "unset",
    approvalPublicKey: rawApprovalPublicKey,
    approvalPublicKeySource,
    approvalKeyId,
    approvalKeyFingerprint,
    vercelBypassSecret:
      options?.overrides?.vercelBypassSecret ??
      (process.env.ULTRON_VERCEL_BYPASS_SECRET?.trim() ||
        fileCfg.vercelBypassSecret?.trim() ||
        undefined),
    stateDir,
    browserProfileDir:
      options?.overrides?.browserProfileDir ||
      process.env.ULTRON_AGENT_BROWSER_PROFILE?.trim() ||
      fileCfg.browserProfileDir?.trim() ||
      path.join(stateDir, "browser-profile"),
    logFilePath: options?.overrides?.logFilePath || path.join(stateDir, "agent.log"),
    stopStatePath: options?.overrides?.stopStatePath || path.join(stateDir, "stop-state.json"),
    statusFilePath: options?.overrides?.statusFilePath || path.join(stateDir, "status.json"),
    pidFilePath: options?.overrides?.pidFilePath || path.join(stateDir, "agent.pid"),
    idlePollMs,
    activePollMs,
    maxBackoffMs: options?.overrides?.maxBackoffMs ?? fileCfg.maxBackoffMs ?? 60_000,
    requestTimeoutMs:
      options?.overrides?.requestTimeoutMs ?? fileCfg.requestTimeoutMs ?? 15_000,
    leaseRenewIntervalMs:
      options?.overrides?.leaseRenewIntervalMs ?? fileCfg.leaseRenewIntervalMs ?? 15_000,
    allowScreenshots:
      options?.overrides?.allowScreenshots ??
      (process.env.ULTRON_AGENT_ALLOW_SCREENSHOTS === "0"
        ? false
        : (fileCfg.allowScreenshots ?? true)),
    headlessBrowser:
      options?.overrides?.headlessBrowser ??
      (process.env.ULTRON_AGENT_HEADLESS === "1" || Boolean(fileCfg.headlessBrowser)),
    allowInsecureLocalDev,
    allowedApps: options?.overrides?.allowedApps ??
      fileCfg.allowedApps ?? [
        "firefox",
        "chromium",
        "vscode",
        "code",
        "libreoffice",
        "file_manager",
        "nemo",
        "nautilus",
      ],
    readOnlyAuthOrigins:
      options?.overrides?.readOnlyAuthOrigins ?? fileCfg.readOnlyAuthOrigins ?? [],
  };
}
