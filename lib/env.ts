export function getRequiredEnv(name: string): string | null {
  const value = process.env[name];
  if (!value || value.trim().length === 0) {
    return null;
  }
  return value.trim();
}

export function getGeminiApiKey(): string | null {
  return getRequiredEnv("GEMINI_API_KEY");
}

export function getGroqConfig(): {
  apiKey: string | null;
  model: string;
  fastModel: string;
} {
  return {
    apiKey: getRequiredEnv("GROQ_API_KEY"),
    model: getRequiredEnv("GROQ_MODEL") || "openai/gpt-oss-120b",
    fastModel: getRequiredEnv("GROQ_FAST_MODEL") || "openai/gpt-oss-20b",
  };
}

export type AiProviderSetting = "auto" | "groq" | "gemini";

export function getAiProviderConfig(): {
  provider: AiProviderSetting;
  fallbackEnabled: boolean;
  timeoutMs: number;
} {
  const raw = (getRequiredEnv("AI_PROVIDER") || "auto").toLowerCase();
  const provider: AiProviderSetting =
    raw === "groq" || raw === "gemini" ? raw : "auto";
  const fallbackRaw = getRequiredEnv("AI_FALLBACK_ENABLED");
  const fallbackEnabled = fallbackRaw
    ? fallbackRaw.toLowerCase() !== "false" && fallbackRaw !== "0"
    : true;
  const parsedTimeout = Number(getRequiredEnv("AI_TIMEOUT_MS") || "18000");
  const timeoutMs =
    Number.isFinite(parsedTimeout) && parsedTimeout > 0
      ? Math.min(45000, Math.max(3000, Math.round(parsedTimeout)))
      : 18000;

  return {
    provider,
    fallbackEnabled,
    timeoutMs,
  };
}

export function getElevenLabsConfig(): {
  apiKey: string | null;
  voiceId: string | null;
} {
  return {
    apiKey: getRequiredEnv("ELEVENLABS_API_KEY"),
    voiceId: getRequiredEnv("ELEVENLABS_VOICE_ID"),
  };
}

export function getGoogleOAuthConfig(): {
  clientId: string | null;
  clientSecret: string | null;
} {
  return {
    clientId: getRequiredEnv("GOOGLE_CLIENT_ID"),
    clientSecret: getRequiredEnv("GOOGLE_CLIENT_SECRET"),
  };
}

let ephemeralFallbackSecret: string | null = null;

export function isPreviewEnvironment(
  env: Record<string, string | undefined> = process.env
): boolean {
  return env.VERCEL_ENV === "preview";
}

export const DEFAULT_COMPUTER_KEY_PREFIX = "ultron:cu";

const VALID_KEY_PREFIX_RE = /^[a-zA-Z0-9][a-zA-Z0-9:_-]{1,46}[a-zA-Z0-9]$/;

export function validateComputerKeyPrefix(raw: string): string {
  if (typeof raw !== "string" || raw.length === 0 || raw !== raw.trim()) {
    throw new Error(
      "ULTRON_CU_KEY_PREFIX must be a non-empty string without leading or trailing whitespace."
    );
  }
  if (raw.length < 3 || raw.length > 48) {
    throw new Error(
      "ULTRON_CU_KEY_PREFIX must be between 3 and 48 characters."
    );
  }
  if (!VALID_KEY_PREFIX_RE.test(raw) || raw.includes("::")) {
    throw new Error(
      "ULTRON_CU_KEY_PREFIX contains unsafe characters or consecutive colons."
    );
  }
  if (raw === "ultron:cu:usage" || raw.startsWith("ultron:cu:usage:") || raw.endsWith(":usage")) {
    throw new Error(
      "ULTRON_CU_KEY_PREFIX cannot collide with the globally shared usage counter namespace."
    );
  }
  return raw;
}

export function getComputerKeyPrefix(
  override?: string,
  env: Record<string, string | undefined> = process.env
): string {
  if (override !== undefined) {
    return validateComputerKeyPrefix(override);
  }
  const raw = env.ULTRON_CU_KEY_PREFIX;
  if (raw === undefined) {
    if (isPreviewEnvironment(env)) {
      throw new Error(
        "ULTRON_CU_KEY_PREFIX must be explicitly set in Vercel Preview (e.g. ultron:cu:preview) to isolate Preview from Production Redis."
      );
    }
    return DEFAULT_COMPUTER_KEY_PREFIX;
  }
  const validated = validateComputerKeyPrefix(raw);
  if (isPreviewEnvironment(env) && validated === DEFAULT_COMPUTER_KEY_PREFIX) {
    throw new Error(
      "ULTRON_CU_KEY_PREFIX cannot be set to 'ultron:cu' in Vercel Preview."
    );
  }
  return validated;
}

export function getSessionSecret(): string {
  const configured =
    getRequiredEnv("APP_SESSION_SECRET") ||
    getRequiredEnv("ULTRON_VAULT_SECRET") ||
    getRequiredEnv("ULTRON_VAULT_KEY");
  if (configured) {
    return configured;
  }
  if (process.env.NODE_ENV === "production" || isPreviewEnvironment()) {
    throw new Error(
      "APP_SESSION_SECRET, ULTRON_VAULT_SECRET, or ULTRON_VAULT_KEY must be set in production and preview."
    );
  }
  if (!ephemeralFallbackSecret) {
    const seed =
      process.env.GEMINI_API_KEY ||
      process.env.GOOGLE_CLIENT_SECRET ||
      "ultron-dev-ephemeral-secret";
    ephemeralFallbackSecret = seed;
  }
  return ephemeralFallbackSecret;
}

export function getVaultSecret(): string {
  return (
    getRequiredEnv("ULTRON_VAULT_SECRET") ||
    getRequiredEnv("ULTRON_VAULT_KEY") ||
    getSessionSecret()
  );
}

export function validatePreviewRequiredSecrets(
  env: Record<string, string | undefined> = process.env
): { ok: boolean; missing: string[] } {
  const missing: string[] = [];
  if (!env.ULTRON_CU_KEY_PREFIX?.trim()) {
    missing.push("ULTRON_CU_KEY_PREFIX");
  }
  if (!env.ULTRON_AGENT_TOKEN?.trim()) {
    missing.push("ULTRON_AGENT_TOKEN");
  }
  if (!env.ULTRON_AGENT_APPROVAL_SECRET?.trim()) {
    missing.push("ULTRON_AGENT_APPROVAL_SECRET");
  }
  if (!env.ULTRON_APPROVAL_PRIVATE_KEY?.trim()) {
    missing.push("ULTRON_APPROVAL_PRIVATE_KEY");
  }
  if (
    !env.ULTRON_VAULT_SECRET?.trim() &&
    !env.ULTRON_VAULT_KEY?.trim() &&
    !env.APP_SESSION_SECRET?.trim()
  ) {
    missing.push("ULTRON_VAULT_SECRET|ULTRON_VAULT_KEY|APP_SESSION_SECRET");
  }
  if (!env.ULTRON_ACCESS_PASSCODE?.trim() && !env.ULTRON_PASSCODE_HASH?.trim()) {
    missing.push("ULTRON_ACCESS_PASSCODE|ULTRON_PASSCODE_HASH");
  }
  return { ok: missing.length === 0, missing };
}

export function getAccessPasscodeConfig(): {
  passcode: string | null;
  passcodeHash: string | null;
  configured: boolean;
} {
  const passcode = getRequiredEnv("ULTRON_ACCESS_PASSCODE");
  const passcodeHash = getRequiredEnv("ULTRON_PASSCODE_HASH");
  return {
    passcode,
    passcodeHash,
    configured: Boolean(passcode || passcodeHash),
  };
}

export function getRemoteVaultConfig(): {
  url: string | null;
  token: string | null;
  configured: boolean;
} {
  const url =
    getRequiredEnv("UPSTASH_REDIS_REST_URL") ||
    getRequiredEnv("KV_REST_API_URL");
  const token =
    getRequiredEnv("UPSTASH_REDIS_REST_TOKEN") ||
    getRequiredEnv("KV_REST_API_TOKEN");
  return {
    url: url ? url.replace(/\/+$/, "") : null,
    token,
    configured: Boolean(url && token),
  };
}

export function normalizePemEnv(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const normalized = raw.replace(/\\n/g, "\n").trim();
  return normalized.length > 0 ? normalized : null;
}

export function getAgentConfig(): {
  agentToken: string | null;
  agentTokenPrevious: string | null;
  approvalSecret: string | null;
  approvalPrivateKey: string | null;
  approvalPublicKey: string | null;
  approvalKeyId: string;
  allowedApps: string[];
  readOnlyAuthOrigins: string[];
} {
  const rawApps = getRequiredEnv("AGENT_ALLOWED_APPS");
  const allowedApps = rawApps
    ? rawApps
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
    : [
        "firefox",
        "chromium",
        "vscode",
        "code",
        "libreoffice",
        "file_manager",
        "nemo",
        "nautilus",
      ];

  const rawOrigins = getRequiredEnv("AGENT_READONLY_ORIGINS");
  const readOnlyAuthOrigins = rawOrigins
    ? rawOrigins
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : [];

  return {
    agentToken: getRequiredEnv("ULTRON_AGENT_TOKEN"),
    agentTokenPrevious: getRequiredEnv("ULTRON_AGENT_TOKEN_PREVIOUS"),
    approvalSecret: getRequiredEnv("ULTRON_AGENT_APPROVAL_SECRET"),
    approvalPrivateKey: normalizePemEnv(getRequiredEnv("ULTRON_APPROVAL_PRIVATE_KEY")),
    approvalPublicKey: normalizePemEnv(getRequiredEnv("ULTRON_APPROVAL_PUBLIC_KEY")),
    approvalKeyId: getRequiredEnv("ULTRON_APPROVAL_KEY_ID") || "ed25519-v1",
    allowedApps,
    readOnlyAuthOrigins,
  };
}

export function getComputerBudgetConfig(): {
  monthlyLimit: number;
  existingTrafficBuffer: number;
  warningRatio: number;
  failSafeRatio: number;
} {
  const rawLimit = Number(
    getRequiredEnv("UPSTASH_MONTHLY_COMMAND_LIMIT") || "500000"
  );
  const monthlyLimit =
    Number.isFinite(rawLimit) && rawLimit > 1000 ? Math.floor(rawLimit) : 500000;

  const rawBuffer = Number(
    getRequiredEnv("UPSTASH_EXISTING_TRAFFIC_BUFFER") || "100000"
  );
  const existingTrafficBuffer =
    Number.isFinite(rawBuffer) && rawBuffer >= 0 ? Math.floor(rawBuffer) : 100000;

  return {
    monthlyLimit,
    existingTrafficBuffer,
    warningRatio: 0.75,
    failSafeRatio: 0.9,
  };
}

export function getCommsEnvConfig() {
  return {
    telegramBotToken: getRequiredEnv("TELEGRAM_BOT_TOKEN"),
    telegramWebhookSecret: getRequiredEnv("TELEGRAM_WEBHOOK_SECRET"),
    telegramAllowedChatId: getRequiredEnv("TELEGRAM_ALLOWED_CHAT_ID"),
    whatsappToken: getRequiredEnv("WHATSAPP_ACCESS_TOKEN"),
    whatsappPhoneNumberId: getRequiredEnv("WHATSAPP_PHONE_NUMBER_ID"),
    metaPageToken: getRequiredEnv("META_PAGE_ACCESS_TOKEN"),
    metaAppSecret: getRequiredEnv("META_APP_SECRET"),
    metaVerifyToken: getRequiredEnv("META_WEBHOOK_VERIFY_TOKEN"),
    instagramAccountId: getRequiredEnv("INSTAGRAM_ACCOUNT_ID"),
    twilioAccountSid: getRequiredEnv("TWILIO_ACCOUNT_SID"),
    twilioAuthToken: getRequiredEnv("TWILIO_AUTH_TOKEN"),
    twilioPhoneNumber: getRequiredEnv("TWILIO_PHONE_NUMBER"),
  };
}

export function getBaseUrl(request?: Request): string {
  const explicit = getRequiredEnv("NEXT_PUBLIC_APP_URL");
  if (explicit) {
    return explicit.replace(/\/+$/, "");
  }
  if (request) {
    const host =
      request.headers.get("x-forwarded-host") || request.headers.get("host");
    const proto =
      request.headers.get("x-forwarded-proto") ||
      (host?.includes("localhost") || host?.includes("127.0.0.1")
        ? "http"
        : "https");
    if (host) {
      return `${proto}://${host}`;
    }
  }
  const vercelUrl = getRequiredEnv("VERCEL_URL");
  if (vercelUrl) {
    return `https://${vercelUrl}`;
  }
  return "http://localhost:3000";
}

export function getCloudWorkerConfig() {
  const owner = getRequiredEnv("ULTRON_WORKER_GITHUB_OWNER");
  const repository = getRequiredEnv("ULTRON_WORKER_GITHUB_REPOSITORY");
  const workflow =
    getRequiredEnv("ULTRON_WORKER_GITHUB_WORKFLOW") || "production.yml";
  const ref = getRequiredEnv("ULTRON_WORKER_GITHUB_REF") || "main";
  const token = getRequiredEnv("ULTRON_WORKER_GITHUB_TOKEN");
  const oidcAudience =
    getRequiredEnv("ULTRON_WORKER_OIDC_AUDIENCE") || "ultron-cloud-worker";
  const configured = Boolean(owner && repository && token);

  return {
    configured,
    owner,
    repository,
    workflow,
    ref,
    token,
    oidcAudience,
    isVercelProduction: process.env.VERCEL === "1",
    maxActiveJobs: 1,
    maxRetries: 2,
    maxFileSizeMb: 250,
  };
}

export function getGoogleDriveOAuthConfig() {
  const dedicatedClientId = getRequiredEnv("GOOGLE_DRIVE_CLIENT_ID");
  const dedicatedClientSecret = getRequiredEnv("GOOGLE_DRIVE_CLIENT_SECRET");
  if (dedicatedClientId || dedicatedClientSecret) {
    return {
      clientId: dedicatedClientId,
      clientSecret: dedicatedClientSecret,
      usingDedicatedClient: true,
    };
  }
  const fallback = getGoogleOAuthConfig();
  return {
    clientId: fallback.clientId,
    clientSecret: fallback.clientSecret,
    usingDedicatedClient: false,
  };
}
