import { GoogleGenAI, type Schema } from "@google/genai";
import { getAiProviderConfig, getGeminiApiKey } from "@/lib/env";
import {
  type AiConversationMessage,
  AiProviderError,
} from "@/lib/server/ai/types";

export const GEMINI_MODEL =
  process.env.GEMINI_MODEL?.trim() || "gemini-2.5-flash";
export const GEMINI_FAST_MODEL =
  process.env.GEMINI_FAST_MODEL?.trim() || "gemini-2.5-flash-lite";

const GEMINI_DEEP_MODELS = [GEMINI_MODEL, GEMINI_FAST_MODEL];

const GEMINI_FAST_MODELS = [GEMINI_FAST_MODEL, GEMINI_MODEL];

function isRetryableGeminiError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error);
  const status = (error as { status?: number })?.status;
  // Never retry 404 (model not found) or 400/401/403 permanent configuration errors
  if (status === 404 || status === 400 || status === 401 || status === 403) {
    return false;
  }
  if (status === 503 || status === 429 || status === 500) {
    return true;
  }
  return /503|429|UNAVAILABLE|RESOURCE_EXHAUSTED|high demand|Deadline expired|timed out|timeout|ABORT_ERR|fetch failed/i.test(
    msg
  );
}

function isQuotaGeminiError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error);
  const status = (error as { status?: number })?.status;
  return status === 429 || /429|RESOURCE_EXHAUSTED|quota/i.test(msg);
}

function formatCleanGeminiError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  try {
    const parsed = JSON.parse(raw);
    const inner = parsed?.error?.message;
    if (typeof inner === "string" && inner.trim()) {
      return inner;
    }
  } catch {
    return raw;
  }
  return raw;
}

async function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  label: string
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`${label} timed out after ${ms}ms`));
        }, ms);
      }),
    ]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

function normalizeGeminiHistory(
  history: AiConversationMessage[] | undefined,
  currentPrompt: string
): Array<{ role: "user" | "model"; parts: Array<{ text: string }> }> {
  const rawHistory = (history || [])
    .slice(-10)
    .filter(
      (msg) =>
        msg && typeof msg.content === "string" && msg.content.trim().length > 0
    );

  const normalized: Array<{
    role: "user" | "model";
    parts: Array<{ text: string }>;
  }> = [];

  for (const msg of rawHistory) {
    const role: "user" | "model" = msg.role === "user" ? "user" : "model";
    const text = msg.content.trim();
    if (normalized.length === 0 && role === "model") {
      continue;
    }
    const prev = normalized[normalized.length - 1];
    if (prev && prev.role === role) {
      prev.parts[0].text = `${prev.parts[0].text}\n${text}`;
    } else {
      normalized.push({ role, parts: [{ text }] });
    }
  }

  const lastEntry = normalized[normalized.length - 1];
  if (
    lastEntry &&
    lastEntry.role === "user" &&
    lastEntry.parts[0].text === currentPrompt.trim()
  ) {
    normalized.pop();
  }

  return normalized;
}

async function generateWithGeminiFallback(
  ai: GoogleGenAI,
  request: Omit<Parameters<GoogleGenAI["models"]["generateContent"]>[0], "model">,
  timeoutMs: number,
  preferFast = false
): Promise<{
  response: Awaited<ReturnType<GoogleGenAI["models"]["generateContent"]>>;
  model: string;
}> {
  const models = preferFast ? GEMINI_FAST_MODELS : GEMINI_DEEP_MODELS;
  let lastError: unknown = null;
  for (const model of models) {
    try {
      const response = await withTimeout(
        ai.models.generateContent({
          ...request,
          model,
        }),
        timeoutMs,
        model
      );
      return { response, model };
    } catch (err) {
      lastError = err;
      if (!isRetryableGeminiError(err)) {
        throw new AiProviderError({
          provider: "gemini",
          status: (err as { status?: number })?.status,
          retryable: false,
          quotaExhausted: isQuotaGeminiError(err),
          message: formatCleanGeminiError(err),
        });
      }
    }
  }
  throw new AiProviderError({
    provider: "gemini",
    status: (lastError as { status?: number })?.status,
    retryable: true,
    quotaExhausted: isQuotaGeminiError(lastError),
    timedOut: /timed out/i.test(formatCleanGeminiError(lastError)),
    message: formatCleanGeminiError(lastError),
  });
}

export async function callGeminiChat(params: {
  prompt: string;
  systemInstruction?: string;
  history?: AiConversationMessage[];
  responseSchema?: Schema;
  preferFast?: boolean;
  timeoutMs?: number;
  apiKey?: string | null;
}): Promise<{ text: string; model: string }> {
  const apiKey = params.apiKey !== undefined ? params.apiKey : getGeminiApiKey();
  if (!apiKey) {
    throw new AiProviderError({
      provider: "gemini",
      retryable: false,
      message: "GEMINI_API_KEY is not configured on the server.",
    });
  }

  const ai = new GoogleGenAI({ apiKey });
  const timeoutMs = params.timeoutMs ?? getAiProviderConfig().timeoutMs;
  const normalizedHistory = normalizeGeminiHistory(params.history, params.prompt);

  const { response, model } = await generateWithGeminiFallback(
    ai,
    {
      contents: [
        ...normalizedHistory,
        {
          role: "user",
          parts: [{ text: params.prompt }],
        },
      ],
      config: {
        ...(params.systemInstruction
          ? { systemInstruction: params.systemInstruction }
          : {}),
        ...(params.responseSchema
          ? {
              responseMimeType: "application/json",
              responseSchema: params.responseSchema,
            }
          : {}),
      },
    },
    timeoutMs,
    Boolean(params.preferFast)
  );

  return {
    text: (response.text || "").trim(),
    model,
  };
}

export async function callGeminiSearchGrounded(params: {
  searchPrompt: string;
  fallbackPrompt: string;
  systemInstruction: string;
  searchTimeoutMs?: number;
  apiKey?: string | null;
}): Promise<{
  text: string;
  groundingSources: Array<{ title: string; uri: string }>;
  model: string;
}> {
  const apiKey = params.apiKey !== undefined ? params.apiKey : getGeminiApiKey();
  if (!apiKey) {
    throw new AiProviderError({
      provider: "gemini",
      retryable: false,
      message: "GEMINI_API_KEY is not configured on the server.",
    });
  }

  const ai = new GoogleGenAI({ apiKey });
  const timeoutMs = params.searchTimeoutMs ?? 10000;

  let response: Awaited<ReturnType<GoogleGenAI["models"]["generateContent"]>>;
  let usedModel = GEMINI_MODEL;

  try {
    response = await withTimeout(
      ai.models.generateContent({
        model: GEMINI_MODEL,
        contents: [{ role: "user", parts: [{ text: params.searchPrompt }] }],
        config: {
          systemInstruction: params.systemInstruction,
          tools: [{ googleSearch: {} }],
        },
      }),
      timeoutMs,
      "morning-brief-search"
    );
  } catch {
    const fallback = await generateWithGeminiFallback(
      ai,
      {
        contents: [{ role: "user", parts: [{ text: params.fallbackPrompt }] }],
        config: {
          systemInstruction: params.systemInstruction,
        },
      },
      getAiProviderConfig().timeoutMs,
      false
    );
    response = fallback.response;
    usedModel = fallback.model;
  }

  const metadata = response.candidates?.[0]?.groundingMetadata;
  const chunks = metadata?.groundingChunks || [];
  const groundingSources: Array<{ title: string; uri: string }> = [];
  for (const chunk of chunks) {
    if (chunk.web?.uri) {
      groundingSources.push({
        title: chunk.web.title || chunk.web.uri,
        uri: chunk.web.uri,
      });
    }
  }

  return {
    text: (response.text || "").trim(),
    groundingSources: groundingSources.slice(0, 6),
    model: usedModel,
  };
}

export async function callGeminiAudioTranscription(params: {
  audioBase64: string;
  mimeType: string;
  prompt: string;
  timeoutMs?: number;
  apiKey?: string | null;
}): Promise<string> {
  const apiKey = params.apiKey !== undefined ? params.apiKey : getGeminiApiKey();
  if (!apiKey) {
    throw new AiProviderError({
      provider: "gemini",
      retryable: false,
      message: "GEMINI_API_KEY is not configured on the server.",
    });
  }

  const ai = new GoogleGenAI({ apiKey });
  const timeoutMs = params.timeoutMs ?? getAiProviderConfig().timeoutMs;

  const { response } = await generateWithGeminiFallback(
    ai,
    {
      contents: [
        {
          role: "user",
          parts: [
            {
              inlineData: {
                mimeType: params.mimeType || "audio/webm",
                data: params.audioBase64,
              },
            },
            {
              text: params.prompt,
            },
          ],
        },
      ],
    },
    timeoutMs,
    true
  );

  return (response.text || "").trim();
}

export async function callGeminiToolTurn(params: {
  contents: Array<Record<string, unknown>>;
  systemInstruction?: string;
  tools: Array<{
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  }>;
  preferFast?: boolean;
  timeoutMs?: number;
  apiKey?: string | null;
}): Promise<{
  text: string;
  toolCalls: Array<{ id: string; name: string; args: Record<string, unknown> }>;
  modelContent: Record<string, unknown>;
  model: string;
}> {
  const apiKey = params.apiKey !== undefined ? params.apiKey : getGeminiApiKey();
  if (!apiKey) {
    throw new AiProviderError({
      provider: "gemini",
      retryable: false,
      message: "GEMINI_API_KEY is not configured on the server.",
    });
  }

  const ai = new GoogleGenAI({ apiKey });
  const timeoutMs = params.timeoutMs ?? getAiProviderConfig().timeoutMs;

  const { response, model } = await generateWithGeminiFallback(
    ai,
    {
      contents: params.contents as never,
      config: {
        ...(params.systemInstruction
          ? { systemInstruction: params.systemInstruction }
          : {}),
        ...(params.tools.length > 0
          ? {
              tools: [
                {
                  functionDeclarations: params.tools.map((t) => ({
                    name: t.name,
                    description: t.description,
                    parametersJsonSchema: t.parameters,
                  })),
                },
              ],
            }
          : {}),
      },
    },
    timeoutMs,
    Boolean(params.preferFast)
  );

  const rawCalls = response.functionCalls || [];
  const toolCalls = rawCalls.map((fc, idx) => ({
    id: fc.id || `gem_${idx + 1}`,
    name: String(fc.name || ""),
    args:
      fc.args && typeof fc.args === "object"
        ? (fc.args as Record<string, unknown>)
        : {},
  }));

  const candidateContent = (response.candidates?.[0]?.content || {
    role: "model",
    parts: [{ text: response.text || "" }],
  }) as Record<string, unknown>;

  return {
    text: (response.text || "").trim(),
    toolCalls,
    modelContent: candidateContent,
    model,
  };
}
