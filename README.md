# ULTRON — Personal AI Assistant

Private, single-user personal voice AI assistant built with Next.js (App Router, TypeScript), Tailwind CSS, encrypted Upstash Redis / local vault memory, and a multi-provider AI router (**Groq** primary + **Google Gemini** fallback).

## AI Provider Architecture (₹0 Free-Tier Stack)

- **Primary Reasoning & Structured Outputs (`lib/server/ai/groq-provider.ts`)**:
  - Uses Groq's OpenAI-compatible Chat Completions API (`https://api.groq.com/openai/v1/chat/completions`) with **zero extra SDK dependencies**.
  - Deep / complex tasks default to `openai/gpt-oss-120b`; lightweight / low-latency tasks (simple chat, live Twilio call turns, Telegram quick replies) default to `openai/gpt-oss-20b`.
  - Uses Groq **Structured Outputs** (`response_format: { type: "json_schema", strict: true }` with `additionalProperties: false` and explicit nullable `anyOf` unions) plus runtime validation in `lib/server/ai/validation.ts`.
- **Automatic Fallback & Routing (`lib/server/ai/router.ts`)**:
  - Controlled by `AI_PROVIDER` (`auto` | `groq` | `gemini`), `AI_FALLBACK_ENABLED` (`true` | `false`), and `AI_TIMEOUT_MS` (default `18000` ms).
  - In `auto` mode, ULTRON routes supported reasoning and structured tasks through **Groq** first when `GROQ_API_KEY` is configured, and automatically falls back to **Google Gemini** (`@google/genai`) on timeouts, `429` rate/quota exhaustion, `5xx` errors, or malformed/invalid responses.
- **Gemini-Retained Capabilities (No Silent Downgrade)**:
  - **Morning Brief Web Grounding (`generateMorningBriefWithSearch`)**: Retains Gemini `googleSearch` tool grounding for live search citations (falls back gracefully if Gemini is unconfigured or unavailable).
  - **Multimodal Audio Transcription (`transcribeAudioWithGemini`)**: Retains Gemini multimodal `inlineData` audio transcription for English, Hinglish, and Marathi speech.

## Groq Free-Tier Limits & Notes

According to Groq documentation for the card-free Free API tier (`openai/gpt-oss-120b`):
- **30 RPM** (Requests Per Minute)
- **1,000 RPD** (Requests Per Day)
- **8,000 TPM** (Tokens Per Minute)
- **200,000 TPD** (Tokens Per Day)

Limits apply across your Groq organization and may be adjusted by Groq. Do **not** enable paid billing if you want to stay strictly at ₹0; when Groq hits `429`, ULTRON falls back to Gemini automatically if `GEMINI_API_KEY` is configured.

## Setup

1. Copy `.env.example` to `.env.local`:
   ```bash
   cp .env.example .env.local
   ```
2. Set your server-only keys in `.env.local` (never commit `.env.local`):
   - `GROQ_API_KEY`: Free key from [console.groq.com](https://console.groq.com)
   - `GROQ_MODEL=openai/gpt-oss-120b` (optional override)
   - `GROQ_FAST_MODEL=openai/gpt-oss-20b` (optional override)
   - `AI_PROVIDER=auto` (`auto` | `groq` | `gemini`)
   - `AI_FALLBACK_ENABLED=true`
   - `AI_TIMEOUT_MS=18000`
   - `GEMINI_API_KEY`: Required for Gemini fallback, Morning Brief live search grounding, and Gemini audio transcription
3. Run locally:
   ```bash
   npm run dev
   ```
4. Run checks & unit tests:
   ```bash
   npm test
   npm run lint
   npm run build
   ```
