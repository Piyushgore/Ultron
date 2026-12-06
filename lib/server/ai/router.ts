import type { Schema } from "@google/genai";
import {
  type AiProviderSetting,
  getAiProviderConfig,
  getGeminiApiKey,
  getGroqConfig,
} from "@/lib/env";
import { callGeminiChat } from "@/lib/server/ai/gemini-provider";
import { callGroqChat } from "@/lib/server/ai/groq-provider";
import {
  type AiCallResult,
  type AiConversationMessage,
  AiProviderError,
  type AiProviderName,
  type AiTaskCapability,
  type GroqJsonSchemaSpec,
} from "@/lib/server/ai/types";
import { parseJsonSafe } from "@/lib/server/ai/validation";

export interface ProviderAvailability {
  providerSetting?: AiProviderSetting;
  fallbackEnabled?: boolean;
  hasGroqKey?: boolean;
  hasGeminiKey?: boolean;
}

export function resolveProviderOrder(
  capability: AiTaskCapability,
  availability: ProviderAvailability = {}
): AiProviderName[] {
  const aiCfg = getAiProviderConfig();
  const providerSetting = availability.providerSetting ?? aiCfg.provider;
  const fallbackEnabled = availability.fallbackEnabled ?? aiCfg.fallbackEnabled;
  const hasGroqKey = availability.hasGroqKey ?? Boolean(getGroqConfig().apiKey);
  const hasGeminiKey = availability.hasGeminiKey ?? Boolean(getGeminiApiKey());

  if (capability === "search_grounding" || capability === "audio_transcription") {
    if (!hasGeminiKey) {
      throw new AiProviderError({
        provider: "gemini",
        retryable: false,
        message: `GEMINI_API_KEY is required for ${capability.replace("_", " ")}.`,
      });
    }
    return ["gemini"];
  }

  const order: AiProviderName[] = [];

  if (providerSetting === "gemini") {
    if (hasGeminiKey) order.push("gemini");
    if (fallbackEnabled && hasGroqKey) order.push("groq");
  } else {
    if (hasGroqKey) order.push("groq");
    if ((fallbackEnabled || !hasGroqKey) && hasGeminiKey) {
      order.push("gemini");
    }
  }

  if (order.length === 0) {
    throw new AiProviderError({
      provider: providerSetting === "gemini" ? "gemini" : "groq",
      retryable: false,
      message:
        "No AI provider API key is configured. Set GROQ_API_KEY or GEMINI_API_KEY on the server.",
    });
  }

  return order;
}

export type ProviderInvoker = {
  groq?: (params: {
    prompt: string;
    systemInstruction?: string;
    history?: AiConversationMessage[];
    schemaSpec?: GroqJsonSchemaSpec;
    preferFast?: boolean;
    timeoutMs?: number;
  }) => Promise<{ text: string; model: string }>;
  gemini?: (params: {
    prompt: string;
    systemInstruction?: string;
    history?: AiConversationMessage[];
    responseSchema?: Schema;
    preferFast?: boolean;
    timeoutMs?: number;
  }) => Promise<{ text: string; model: string }>;
};

export async function routeStructuredTask<T>(params: {
  taskName: string;
  prompt: string;
  systemInstruction?: string;
  history?: AiConversationMessage[];
  groqSchema: GroqJsonSchemaSpec;
  geminiSchema: Schema;
  validator: (raw: unknown) => T;
  preferFast?: boolean;
  timeoutMs?: number;
  availability?: ProviderAvailability;
  invokers?: ProviderInvoker;
}): Promise<AiCallResult<T>> {
  const order = resolveProviderOrder("structured", params.availability);
  const groqFn = params.invokers?.groq || callGroqChat;
  const geminiFn = params.invokers?.gemini || callGeminiChat;
  const errors: string[] = [];
  let attempts = 0;

  for (let i = 0; i < order.length; i++) {
    const provider = order[i];
    attempts += 1;
    try {
      const rawResult =
        provider === "groq"
          ? await groqFn({
              prompt: params.prompt,
              systemInstruction: params.systemInstruction,
              history: params.history,
              schemaSpec: params.groqSchema,
              preferFast: params.preferFast,
              timeoutMs: params.timeoutMs,
            })
          : await geminiFn({
              prompt: params.prompt,
              systemInstruction: params.systemInstruction,
              history: params.history,
              responseSchema: params.geminiSchema,
              preferFast: params.preferFast,
              timeoutMs: params.timeoutMs,
            });

      const parsed = parseJsonSafe(rawResult.text);
      const validated = params.validator(parsed);

      return {
        data: validated,
        meta: {
          provider,
          model: rawResult.model,
          fallbackUsed: i > 0,
          attempts,
        },
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`${provider}: ${msg}`);
    }
  }

  throw new Error(
    `All AI providers failed for ${params.taskName} (${errors.join(" | ")})`
  );
}

export async function routeTextTask(params: {
  taskName: string;
  prompt: string;
  systemInstruction?: string;
  history?: AiConversationMessage[];
  preferFast?: boolean;
  timeoutMs?: number;
  availability?: ProviderAvailability;
  invokers?: ProviderInvoker;
}): Promise<AiCallResult<string>> {
  const order = resolveProviderOrder("chat", params.availability);
  const groqFn = params.invokers?.groq || callGroqChat;
  const geminiFn = params.invokers?.gemini || callGeminiChat;
  const errors: string[] = [];
  let attempts = 0;

  for (let i = 0; i < order.length; i++) {
    const provider = order[i];
    attempts += 1;
    try {
      const rawResult =
        provider === "groq"
          ? await groqFn({
              prompt: params.prompt,
              systemInstruction: params.systemInstruction,
              history: params.history,
              preferFast: params.preferFast,
              timeoutMs: params.timeoutMs,
            })
          : await geminiFn({
              prompt: params.prompt,
              systemInstruction: params.systemInstruction,
              history: params.history,
              preferFast: params.preferFast,
              timeoutMs: params.timeoutMs,
            });

      const text = rawResult.text.trim();
      if (!text) {
        throw new Error("Returned empty text response.");
      }

      return {
        data: text,
        meta: {
          provider,
          model: rawResult.model,
          fallbackUsed: i > 0,
          attempts,
        },
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`${provider}: ${msg}`);
    }
  }

  throw new Error(
    `All AI providers failed for ${params.taskName} (${errors.join(" | ")})`
  );
}
