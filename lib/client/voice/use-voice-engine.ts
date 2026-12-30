"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { UltronVoiceEngine } from "./engine";
import type { VoiceEngineSnapshot, VoiceSettings } from "./types";

const INITIAL_SSR_SNAPSHOT: VoiceEngineSnapshot = {
  state: "IDLE",
  mode: "push_to_talk",
  continuousActive: false,
  micPermission: "unknown",
  interimTranscript: "",
  draftTranscript: "",
  error: null,
  capabilities: {
    recognitionSupported: false,
    synthesisSupported: false,
    getUserMediaSupported: false,
    speechMayUseVendorCloud: false,
  },
  voices: [],
  ttsProviders: [],
  kokoroVoices: [],
  piperCandidates: [],
  activeTtsProvider: null,
  activeTtsVoiceLabel: "Checking Voice Provider...",
  ttsAvailabilityReason: null,
  settings: {
    voiceURI: null,
    rate: 0.95,
    volume: 1,
    speechEnabled: true,
    interruptOnSpeech: true,
    lang: "en-IN",
    ttsProviderPreference: "auto",
    kokoroVoiceId: "am_michael",
    piperCandidateId: null,
    audioMastering: true,
  },
};

export function useVoiceEngine(params: {
  onSubmitTranscript: (text: string) => Promise<void> | void;
  initialSettings?: Partial<VoiceSettings>;
}) {
  const submitRef = useRef(params.onSubmitTranscript);
  const initialSettingsRef = useRef(params.initialSettings);
  useEffect(() => {
    submitRef.current = params.onSubmitTranscript;
  }, [params.onSubmitTranscript]);

  const engineRef = useRef<UltronVoiceEngine | null>(null);
  const [snapshot, setSnapshot] = useState<VoiceEngineSnapshot>(INITIAL_SSR_SNAPSHOT);

  useEffect(() => {
    const engine = new UltronVoiceEngine({
      onSubmitTranscript: (text) => submitRef.current(text),
      initialSettings: initialSettingsRef.current,
    });
    engineRef.current = engine;
    const unsub = engine.subscribe(setSnapshot);
    Promise.resolve().then(() => {
      setSnapshot(engine.getSnapshot());
      engine.refreshVoices();
      void engine.refreshTtsProviders();
    });

    const onPageHide = () => {
      engine.endConversation();
    };
    if (typeof window !== "undefined") {
      window.addEventListener("pagehide", onPageHide);
      window.addEventListener("beforeunload", onPageHide);
    }

    return () => {
      unsub();
      if (typeof window !== "undefined") {
        window.removeEventListener("pagehide", onPageHide);
        window.removeEventListener("beforeunload", onPageHide);
      }
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  const startPushToTalk = useCallback(
    () => engineRef.current?.startPushToTalk() ?? Promise.resolve(false),
    []
  );
  const stopPushToTalk = useCallback(
    () => engineRef.current?.stopPushToTalk(),
    []
  );
  const cancelPushToTalk = useCallback(
    () => engineRef.current?.cancelPushToTalk(),
    []
  );
  const setDraftTranscript = useCallback(
    (text: string) => engineRef.current?.setDraftTranscript(text),
    []
  );
  const submitPushToTalk = useCallback(
    (editedText?: string) =>
      engineRef.current?.submitPushToTalk(editedText) ?? Promise.resolve(false),
    []
  );
  const startContinuousSession = useCallback(
    () => engineRef.current?.startContinuousSession() ?? Promise.resolve(false),
    []
  );
  const endConversation = useCallback(
    () => engineRef.current?.endConversation(),
    []
  );
  const speakResponse = useCallback(
    (text: string) => engineRef.current?.speakResponse(text),
    []
  );
  const notifyChatFailed = useCallback(
    (err?: string) => engineRef.current?.notifyChatFailed(err),
    []
  );
  const stopSpeaking = useCallback(
    () => engineRef.current?.stopSpeaking(),
    []
  );
  const updateSettings = useCallback(
    (patch: Partial<VoiceSettings>) => engineRef.current?.updateSettings(patch),
    []
  );
  const auditionVoice = useCallback(
    (
      scriptType: "primary" | "warning" | "introduction" = "primary",
      candidateId?: string | null
    ) => engineRef.current?.auditionVoice(scriptType, candidateId),
    []
  );
  const refreshTtsProviders = useCallback(
    () => engineRef.current?.refreshTtsProviders() ?? Promise.resolve([]),
    []
  );

  return useMemo(
    () => ({
      snapshot,
      startPushToTalk,
      stopPushToTalk,
      cancelPushToTalk,
      setDraftTranscript,
      submitPushToTalk,
      startContinuousSession,
      endConversation,
      speakResponse,
      notifyChatFailed,
      stopSpeaking,
      updateSettings,
      auditionVoice,
      refreshTtsProviders,
    }),
    [
      snapshot,
      startPushToTalk,
      stopPushToTalk,
      cancelPushToTalk,
      setDraftTranscript,
      submitPushToTalk,
      startContinuousSession,
      endConversation,
      speakResponse,
      notifyChatFailed,
      stopSpeaking,
      updateSettings,
      auditionVoice,
      refreshTtsProviders,
    ]
  );
}
