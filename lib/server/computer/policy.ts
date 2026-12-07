import dns from "node:dns/promises";
import net from "node:net";
import { getAgentConfig } from "@/lib/env";
import type {
  ComputerApprovalScope,
  ComputerRiskTier,
  ComputerSensitivity,
  ComputerStep,
  ComputerTarget,
} from "@/lib/server/computer/types";

export const MAX_COMPUTER_STEPS = 8;
export const MAX_WAIT_MS = 5000;

const BLOCKED_APPS = new Set([
  "bash",
  "sh",
  "zsh",
  "fish",
  "dash",
  "gnome-terminal",
  "xterm",
  "konsole",
  "kitty",
  "alacritty",
  "terminator",
  "tilix",
  "xfce4-terminal",
  "mate-terminal",
  "sudo",
  "su",
  "pkexec",
  "env",
  "python",
  "python3",
  "node",
]);

const BLOCKED_HOTKEY_PATTERNS = [
  /ctrl\+alt\+t/i,
  /alt\+f2/i,
  /ctrl\+alt\+del/i,
  /ctrl\+alt\+f\d+/i,
  /\bsuper\b/i,
  /\bmeta\b/i,
];

const RESTRICTED_HOST_PATTERNS = [
  /^accounts\.google\.com$/i,
  /^myaccount\.google\.com$/i,
  /^console\.cloud\.google\.com$/i,
  /(^|\.)vercel\.com$/i,
  /^dash\.cloudflare\.com$/i,
  /^console\.groq\.com$/i,
  /^aistudio\.google\.com$/i,
  /^platform\.openai\.com$/i,
  /(^|\.)bitwarden\.com$/i,
  /(^|\.)1password\.com$/i,
  /(^|\.)lastpass\.com$/i,
  /(^|\.)onlinesbi\./i,
  /(^|\.)hdfcbank\./i,
  /(^|\.)icicibank\./i,
  /(^|\.)axisbank\./i,
  /(^|\.)razorpay\.com$/i,
  /(^|\.)paytm\.com$/i,
  /(^|\.)phonepe\.com$/i,
];

const RESTRICTED_WINDOW_PATTERNS = [
  /\bterminal\b/i,
  /\bkonsole\b/i,
  /\bxterm\b/i,
  /\bkitty\b/i,
  /\balacritty\b/i,
  /\bterminator\b/i,
  /\bbitwarden\b/i,
  /\bkeepass\b/i,
  /\b1password\b/i,
  /\.env(\.local|\.production)?/i,
  /\bpasscode\b/i,
  /\bpassword\b/i,
  /\bbank\b/i,
  /\bcredential/i,
  /\bsecret/i,
];

const HIGH_RISK_ACTION_KINDS = new Set([
  "browser.type",
  "desktop.type",
  "desktop.type_text",
  "desktop.hotkey",
  "desktop.click",
  "desktop.double_click",
]);

const LOW_RISK_ACTION_KINDS = new Set([
  "browser.launch",
  "browser.extract",
  "browser.extract_summary",
  "browser.screenshot",
  "browser.back",
  "browser.forward",
  "browser.close",
  "desktop.list_windows",
  "desktop.get_active_window",
  "desktop.screenshot",
  "desktop.wait",
]);

const SAFE_BROWSER_PRESS_KEYS = new Set([
  "escape",
  "esc",
  "arrowup",
  "arrowdown",
  "arrowleft",
  "arrowright",
  "pageup",
  "pagedown",
  "home",
  "end",
]);

const DANGEROUS_CLICK_KEYWORDS_RE =
  /\b(submit|send|delete|remove|destroy|drop|revoke|publish|pay|purchase|buy|order|book|reserve|checkout|confirm|transfer|post|reply|save|continue|proceed|next|apply|accept|agree|authorize|grant|approve|enable|disable|logout|signout|upload|export|install|uninstall|update|edit|create|add|archive|finish|complete|done|wire|withdraw|deposit|sign)\b/i;

const AMBIGUOUS_OR_SUBMIT_SELECTOR_RE =
  /type\s*=\s*["']?submit|\bform\b|input\b|<svg|\bsvg\b|\bicon\b|lucide|fa-|:nth-|data-action/i;

const BENIGN_READONLY_CLICK_LABEL_RE =
  /\b(view|read|open|show|expand|collapse|details|preview|tab|filter|sort|docs|documentation|article|about|help|faq|home|back|previous)\b/i;

export type DnsLookupFn = (
  hostname: string
) => Promise<Array<{ address: string; family: number }>>;

function isRestrictedIpv4(ip: string): boolean {
  const parts = ip.split(".");
  if (parts.length !== 4) {
    return true;
  }
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b, c] = nums;
  if (a === 0) return true;
  if (a === 10) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a >= 224) return true;
  return false;
}

export function isPrivateOrRestrictedIp(rawIp: string): boolean {
  const stripped = rawIp.trim().replace(/^\[|\]$/g, "").split("%")[0].toLowerCase();
  const kind = net.isIP(stripped);
  if (kind === 4) {
    return isRestrictedIpv4(stripped);
  }
  if (kind === 6) {
    if (stripped === "::" || stripped === "::1") {
      return true;
    }
    if (stripped.startsWith("::ffff:")) {
      const mapped = stripped.slice(7);
      if (net.isIPv4(mapped)) {
        return isRestrictedIpv4(mapped);
      }
      const hexMatch = mapped.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
      if (hexMatch) {
        const hi = parseInt(hexMatch[1], 16);
        const lo = parseInt(hexMatch[2], 16);
        const ipv4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
        return isRestrictedIpv4(ipv4);
      }
      return true;
    }
    if (
      stripped.startsWith("fe8") ||
      stripped.startsWith("fe9") ||
      stripped.startsWith("fea") ||
      stripped.startsWith("feb")
    ) {
      return true;
    }
    if (stripped.startsWith("fc") || stripped.startsWith("fd")) {
      return true;
    }
    if (stripped.startsWith("ff")) {
      return true;
    }
    if (stripped.startsWith("2001:db8:")) {
      return true;
    }
    return false;
  }
  return true;
}

function isPrivateOrLocalHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".arpa")
  ) {
    return true;
  }
  if (net.isIP(host) !== 0) {
    return isPrivateOrRestrictedIp(host);
  }
  return false;
}

export async function validateTargetUrlWithDns(
  rawUrl: string,
  lookupFn?: DnsLookupFn
): Promise<{
  valid: boolean;
  origin?: string;
  hostname?: string;
  resolvedIps?: string[];
  reason?: string;
}> {
  const syntaxCheck = validateTargetUrl(rawUrl);
  if (!syntaxCheck.valid || !syntaxCheck.origin) {
    return syntaxCheck;
  }

  const parsed = new URL(rawUrl);
  const hostname = parsed.hostname.replace(/^\[|\]$/g, "");

  if (net.isIP(hostname) !== 0) {
    if (isPrivateOrRestrictedIp(hostname)) {
      return { valid: false, reason: "PRIVATE_OR_RESTRICTED_IP_BLOCKED" };
    }
    return {
      valid: true,
      origin: syntaxCheck.origin,
      hostname,
      resolvedIps: [hostname],
    };
  }

  const resolver: DnsLookupFn =
    lookupFn ||
    ((h: string) => dns.lookup(h, { all: true, verbatim: true }));

  let records: Array<{ address: string; family: number }>;
  try {
    records = await resolver(hostname);
  } catch {
    return { valid: false, reason: "DNS_RESOLUTION_FAILED" };
  }

  if (!Array.isArray(records) || records.length === 0) {
    return { valid: false, reason: "DNS_RESOLUTION_EMPTY" };
  }

  const resolvedIps: string[] = [];
  for (const rec of records) {
    if (!rec?.address || isPrivateOrRestrictedIp(rec.address)) {
      return {
        valid: false,
        reason: "DNS_REBINDING_PRIVATE_IP_BLOCKED",
      };
    }
    resolvedIps.push(rec.address);
  }

  return {
    valid: true,
    origin: syntaxCheck.origin,
    hostname,
    resolvedIps,
  };
}

export async function validateRuntimeBrowserDestination(params: {
  approvedOrigins: string[];
  destinationUrl: string;
  isTopLevelNavigation: boolean;
  sensitivity: ComputerSensitivity;
  readOnlyAuthOrigins?: string[];
  lookupFn?: DnsLookupFn;
}): Promise<{
  allowed: boolean;
  observedOrigin?: string;
  resolvedIps?: string[];
  reason?: string;
}> {
  const dnsCheck = await validateTargetUrlWithDns(
    params.destinationUrl,
    params.lookupFn
  );
  if (!dnsCheck.valid || !dnsCheck.origin) {
    return {
      allowed: false,
      reason: dnsCheck.reason || "DESTINATION_URL_BLOCKED",
    };
  }

  if (params.isTopLevelNavigation) {
    const navCheck = revalidateRuntimeNavigation({
      approvedOrigins: params.approvedOrigins,
      observedUrl: params.destinationUrl,
      sensitivity: params.sensitivity,
      readOnlyAuthOrigins: params.readOnlyAuthOrigins,
    });
    if (!navCheck.allowed) {
      return navCheck;
    }
  }

  return {
    allowed: true,
    observedOrigin: dnsCheck.origin,
    resolvedIps: dnsCheck.resolvedIps,
  };
}

export function validateTargetUrl(rawUrl: string): {
  valid: boolean;
  origin?: string;
  reason?: string;
} {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { valid: false, reason: "INVALID_URL" };
  }

  if (parsed.protocol !== "https:") {
    return { valid: false, reason: "ONLY_HTTPS_ALLOWED" };
  }

  if (parsed.username || parsed.password) {
    return { valid: false, reason: "EMBEDDED_URL_CREDENTIALS_BLOCKED" };
  }

  if (isPrivateOrLocalHostname(parsed.hostname)) {
    return { valid: false, reason: "PRIVATE_NETWORK_URL_BLOCKED" };
  }

  if (RESTRICTED_HOST_PATTERNS.some((re) => re.test(parsed.hostname))) {
    return { valid: false, reason: "RESTRICTED_DOMAIN_BLOCKED" };
  }

  return { valid: true, origin: parsed.origin };
}

function classifyBrowserPressRisk(step: ComputerStep): ComputerRiskTier {
  const key = (step.keyCombo || step.text || "").trim().toLowerCase();
  if (!key || key.includes("+") || key.includes(" ")) {
    return "high";
  }
  if (SAFE_BROWSER_PRESS_KEYS.has(key)) {
    return "medium";
  }
  return "high";
}

function classifyBrowserClickRisk(step: ComputerStep): ComputerRiskTier {
  const selector = (step.selector || "").trim();
  const text = (step.text || "").trim();
  const contextStr = `${selector} ${text} ${step.recipient || ""} ${step.windowTitle || ""} ${step.postcondition?.value || ""}`;

  if (DANGEROUS_CLICK_KEYWORDS_RE.test(contextStr)) {
    return "high";
  }
  if (AMBIGUOUS_OR_SUBMIT_SELECTOR_RE.test(selector)) {
    return "high";
  }

  const readableLabel = text || selector.replace(/[^a-zA-Z\s]/g, " ").trim();
  if (!readableLabel || !/[a-zA-Z]{2,}/.test(readableLabel)) {
    return "high";
  }

  if (text && BENIGN_READONLY_CLICK_LABEL_RE.test(text)) {
    return "medium";
  }
  if (
    !text &&
    /^a(\[href=[^\]]+\]|\[aria-label=[^\]]+\])$/i.test(selector) &&
    BENIGN_READONLY_CLICK_LABEL_RE.test(selector)
  ) {
    return "medium";
  }

  return "high";
}

export function classifyStepRisk(step: ComputerStep): ComputerRiskTier {
  if (HIGH_RISK_ACTION_KINDS.has(step.kind)) {
    return "high";
  }
  if (LOW_RISK_ACTION_KINDS.has(step.kind)) {
    return "low";
  }
  if (step.kind === "browser.press") {
    return classifyBrowserPressRisk(step);
  }
  if (step.kind === "browser.click") {
    return classifyBrowserClickRisk(step);
  }
  return "medium";
}

export function classifyProposalRisk(steps: ComputerStep[]): ComputerRiskTier {
  let computedRisk: ComputerRiskTier = "low";
  for (const step of steps) {
    computedRisk = maxRiskTier(computedRisk, classifyStepRisk(step));
  }
  return computedRisk;
}

export function maxRiskTier(
  a: ComputerRiskTier,
  b: ComputerRiskTier
): ComputerRiskTier {
  const rank: Record<ComputerRiskTier, number> = {
    low: 1,
    medium: 2,
    high: 3,
  };
  return rank[a] >= rank[b] ? a : b;
}

export function validateProposalPolicy(params: {
  target: ComputerTarget;
  riskTier: ComputerRiskTier;
  sensitivity: ComputerSensitivity;
  approvalScope: ComputerApprovalScope;
  steps: ComputerStep[];
  allowedApps?: string[];
  readOnlyAuthOrigins?: string[];
}): { valid: boolean; reason?: string; approvedOrigins: string[] } {
  const cfg = getAgentConfig();
  const allowedApps = (params.allowedApps ?? cfg.allowedApps).filter(
    (app) => !BLOCKED_APPS.has(app.toLowerCase())
  );
  const readOnlyAuthOrigins =
    params.readOnlyAuthOrigins ?? cfg.readOnlyAuthOrigins;

  if (params.sensitivity === "restricted") {
    return {
      valid: false,
      reason: "RESTRICTED_SENSITIVITY_ALWAYS_BLOCKED",
      approvedOrigins: [],
    };
  }

  if (!Array.isArray(params.steps) || params.steps.length === 0) {
    return {
      valid: false,
      reason: "EMPTY_STEPS",
      approvedOrigins: [],
    };
  }

  if (params.steps.length > MAX_COMPUTER_STEPS) {
    return {
      valid: false,
      reason: "MAX_STEPS_EXCEEDED",
      approvedOrigins: [],
    };
  }

  let computedRisk: ComputerRiskTier = "low";
  const approvedOrigins = new Set<string>();

  for (const step of params.steps) {
    if (
      (params.target === "browser" && !step.kind.startsWith("browser.")) ||
      (params.target === "desktop" && !step.kind.startsWith("desktop."))
    ) {
      return {
        valid: false,
        reason: "TARGET_ACTION_MISMATCH",
        approvedOrigins: [],
      };
    }

    computedRisk = maxRiskTier(computedRisk, classifyStepRisk(step));

    if (step.targetUrl !== undefined) {
      const urlCheck = validateTargetUrl(step.targetUrl);
      if (!urlCheck.valid || !urlCheck.origin) {
        return {
          valid: false,
          reason: urlCheck.reason || "URL_BLOCKED",
          approvedOrigins: [],
        };
      }
      approvedOrigins.add(urlCheck.origin);
    }

    if (step.waitMs !== undefined && (step.waitMs < 0 || step.waitMs > MAX_WAIT_MS)) {
      return {
        valid: false,
        reason: "INVALID_WAIT_DURATION",
        approvedOrigins: [],
      };
    }

    if (
      step.kind === "desktop.launch_app" ||
      step.kind === "desktop.launch_allowed_app"
    ) {
      const appId = (step.appId || "").trim().toLowerCase();
      if (!appId || BLOCKED_APPS.has(appId) || !allowedApps.includes(appId)) {
        return {
          valid: false,
          reason: "APP_NOT_ALLOWLISTED",
          approvedOrigins: [],
        };
      }
    }

    if (step.windowTitle && RESTRICTED_WINDOW_PATTERNS.some((re) => re.test(step.windowTitle!))) {
      return {
        valid: false,
        reason: "RESTRICTED_WINDOW_BLOCKED",
        approvedOrigins: [],
      };
    }

    if (step.kind === "desktop.hotkey") {
      const combo = step.keyCombo || "";
      if (!combo || BLOCKED_HOTKEY_PATTERNS.some((re) => re.test(combo))) {
        return {
          valid: false,
          reason: "BLOCKED_HOTKEY",
          approvedOrigins: [],
        };
      }
    }

    if (step.kind === "desktop.click" || step.kind === "desktop.double_click") {
      if (
        typeof step.x !== "number" ||
        typeof step.y !== "number" ||
        step.x < 0 ||
        step.y < 0 ||
        step.x > 7680 ||
        step.y > 4320
      ) {
        return {
          valid: false,
          reason: "INVALID_COORDINATES",
          approvedOrigins: [],
        };
      }
    }
  }

  if (computedRisk === "high" && params.riskTier !== "high") {
    return {
      valid: false,
      reason: "RISK_TIER_UNDERSTATED",
      approvedOrigins: [],
    };
  }
  if (computedRisk === "medium" && params.riskTier === "low") {
    return {
      valid: false,
      reason: "RISK_TIER_UNDERSTATED",
      approvedOrigins: [],
    };
  }

  if (params.approvalScope === "autonomous_read") {
    if (params.riskTier !== "low" || computedRisk !== "low") {
      return {
        valid: false,
        reason: "AUTONOMOUS_REQUIRES_LOW_RISK",
        approvedOrigins: [],
      };
    }
    if (params.sensitivity === "authenticated") {
      if (approvedOrigins.size === 0 || readOnlyAuthOrigins.length === 0) {
        return {
          valid: false,
          reason: "AUTHENTICATED_ORIGIN_SCOPE_NOT_GRANTED",
          approvedOrigins: [],
        };
      }
      for (const origin of approvedOrigins) {
        if (!readOnlyAuthOrigins.includes(origin)) {
          return {
            valid: false,
            reason: "AUTHENTICATED_ORIGIN_NOT_IN_GRANT_LIST",
            approvedOrigins: [],
          };
        }
      }
    }
  }

  if (params.riskTier === "high" && params.approvalScope !== "explicit_high") {
    return {
      valid: false,
      reason: "EXPLICIT_HIGH_RISK_APPROVAL_REQUIRED",
      approvedOrigins: [],
    };
  }

  return {
    valid: true,
    approvedOrigins: Array.from(approvedOrigins),
  };
}

export function revalidateRuntimeNavigation(params: {
  approvedOrigins: string[];
  observedUrl: string;
  sensitivity: ComputerSensitivity;
  readOnlyAuthOrigins?: string[];
}): { allowed: boolean; observedOrigin?: string; reason?: string } {
  const urlCheck = validateTargetUrl(params.observedUrl);
  if (!urlCheck.valid || !urlCheck.origin) {
    return {
      allowed: false,
      reason: urlCheck.reason || "OBSERVED_URL_BLOCKED",
    };
  }

  if (params.approvedOrigins.length === 0) {
    return {
      allowed: false,
      observedOrigin: urlCheck.origin,
      reason: "NO_APPROVED_ORIGIN_FOR_NAVIGATION",
    };
  }

  if (!params.approvedOrigins.includes(urlCheck.origin)) {
    return {
      allowed: false,
      observedOrigin: urlCheck.origin,
      reason: "ORIGIN_MISMATCH_TRANSFER_BLOCKED",
    };
  }

  if (params.sensitivity === "authenticated") {
    const grants =
      params.readOnlyAuthOrigins ?? getAgentConfig().readOnlyAuthOrigins;
    if (grants.length > 0 && !grants.includes(urlCheck.origin)) {
      return {
        allowed: false,
        observedOrigin: urlCheck.origin,
        reason: "AUTHENTICATED_ORIGIN_GRANT_MISMATCH",
      };
    }
  }

  return {
    allowed: true,
    observedOrigin: urlCheck.origin,
  };
}

export function evaluateScreenshotPrivacy(params: {
  target: ComputerTarget;
  url?: string;
  windowTitle?: string;
  hasVisiblePasswordOrOtpInput?: boolean;
  domAccessible?: boolean;
  uncertainContext?: boolean;
}): { allowed: boolean; reason?: string } {
  if (params.uncertainContext) {
    return { allowed: false, reason: "UNCERTAIN_CONTEXT_REFUSED" };
  }

  if (params.hasVisiblePasswordOrOtpInput) {
    return { allowed: false, reason: "SENSITIVE_INPUT_VISIBLE_REFUSED" };
  }

  if (params.target === "browser") {
    if (params.domAccessible === false) {
      return { allowed: false, reason: "DOM_UNVERIFIABLE_REFUSED" };
    }
    if (!params.url) {
      return { allowed: false, reason: "BROWSER_URL_MISSING_REFUSED" };
    }
    const urlCheck = validateTargetUrl(params.url);
    if (!urlCheck.valid) {
      return { allowed: false, reason: urlCheck.reason || "SENSITIVE_URL_REFUSED" };
    }
    if (/\/(login|signin|auth|oauth|password|otp|billing|checkout|payment)/i.test(params.url)) {
      return { allowed: false, reason: "AUTH_OR_PAYMENT_PATH_REFUSED" };
    }
  }

  if (params.target === "desktop") {
    if (!params.windowTitle || !params.windowTitle.trim()) {
      return { allowed: false, reason: "WINDOW_TITLE_UNAVAILABLE_REFUSED" };
    }
    if (RESTRICTED_WINDOW_PATTERNS.some((re) => re.test(params.windowTitle!))) {
      return { allowed: false, reason: "RESTRICTED_WINDOW_REFUSED" };
    }
  }

  return { allowed: true };
}

export function sanitizeLocalUiMetadata(params: {
  windowTitle?: string;
  includeWindowTitle?: boolean;
  target: ComputerTarget;
}): { windowTitle?: string } {
  if (!params.includeWindowTitle) {
    return {};
  }
  const privacy = evaluateScreenshotPrivacy({
    target: params.target,
    windowTitle: params.windowTitle,
    url: params.target === "browser" ? "https://example.com" : undefined,
    domAccessible: true,
  });
  if (!privacy.allowed) {
    return {};
  }
  return { windowTitle: params.windowTitle };
}

export function redactSensitiveText(input: string): {
  safe: boolean;
  text: string;
  redactedCount: number;
  reason?: string;
} {
  let count = 0;
  let text = input;

  const patterns: Array<[RegExp, string]> = [
    [/\bBearer\s+[A-Za-z0-9._-]{12,}/gi, "Bearer [REDACTED]"],
    [/\b(sk|gsk|ghp|AIza|xoxb|xoxp)[A-Za-z0-9_-]{12,}\b/g, "[REDACTED_KEY]"],
    [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, "[REDACTED_JWT]"],
    [/\b(?:\d[ -]*?){13,16}\b/g, "[REDACTED_NUMBER]"],
  ];

  for (const [re, replacement] of patterns) {
    text = text.replace(re, () => {
      count += 1;
      return replacement;
    });
  }

  if (/password\s*[:=]\s*\S+|secret\s*[:=]\s*\S+/i.test(text)) {
    return {
      safe: false,
      text: "",
      redactedCount: count,
      reason: "UNCERTAIN_SECRET_ASSIGNMENT_REFUSED",
    };
  }

  return { safe: true, text, redactedCount: count };
}
