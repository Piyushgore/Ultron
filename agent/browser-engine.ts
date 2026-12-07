import fs from "node:fs";
import type { BrowserContext, Page, Response as PlaywrightResponse, Route } from "playwright";
import { chromium } from "playwright";
import {
  type DnsLookupFn,
  evaluateScreenshotPrivacy,
  isPrivateOrRestrictedIp,
  validateRuntimeBrowserDestination,
  validateTargetUrlWithDns,
} from "@/lib/server/computer/policy";
import type {
  ComputerSensitivity,
  ComputerStep,
  ComputerStepOutcome,
} from "@/lib/server/computer/types";
import type { AgentLogger } from "./logger";

const BLOCKED_PROTOCOLS_RE = /^(javascript|data|file|chrome|chrome-extension|about|blob|vbscript):/i;

export interface BrowserPolicyScope {
  approvedOrigins: string[];
  sensitivity: ComputerSensitivity;
  readOnlyAuthOrigins: string[];
}

export async function evaluateBrowserNavigationRequest(params: {
  url: string;
  isNavigation: boolean;
  isMainFrame: boolean;
  policyScope: BrowserPolicyScope | null;
  lookupFn?: DnsLookupFn;
}): Promise<{ allowed: boolean; reason?: string }> {
  if (params.url === "about:blank") {
    return { allowed: true };
  }
  if (BLOCKED_PROTOCOLS_RE.test(params.url)) {
    return { allowed: false, reason: "BLOCKED_PROTOCOL" };
  }
  if (!params.policyScope) {
    return { allowed: true };
  }
  if (params.isNavigation && params.isMainFrame) {
    const dest = await validateRuntimeBrowserDestination({
      approvedOrigins: params.policyScope.approvedOrigins,
      destinationUrl: params.url,
      isTopLevelNavigation: true,
      sensitivity: params.policyScope.sensitivity,
      readOnlyAuthOrigins: params.policyScope.readOnlyAuthOrigins,
      lookupFn: params.lookupFn,
    });
    return { allowed: dest.allowed, reason: dest.reason };
  }
  const subCheck = await validateTargetUrlWithDns(params.url, params.lookupFn);
  return { allowed: subCheck.valid, reason: subCheck.reason };
}

export function inspectPageForScreenshotPrivacy(params: {
  pageUrl: string;
  hasVisiblePasswordOrOtpInput: boolean;
  domAccessible: boolean;
}): { allowed: boolean; reason?: string } {
  return evaluateScreenshotPrivacy({
    target: "browser",
    url: params.pageUrl,
    hasVisiblePasswordOrOtpInput: params.hasVisiblePasswordOrOtpInput,
    domAccessible: params.domAccessible,
  });
}

export function validateInputElementForTyping(params: {
  typeAttr: string | null | undefined;
  autocompleteAttr: string | null | undefined;
  inspectionFailed?: boolean;
}): { allowed: boolean; reason?: string } {
  if (params.inspectionFailed) {
    return { allowed: false, reason: "INPUT_INSPECTION_FAILED_CLOSED" };
  }
  const typeVal = (params.typeAttr || "text").trim().toLowerCase();
  if (typeVal === "password") {
    return { allowed: false, reason: "PASSWORD_INPUT_BLOCKED" };
  }
  const acVal = (params.autocompleteAttr || "").trim().toLowerCase();
  if (
    acVal.includes("password") ||
    acVal.includes("one-time-code")
  ) {
    return { allowed: false, reason: "PASSWORD_AUTOCOMPLETE_BLOCKED" };
  }
  return { allowed: true };
}

export function verifySocketIpAddress(
  ipAddress: string | null | undefined
): { allowed: boolean; reason?: string } {
  if (!ipAddress) {
    return { allowed: true };
  }
  if (isPrivateOrRestrictedIp(ipAddress)) {
    return { allowed: false, reason: "DNS_REBINDING_SOCKET_IP_BLOCKED" };
  }
  return { allowed: true };
}

export function sanitizeExtractedExcerpt(rawText: string, maxChars = 1000): string {
  const cleaned = rawText
    .replace(/\s+/g, " ")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[REDACTED_EMAIL]")
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, "Bearer [REDACTED]")
    .replace(/\b\d{10,16}\b/g, "[REDACTED_NUM]")
    .trim();
  return cleaned.length > maxChars ? `${cleaned.slice(0, maxChars)}...` : cleaned;
}

export class BrowserEngine {
  private readonly profileDir: string;
  private readonly headless: boolean;
  private readonly allowScreenshots: boolean;
  private readonly logger: AgentLogger;
  private readonly lookupFn?: DnsLookupFn;
  private context: BrowserContext | null = null;
  private page: Page | null = null;
  private currentPolicyScope: BrowserPolicyScope | null = null;
  private lastSecurityAbortReason: string | null = null;
  private closingPromise: Promise<void> | null = null;

  constructor(params: {
    profileDir: string;
    headless?: boolean;
    allowScreenshots?: boolean;
    logger: AgentLogger;
    lookupFn?: DnsLookupFn;
  }) {
    this.profileDir = params.profileDir;
    this.headless = Boolean(params.headless);
    this.allowScreenshots = params.allowScreenshots ?? true;
    this.logger = params.logger;
    this.lookupFn = params.lookupFn;
  }

  isOpen(): boolean {
    return Boolean(this.context && this.page && !this.page.isClosed());
  }

  async ensureLaunched(): Promise<Page> {
    if (this.isOpen() && this.page) {
      return this.page;
    }
    fs.mkdirSync(this.profileDir, { recursive: true, mode: 0o700 });
    this.context = await chromium.launchPersistentContext(this.profileDir, {
      headless: this.headless,
      acceptDownloads: false,
      viewport: { width: 1280, height: 720 },
      args: [
        "--disable-dev-shm-usage",
        "--no-first-run",
        "--no-default-browser-check",
      ],
    });

    // Block unexpected file chooser uploads and downloads
    const existingPages = this.context.pages();
    this.page = existingPages[0] || (await this.context.newPage());
    for (const extra of existingPages.slice(1)) {
      await extra.close().catch(() => undefined);
    }

    // Block all popups / target="_blank" new tabs so pages cannot escape approvedOrigins
    this.context.on("page", (popupPage) => {
      if (popupPage !== this.page) {
        this.lastSecurityAbortReason = "POPUP_BLOCKED";
        this.logger.warn("Blocked and closed unexpected browser popup/tab");
        void popupPage.close().catch(() => undefined);
      }
    });

    this.page.on("filechooser", async (chooser) => {
      this.logger.warn("Blocked unexpected file chooser in browser");
      await chooser.setFiles([]).catch(() => undefined);
    });
    this.page.on("download", async (download) => {
      this.logger.warn("Blocked browser download", { suggestedFilename: download.suggestedFilename() });
      await download.cancel().catch(() => undefined);
    });

    // Post-connect TCP socket IP check against DNS rebinding TOCTOU
    this.page.on("response", (res: PlaywrightResponse) => {
      void (async () => {
        const addr = await res.serverAddr().catch(() => null);
        const sockCheck = verifySocketIpAddress(addr?.ipAddress);
        if (!sockCheck.allowed) {
          this.lastSecurityAbortReason = sockCheck.reason || "DNS_REBINDING_SOCKET_IP_BLOCKED";
          this.logger.warn("Blocked response from private/restricted socket IP", {
            reason: this.lastSecurityAbortReason,
          });
          await this.page?.goto("about:blank").catch(() => undefined);
        }
      })();
    });

    // Revalidate bfcache / client-side top-level navigations immediately
    this.page.on("framenavigated", (frame) => {
      if (frame === this.page?.mainFrame() && this.currentPolicyScope) {
        const navUrl = frame.url();
        if (!navUrl || navUrl === "about:blank") return;
        void validateRuntimeBrowserDestination({
          approvedOrigins: this.currentPolicyScope.approvedOrigins,
          destinationUrl: navUrl,
          isTopLevelNavigation: true,
          sensitivity: this.currentPolicyScope.sensitivity,
          readOnlyAuthOrigins: this.currentPolicyScope.readOnlyAuthOrigins,
          lookupFn: this.lookupFn,
        }).then((dest) => {
          if (!dest.allowed) {
            this.lastSecurityAbortReason = dest.reason || "NAVIGATION_POLICY_BLOCKED";
            this.logger.warn("Blanked page after unapproved frame navigation", {
              reason: this.lastSecurityAbortReason,
            });
            void this.page?.goto("about:blank").catch(() => undefined);
          }
        });
      }
    });

    await this.context.route("**/*", async (route: Route) => {
      const req = route.request();
      const url = req.url();
      const isMainFrame = req.frame().parentFrame() === null;
      const check = await evaluateBrowserNavigationRequest({
        url,
        isNavigation: req.isNavigationRequest(),
        isMainFrame,
        policyScope: this.currentPolicyScope,
        lookupFn: this.lookupFn,
      });
      if (!check.allowed) {
        this.logger.warn("Blocked browser network/navigation request", {
          reason: check.reason,
          isMainFrame,
        });
        await route.abort("blockedbyclient").catch(() => undefined);
        return;
      }
      await route.continue().catch(() => undefined);
    });

    return this.page;
  }

  async close(): Promise<void> {
    if (this.closingPromise) {
      return this.closingPromise;
    }
    const ctx = this.context;
    this.context = null;
    this.page = null;
    this.currentPolicyScope = null;
    if (!ctx) {
      return;
    }
    this.closingPromise = ctx
      .close()
      .catch(() => undefined)
      .finally(() => {
        this.closingPromise = null;
      });
    return this.closingPromise;
  }

  async executeStep(params: {
    step: ComputerStep;
    approvedOrigins: string[];
    sensitivity: ComputerSensitivity;
    readOnlyAuthOrigins: string[];
    signal: AbortSignal;
  }): Promise<{ outcome: ComputerStepOutcome; screenshotDataUrl?: string }> {
    const { step } = params;
    if (params.signal.aborted) {
      await this.close().catch(() => undefined);
      return {
        outcome: {
          stepIndex: step.index,
          kind: step.kind,
          verified: false,
          reason: "CANCELLED_BEFORE_STEP",
        },
      };
    }

    const onAbort = () => {
      void this.close().catch(() => undefined);
    };
    params.signal.addEventListener("abort", onAbort, { once: true });

    this.currentPolicyScope = {
      approvedOrigins: params.approvedOrigins,
      sensitivity: params.sensitivity,
      readOnlyAuthOrigins: params.readOnlyAuthOrigins,
    };

    if (step.kind === "browser.close") {
      await this.close();
      return {
        outcome: {
          stepIndex: step.index,
          kind: step.kind,
          verified: !this.isOpen(),
          reason: "Browser closed cleanly.",
        },
      };
    }

    if (step.kind === "browser.navigate") {
      if (!step.targetUrl) {
        return {
          outcome: {
            stepIndex: step.index,
            kind: step.kind,
            verified: false,
            reason: "MISSING_TARGET_URL",
          },
        };
      }
      const preCheck = await validateRuntimeBrowserDestination({
        approvedOrigins: params.approvedOrigins,
        destinationUrl: step.targetUrl,
        isTopLevelNavigation: true,
        sensitivity: params.sensitivity,
        readOnlyAuthOrigins: params.readOnlyAuthOrigins,
        lookupFn: this.lookupFn,
      });
      if (!preCheck.allowed) {
        return {
          outcome: {
            stepIndex: step.index,
            kind: step.kind,
            verified: false,
            reason: preCheck.reason || "NAVIGATION_BLOCKED",
          },
        };
      }
    }

    const page = await this.ensureLaunched();
    this.lastSecurityAbortReason = null;
    let screenshotDataUrl: string | undefined;

    // For any in-page action (click, type, press, scroll, extract, screenshot),
    // revalidate the current page URL first so bfcache / client redirects cannot be interacted with.
    if (
      step.kind !== "browser.launch" &&
      step.kind !== "browser.navigate" &&
      step.kind !== "browser.back" &&
      step.kind !== "browser.forward"
    ) {
      const curUrl = page.url();
      const curCheck = await validateRuntimeBrowserDestination({
        approvedOrigins: params.approvedOrigins,
        destinationUrl: curUrl,
        isTopLevelNavigation: true,
        sensitivity: params.sensitivity,
        readOnlyAuthOrigins: params.readOnlyAuthOrigins,
        lookupFn: this.lookupFn,
      });
      if (!curCheck.allowed) {
        await page.goto("about:blank").catch(() => undefined);
        return {
          outcome: {
            stepIndex: step.index,
            kind: step.kind,
            verified: false,
            reason: curCheck.reason || "PAGE_ORIGIN_NOT_APPROVED",
          },
        };
      }
    }

    try {
      if (step.kind === "browser.launch") {
        return {
          outcome: {
            stepIndex: step.index,
            kind: step.kind,
            verified: this.isOpen(),
            reason: "Browser launched with persistent isolated profile.",
          },
        };
      }

      if (step.kind === "browser.navigate") {
        if (!step.targetUrl) {
          return {
            outcome: {
              stepIndex: step.index,
              kind: step.kind,
              verified: false,
              reason: "MISSING_TARGET_URL",
            },
          };
        }
        const preCheck = await validateRuntimeBrowserDestination({
          approvedOrigins: params.approvedOrigins,
          destinationUrl: step.targetUrl,
          isTopLevelNavigation: true,
          sensitivity: params.sensitivity,
          readOnlyAuthOrigins: params.readOnlyAuthOrigins,
          lookupFn: this.lookupFn,
        });
        if (!preCheck.allowed) {
          return {
            outcome: {
              stepIndex: step.index,
              kind: step.kind,
              verified: false,
              reason: preCheck.reason || "NAVIGATION_BLOCKED",
            },
          };
        }
        const navResponse = await page.goto(step.targetUrl, {
          waitUntil: "domcontentloaded",
          timeout: 15_000,
        });
        if (this.lastSecurityAbortReason) {
          await page.goto("about:blank").catch(() => undefined);
          return {
            outcome: {
              stepIndex: step.index,
              kind: step.kind,
              verified: false,
              reason: this.lastSecurityAbortReason,
            },
          };
        }
        if (navResponse) {
          const addr = await navResponse.serverAddr().catch(() => null);
          const sockCheck = verifySocketIpAddress(addr?.ipAddress);
          if (!sockCheck.allowed) {
            await page.goto("about:blank").catch(() => undefined);
            return {
              outcome: {
                stepIndex: step.index,
                kind: step.kind,
                verified: false,
                reason: sockCheck.reason || "DNS_REBINDING_SOCKET_IP_BLOCKED",
              },
            };
          }
        }
        const finalUrl = page.url();
        const postCheck = await validateRuntimeBrowserDestination({
          approvedOrigins: params.approvedOrigins,
          destinationUrl: finalUrl,
          isTopLevelNavigation: true,
          sensitivity: params.sensitivity,
          readOnlyAuthOrigins: params.readOnlyAuthOrigins,
          lookupFn: this.lookupFn,
        });
        if (!postCheck.allowed) {
          await page.goto("about:blank").catch(() => undefined);
          return {
            outcome: {
              stepIndex: step.index,
              kind: step.kind,
              verified: false,
              reason: postCheck.reason || "REDIRECT_BLOCKED",
            },
          };
        }
        const postOk = await this.verifyPostcondition(page, step);
        return {
          outcome: {
            stepIndex: step.index,
            kind: step.kind,
            verified: postOk.verified,
            reason: postOk.reason,
            observedOrigin: postCheck.observedOrigin,
          },
        };
      }

      if (step.kind === "browser.back" || step.kind === "browser.forward") {
        const prevUrl = page.url();
        if (step.kind === "browser.back") {
          await page.goBack({ waitUntil: "domcontentloaded", timeout: 10_000 }).catch(() => null);
        } else {
          await page.goForward({ waitUntil: "domcontentloaded", timeout: 10_000 }).catch(() => null);
        }
        const afterUrl = page.url();
        const destCheck = await validateRuntimeBrowserDestination({
          approvedOrigins: params.approvedOrigins,
          destinationUrl: afterUrl,
          isTopLevelNavigation: true,
          sensitivity: params.sensitivity,
          readOnlyAuthOrigins: params.readOnlyAuthOrigins,
          lookupFn: this.lookupFn,
        });
        if (!destCheck.allowed) {
          await page.goto("about:blank").catch(() => undefined);
          return {
            outcome: {
              stepIndex: step.index,
              kind: step.kind,
              verified: false,
              reason: destCheck.reason || "HISTORY_NAVIGATION_BLOCKED",
            },
          };
        }
        return {
          outcome: {
            stepIndex: step.index,
            kind: step.kind,
            verified: afterUrl !== prevUrl,
            reason: afterUrl !== prevUrl ? "History navigation verified." : "History navigation made no URL change.",
            observedOrigin: destCheck.observedOrigin,
          },
        };
      }

      if (step.kind === "browser.click") {
        if (!step.selector) {
          return {
            outcome: {
              stepIndex: step.index,
              kind: step.kind,
              verified: false,
              reason: "MISSING_SELECTOR",
            },
          };
        }
        const beforeUrl = page.url();
        const loc = page.locator(step.selector).first();
        await loc.waitFor({ state: "visible", timeout: 8_000 });
        await loc.click({ timeout: 8_000 });
        await page.waitForLoadState("domcontentloaded", { timeout: 3_000 }).catch(() => undefined);
        const afterUrl = page.url();
        const postOk = step.postcondition
          ? await this.verifyPostcondition(page, step)
          : {
              verified: afterUrl !== beforeUrl || (await loc.isVisible().catch(() => true)),
              reason:
                afterUrl !== beforeUrl
                  ? "Click changed page URL."
                  : "Click completed on visible element.",
            };
        return {
          outcome: {
            stepIndex: step.index,
            kind: step.kind,
            verified: postOk.verified,
            reason: postOk.reason,
            observedOrigin: this.safeOrigin(afterUrl),
          },
        };
      }

      if (step.kind === "browser.type") {
        if (!step.selector || typeof step.text !== "string") {
          return {
            outcome: {
              stepIndex: step.index,
              kind: step.kind,
              verified: false,
              reason: "MISSING_SELECTOR_OR_TEXT",
            },
          };
        }
        const loc = page.locator(step.selector).first();
        await loc.waitFor({ state: "visible", timeout: 8_000 });
        let typeAttr: string | null = null;
        let autocompleteAttr: string | null = null;
        let inspectionFailed = false;
        try {
          typeAttr = await loc.getAttribute("type");
          autocompleteAttr = await loc.getAttribute("autocomplete");
        } catch {
          inspectionFailed = true;
        }
        const typeCheck = validateInputElementForTyping({
          typeAttr,
          autocompleteAttr,
          inspectionFailed,
        });
        if (!typeCheck.allowed) {
          return {
            outcome: {
              stepIndex: step.index,
              kind: step.kind,
              verified: false,
              reason: typeCheck.reason || "PASSWORD_INPUT_BLOCKED",
            },
          };
        }
        await loc.fill(step.text, { timeout: 8_000 });
        const actualVal = await loc.inputValue().catch(() => "");
        const verified = actualVal === step.text;
        return {
          outcome: {
            stepIndex: step.index,
            kind: step.kind,
            verified,
            reason: verified
              ? "Input field value matches intended text."
              : "Input field verification mismatch.",
            observedOrigin: this.safeOrigin(page.url()),
          },
        };
      }

      if (step.kind === "browser.press") {
        const key = (step.keyCombo || step.text || "").trim();
        if (!key) {
          return {
            outcome: {
              stepIndex: step.index,
              kind: step.kind,
              verified: false,
              reason: "MISSING_KEY_COMBO",
            },
          };
        }
        await page.keyboard.press(key);
        const postOk = await this.verifyPostcondition(page, step);
        return {
          outcome: {
            stepIndex: step.index,
            kind: step.kind,
            verified: postOk.verified,
            reason: postOk.reason,
            observedOrigin: this.safeOrigin(page.url()),
          },
        };
      }

      if (step.kind === "browser.scroll") {
        const amount = Math.max(50, Math.min(2000, Number(step.scrollAmount ?? 400)));
        const delta = step.scrollDirection === "up" ? -amount : amount;
        await page.mouse.wheel(0, delta);
        return {
          outcome: {
            stepIndex: step.index,
            kind: step.kind,
            verified: true,
            reason: `Scrolled ${step.scrollDirection || "down"} by ${amount}px.`,
            observedOrigin: this.safeOrigin(page.url()),
          },
        };
      }

      if (step.kind === "browser.wait") {
        const waitMs = Math.max(0, Math.min(5000, Number(step.waitMs ?? 1000)));
        await page.waitForTimeout(waitMs);
        const postOk = await this.verifyPostcondition(page, step);
        return {
          outcome: {
            stepIndex: step.index,
            kind: step.kind,
            verified: postOk.verified,
            reason: postOk.reason,
            observedOrigin: this.safeOrigin(page.url()),
          },
        };
      }

      if (step.kind === "browser.extract" || step.kind === "browser.extract_summary") {
        const targetLoc = step.selector
          ? page.locator(step.selector).first()
          : page.locator("body");
        const rawText = await targetLoc.innerText({ timeout: 5_000 }).catch(() => "");
        const title = await page.title().catch(() => "");
        const excerpt = sanitizeExtractedExcerpt(`${title ? `${title}: ` : ""}${rawText}`);
        return {
          outcome: {
            stepIndex: step.index,
            kind: step.kind,
            verified: excerpt.length > 0,
            reason:
              excerpt.length > 0
                ? "Extracted redacted visible text summary."
                : "No visible text extracted.",
            observedOrigin: this.safeOrigin(page.url()),
            redactedExcerpt: excerpt,
          },
        };
      }

      if (step.kind === "browser.screenshot") {
        if (!this.allowScreenshots) {
          return {
            outcome: {
              stepIndex: step.index,
              kind: step.kind,
              verified: false,
              reason: "SCREENSHOTS_DISABLED_BY_POLICY",
              screenshotRefused: true,
              refusalReason: "Screenshots disabled in local agent config.",
            },
          };
        }
        let domAccessible = true;
        let hasSensitiveInput = false;
        try {
          const sensitiveLoc = page.locator(
            'input[type="password"], input[autocomplete="one-time-code"], input[autocomplete*="password" i]'
          );
          const count = await sensitiveLoc.count();
          for (let i = 0; i < Math.min(count, 10); i++) {
            if (await sensitiveLoc.nth(i).isVisible().catch(() => true)) {
              hasSensitiveInput = true;
              break;
            }
          }
        } catch {
          domAccessible = false;
        }
        const privacyCheck = inspectPageForScreenshotPrivacy({
          pageUrl: page.url(),
          hasVisiblePasswordOrOtpInput: hasSensitiveInput,
          domAccessible,
        });
        if (!privacyCheck.allowed) {
          return {
            outcome: {
              stepIndex: step.index,
              kind: step.kind,
              verified: false,
              reason: privacyCheck.reason || "SCREENSHOT_PRIVACY_REFUSED",
              screenshotRefused: true,
              refusalReason: privacyCheck.reason || "Screenshot refused by privacy policy.",
            },
          };
        }
        const buf = await page.screenshot({
          type: "jpeg",
          quality: 55,
          fullPage: false,
        });
        const dataUrl = `data:image/jpeg;base64,${buf.toString("base64")}`;
        if (dataUrl.length > 340_000) {
          return {
            outcome: {
              stepIndex: step.index,
              kind: step.kind,
              verified: false,
              reason: "SCREENSHOT_TOO_LARGE",
              screenshotRefused: true,
              refusalReason: "Captured JPEG exceeded 340KB limit.",
            },
          };
        }
        screenshotDataUrl = dataUrl;
        return {
          screenshotDataUrl,
          outcome: {
            stepIndex: step.index,
            kind: step.kind,
            verified: true,
            reason: "Captured bounded JPEG screenshot.",
            observedOrigin: this.safeOrigin(page.url()),
          },
        };
      }

      return {
        outcome: {
          stepIndex: step.index,
          kind: step.kind,
          verified: false,
          reason: `UNSUPPORTED_BROWSER_ACTION:${step.kind}`,
        },
      };
    } catch (err) {
      return {
        outcome: {
          stepIndex: step.index,
          kind: step.kind,
          verified: false,
          reason: params.signal.aborted
            ? "ABORTED_BY_EMERGENCY_STOP"
            : err instanceof Error
              ? err.message.slice(0, 180)
              : "Browser step failed.",
        },
      };
    } finally {
      params.signal.removeEventListener("abort", onAbort);
    }
  }

  private safeOrigin(rawUrl: string): string | undefined {
    try {
      return new URL(rawUrl).origin;
    } catch {
      return undefined;
    }
  }

  private async verifyPostcondition(
    page: Page,
    step: ComputerStep
  ): Promise<{ verified: boolean; reason: string }> {
    if (!step.postcondition) {
      return { verified: true, reason: "Step completed." };
    }
    const { type, value } = step.postcondition;
    if (type === "urlMatches") {
      const current = page.url();
      const matched = current.includes(value);
      return {
        verified: matched,
        reason: matched ? `URL matches "${value}".` : `Expected URL to contain "${value}".`,
      };
    }
    if (type === "selectorVisible") {
      const vis = await page
        .locator(value)
        .first()
        .isVisible({ timeout: 5_000 })
        .catch(() => false);
      return {
        verified: vis,
        reason: vis ? `Selector "${value}" visible.` : `Selector "${value}" not visible.`,
      };
    }
    if (type === "textContains") {
      const bodyText = await page
        .locator("body")
        .innerText({ timeout: 5_000 })
        .catch(() => "");
      const ok = bodyText.includes(value);
      return {
        verified: ok,
        reason: ok ? `Page contains "${value}".` : `Expected text "${value}" not found.`,
      };
    }
    return { verified: false, reason: `Unsupported browser postcondition: ${type}` };
  }
}
