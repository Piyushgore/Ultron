import { getAiProviderConfig, getGroqConfig } from "@/lib/env";
import {
  type AiConversationMessage,
  AiProviderError,
  type GroqJsonSchemaSpec,
} from "@/lib/server/ai/types";

const GROQ_API_URL = "https://api.groq.com/openai/v1/chat/completions";

export type GroqFetchFn = typeof fetch;

function supportsStrictJsonSchema(model: string): boolean {
  return /^(openai\/gpt-oss-|moonshotai\/kimi-k2)/i.test(model.trim());
}

function buildGroqMessages(params: {
  systemInstruction?: string;
  history?: AiConversationMessage[];
  prompt: string;
}) {
  const messages: Array<{ role: "system" | "user" | "assistant"; content: string }> = [];

  if (params.systemInstruction && params.systemInstruction.trim()) {
    messages.push({
      role: "system",
      content: params.systemInstruction.trim(),
    });
  }

  if (params.history && params.history.length > 0) {
    for (const msg of params.history) {
      const content = msg?.content?.trim();
      if (!content) continue;
      messages.push({
        role: msg.role === "assistant" ? "assistant" : "user",
        content,
      });
    }
  }

  messages.push({
    role: "user",
    content: params.prompt,
  });

  return messages;
}

function getGroqModelOrder(preferFast: boolean, config: { model: string; fastModel: string }): string[] {
  const candidates = preferFast
    ? [config.fastModel, config.model]
    : [config.model, config.fastModel];
  return Array.from(new Set(candidates.map((m) => m.trim()).filter(Boolean)));
}

function parseGroqErrorBody(rawBody: string, status: number): string {
  try {
    const parsed = JSON.parse(rawBody);
    const msg = parsed?.error?.message;
    if (typeof msg === "string" && msg.trim()) {
      return msg.trim();
    }
  } catch {
    return rawBody.trim() || `Groq API error (${status})`;
  }
  return rawBody.trim() || `Groq API error (${status})`;
}

async function callSingleGroqRequest(params: {
  apiKey: string;
  model: string;
  messages: Array<{ role: "system" | "user" | "assistant"; content: string }>;
  responseFormat?: Record<string, unknown>;
  temperature?: number;
  maxTokens?: number;
  timeoutMs: number;
  fetchImpl: GroqFetchFn;
}): Promise<{ text: string; model: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs);

  try {
    const body: Record<string, unknown> = {
      model: params.model,
      messages: params.messages,
      temperature: params.temperature ?? 0.4,
      max_completion_tokens: params.maxTokens ?? 2048,
    };
    if (params.responseFormat) {
      body.response_format = params.responseFormat;
    }

    const res = await params.fetchImpl(GROQ_API_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (!res.ok) {
      const rawErr = await res.text().catch(() => "");
      const cleanMessage = parseGroqErrorBody(rawErr, res.status);
      const retryAfter = res.headers.get("retry-after");
      const isQuota = res.status === 429;
      const isRetryable =
        res.status === 429 || res.status >= 500;

      throw new AiProviderError({
        provider: "groq",
        status: res.status,
        retryable: isRetryable,
        quotaExhausted: isQuota,
        message: retryAfter
          ? `${cleanMessage} (retry-after: ${retryAfter}s)`
          : cleanMessage,
      });
    }

    const json = (await res.json()) as {
      choices?: Array<{
        message?: { content?: string | null };
      }>;
      model?: string;
    };

    const text = json?.choices?.[0]?.message?.content;
    if (typeof text !== "string" || text.trim().length === 0) {
      throw new AiProviderError({
        provider: "groq",
        retryable: true,
        message: "Groq returned an empty completion.",
      });
    }

    return {
      text: text.trim(),
      model: json.model || params.model,
    };
  } catch (err) {
    if (err instanceof AiProviderError) {
      throw err;
    }
    const isAbort =
      (err as Error)?.name === "AbortError" ||
      /abort|timed out|timeout/i.test(err instanceof Error ? err.message : "");
    throw new AiProviderError({
      provider: "groq",
      retryable: true,
      timedOut: isAbort,
      message: isAbort
        ? `Groq request timed out after ${params.timeoutMs}ms`
        : err instanceof Error
          ? err.message
          : "Groq network request failed.",
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function callGroqChat(params: {
  prompt: string;
  systemInstruction?: string;
  history?: AiConversationMessage[];
  schemaSpec?: GroqJsonSchemaSpec;
  preferFast?: boolean;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  apiKey?: string | null;
  model?: string;
  fastModel?: string;
  fetchImpl?: GroqFetchFn;
}): Promise<{ text: string; model: string }> {
  const envGroq = getGroqConfig();
  const envAi = getAiProviderConfig();

  const apiKey = params.apiKey !== undefined ? params.apiKey : envGroq.apiKey;
  if (!apiKey) {
    throw new AiProviderError({
      provider: "groq",
      retryable: false,
      message: "GROQ_API_KEY is not configured on the server.",
    });
  }

  const fetchImpl = params.fetchImpl || fetch;
  const timeoutMs = params.timeoutMs ?? envAi.timeoutMs;
  const models = getGroqModelOrder(Boolean(params.preferFast), {
    model: params.model || envGroq.model,
    fastModel: params.fastModel || envGroq.fastModel,
  });

  let lastError: AiProviderError | null = null;

  for (const model of models) {
    const strictSupported = Boolean(params.schemaSpec && supportsStrictJsonSchema(model));
    const baseMessages = buildGroqMessages({
      systemInstruction: params.schemaSpec && !strictSupported
        ? `${params.systemInstruction || ""}\n\nRespond ONLY with a valid JSON object matching this schema:\n${JSON.stringify(params.schemaSpec.schema)}`.trim()
        : params.systemInstruction,
      history: params.history,
      prompt: params.prompt,
    });

    const responseFormat = params.schemaSpec
      ? strictSupported
        ? {
            type: "json_schema",
            json_schema: {
              name: params.schemaSpec.name,
              strict: true,
              schema: params.schemaSpec.schema,
            },
          }
        : { type: "json_object" }
      : undefined;

    try {
      return await callSingleGroqRequest({
        apiKey,
        model,
        messages: baseMessages,
        responseFormat,
        temperature: params.temperature,
        maxTokens: params.maxTokens,
        timeoutMs,
        fetchImpl,
      });
    } catch (err) {
      const providerErr =
        err instanceof AiProviderError
          ? err
          : new AiProviderError({
              provider: "groq",
              retryable: false,
              message: err instanceof Error ? err.message : String(err),
            });

      if (
        params.schemaSpec &&
        strictSupported &&
        providerErr.status === 400 &&
        /json_schema|response_format|strict/i.test(providerErr.message)
      ) {
        try {
          const fallbackMessages = buildGroqMessages({
            systemInstruction: `${params.systemInstruction || ""}\n\nRespond ONLY with a valid JSON object matching this schema:\n${JSON.stringify(params.schemaSpec.schema)}`.trim(),
            history: params.history,
            prompt: params.prompt,
          });
          return await callSingleGroqRequest({
            apiKey,
            model,
            messages: fallbackMessages,
            responseFormat: { type: "json_object" },
            temperature: params.temperature,
            maxTokens: params.maxTokens,
            timeoutMs,
            fetchImpl,
          });
        } catch (innerErr) {
          lastError =
            innerErr instanceof AiProviderError
              ? innerErr
              : providerErr;
        }
      } else {
        lastError = providerErr;
      }

      if (!lastError.retryable) {
        throw lastError;
      }
    }
  }

  throw (
    lastError ||
    new AiProviderError({
      provider: "groq",
      retryable: false,
      message: "Groq failed across configured models.",
    })
  );
}

export interface ProviderToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export async function callGroqToolTurn(params: {
  messages: Array<Record<string, unknown>>;
  tools: Array<{
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  }>;
  preferFast?: boolean;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  apiKey?: string | null;
  model?: string;
  fastModel?: string;
  fetchImpl?: GroqFetchFn;
}): Promise<{
  text: string;
  toolCalls: ProviderToolCall[];
  rawAssistantMessage: Record<string, unknown>;
  model: string;
}> {
  const envGroq = getGroqConfig();
  const envAi = getAiProviderConfig();
  const apiKey = params.apiKey !== undefined ? params.apiKey : envGroq.apiKey;
  if (!apiKey) {
    throw new AiProviderError({
      provider: "groq",
      retryable: false,
      message: "GROQ_API_KEY is not configured on the server.",
    });
  }

  const fetchImpl = params.fetchImpl || fetch;
  const timeoutMs = params.timeoutMs ?? envAi.timeoutMs;
  const models = getGroqModelOrder(Boolean(params.preferFast), {
    model: params.model || envGroq.model,
    fastModel: params.fastModel || envGroq.fastModel,
  });

  const groqTools = params.tools.map((t) => ({
    type: "function",
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    },
  }));

  let lastError: AiProviderError | null = null;
  for (const model of models) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(GROQ_API_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model,
          messages: params.messages,
          ...(groqTools.length > 0
            ? { tools: groqTools, tool_choice: "auto", parallel_tool_calls: false }
            : {}),
          temperature: params.temperature ?? 0.35,
          max_completion_tokens: params.maxTokens ?? 2048,
        }),
        signal: controller.signal,
      });

      if (!res.ok) {
        const rawErr = await res.text().catch(() => "");
        const cleanMessage = parseGroqErrorBody(rawErr, res.status);
        const isQuota = res.status === 429;
        const isRetryable = res.status === 429 || res.status >= 500;
        const err = new AiProviderError({
          provider: "groq",
          status: res.status,
          retryable: isRetryable,
          quotaExhausted: isQuota,
          message: cleanMessage,
        });
        lastError = err;
        if (!isRetryable) throw err;
        continue;
      }

      const json = (await res.json()) as {
        choices?: Array<{
          message?: {
            role?: string;
            content?: string | null;
            tool_calls?: Array<{
              id?: string;
              function?: { name?: string; arguments?: string };
            }>;
          };
        }>;
        model?: string;
      };

      const msg = json?.choices?.[0]?.message || {};
      const toolCalls: ProviderToolCall[] = [];
      for (const tc of msg.tool_calls || []) {
        const name = String(tc?.function?.name || "").trim();
        if (!name) continue;
        let parsedArgs: Record<string, unknown> = {};
        try {
          parsedArgs = tc.function?.arguments
            ? (JSON.parse(tc.function.arguments) as Record<string, unknown>)
            : {};
        } catch {
          parsedArgs = {};
        }
        toolCalls.push({
          id: tc.id || `call_${toolCalls.length + 1}`,
          name,
          args: parsedArgs,
        });
      }

      return {
        text: typeof msg.content === "string" ? msg.content.trim() : "",
        toolCalls,
        rawAssistantMessage: {
          role: "assistant",
          content: msg.content ?? null,
          ...(msg.tool_calls?.length ? { tool_calls: msg.tool_calls } : {}),
        },
        model: json.model || model,
      };
    } catch (err) {
      if (err instanceof AiProviderError) {
        lastError = err;
        if (!err.retryable) throw err;
      } else {
        const isAbort =
          (err as Error)?.name === "AbortError" ||
          /abort|timed out|timeout/i.test(err instanceof Error ? err.message : "");
        lastError = new AiProviderError({
          provider: "groq",
          retryable: true,
          timedOut: isAbort,
          message: isAbort
            ? `Groq tool turn timed out after ${timeoutMs}ms`
            : err instanceof Error
              ? err.message
              : "Groq tool turn failed.",
        });
      }
    } finally {
      clearTimeout(timer);
    }
  }

  throw (
    lastError ||
    new AiProviderError({
      provider: "groq",
      retryable: false,
      message: "Groq tool turn failed across configured models.",
    })
  );
}
