import assert from "node:assert/strict";
import test from "node:test";
import { COMPUTER_UNAVAILABLE_RESPONSE } from "@/lib/server/ai/identity-protocol";
import {
  UltronVoiceEngine,
  detectVoiceCapabilities,
  selectPreferredEnglishVoice,
} from "@/lib/client/voice/engine";
import {
  isLikelySelfEcho,
  prepareSpokenText,
} from "@/lib/client/voice/speech-text";
import type {
  SpeechRecognitionLike,
  SpeechSynthesisLike,
  SpeechSynthesisUtteranceLike,
  SpeechSynthesisVoiceLike,
  VoiceEnvironment,
} from "@/lib/client/voice/types";

function createMockVoiceEnv(options?: {
  recognitionSupported?: boolean;
  synthesisSupported?: boolean;
  denyMic?: boolean;
}) {
  const recognitionSupported = options?.recognitionSupported ?? true;
  const synthesisSupported = options?.synthesisSupported ?? true;
  const denyMic = options?.denyMic ?? false;

  const createdRecognitions: Array<SpeechRecognitionLike & { started: boolean; aborted: boolean; stopped: boolean }> = [];
  const spokenUtterances: SpeechSynthesisUtteranceLike[] = [];
  const voicesChangedListeners = new Set<() => void>();
  let cancelCount = 0;
  let tracksStopped = 0;

  class MockRecognition implements SpeechRecognitionLike {
    continuous = false;
    interimResults = false;
    lang = "en-IN";
    onresult: SpeechRecognitionLike["onresult"] = null;
    onerror: SpeechRecognitionLike["onerror"] = null;
    onend: SpeechRecognitionLike["onend"] = null;
    started = false;
    aborted = false;
    stopped = false;
    start() {
      this.started = true;
    }
    stop() {
      this.stopped = true;
    }
    abort() {
      this.aborted = true;
    }
    constructor() {
      createdRecognitions.push(this);
    }
  }

  class MockUtterance implements SpeechSynthesisUtteranceLike {
    text: string;
    lang = "en-IN";
    rate = 1;
    volume = 1;
    pitch = 1;
    voice: unknown = null;
    onstart: (() => void) | null = null;
    onend: (() => void) | null = null;
    onerror: ((e?: unknown) => void) | null = null;
    constructor(text = "") {
      this.text = text;
    }
  }

  const voices: SpeechSynthesisVoiceLike[] = [
    { voiceURI: "v1", name: "Robot Default", lang: "de-DE", default: true },
    { voiceURI: "v2", name: "Google UK English Male", lang: "en-GB", default: false },
  ];

  const synth: SpeechSynthesisLike = {
    speaking: false,
    getVoices: () => voices,
    speak: (u) => {
      synth.speaking = true;
      spokenUtterances.push(u);
      u.onstart?.();
    },
    cancel: () => {
      cancelCount += 1;
      synth.speaking = false;
    },
    addEventListener: (type, fn) => {
      if (type === "voiceschanged") voicesChangedListeners.add(fn);
    },
    removeEventListener: (type, fn) => {
      if (type === "voiceschanged") voicesChangedListeners.delete(fn);
    },
  };

  const env: VoiceEnvironment = {
    ...(recognitionSupported ? { SpeechRecognition: MockRecognition } : {}),
    ...(synthesisSupported
      ? { speechSynthesis: synth, SpeechSynthesisUtterance: MockUtterance }
      : {}),
    mediaDevices: {
      getUserMedia: async () => {
        if (denyMic) throw new Error("NotAllowedError");
        return {
          getTracks: () => [{ stop: () => { tracksStopped += 1; } }],
        };
      },
    },
  };

  return {
    env,
    createdRecognitions,
    spokenUtterances,
    voicesChangedListeners,
    getCancelCount: () => cancelCount,
    getTracksStopped: () => tracksStopped,
  };
}

test("Feature detection handles supported, recognition-only, synthesis-only, and unsupported browsers", () => {
  const full = detectVoiceCapabilities(createMockVoiceEnv().env);
  assert.equal(full.recognitionSupported, true);
  assert.equal(full.synthesisSupported, true);
  assert.equal(full.speechMayUseVendorCloud, true);

  const noRec = detectVoiceCapabilities(
    createMockVoiceEnv({ recognitionSupported: false }).env
  );
  assert.equal(noRec.recognitionSupported, false);
  assert.equal(noRec.synthesisSupported, true);

  const none = detectVoiceCapabilities(
    createMockVoiceEnv({ recognitionSupported: false, synthesisSupported: false }).env
  );
  assert.equal(none.recognitionSupported, false);
  assert.equal(none.synthesisSupported, false);

  const engine = new UltronVoiceEngine({
    env: {},
    onSubmitTranscript: async () => undefined,
  });
  assert.equal(engine.getSnapshot().state, "UNSUPPORTED");
  engine.dispose();
});

test("No automatic mic startup or chat-history playback on initialization; permission granted/denied handled safely", async () => {
  const mock = createMockVoiceEnv();
  const engine = new UltronVoiceEngine({
    env: mock.env,
    onSubmitTranscript: async () => undefined,
  });

  // Never auto-starts mic or speaks history
  assert.equal(engine.getSnapshot().state, "IDLE");
  assert.equal(mock.createdRecognitions.length, 0);
  assert.equal(mock.spokenUtterances.length, 0);

  // Granted mic permission stops tracks immediately
  const ok = await engine.startPushToTalk();
  assert.equal(ok, true);
  assert.equal(mock.getTracksStopped(), 1);
  assert.equal(engine.getSnapshot().micPermission, "granted");
  assert.equal(engine.getSnapshot().state, "LISTENING");
  engine.dispose();

  // Denied mic permission transitions to ERROR and never loops
  const deniedMock = createMockVoiceEnv({ denyMic: true });
  const deniedEngine = new UltronVoiceEngine({
    env: deniedMock.env,
    onSubmitTranscript: async () => undefined,
  });
  const deniedOk = await deniedEngine.startPushToTalk();
  assert.equal(deniedOk, false);
  assert.equal(deniedEngine.getSnapshot().state, "ERROR");
  assert.equal(deniedEngine.getSnapshot().micPermission, "denied");
  deniedEngine.dispose();
});

test("Push-to-Talk handles partial/final results, editing, cancellation, and duplicate submission prevention", async () => {
  const mock = createMockVoiceEnv();
  const submitted: string[] = [];
  let now = 1_000_000;
  const engine = new UltronVoiceEngine({
    env: mock.env,
    onSubmitTranscript: async (text) => {
      submitted.push(text);
    },
    nowFn: () => now,
  });

  await engine.startPushToTalk();
  const rec = mock.createdRecognitions[0]!;
  assert.equal(rec.continuous, false);

  // Partial result
  rec.onresult?.({
    resultIndex: 0,
    results: { length: 1, 0: { isFinal: false, length: 1, 0: { transcript: "open" } } },
  });
  assert.equal(engine.getSnapshot().interimTranscript, "open");

  // Duplicate final result at same index is ignored
  rec.onresult?.({
    resultIndex: 0,
    results: { length: 1, 0: { isFinal: true, length: 1, 0: { transcript: "explain binary search" } } },
  });
  rec.onresult?.({
    resultIndex: 0,
    results: { length: 1, 0: { isFinal: true, length: 1, 0: { transcript: "explain binary search" } } },
  });
  assert.equal(engine.getSnapshot().draftTranscript, "explain binary search");

  // Stop listening & edit draft before submitting
  engine.stopPushToTalk();
  assert.equal(engine.getSnapshot().state, "IDLE");
  engine.setDraftTranscript("explain merge sort");
  await engine.submitPushToTalk();
  // Rapid duplicate submit blocked
  await engine.submitPushToTalk("explain merge sort");
  assert.deepEqual(submitted, ["explain merge sort"]);

  // Cancel Push-to-Talk clears draft
  now += 5_000;
  await engine.startPushToTalk();
  mock.createdRecognitions[1]!.onresult?.({
    resultIndex: 0,
    results: { length: 1, 0: { isFinal: true, length: 1, 0: { transcript: "discard me" } } },
  });
  engine.cancelPushToTalk();
  assert.equal(engine.getSnapshot().draftTranscript, "");
  assert.equal(engine.getSnapshot().state, "IDLE");

  engine.dispose();
});

test("Continuous conversation submits once, speaks response, resumes listening, and bounds unexpected restarts", async () => {
  const mock = createMockVoiceEnv();
  const submitted: string[] = [];
  let now = 2_000_000;
  const engine = new UltronVoiceEngine({
    env: mock.env,
    onSubmitTranscript: async (text) => {
      submitted.push(text);
    },
    nowFn: () => now,
  });

  const started = await engine.startContinuousSession();
  assert.equal(started, true);
  assert.equal(engine.getSnapshot().continuousActive, true);
  assert.equal(engine.getSnapshot().state, "LISTENING");

  const rec1 = mock.createdRecognitions[0]!;
  rec1.onresult?.({
    resultIndex: 0,
    results: { length: 1, 0: { isFinal: true, length: 1, 0: { transcript: "Good morning ULTRON" } } },
  });
  assert.deepEqual(submitted, ["Good morning ULTRON"]);
  assert.equal(engine.getSnapshot().state, "PROCESSING");

  // Speak completed response -> resumes listening on end
  engine.speakResponse("Good morning, Sir. All systems are nominal.");
  assert.equal(engine.getSnapshot().state, "SPEAKING");
  assert.equal(mock.spokenUtterances.length, 1);
  mock.spokenUtterances[0]!.onend?.();
  assert.equal(engine.getSnapshot().state, "LISTENING");

  // End conversation stops everything
  engine.endConversation();
  assert.equal(engine.getSnapshot().continuousActive, false);
  assert.equal(engine.getSnapshot().state, "IDLE");

  // Bounded restart on repeated network errors (never infinite loop)
  now += 20_000;
  await engine.startContinuousSession();
  for (let i = 0; i < 4; i++) {
    const activeRec = mock.createdRecognitions.at(-1);
    activeRec?.onerror?.({ error: "network" });
    await new Promise((r) => setTimeout(r, 270));
  }
  assert.equal(engine.getSnapshot().state, "ERROR");
  assert.equal(engine.getSnapshot().continuousActive, false);

  engine.dispose();
});

test("Interruption (barge-in) cancels speech while blocking self-echo feedback loops", async () => {
  const mock = createMockVoiceEnv();
  const submitted: string[] = [];
  const engine = new UltronVoiceEngine({
    env: mock.env,
    onSubmitTranscript: async (text) => {
      submitted.push(text);
    },
  });

  await engine.startContinuousSession();
  engine.speakResponse("Sir, your afternoon schedule is completely clear today.");
  assert.equal(engine.getSnapshot().state, "SPEAKING");

  const bargeInRec = mock.createdRecognitions.at(-1)!;
  // Self-echo should be ignored
  assert.equal(
    isLikelySelfEcho("afternoon schedule is completely clear", "Sir, your afternoon schedule is completely clear today."),
    true
  );
  bargeInRec.onresult?.({
    resultIndex: 0,
    results: {
      length: 1,
      0: { isFinal: true, length: 1, 0: { transcript: "afternoon schedule is completely clear" } },
    },
  });
  assert.equal(engine.getSnapshot().state, "SPEAKING");
  assert.deepEqual(submitted, []);

  // Genuine user interruption cancels synthesis and submits new command
  bargeInRec.onresult?.({
    resultIndex: 1,
    results: {
      length: 2,
      1: { isFinal: true, length: 1, 0: { transcript: "Wait, check my email instead" } },
    },
  });
  assert.ok(mock.getCancelCount() >= 2);
  assert.deepEqual(submitted, ["Wait, check my email instead"]);

  engine.stopSpeaking();
  engine.endConversation();
  engine.dispose();
});

test("Speech text preparation, voice selection, error fallback, and dispose cleanup preserve Identity Protocol truth", () => {
  // Preserves capability unavailability truth while stripping markdown/code/IDs
  const unavailableSpoken = prepareSpokenText(COMPUTER_UNAVAILABLE_RESPONSE);
  assert.equal(unavailableSpoken, COMPUTER_UNAVAILABLE_RESPONSE);

  const cleaned = prepareSpokenText(
    "## Summary\nHere is **your** code:\n```ts\nconst x = 1;\n```\nTask cu-1796824379344-df84fd87 [1] at https://example.com"
  );
  assert.doesNotMatch(cleaned, /```|const x|\*\*|cu-1796824379344/);
  assert.match(cleaned, /Summary/);
  assert.match(cleaned, /I have placed the code in the chat/);

  const mock = createMockVoiceEnv();
  const chosen = selectPreferredEnglishVoice(
    mock.env.speechSynthesis!.getVoices(),
    null
  );
  assert.equal(chosen?.voiceURI, "v2");

  const engine = new UltronVoiceEngine({
    env: mock.env,
    onSubmitTranscript: async () => undefined,
  });
  assert.equal(mock.voicesChangedListeners.size, 1);

  // Synthesis error fallback retains text and recovers cleanly
  engine.speakResponse("Hello Sir.");
  mock.spokenUtterances[0]!.onerror?.();
  assert.equal(engine.getSnapshot().state, "IDLE");
  assert.match(engine.getSnapshot().error || "", /Voice playback failed/);

  // Chat failure fallback speaks naturally and recovers
  engine.notifyChatFailed("Provider timeout");
  assert.match(mock.spokenUtterances[1]!.text, /Provider timeout/);

  // Dispose removes listeners and ignores stale callbacks
  engine.dispose();
  assert.equal(mock.voicesChangedListeners.size, 0);
  mock.spokenUtterances[1]!.onend?.();
});
