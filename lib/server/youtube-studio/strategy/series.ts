import crypto from "node:crypto";
import type { SeriesPerformanceReport } from "../feedback/types";
import { selectOptimalLanguage } from "../language";
import type { YouTubeStudioIntelligenceReport } from "../types";
import type {
  ContentIdea,
  IdeaStatus,
  SeriesEpisodeRecord,
  StorySeries,
} from "./types";
import { verifyStoryResearch } from "./verification";

export function createStarterSeries(now: Date): StorySeries {
  const iso = now.toISOString();
  return {
    id: "series-signal-zero",
    title: "Signal Zero: The Midnight Frequency",
    description:
      "A 4-part psychological sci-fi mystery following systems investigator Arav as he traces an impossible encrypted transmission beneath a sleeping city.",
    pillar: "serialized_fiction",
    characters: [
      {
        characterId: "arav_investigator",
        name: "Arav",
        role: "Protagonist / Systems Investigator",
        continuityNotes:
          "Cobalt trench coat, cyan rim lighting, calm analytical demeanor, investigates anomalies at night.",
      },
    ],
    continuityRules: [
      "Arav always wears the cobalt coat and carries his wrist telemetry beacon.",
      "Each episode picks up directly from the previous episode's unresolved frequency clue.",
      "Never resolve the central mystery before Episode 4.",
    ],
    overallArc:
      "Discovery of the rooftop signal -> Descending into the dark server corridor -> Decoding the lab archive -> Confronting the human origin of Signal Zero.",
    plannedEpisodeCount: 4,
    currentPlotPosition:
      "Episode 1 hook ready: Arav detects an impossible 3:00 AM transmission from an offline relay.",
    previousEpisodeSummary: null,
    unresolvedThreads: [
      "Who transmitted the 3:00 AM packet from a decommissioned tower?",
      "Why does the packet header match Arav's own discontinued project ID?",
    ],
    futureEpisodeOutlines: [
      {
        episodeNumber: 1,
        title: "Ep 1: The 3:00 AM Dead Tower",
        premise:
          "Arav intercepts a live encrypted pulse from a rooftop tower that was powered down three years ago.",
      },
      {
        episodeNumber: 2,
        title: "Ep 2: Corridor Seven",
        premise:
          "Following the signal underground, Arav discovers a cooling corridor still drawing power.",
      },
      {
        episodeNumber: 3,
        title: "Ep 3: The Mirror Signature",
        premise:
          "Inside the glowing lab, the archive reveals the transmission was pre-scheduled in Arav's own name.",
      },
      {
        episodeNumber: 4,
        title: "Ep 4: The Last Override",
        premise:
          "Arav must choose between erasing the archive or broadcasting the truth before dawn.",
      },
    ],
    episodes: [],
    createdAt: iso,
    updatedAt: iso,
  };
}

export function syncSeriesEpisodeStatus(
  seriesList: StorySeries[],
  idea: ContentIdea,
  newStatus: IdeaStatus,
  now: Date
): StorySeries[] {
  if (!idea.seriesId || !idea.episodeNumber) {
    return seriesList;
  }
  const iso = now.toISOString();
  const mappedStatus: SeriesEpisodeRecord["status"] =
    newStatus === "completed"
      ? "published"
      : newStatus === "approved"
        ? "approved"
        : newStatus === "rejected"
          ? "rejected"
          : "pending";

  return seriesList.map((series) => {
    if (series.id !== idea.seriesId) return series;

    const existingIdx = series.episodes.findIndex(
      (ep) => ep.episodeNumber === idea.episodeNumber || ep.ideaId === idea.id
    );
    const epRecord: SeriesEpisodeRecord = {
      episodeNumber: idea.episodeNumber!,
      ideaId: idea.id,
      title: idea.title,
      summary: idea.narrativeArc?.payoff || idea.concept,
      status: mappedStatus,
      cliffhangerHook: idea.isCliffhanger ? idea.endingNote : undefined,
      createdAt:
        existingIdx >= 0 ? series.episodes[existingIdx].createdAt : iso,
    };

    const nextEpisodes =
      existingIdx >= 0
        ? series.episodes.map((ep, idx) => (idx === existingIdx ? epRecord : ep))
        : [...series.episodes, epRecord].sort(
            (a, b) => a.episodeNumber - b.episodeNumber
          );

    const advancesContext =
      mappedStatus === "approved" || mappedStatus === "published";

    return {
      ...series,
      episodes: nextEpisodes,
      previousEpisodeSummary: advancesContext
        ? epRecord.summary
        : series.previousEpisodeSummary,
      currentPlotPosition: advancesContext
        ? `Episode ${epRecord.episodeNumber} (${mappedStatus}): ${epRecord.summary}`
        : series.currentPlotPosition,
      updatedAt: iso,
    };
  });
}

export function buildNextEpisodeIdea(params: {
  series: StorySeries;
  report: YouTubeStudioIntelligenceReport;
  existingIdeas: ContentIdea[];
  seriesReport?: SeriesPerformanceReport | null;
  now: Date;
}): { idea: ContentIdea; updatedSeries: StorySeries } {
  const { series, existingIdeas, seriesReport, now } = params;
  const iso = now.toISOString();

  // Never generate Part N+1 without inspecting existing episodes and plot state
  const nonRejectedEpisodes = series.episodes.filter(
    (ep) => ep.status !== "rejected"
  );
  const highestEp = nonRejectedEpisodes.reduce(
    (max, ep) => Math.max(max, ep.episodeNumber),
    0
  );
  const nextEpNumber = highestEp + 1;

  if (
    series.plannedEpisodeCount !== null &&
    nextEpNumber > series.plannedEpisodeCount
  ) {
    throw new Error(
      `Series "${series.title}" has already reached its planned ${series.plannedEpisodeCount}-episode arc.`
    );
  }

  const duplicateInIdeas = existingIdeas.some(
    (i) =>
      i.seriesId === series.id &&
      i.episodeNumber === nextEpNumber &&
      i.status !== "rejected"
  );
  if (duplicateInIdeas) {
    throw new Error(
      `Episode ${nextEpNumber} for series "${series.title}" already exists in the content plan.`
    );
  }

  if (nextEpNumber > 1 && !series.previousEpisodeSummary) {
    throw new Error(
      `Cannot generate Episode ${nextEpNumber} of "${series.title}" before Episode ${
        nextEpNumber - 1
      } context/summary is recorded.`
    );
  }

  const plannedOutline = series.futureEpisodeOutlines.find(
    (o) => o.episodeNumber === nextEpNumber
  );
  const title =
    plannedOutline?.title || `${series.title} — Episode ${nextEpNumber}`;
  const premise =
    plannedOutline?.premise ||
    `Continues directly from: ${
      series.previousEpisodeSummary || series.currentPlotPosition
    }`;

  const isFinalEpisode =
    series.plannedEpisodeCount !== null &&
    nextEpNumber === series.plannedEpisodeCount;
  const mainChar = series.characters[0]?.characterId || "arav_investigator";
  const thread =
    series.unresolvedThreads[0] || "The hidden origin of the signal.";

  const langStrategy = selectOptimalLanguage({
    topic: `${series.title} ${premise}`,
    format: "3d_animated_short",
    isExperiment: false,
  });

  const isHindi = langStrategy.narrationLanguage === "hindi";
  const openingHook =
    nextEpNumber === 1
      ? isHindi
        ? "रात के 3 बजे, एक बंद टावर से अचानक एक सिग्नल आया।"
        : "At 3:00 AM, a tower powered off three years ago just sent a live signal."
      : isHindi
        ? `पिछले भाग के ठीक बाद — ${series.previousEpisodeSummary}`
        : `Seconds after the last clue: ${series.previousEpisodeSummary}`;

  const endingNote = isFinalEpisode
    ? "Resolves the central mystery with a clean, earned payoff."
    : `Cliffhanger: ${thread}`;

  const verification = verifyStoryResearch({
    pillar: series.pillar,
    title,
    concept: premise,
    references: [],
    now,
  });

  const ideaId = `idea-ep-${series.id.slice(-6)}-${nextEpNumber}-${crypto
    .randomUUID()
    .slice(0, 4)}`;

  const idea: ContentIdea = {
    id: ideaId,
    title,
    concept: premise,
    topic: series.title,
    targetAudience: "Hindi & English story-driven Shorts viewers",
    format: "3d_animated_short",
    pillar: series.pillar,
    suggestedDurationSeconds: 45,
    creativeDirection: `Continuous serialized Short for ${series.title}. ${series.continuityRules[0] || ""}`,
    whySelected: `Advances "${series.title}" to Episode ${nextEpNumber} using saved continuity state.`,
    supportingEvidence: [
      `Plot state: ${series.currentPlotPosition}`,
      ...(series.previousEpisodeSummary
        ? [`Previous episode: ${series.previousEpisodeSummary}`]
        : []),
      ...(seriesReport
        ? [
            `Series telemetry: ${seriesReport.publishedCount} published episode(s), ${seriesReport.totalViews} total views, recommendation: ${seriesReport.recommendation} (${seriesReport.recommendationReason})`,
          ]
        : []),
    ],
    expectedDifficulty: "medium",
    confidenceScore: 0.78,
    potentialRisks: isFinalEpisode
      ? ["Must deliver satisfying resolution to all open threads."]
      : ["Cliffhanger must tie directly into the next episode outline."],
    priorityRank: 1,
    isExperiment: false,
    status: "planned",
    openingHook,
    curiosityGap: thread,
    narrativeArc: {
      beginning: openingHook,
      development: premise,
      payoff: endingNote,
    },
    emotionalProgression: ["intrigue", "tension", isFinalEpisode ? "catharsis" : "suspense"],
    storyOutline: [
      {
        sceneNumber: 1,
        title: "Cold Open Hook",
        beat: "hook",
        durationSeconds: 12,
        visualDirection: `${mainChar} reacts to the anomaly under cool cyan rim lighting.`,
        narrationDirection: "Low, measured suspenseful pacing.",
        emotionalTone: "intrigue",
        sfxCue: "riser",
        characterId: mainChar,
        characterAction: "protagonist_investigates",
        characterExpression: "curious",
        environmentSetting:
          nextEpNumber === 1 ? "midnight_city_rooftop" : "dark_server_corridor",
        cameraMovement: "dolly_push_in",
        transitionType: "iris_reveal",
      },
      {
        sceneNumber: 2,
        title: "Escalation",
        beat: "escalation",
        durationSeconds: 18,
        visualDirection: `${mainChar} moves forward as tension builds around the clue.`,
        narrationDirection: "Crisp revelation of the plot twist.",
        emotionalTone: "tension",
        sfxCue: "heartbeat",
        characterId: mainChar,
        characterAction: "walking",
        characterExpression: "focused",
        environmentSetting: "dark_server_corridor",
        cameraMovement: "tracking_shot",
        transitionType: "whip_pan",
      },
      {
        sceneNumber: 3,
        title: isFinalEpisode ? "Resolution" : "Episode Cliffhanger",
        beat: isFinalEpisode ? "payoff" : "cliffhanger",
        durationSeconds: 15,
        visualDirection: `${mainChar} uncovers the final truth in the glowing lab.`,
        narrationDirection: "Dramatic pause before final line.",
        emotionalTone: isFinalEpisode ? "catharsis" : "suspense",
        sfxCue: isFinalEpisode ? "chime" : "impact",
        characterId: mainChar,
        characterAction: "reveal_discovery",
        characterExpression: isFinalEpisode ? "confident" : "surprised",
        environmentSetting: "glowing_lab",
        cameraMovement: "dramatic_zoom_out",
        transitionType: "dip_to_black",
      },
    ],
    endingNote,
    naturalCta: isFinalEpisode
      ? "Which turning point surprised you most?"
      : `Part ${nextEpNumber + 1} picks up right from this moment.`,
    intendedViewerResponse: isFinalEpisode ? "satisfaction_and_discussion" : "curiosity_for_next_part",
    verification,
    seriesId: series.id,
    episodeNumber: nextEpNumber,
    isCliffhanger: !isFinalEpisode,
    createdAt: iso,
    updatedAt: iso,
    productionBrief: {
      originalConcept: premise,
      scriptRequirements: `Episode ${nextEpNumber} of ${series.title}. Continuity: ${series.continuityRules.join(" ")}`,
      sceneShotPlanRequirements: "3-beat 9:16 character story with continuous rig.",
      visualStyleDirection: "Layered 2.5D dark cinematic portrait animation.",
      narrationRequirements: `Language: ${langStrategy.narrationLanguage}. Suspenseful delivery.`,
      targetAspectRatio: "9:16",
      targetDurationSeconds: 45,
      subtitleRequirements: "Readable centered portrait UTF-8 subtitles.",
      assetRequirements: ["character_rig", "layered_environment", "sfx_cues"],
      qualityCriteria: ["1080x1920", "30fps", "motionDetected", "characterConsistencyValid"],
      languageStrategy: langStrategy,
    },
  };

  const newEpRecord: SeriesEpisodeRecord = {
    episodeNumber: nextEpNumber,
    ideaId,
    title,
    summary: premise,
    status: "pending",
    cliffhangerHook: isFinalEpisode ? undefined : endingNote,
    createdAt: iso,
  };

  const updatedSeries: StorySeries = {
    ...series,
    episodes: [...series.episodes, newEpRecord],
    updatedAt: iso,
  };

  return { idea, updatedSeries };
}
