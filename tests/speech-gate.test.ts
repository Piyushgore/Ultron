import assert from "node:assert/strict";
import test from "node:test";
import { UltronVoiceEngine } from "../lib/client/voice/engine";
import { shouldSpeakForTurn } from "../lib/client/voice/speech-gate";

test("shouldSpeakForTurn stays silent on normal typed messages", () => {
  assert.equal(
    shouldSpeakForTurn({
      viaVoice: false,
      continuousActive: false,
      userText: "summarize this PDF for me",
      muted: false,
    }),
    false
  );
});

test("shouldSpeakForTurn speaks when user speaks via mic or continuous mode", () => {
  assert.equal(
    shouldSpeakForTurn({
      viaVoice: true,
      continuousActive: false,
      userText: "what is on my calendar today",
      muted: false,
    }),
    true
  );
  assert.equal(
    shouldSpeakForTurn({
      viaVoice: false,
      continuousActive: true,
      userText: "anything else",
      muted: false,
    }),
    true
  );
});

test("shouldSpeakForTurn speaks when user says talk or hey ultron, unless muted", () => {
  assert.equal(
    shouldSpeakForTurn({
      viaVoice: false,
      continuousActive: false,
      userText: "Hey Ultron, give me a status update",
      muted: false,
    }),
    true
  );
  assert.equal(
    shouldSpeakForTurn({
      viaVoice: false,
      continuousActive: false,
      userText: "talk to me about today's plan",
      muted: false,
    }),
    true
  );
  assert.equal(
    shouldSpeakForTurn({
      viaVoice: true,
      continuousActive: true,
      userText: "Hey Ultron",
      muted: true,
    }),
    false
  );
});

test("UltronVoiceEngine.updateSettings does not emit on identical settings", () => {
  const engine = new UltronVoiceEngine({
    onSubmitTranscript: () => undefined,
    env: {
      fetchFn: async () =>
        ({
          ok: false,
          json: async () => ({}),
        }) as Response,
    },
  });
  let emissions = 0;
  const unsub = engine.subscribe(() => {
    emissions += 1;
  });

  // First identical update must not emit
  engine.updateSettings({ lang: "en-IN", speechEnabled: true });
  assert.equal(emissions, 0);

  // Genuine change must emit once, and repeating it must not emit again
  engine.updateSettings({ speechEnabled: false });
  assert.equal(emissions, 1);
  engine.updateSettings({ speechEnabled: false });
  assert.equal(emissions, 1);

  unsub();
  engine.dispose();
});
