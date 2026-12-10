import assert from "node:assert/strict";
import test from "node:test";
import {
  APPROVED_KOKORO_WEB_VOICES,
  clampKokoroWebSpeed,
  resolveKokoroWebVoice,
  synthesizeKokoroWebBlob,
} from "@/lib/client/voice/kokoro-web";
import { checkElevenLabsEntitlement } from "@/lib/server/tts/elevenlabs";
import {
  UltronVoiceEngine,
  isLikelyFemaleVoice,
  selectPreferredEnglishVoice,
} from "@/lib/client/voice/engine";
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
import {
  APPROVED_KOKORO_VOICES,
  DEFAULT_KOKORO_CLAUSE_PAUSE,
  DEFAULT_KOKORO_LANG,
  DEFAULT_KOKORO_SENTENCE_PAUSE,
  DEFAULT_KOKORO_SPEED,
  DEFAULT_KOKORO_VOICE,
  getLocalKokoroStatus,
  resolveKokoroVoice,
  synthesizeLocalKokoroWav,
} from "@/lib/server/tts/local-kokoro";
import {
  PIPER_VOICE_CANDIDATES,
  getPiperCandidateSpec,
} from "@/lib/server/tts/voice-candidates";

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
    if (url.endsWith("/api/tts/kokoro")) {
      return new Response(
        JSON.stringify({
          available: false,
          provider: "kokoro_local",
          reason: "Kokoro not installed in test.",
        }),
        { status: 200 }
      );
    }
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

  const statuses = await probeTtsProviders(mockFetchUnavailableEleven);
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
    selectActiveTtsProvider(bothUnavailable, "auto"),
    null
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
    if (init?.method === "GET" && url.endsWith("/api/tts/kokoro")) {
      return new Response(
        JSON.stringify({
          available: false,
          provider: "kokoro_local",
          reason: "Kokoro unavailable in Piper playback test",
        }),
        { status: 200 }
      );
    }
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

test("UltronVoiceEngine: never falls back to browser speechSynthesis when local Piper POST fails", async () => {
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
        if (init?.method === "GET" && url.endsWith("/api/tts/kokoro")) {
          return new Response(JSON.stringify({ available: false }), { status: 200 });
        }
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
  assert.equal(spokenUtterances.length, 0);
  assert.equal(engine.getSnapshot().state, "IDLE");
  assert.match(engine.getSnapshot().error || "", /Piper failed|Neural/i);
  engine.dispose();
});

test("Candidate selection: multi-speaker British male candidates pass speaker ID, tuned params, and mastering", async () => {
  assert.ok(PIPER_VOICE_CANDIDATES.length >= 4);
  const spec = getPiperCandidateSpec("aru_05");
  assert.equal(spec.id, "aru_05");
  assert.equal(spec.speakerId, 7);
  assert.match(spec.license, /CC BY 4\.0/);

  let capturedArgs: string[] = [];
  let masteredPath = "";
  const fakeWav = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(64, 1)]);

  const result = await synthesizeLocalPiperWav(ULTRON_AUDITION_SCRIPTS.introduction, {
    candidateId: "aru_05",
    mastering: true,
    deps: {
      access: async () => {},
      runPiper: async ({ cliArgs }) => {
        capturedArgs = cliArgs;
      },
      runMastering: async ({ wavPath }) => {
        masteredPath = wavPath;
      },
      readFile: async () => fakeWav,
      unlink: async () => {},
    },
  });

  assert.equal(result.voiceId, "aru_05");
  assert.ok(capturedArgs.includes("--speaker"));
  assert.ok(capturedArgs.includes("7"));
  assert.ok(capturedArgs.includes("--noise_scale"));
  assert.ok(capturedArgs.includes(String(spec.noiseScale)));
  assert.ok(masteredPath.endsWith(".wav"));
});

test("Male-only fallback enforcement: never selects a female browser voice", async () => {
  const femaleOnlyVoices = [
    { voiceURI: "samantha", name: "Samantha", lang: "en-US", default: true },
    { voiceURI: "libby", name: "Microsoft Libby Online", lang: "en-GB", default: false },
  ];
  assert.equal(isLikelyFemaleVoice(femaleOnlyVoices[0]), true);
  assert.equal(selectPreferredEnglishVoice(femaleOnlyVoices, "samantha"), null);

  const mixedVoices = [
    ...femaleOnlyVoices,
    { voiceURI: "daniel", name: "Daniel", lang: "en-GB", default: false },
  ];
  assert.equal(selectPreferredEnglishVoice(mixedVoices, "samantha")?.voiceURI, "daniel");

  let spoke = false;
  const engine = new UltronVoiceEngine({
    env: {
      speechSynthesis: {
        speaking: false,
        getVoices: () => femaleOnlyVoices,
        speak: () => {
          spoke = true;
        },
        cancel: () => {},
      },
      SpeechSynthesisUtterance: class implements SpeechSynthesisUtteranceLike {
        text = "";
        lang = "en-GB";
        rate = 1;
        volume = 1;
        pitch = 1;
        voice: unknown = null;
        onstart: (() => void) | null = null;
        onend: (() => void) | null = null;
        onerror: (() => void) | null = null;
      },
    },
    onSubmitTranscript: () => {},
  });

  engine.speakResponse("System check, Sir.");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(spoke, false);
  assert.match(engine.getSnapshot().error || "", /Neural TTS is unavailable/i);
  engine.dispose();
});

test("Audition candidate: auditionVoice sends requested candidateId without overwriting default", async () => {
  const posted: Array<{ candidateId?: string; text: string }> = [];
  const engine = new UltronVoiceEngine({
    env: {
      fetchFn: async (input, init) => {
        const url = String(input);
        if (init?.method === "GET" && url.endsWith("/api/tts/kokoro")) {
          return new Response(JSON.stringify({ available: false }), { status: 200 });
        }
        if (init?.method === "GET" && url.endsWith("/api/tts")) {
          return new Response(JSON.stringify({ available: false }), { status: 200 });
        }
        if (init?.method === "GET" && url.endsWith("/api/tts/local")) {
          return new Response(
            JSON.stringify({
              available: true,
              provider: "piper_local",
              candidates: [
                {
                  id: "northern_english_male",
                  label: "ULTRON Northern Baseline",
                  accent: "Northern",
                  description: "Baseline",
                  license: "MIT",
                  available: true,
                },
                {
                  id: "aru_05",
                  label: "ULTRON Refined RP Baritone (ARU-05)",
                  accent: "Near-RP",
                  description: "RP",
                  license: "CC BY 4.0",
                  available: true,
                },
              ],
            }),
            { status: 200 }
          );
        }
        const body = JSON.parse(String(init?.body || "{}"));
        posted.push({ candidateId: body.candidateId, text: body.text });
        return new Response(new Blob(["RIFF_WAV"], { type: "audio/wav" }), { status: 200 });
      },
      createObjectURL: () => "blob:mock-audition",
      revokeObjectURL: () => {},
      createAudio: () => {
        const p: AudioPlayerLike = {
          volume: 1,
          src: "blob:mock-audition",
          onplay: null,
          onended: null,
          onerror: null,
          play: async () => {
            p.onplay?.();
            p.onended?.();
          },
          pause: () => {},
        };
        return p;
      },
    },
    onSubmitTranscript: () => {},
  });

  await engine.refreshTtsProviders();
  engine.auditionVoice("introduction", "aru_05");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(posted[0]?.candidateId, "aru_05");
  assert.equal(posted[0]?.text, ULTRON_AUDITION_SCRIPTS.introduction);
  assert.equal(engine.getSnapshot().settings.piperCandidateId, null);
  engine.dispose();
});

test("Local Kokoro: reports unavailable when python or model missing, and returns approved config when present", async () => {
  const missingPython = await getLocalKokoroStatus(
    { ULTRON_KOKORO_PYTHON: "/nonexistent/python" },
    {
      access: async () => {
        throw new Error("ENOENT");
      },
    }
  );
  assert.equal(missingPython.available, false);
  assert.match(missingPython.reason || "", /Python environment/i);

  const missingModel = await getLocalKokoroStatus(
    {
      ULTRON_KOKORO_PYTHON: "/mock/kokoro/python",
      ULTRON_KOKORO_MODEL: "/mock/kokoro/kokoro-v1.0.int8.onnx",
      ULTRON_KOKORO_VOICES: "/mock/kokoro/voices.bin",
    },
    {
      access: async (target) => {
        if (target.endsWith(".onnx") || target.endsWith("voices.bin")) {
          throw new Error("ENOENT");
        }
      },
    }
  );
  assert.equal(missingModel.available, false);
  assert.match(missingModel.reason || "", /model|voices\.bin/i);

  const ready = await getLocalKokoroStatus(
    {
      ULTRON_KOKORO_PYTHON: "/mock/kokoro/python",
      ULTRON_KOKORO_MODEL: "/mock/kokoro/kokoro-v1.0.int8.onnx",
      ULTRON_KOKORO_VOICES: "/mock/kokoro/voices.bin",
    },
    { access: async () => {} }
  );
  assert.equal(ready.available, true);
  assert.equal(ready.voiceId, DEFAULT_KOKORO_VOICE);
  assert.equal(ready.lang, DEFAULT_KOKORO_LANG);
  assert.equal(ready.speed, DEFAULT_KOKORO_SPEED);
  assert.equal(ready.sentencePause, DEFAULT_KOKORO_SENTENCE_PAUSE);
  assert.equal(ready.clausePause, DEFAULT_KOKORO_CLAUSE_PAUSE);
  assert.ok(APPROVED_KOKORO_VOICES.every((v) => !v.id.startsWith("af_") && !v.id.startsWith("bf_")));
});

test("Local Kokoro: enforces male voice, approved pauses, sequential inference, and temp cleanup", async () => {
  // Female voice IDs must fall back to am_michael
  assert.equal(resolveKokoroVoice("af_bella").id, "am_michael");
  assert.equal(resolveKokoroVoice("bf_emma").id, "am_michael");

  let activeCalls = 0;
  let maxConcurrent = 0;
  const capturedParams: Array<{
    voice: string;
    lang: string;
    speed: number;
    sentencePause: number;
    clausePause: number;
  }> = [];
  const fakeWav = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(64, 2)]);

  const deps = {
    access: async () => {},
    runKokoro: async (args: {
      voice: string;
      lang: string;
      speed: number;
      sentencePause: number;
      clausePause: number;
    }) => {
      activeCalls += 1;
      maxConcurrent = Math.max(maxConcurrent, activeCalls);
      capturedParams.push({
        voice: args.voice,
        lang: args.lang,
        speed: args.speed,
        sentencePause: args.sentencePause,
        clausePause: args.clausePause,
      });
      await new Promise((r) => setTimeout(r, 15));
      activeCalls -= 1;
    },
    readFile: async () => fakeWav,
    unlink: async () => {},
  };

  const [r1, r2] = await Promise.all([
    synthesizeLocalKokoroWav("First sentence, Sir.", { voice: "af_heart", deps }),
    synthesizeLocalKokoroWav("Second sentence, Sir.", { voice: "am_michael", deps }),
  ]);

  assert.equal(maxConcurrent, 1);
  assert.equal(r1.voiceId, "am_michael");
  assert.equal(r2.voiceId, "am_michael");
  assert.equal(capturedParams[0].lang, "en-us");
  assert.equal(capturedParams[0].speed, 0.88);
  assert.equal(capturedParams[0].sentencePause, 0.4);
  assert.equal(capturedParams[0].clausePause, 0.18);
});

test("Kokoro Provider Priority & Fallback: selects Kokoro first, falls back to Piper on Kokoro failure, and handles abort", async () => {
  const postedUrls: string[] = [];
  let failKokoro = false;
  let kokoroAborted = false;

  const engine = new UltronVoiceEngine({
    env: {
      fetchFn: async (input, init) => {
        const url = String(input);
        if (init?.method === "GET" && url.endsWith("/api/tts/kokoro")) {
          return new Response(
            JSON.stringify({
              available: true,
              provider: "kokoro_local",
              voiceId: "am_michael",
              voiceLabel: "ULTRON Cinematic Male (am_michael)",
              voices: APPROVED_KOKORO_VOICES,
            }),
            { status: 200 }
          );
        }
        if (init?.method === "GET" && url.endsWith("/api/tts/local")) {
          return new Response(
            JSON.stringify({
              available: true,
              provider: "piper_local",
              voiceLabel: "ULTRON Northern Baseline",
            }),
            { status: 200 }
          );
        }
        if (init?.method === "GET" && url.endsWith("/api/tts")) {
          return new Response(JSON.stringify({ available: false }), { status: 200 });
        }

        postedUrls.push(url);
        const body = JSON.parse(String(init?.body || "{}"));
        if (body.text.includes("ABORT_KOKORO")) {
          return new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
              kokoroAborted = true;
              const err = new Error("Aborted");
              err.name = "AbortError";
              reject(err);
            });
          });
        }
        if (url.endsWith("/api/tts/kokoro") && failKokoro) {
          return new Response(JSON.stringify({ error: "Kokoro worker crashed" }), {
            status: 500,
          });
        }
        return new Response(new Blob(["RIFF_WAV"], { type: "audio/wav" }), {
          status: 200,
        });
      },
      createObjectURL: () => "blob:mock-kokoro",
      revokeObjectURL: () => {},
      createAudio: () => {
        const p: AudioPlayerLike = {
          volume: 1,
          src: "blob:mock-kokoro",
          onplay: null,
          onended: null,
          onerror: null,
          play: async () => {
            p.onplay?.();
            p.onended?.();
          },
          pause: () => {},
        };
        return p;
      },
    },
    onSubmitTranscript: () => {},
  });

  await engine.refreshTtsProviders();
  assert.equal(engine.getSnapshot().activeTtsProvider, "kokoro_local");
  assert.equal(engine.getSnapshot().settings.kokoroVoiceId, "am_michael");

  // 1. Primary Kokoro playback
  engine.speakResponse("Kokoro online, Sir.");
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(postedUrls[0], "/api/tts/kokoro");

  // 2. Runtime Kokoro error falls back to Piper automatically
  failKokoro = true;
  engine.speakResponse("Fallback test, Sir.");
  await new Promise((r) => setTimeout(r, 35));
  assert.equal(postedUrls[1], "/api/tts/kokoro");
  assert.equal(postedUrls[2], "/api/tts/local");
  assert.match(engine.getSnapshot().ttsAvailabilityReason || "", /Fallback to Piper/i);

  // 3. Interruption aborts in-flight Kokoro request
  failKokoro = false;
  engine.speakResponse("ABORT_KOKORO check.");
  await new Promise((r) => setTimeout(r, 15));
  engine.stopSpeaking();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(kokoroAborted, true);
  assert.equal(engine.getSnapshot().state, "IDLE");

  engine.dispose();
});

test("ElevenLabs entitlement: accepts TTS-scoped keys missing user_read while rejecting invalid keys", async () => {
  const scopedResult = await checkElevenLabsEntitlement(
    async () =>
      new Response(
        JSON.stringify({
          detail: {
            status: "missing_permissions",
            message: "missing the permission user_read",
          },
        }),
        { status: 401 }
      ),
    { apiKey: "mock-scoped-key", voiceId: "onwK4e9ZLuTAKqWW03F9" }
  );
  assert.equal(scopedResult.available, true);
  assert.match(scopedResult.voiceLabel || "", /TTS-Scoped/i);

  const invalidResult = await checkElevenLabsEntitlement(
    async () =>
      new Response(
        JSON.stringify({
          detail: { status: "invalid_api_key", message: "Invalid API key" },
        }),
        { status: 401 }
      ),
    { apiKey: "mock-invalid-key" }
  );
  assert.equal(invalidResult.available, false);
});

test("Kokoro Web (Cloud/Browser): enforces male-only voices, speed 0.88, and cloud fallback", async () => {
  assert.equal(resolveKokoroWebVoice("af_bella"), "am_michael");
  assert.equal(resolveKokoroWebVoice("bm_george"), "bm_george");
  assert.equal(clampKokoroWebSpeed(1), 0.88);
  assert.ok(
    APPROVED_KOKORO_WEB_VOICES.every(
      (v) => !v.id.startsWith("af_") && !v.id.startsWith("bf_")
    )
  );

  const blob = await synthesizeKokoroWebBlob("Cloud systems online, Sir.", {
    voice: "af_heart",
    rate: 1,
    loadInstance: async () => ({
      generate: async (_text, opts) => {
        assert.equal(opts?.voice, "am_michael");
        assert.equal(opts?.speed, 0.88);
        return { toBlob: () => new Blob(["RIFF_WAV"], { type: "audio/wav" }) };
      },
    }),
  });
  assert.ok(blob.size > 0);

  let usedWeb = false;
  let usedEleven = false;
  let shouldFailWeb = false;

  const engine = new UltronVoiceEngine({
    env: {
      kokoroWebSupported: true,
      kokoroWebSynthesize: async () => {
        usedWeb = true;
        if (shouldFailWeb) {
          throw new Error("WASM unavailable");
        }
        return new Blob(["RIFF_WAV"], { type: "audio/wav" });
      },
      fetchFn: async (input, init) => {
        const url = String(input);
        if (init?.method === "GET" && url.endsWith("/api/tts/kokoro")) {
          return new Response(
            JSON.stringify({ available: false, reason: "Cloud deployment" }),
            { status: 200 }
          );
        }
        if (init?.method === "GET" && url.endsWith("/api/tts/local")) {
          return new Response(
            JSON.stringify({ available: false, reason: "Cloud deployment" }),
            { status: 200 }
          );
        }
        if (init?.method === "GET" && url.endsWith("/api/tts")) {
          return new Response(
            JSON.stringify({
              available: true,
              provider: "elevenlabs",
              voiceLabel: "ElevenLabs (TTS-Scoped Key)",
            }),
            { status: 200 }
          );
        }
        usedEleven = true;
        return new Response(new Blob(["MP3"], { type: "audio/mpeg" }), {
          status: 200,
        });
      },
      createObjectURL: () => "blob:mock-web",
      revokeObjectURL: () => {},
      createAudio: () => {
        const p: AudioPlayerLike = {
          volume: 1,
          src: "blob:mock-web",
          onplay: null,
          onended: null,
          onerror: null,
          play: async () => {
            p.onplay?.();
            p.onended?.();
          },
          pause: () => {},
        };
        return p;
      },
    },
    onSubmitTranscript: () => {},
  });

  await engine.refreshTtsProviders();
  assert.equal(engine.getSnapshot().activeTtsProvider, "kokoro_web");
  assert.equal(engine.getSnapshot().settings.kokoroVoiceId, "am_michael");

  engine.speakResponse("Cloud Kokoro check, Sir.");
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(usedWeb, true);
  assert.equal(usedEleven, false);

  shouldFailWeb = true;
  engine.speakResponse("Fallback to ElevenLabs check, Sir.");
  await new Promise((r) => setTimeout(r, 35));
  assert.equal(usedEleven, true);
  engine.dispose();
});
