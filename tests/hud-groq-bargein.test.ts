import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { classifyHeavyOperation } from "../lib/client/ai/heavy-op";
import {
  DEFAULT_HUD_PREFERENCE,
  HUD_THEMES,
  loadHudThemePreference,
  resolveEffectiveHudColors,
  saveHudThemePreference,
  type HudThemeId,
} from "../lib/client/theme/hud-theme";
import {
  computeRmsFromTimeDomain,
  extractWaveformBars,
} from "../lib/client/voice/audio-meter";
import { resolveCoreVisualProfile, type CoreState } from "../components/UltronCore";
import { callGroqToolTurn } from "../lib/server/ai/groq-provider";
import { resolveProviderOrder } from "../lib/server/ai/router";

test("Theme persistence supports all 5 themes and 3 presets, and Crimson Red keeps heavy-op distinguishable", () => {
  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
  };

  assert.deepEqual(loadHudThemePreference(mockStorage), DEFAULT_HUD_PREFERENCE);

  const themes: HudThemeId[] = [
    "arc_cyan",
    "deep_blue",
    "amber",
    "mono",
    "crimson_red",
  ];
  for (const themeId of themes) {
    assert.ok(HUD_THEMES[themeId]);
    saveHudThemePreference({ themeId, presetId: "night_ops" }, mockStorage);
    const loaded = loadHudThemePreference(mockStorage);
    assert.equal(loaded.themeId, themeId);
    assert.equal(loaded.presetId, "night_ops");
  }

  const crimsonNormal = resolveEffectiveHudColors(
    { themeId: "crimson_red", presetId: "arc_reactor" },
    { heavyOperation: false }
  );
  const crimsonHeavy = resolveEffectiveHudColors(
    { themeId: "crimson_red", presetId: "arc_reactor" },
    { heavyOperation: true }
  );
  assert.equal(crimsonNormal.isHeavyOverdrive, false);
  assert.equal(crimsonNormal.activeHex, "#ff3046");
  assert.equal(crimsonHeavy.isHeavyOverdrive, true);
  assert.equal(crimsonHeavy.isCrimsonHeavyBoost, true);
  assert.equal(crimsonHeavy.activeHex, "#ff0f2b");

  // Invalid stored JSON falls back safely to Arc Cyan default
  mockStorage.setItem("ultron_hud_theme_v1", "{bad json");
  assert.deepEqual(loadHudThemePreference(mockStorage), DEFAULT_HUD_PREFERENCE);
});

test("All 8 live core visual states and real audio waveform activation/shutdown behave deterministically", () => {
  const states: CoreState[] = [
    "idle",
    "listening",
    "thinking",
    "executing",
    "speaking",
    "completed",
    "warning",
    "heavy",
  ];
  const labels = states.map((state) =>
    resolveCoreVisualProfile({ state, audioLevel: 0.5 }).label
  );
  assert.equal(new Set(labels).size, 8);

  // Silent time-domain buffer (all 128) must produce 0 RMS and flat bars
  const silent = new Uint8Array(128).fill(128);
  assert.equal(computeRmsFromTimeDomain(silent), 0);
  assert.deepEqual(
    extractWaveformBars(silent, 8),
    [0, 0, 0, 0, 0, 0, 0, 0]
  );

  // Active audio buffer must produce non-zero RMS and bars
  const active = new Uint8Array(128);
  for (let i = 0; i < active.length; i++) {
    active[i] = i % 2 === 0 ? 180 : 76;
  }
  const rms = computeRmsFromTimeDomain(active);
  assert.ok(rms > 0.2);
  const bars = extractWaveformBars(active, 8, rms);
  assert.ok(bars.every((b) => b > 0));
});

test("Heavy-operation classifier uses explicit task metadata rather than ordinary chat", () => {
  assert.equal(
    classifyHeavyOperation({ message: "Hello Ultron, what time is it?" }).isHeavy,
    false
  );
  assert.equal(
    classifyHeavyOperation({ activeVideoJobs: 1 }).kind,
    "video_rendering"
  );
  assert.equal(
    classifyHeavyOperation({ isScanningDoc: true, docMimeType: "application/pdf" })
      .kind,
    "document_ocr"
  );
  assert.equal(
    classifyHeavyOperation({ stepsExecuted: 3 }).kind,
    "multi_step_orchestration"
  );
});

test("Groq provider modes (groq_primary, gemini_primary, groq_only, gemini_only) and sequential tool calling", async () => {
  assert.deepEqual(
    resolveProviderOrder("chat", {
      providerMode: "groq_primary",
      hasGroqKey: true,
      hasGeminiKey: true,
    }),
    ["groq", "gemini"]
  );
  assert.deepEqual(
    resolveProviderOrder("chat", {
      providerMode: "gemini_primary",
      hasGroqKey: true,
      hasGeminiKey: true,
    }),
    ["gemini", "groq"]
  );
  assert.deepEqual(
    resolveProviderOrder("chat", {
      providerMode: "groq_only",
      hasGroqKey: true,
      hasGeminiKey: true,
    }),
    ["groq"]
  );
  assert.deepEqual(
    resolveProviderOrder("chat", {
      providerMode: "gemini_only",
      hasGroqKey: true,
      hasGeminiKey: true,
    }),
    ["gemini"]
  );
  assert.throws(
    () =>
      resolveProviderOrder("chat", {
        providerMode: "groq_only",
        hasGroqKey: false,
        hasGeminiKey: true,
      }),
    /GROQ_API_KEY is required/
  );

  let sentPayload: Record<string, unknown> = {};
  const mockFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    sentPayload = JSON.parse(String(init?.body || "{}"));
    return new Response(
      JSON.stringify({
        model: "openai/gpt-oss-120b",
        choices: [
          {
            message: {
              role: "assistant",
              content: null,
              tool_calls: [
                {
                  id: "tc_1",
                  function: {
                    name: "calendar_list",
                    arguments: '{"date":"2027-01-01"}',
                  },
                },
              ],
            },
          },
        ],
      }),
      { status: 200 }
    );
  }) as typeof fetch;

  const res = await callGroqToolTurn({
    apiKey: "gsk_test",
    messages: [{ role: "user", content: "Check my calendar." }],
    tools: [
      {
        name: "calendar_list",
        description: "List calendar events",
        parameters: { type: "object", properties: {} },
      },
    ],
    fetchImpl: mockFetch,
  });

  assert.equal(sentPayload.parallel_tool_calls, false);
  assert.equal(res.toolCalls.length, 1);
  assert.equal(res.toolCalls[0].name, "calendar_list");
  assert.deepEqual(res.toolCalls[0].args, { date: "2027-01-01" });
});

test("VoIP WebRTC host peer triggers barge-in callback and stops playback on sustained incoming speech RTP", async () => {
  const webrtcHostUrl = pathToFileURL(
    path.resolve(process.cwd(), "voip-server/webrtc-host.mjs")
  ).href;
  const dynamicImport = new Function("u", "return import(u)") as (
    u: string
  ) => Promise<typeof import("../voip-server/webrtc-host.mjs")>;
  const { UltronWebRtcHostPeer } = await dynamicImport(webrtcHostUrl);
  let bargeInTriggered = false;
  const holder: {
    fn: ((rtp: { payload: Uint8Array; header?: { payloadType?: number } }) => void) | null;
  } = { fn: null };

  const peer = new UltronWebRtcHostPeer({
    callId: "call-bargein-test",
    onBargeIn: () => {
      bargeInTriggered = true;
    },
  });

  // Simulate ontrack attachment with mock track
  peer.pc.ontrack?.({
    track: {
      kind: "audio",
      onReceiveRtp: {
        subscribe: (fn: (rtp: { payload: Uint8Array; header?: { payloadType?: number } }) => void) => {
          holder.fn = fn;
        },
      },
    } as never,
  } as never);

  peer.isPlayingAudio = true;
  const loudMulaw = new Uint8Array(160).fill(0x10); // high magnitude PCMU
  for (let i = 0; i < 6; i++) {
    holder.fn?.({ payload: loudMulaw, header: { payloadType: 0 } });
  }

  assert.equal(bargeInTriggered, true);
  assert.equal(peer.isPlayingAudio, false);
  await peer.close();
});
