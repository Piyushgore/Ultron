import assert from "node:assert/strict";
import test from "node:test";
import { UltronVoiceEngine } from "@/lib/client/voice/engine";
import {
  ULTRON_AUDITION_SCRIPTS,
  probeTtsProviders,
  selectActiveTtsProvider,
  splitSpeechChunks,
  type TtsProviderStatus,
} from "@/lib/client/voice/tts-providers";
import type {
  AudioPlayerLike,
  SpeechSynthesisLike,
  SpeechSynthesisUtteranceLike,
  VoiceEnvironment,
} from "@/lib/client/voice/types";
import {
  DEFAULT_PIPER_VOICE_ID,
  clampPiperLengthScale,
  getLocalPiperStatus,
  synthesizeLocalPiperWav,
} from "@/lib/server/tts/local-piper";

test("Local Piper: reports unavailable when binary or model is missing and succeeds when present", async () => {
  const missingBin = await getLocalPiperStatus(
    { ULTRON_PIPER_BIN: "/nonexistent/piper" },
    {
      access: async () => {
        throw new Error("ENOENT");
      },
    }
  );
  assert.equal(missingBin.available, false);
  assert.match(missingBin.reason || "", /binary/i);

  const missingModel = await getLocalPiperStatus(
    {
      ULTRON_PIPER_BIN: "/mock/bin/piper",
      ULTRON_PIPER_MODEL: "/mock/voices/en_GB-northern_english_male-medium.onnx",
    },
    {
      access: async (target) => {
        if (target.endsWith(".onnx") || target.endsWith(".json")) {
          throw new Error("ENOENT");
        }
      },
    }
  );
  assert.equal(missingModel.available, false);
  assert.match(missingModel.reason || "", /model/i);

  const ready = await getLocalPiperStatus(
    {
      ULTRON_PIPER_BIN: "/mock/bin/piper",
      ULTRON_PIPER_MODEL: "/mock/voices/en_GB-northern_english_male-medium.onnx",
    },
    {
      access: async () => {},
    }
  );
  assert.equal(ready.available, true);
  assert.equal(ready.voiceId, DEFAULT_PIPER_VOICE_ID);
  assert.match(ready.license, /MIT/);
});

test("Local Piper: synthesizes WAV with clamped length_scale and cleans up temp file", async () => {
  let capturedArgs: string[] = [];
  let unlinkedPath = "";
  const fakeWav = Buffer.concat([
    Buffer.from("RIFF"),
    Buffer.alloc(64, 1),
  ]);

  const res = await synthesizeLocalPiperWav(
    "Good evening, Sir. All systems are standing by.",
    {
      rate: 1.0,
      env: {
        ULTRON_PIPER_BIN: "/mock/bin/piper",
        ULTRON_PIPER_MODEL:
          "/mock/voices/en_GB-northern_english_male-medium.onnx",
      },
      deps: {
        access: async () => {},
        runPiper: async ({ cliArgs }) => {
          capturedArgs = cliArgs;
        },
        readFile: async () => fakeWav,
        unlink: async (target) => {
          unlinkedPath = target;
        },
      },
    }
  );

  assert.equal(res.voiceId, DEFAULT_PIPER_VOICE_ID);
  assert.equal(res.audio.byteLength, fakeWav.byteLength);
  assert.ok(capturedArgs.includes("--length_scale"));
  assert.ok(capturedArgs.includes(String(clampPiperLengthScale(1.0))));
  assert.ok(unlinkedPath && unlinkedPath.endsWith(".wav"));
});

test("TTS Provider Priority: prefers verified free ElevenLabs, else local Piper, else browser fallback", async () => {
  const mockFetchUnavailableEleven: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/api/tts")) {
      return new Response(
        JSON.stringify({
          available: false,
          provider: "elevenlabs",
          reason: "ElevenLabs credentials lack API permissions.",
        }),
        { status: 200 }
      );
    }
    return new Response(
      JSON.stringify({
        available: true,
        provider: "piper_local",
        voiceLabel:
          "ULTRON Neural British Male (en_GB-northern_english_male-medium)",
      }),
      { status: 200 }
    );
  };

  const statuses = await probeTtsProviders(mockFetchUnavailableEleven, true);
  const selected = selectActiveTtsProvider(statuses, "auto");
  assert.equal(selected?.provider, "piper_local");
  assert.notEqual(selected?.provider, "browser_fallback");

  const bothUnavailable: TtsProviderStatus[] = [
    {
      provider: "elevenlabs",
      available: false,
      label: "ElevenLabs",
      voiceLabel: "ElevenLabs",
      reason: "Unauthorized",
    },
    {
      provider: "piper_local",
      available: false,
      label: "Local Neural (Piper)",
      voiceLabel: "Piper",
      reason: "Missing binary",
    },
    {
      provider: "browser_fallback",
      available: true,
      label: "Browser Fallback",
      voiceLabel: "System Voice",
    },
  ];
  assert.equal(
    selectActiveTtsProvider(bothUnavailable, "auto")?.provider,
    "browser_fallback"
  );
});

test("Speech Chunking: splits long multi-sentence text at sentence boundaries", () => {
  const short = "Good evening, Sir.";
  assert.deepEqual(splitSpeechChunks(short, 100), [short]);

  const longText =
    "Good evening, Sir. All systems are standing by. I've completed the requested analysis. There are three matters requiring your attention. Shall I proceed?";
  const chunks = splitSpeechChunks(longText, 90);
  assert.ok(chunks.length >= 2);
  for (const chunk of chunks) {
    assert.ok(chunk.length <= 90);
  }
  assert.equal(chunks.join(" "), longText);
});

test("UltronVoiceEngine: plays local Piper audio, supports audition, and aborts cleanly on stopSpeaking", async () => {
  const createdAudios: Array<AudioPlayerLike & { paused: boolean }> = [];
  const revokedUrls: string[] = [];
  const postedBodies: Array<{ url: string; text: string }> = [];
  let abortedDuringFetch = false;

  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (init?.method === "GET" && url.endsWith("/api/tts")) {
      return new Response(
        JSON.stringify({
          available: false,
          provider: "elevenlabs",
          reason: "No free API entitlement",
        }),
        { status: 200 }
      );
    }
    if (init?.method === "GET" && url.endsWith("/api/tts/local")) {
      return new Response(
        JSON.stringify({
          available: true,
          provider: "piper_local",
          voiceLabel:
            "ULTRON Neural British Male (en_GB-northern_english_male-medium)",
        }),
        { status: 200 }
      );
    }
    const body = JSON.parse(String(init?.body || "{}"));
    postedBodies.push({ url, text: body.text });

    if (body.text.includes("ABORT_TEST")) {
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          abortedDuringFetch = true;
          const err = new Error("Aborted");
          err.name = "AbortError";
          reject(err);
        });
      });
    }

    return new Response(new Blob(["RIFF_WAV"], { type: "audio/wav" }), {
      status: 200,
    });
  };

  const env: VoiceEnvironment = {
    fetchFn: mockFetch,
    createObjectURL: () => `blob:mock-${createdAudios.length + 1}`,
    revokeObjectURL: (u) => {
      revokedUrls.push(u);
    },
    createAudio: (src: string) => {
      const player: AudioPlayerLike & { paused: boolean } = {
        volume: 1,
        src,
        paused: false,
        onplay: null,
        onended: null,
        onerror: null,
        play: async () => {
          player.onplay?.();
        },
        pause: () => {
          player.paused = true;
        },
      };
      createdAudios.push(player);
      return player;
    },
  };

  const engine = new UltronVoiceEngine({
    env,
    onSubmitTranscript: () => {},
  });

  await engine.refreshTtsProviders();
  assert.equal(engine.getSnapshot().activeTtsProvider, "piper_local");
  assert.equal(engine.getSnapshot().capabilities.synthesisSupported, true);

  engine.updateSettings({ speechEnabled: false });
  engine.auditionVoice("primary");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(engine.getSnapshot().state, "SPEAKING");
  assert.equal(postedBodies[0]?.url, "/api/tts/local");
  assert.equal(postedBodies[0]?.text, ULTRON_AUDITION_SCRIPTS.primary);
  assert.equal(createdAudios.length, 1);

  createdAudios[0].onended?.();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(engine.getSnapshot().state, "IDLE");
  assert.equal(revokedUrls.length, 1);

  // Verify stopSpeaking aborts an in-flight synthesis request
  engine.updateSettings({ speechEnabled: true });
  engine.speakResponse("ABORT_TEST interruption check.");
  await new Promise((r) => setTimeout(r, 10));
  engine.stopSpeaking();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(abortedDuringFetch, true);
  assert.equal(engine.getSnapshot().state, "IDLE");

  engine.dispose();
});

test("UltronVoiceEngine: falls back to browser speechSynthesis when local Piper POST fails", async () => {
  const spokenUtterances: SpeechSynthesisUtteranceLike[] = [];
  const synth: SpeechSynthesisLike = {
    speaking: false,
    getVoices: () => [
      {
        voiceURI: "en-gb-daniel",
        name: "Daniel",
        lang: "en-GB",
        default: true,
      },
    ],
    speak: (u) => {
      spokenUtterances.push(u);
      u.onstart?.();
    },
    cancel: () => {},
  };

  class MockUtterance implements SpeechSynthesisUtteranceLike {
    text: string;
    lang = "en-IN";
    rate = 1;
    volume = 1;
    pitch = 1;
    voice: unknown = null;
    onstart: (() => void) | null = null;
    onend: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(text = "") {
      this.text = text;
    }
  }

  const engine = new UltronVoiceEngine({
    env: {
      speechSynthesis: synth,
      SpeechSynthesisUtterance: MockUtterance,
      fetchFn: async (input, init) => {
        const url = String(input);
        if (init?.method === "GET" && url.endsWith("/api/tts")) {
          return new Response(JSON.stringify({ available: false }), {
            status: 200,
          });
        }
        if (init?.method === "GET" && url.endsWith("/api/tts/local")) {
          return new Response(JSON.stringify({ available: true }), {
            status: 200,
          });
        }
        return new Response(JSON.stringify({ error: "Piper failed" }), {
          status: 503,
        });
      },
      createAudio: () => ({
        volume: 1,
        src: "",
        onplay: null,
        onended: null,
        onerror: null,
        play: async () => {},
        pause: () => {},
      }),
    },
    onSubmitTranscript: () => {},
  });

  await engine.refreshTtsProviders();
  engine.speakResponse("Fallback verification, Sir.");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(spokenUtterances.length, 1);
  assert.equal(spokenUtterances[0].pitch, 0.85);
  engine.dispose();
});
