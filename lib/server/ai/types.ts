export type AiProviderName = "groq" | "gemini";

export type AiTaskCapability =
  | "chat"
  | "structured"
  | "search_grounding"
  | "audio_transcription";

export interface AiConversationMessage {
  role: "user" | "assistant";
  content: string;
}

export interface GroqJsonSchemaSpec {
  name: string;
  schema: Record<string, unknown>;
}

export interface AiCallMetadata {
  provider: AiProviderName;
  model: string;
  fallbackUsed: boolean;
  attempts: number;
}

export interface AiCallResult<T> {
  data: T;
  meta: AiCallMetadata;
}

export class AiProviderError extends Error {
  readonly provider: AiProviderName;
  readonly status?: number;
  readonly retryable: boolean;
  readonly quotaExhausted: boolean;
  readonly timedOut: boolean;

  constructor(params: {
    message: string;
    provider: AiProviderName;
    status?: number;
    retryable?: boolean;
    quotaExhausted?: boolean;
    timedOut?: boolean;
  }) {
    super(params.message);
    this.name = "AiProviderError";
    this.provider = params.provider;
    this.status = params.status;
    this.retryable = Boolean(params.retryable);
    this.quotaExhausted = Boolean(params.quotaExhausted);
    this.timedOut = Boolean(params.timedOut);
  }
}
