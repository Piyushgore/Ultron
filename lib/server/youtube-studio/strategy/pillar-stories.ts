import type {
  ContentPillarId,
  ResearchReference,
  StorySceneOutline,
  StrategyFormatId,
} from "./types";

export interface PillarStorySeed {
  pillar: ContentPillarId;
  title: string;
  topic: string;
  concept: string;
  targetAudience: string;
  preferredFormat: StrategyFormatId;
  durationSeconds: number;
  openingHook: string;
  curiosityGap: string;
  narrativeArc: {
    beginning: string;
    development: string;
    payoff: string;
  };
  emotionalProgression: string[];
  endingNote: string;
  naturalCta: string;
  intendedViewerResponse: string;
  characterId: "arav_investigator" | "mira_analyst" | "kabir_architect";
  environmentSetting: string;
  references: ResearchReference[];
  scenes: StorySceneOutline[];
}

export const PILLAR_STORY_SEEDS: readonly PillarStorySeed[] = [
  // 1. Indian Mythology & Mahabharata
  {
    pillar: "indian_mythology",
    title: "Why Vidura Walked Away Before the Kurukshetra War",
    topic: "Mahabharata: Vidura's Dharma Dilemma",
    concept:
      "Traditional Mahabharata narratives record that Vidura broke his bow and refused to fight—revealing a profound moral dilemma between loyalty to a throne and loyalty to dharma.",
    targetAudience: "Indian mythology & philosophy Shorts viewers",
    preferredFormat: "animated_story",
    durationSeconds: 45,
    openingHook:
      "महाभारत के सबसे बुद्धिमान योद्धा ने युद्ध शुरू होने से पहले ही अपना धनुष क्यों तोड़ दिया?",
    curiosityGap:
      "Why did Hastinapura's wisest counselor refuse to take either side in the greatest war?",
    narrativeArc: {
      beginning:
        "On the eve of Kurukshetra, while warriors sharpen weapons, Vidura places his bow on the floor.",
      development:
        "Udyoga Parva traditions describe Vidura warning Dhritarashtra repeatedly; when war becomes inevitable, he chooses non-participation over fighting his own kin for an unjust cause.",
      payoff:
        "True strength in the Mahabharata tradition is not always lifting a weapon—sometimes it is refusing to validate adharma.",
    },
    emotionalProgression: ["curiosity", "moral_tension", "quiet_reverence"],
    endingNote:
      "Grounded in Udyoga Parva narrative traditions; regional tellings vary on exact dialogue.",
    naturalCta: "क्या आप विदुर के इस निर्णय से सहमत हैं?",
    intendedViewerResponse: "reflection_and_comment",
    characterId: "kabir_architect",
    environmentSetting: "ancient_library",
    references: [
      {
        title: "Mahabharata — Udyoga Parva (Vidura's Counsel & Abstention)",
        url: "https://sacred-texts.com/hin/m05/index.htm",
        sourceName: "Mahabharata Udyoga Parva (Ganguli / BORI Tradition)",
        verified: true,
        claimSummary:
          "Udyoga Parva records Vidura's ethical counsel to Dhritarashtra and his refusal to take up arms against Dharma.",
        evidenceStrength: "traditional_text",
      },
    ],
    scenes: [
      {
        sceneNumber: 1,
        title: "The Broken Bow",
        beat: "hook",
        durationSeconds: 12,
        visualDirection: "Candlelit ancient hall; protagonist lowers a bow calmly.",
        narrationDirection: "Deep, composed Hindi delivery with a 0.5s pause.",
        emotionalTone: "curiosity",
        sfxCue: "riser",
        characterId: "kabir_architect",
        characterAction: "protagonist_investigates",
        characterExpression: "concerned",
        environmentSetting: "ancient_library",
        cameraMovement: "dolly_push_in",
        transitionType: "iris_reveal",
      },
      {
        sceneNumber: 2,
        title: "The Moral Crossroads",
        beat: "escalation",
        durationSeconds: 18,
        visualDirection: "Shadows lengthen as Kabir turns toward the war map.",
        narrationDirection: "Measured intensity explaining Udyoga Parva context.",
        emotionalTone: "moral_tension",
        sfxCue: "whoosh",
        characterId: "kabir_architect",
        characterAction: "turning",
        characterExpression: "determined",
        environmentSetting: "ancient_library",
        cameraMovement: "pan_right",
        transitionType: "whip_pan",
      },
      {
        sceneNumber: 3,
        title: "Dharma Over Loyalty",
        beat: "payoff",
        durationSeconds: 15,
        visualDirection: "Warm amber key light as camera pulls back cleanly.",
        narrationDirection: "Calm philosophical closing.",
        emotionalTone: "quiet_reverence",
        sfxCue: "chime",
        characterId: "kabir_architect",
        characterAction: "character_explains",
        characterExpression: "confident",
        environmentSetting: "ancient_library",
        cameraMovement: "dramatic_zoom_out",
        transitionType: "dip_to_black",
      },
    ],
  },
  {
    pillar: "indian_mythology",
    title: "Barbarika's Three Arrows: The Warrior Krishna Asked to Wait",
    topic: "Mahabharata Folklore: Barbarika's Vow",
    concept:
      "In popular regional Mahabharata traditions (such as Skanda Purana and folk tellings), Barbarika vowed to always fight for the weaker side—creating a paradox.",
    targetAudience: "Indian mythology & storytelling viewers",
    preferredFormat: "animated_story",
    durationSeconds: 45,
    openingHook:
      "एक ऐसा योद्धा जिसके सिर्फ तीन बाण पूरा महाभारत युद्ध एक मिनट में खत्म कर सकते थे — फिर भी वह लड़ा नहीं।",
    curiosityGap:
      "Why would fighting for the weaker side guarantee the destruction of both armies?",
    narrativeArc: {
      beginning:
        "A young archer arrives at Kurukshetra carrying only three arrows.",
      development:
        "Regional traditions explain his vow to support whichever side is losing—meaning his power would endlessly flip sides until no warrior remained.",
      payoff:
        "Understanding the paradox, Barbarika sacrifices his participation and witnesses the entire war from a hilltop.",
    },
    emotionalProgression: ["wonder", "paradox", "awe"],
    endingNote:
      "Explicitly noted as a regional/Purana tradition rather than the BORI Critical Edition core.",
    naturalCta: "क्या आपने बर्बरीक की यह कथा पहले सुनी थी?",
    intendedViewerResponse: "awe_and_sharing",
    characterId: "kabir_architect",
    environmentSetting: "ancient_library",
    references: [
      {
        title: "Skanda Purana / Regional Mahabharata Tradition of Barbarika",
        url: "https://www.wisdomlib.org/hinduism/book/the-skanda-purana",
        sourceName: "Skanda Purana & Regional Tradition Archive",
        verified: true,
        claimSummary:
          "Barbarika's three-arrow vow appears in Skanda Purana and regional traditions, distinct from the BORI Critical Edition.",
        evidenceStrength: "traditional_text",
      },
    ],
    scenes: [
      {
        sceneNumber: 1,
        title: "Three Arrows",
        beat: "hook",
        durationSeconds: 13,
        visualDirection: "Kabir holds gaze on three glowing points in ancient chamber.",
        narrationDirection: "Intriguing opening pause.",
        emotionalTone: "wonder",
        sfxCue: "riser",
        characterId: "kabir_architect",
        characterAction: "pointing",
        characterExpression: "curious",
        environmentSetting: "ancient_library",
        cameraMovement: "dolly_push_in",
        transitionType: "iris_reveal",
      },
      {
        sceneNumber: 2,
        title: "The Endless Paradox",
        beat: "escalation",
        durationSeconds: 17,
        visualDirection: "Camera tracks Kabir pacing across the chamber.",
        narrationDirection: "Clear breakdown of the weaker-side paradox.",
        emotionalTone: "paradox",
        sfxCue: "whoosh",
        characterId: "kabir_architect",
        characterAction: "walking",
        characterExpression: "focused",
        environmentSetting: "ancient_library",
        cameraMovement: "tracking_shot",
        transitionType: "whip_pan",
      },
      {
        sceneNumber: 3,
        title: "Witness on the Hill",
        beat: "payoff",
        durationSeconds: 15,
        visualDirection: "Wide dramatic pull-out with warm rim light.",
        narrationDirection: "Reverent closing note citing regional tradition.",
        emotionalTone: "awe",
        sfxCue: "chime",
        characterId: "kabir_architect",
        characterAction: "reveal_discovery",
        characterExpression: "confident",
        environmentSetting: "ancient_library",
        cameraMovement: "dramatic_zoom_out",
        transitionType: "dip_to_black",
      },
    ],
  },
  // 2. Horror & Mystery
  {
    pillar: "horror_mystery",
    title: "The Last Floor on the Elevator Panel (Original Fiction)",
    topic: "Psychological Horror: Sub-Basement 9",
    concept:
      "An original psychological horror story: a night-shift engineer notices a building's elevator briefly pausing at a floor that does not exist on the blueprints.",
    targetAudience: "Horror & mystery fiction Shorts audience",
    preferredFormat: "3d_animated_short",
    durationSeconds: 45,
    openingHook:
      "रात 2:14 बजे लिफ्ट हर बार उस मंज़िल पर रुकती थी जो बिल्डिंग के नक्शे में थी ही नहीं।",
    curiosityGap:
      "Why does the elevator log show someone pressing 'Call' from inside an unbuilt floor?",
    narrativeArc: {
      beginning:
        "Mira checks the midnight elevator telemetry and spots a recurring stop below Basement 2.",
      development:
        "Descending into the dark corridor to inspect the shaft sensors, she hears footsteps matching her own pace—half a second late.",
      payoff:
        "The sensor wasn't malfunctioning; the shaft mirror calibration was hiding a sealed maintenance level.",
    },
    emotionalProgression: ["unease", "dread", "chilling_twist"],
    endingNote: "Original psychological horror fiction (clearly labeled).",
    naturalCta: "अगर आपकी लिफ्ट ऐसे रुके तो आप बाहर निकलेंगे या ऊपर जाएंगे?",
    intendedViewerResponse: "suspense_and_comments",
    characterId: "mira_analyst",
    environmentSetting: "dark_server_corridor",
    references: [],
    scenes: [
      {
        sceneNumber: 1,
        title: "2:14 AM Telemetry",
        beat: "hook",
        durationSeconds: 12,
        visualDirection: "Mira inspects flickering beacon in dark corridor.",
        narrationDirection: "Whispered urgency, tight pacing.",
        emotionalTone: "unease",
        sfxCue: "heartbeat",
        characterId: "mira_analyst",
        characterAction: "protagonist_investigates",
        characterExpression: "curious",
        environmentSetting: "dark_server_corridor",
        cameraMovement: "dolly_push_in",
        transitionType: "iris_reveal",
      },
      {
        sceneNumber: 2,
        title: "Echoing Footsteps",
        beat: "escalation",
        durationSeconds: 18,
        visualDirection: "Mira walks cautiously; warning beacon pulses behind her.",
        narrationDirection: "Rising tension with deliberate pauses.",
        emotionalTone: "dread",
        sfxCue: "footstep",
        characterId: "mira_analyst",
        characterAction: "walking",
        characterExpression: "concerned",
        environmentSetting: "stormy_street",
        cameraMovement: "tracking_shot",
        transitionType: "whip_pan",
      },
      {
        sceneNumber: 3,
        title: "Behind the Shaft",
        beat: "payoff",
        durationSeconds: 15,
        visualDirection: "Mira turns sharply in shock as light reveals the sealed door.",
        narrationDirection: "Sharp twist delivery.",
        emotionalTone: "chilling_twist",
        sfxCue: "impact",
        characterId: "mira_analyst",
        characterAction: "reacting",
        characterExpression: "surprised",
        environmentSetting: "dark_server_corridor",
        cameraMovement: "dramatic_zoom_out",
        transitionType: "dip_to_black",
      },
    ],
  },
  // 3. Unknown Facts (Verified)
  {
    pillar: "unknown_facts",
    title: "Why Voyager 1 Still Answers From 24 Billion Kilometers Away",
    topic: "Space Engineering: Deep Space Network",
    concept:
      "Verified NASA Deep Space Network engineering fact: Voyager 1's radio signal arrives at Earth with a fraction of a billionth of a watt yet remains decodable.",
    targetAudience: "Science & space curiosity viewers",
    preferredFormat: "3d_animated_short",
    durationSeconds: 40,
    openingHook:
      "वॉयेजर-1 का सिग्नल धरती तक पहुंचते-पहुंचते एक बल्ब की ताकत से अरबों गुना कमज़ोर हो जाता है — फिर भी NASA उसे कैसे सुनता है?",
    curiosityGap:
      "How do engineers decode a 20-watt radio whisper from beyond the heliosphere?",
    narrativeArc: {
      beginning:
        "Voyager 1 transmits with roughly the power of a refrigerator light bulb across interstellar space.",
      development:
        "NASA's 70-meter Deep Space Network dishes combine ultra-cold receivers and error-correcting codes to pull signal out of cosmic noise.",
      payoff:
        "Even a 45-year-old computer can still teach humanity about interstellar space when math and antenna physics work together.",
    },
    emotionalProgression: ["amazement", "curiosity", "wonder"],
    endingNote: "Verified against NASA JPL Voyager & Deep Space Network documentation.",
    naturalCta: "अंतरिक्ष का कौन सा तथ्य आपको सबसे ज्यादा हैरान करता है?",
    intendedViewerResponse: "learning_and_saves",
    characterId: "arav_investigator",
    environmentSetting: "glowing_lab",
    references: [
      {
        title: "NASA Jet Propulsion Laboratory — Voyager Mission Status",
        url: "https://science.nasa.gov/mission/voyager/",
        sourceName: "NASA Science / JPL",
        publishedDate: "2024",
        verified: true,
        claimSummary:
          "Voyager 1 communicates via NASA's Deep Space Network across >24 billion km using ~20W transmitters and 70m dishes.",
        evidenceStrength: "primary",
      },
    ],
    scenes: [
      {
        sceneNumber: 1,
        title: "The Interstellar Whisper",
        beat: "hook",
        durationSeconds: 12,
        visualDirection: "Arav examines floating data nodes in glowing lab.",
        narrationDirection: "Crisp, energetic opening.",
        emotionalTone: "amazement",
        sfxCue: "data_blip",
        characterId: "arav_investigator",
        characterAction: "protagonist_investigates",
        characterExpression: "curious",
        environmentSetting: "glowing_lab",
        cameraMovement: "dolly_push_in",
        transitionType: "iris_reveal",
      },
      {
        sceneNumber: 2,
        title: "70-Meter Ears",
        beat: "escalation",
        durationSeconds: 16,
        visualDirection: "Arav explains signal extraction beside hologram console.",
        narrationDirection: "Clear technical explanation in natural Hindi.",
        emotionalTone: "curiosity",
        sfxCue: "whoosh",
        characterId: "arav_investigator",
        characterAction: "character_explains",
        characterExpression: "focused",
        environmentSetting: "midnight_city_rooftop",
        cameraMovement: "pan_right",
        transitionType: "whip_pan",
      },
      {
        sceneNumber: 3,
        title: "Still Listening",
        beat: "payoff",
        durationSeconds: 12,
        visualDirection: "Arav points skyward as camera zooms out.",
        narrationDirection: "Inspiring closing line.",
        emotionalTone: "wonder",
        sfxCue: "chime",
        characterId: "arav_investigator",
        characterAction: "reveal_discovery",
        characterExpression: "confident",
        environmentSetting: "glowing_lab",
        cameraMovement: "dramatic_zoom_out",
        transitionType: "dip_to_black",
      },
    ],
  },
  // 4. Real-Life Stories (Verified)
  {
    pillar: "real_life_stories",
    title: "The 17-Minute Apollo 12 Lightning Strike That Almost Ended the Mission",
    topic: "Historical Survival: Apollo 12 'SCE to Aux'",
    concept:
      "Verified 1969 NASA historical incident: 36.5 seconds after liftoff, Apollo 12 was struck by lightning twice, knocking out telemetry until flight controller John Aaron called 'Try SCE to Aux'.",
    targetAudience: "History & real-life crisis stories audience",
    preferredFormat: "cinematic_documentary",
    durationSeconds: 45,
    openingHook:
      "लॉन्च के सिर्फ 36 सेकंड बाद अपोलो-12 पर दो बार बिजली गिरी — पूरा कॉकपिट बंद होने वाला था, लेकिन 3 शब्दों ने मिशन बचा लिया।",
    curiosityGap:
      "What did 'SCE to Aux' mean, and why did only one engineer in Mission Control remember it?",
    narrativeArc: {
      beginning:
        "Apollo 12 launches into rain clouds and is struck by lightning twice within 52 seconds, scrambling every instrument.",
      development:
        "Flight controller John Aaron recalls a simulation test from a year earlier and calls 'Flight, try SCE to Aux'.",
      payoff:
        "Astronaut Alan Bean flips the obscure switch, telemetry snaps back, and Apollo 12 lands safely on the Moon.",
    },
    emotionalProgression: ["alarm", "focus", "triumph"],
    endingNote: "Verified against NASA Apollo 12 Flight Journal historical records.",
    naturalCta: "मुश्किल वक्त में शांत दिमाग कितना बड़ा फर्क लाता है?",
    intendedViewerResponse: "inspiration_and_respect",
    characterId: "arav_investigator",
    environmentSetting: "stormy_street",
    references: [
      {
        title: "NASA Apollo 12 Flight Journal — Launch and Lightning Strike",
        url: "https://www.nasa.gov/history/alsj/a12/a12.html",
        sourceName: "NASA History / Apollo Lunar Surface Journal",
        publishedDate: "1969",
        verified: true,
        claimSummary:
          "Apollo 12 experienced two lightning strikes at 36.5s and 52s after launch; John Aaron's 'SCE to Aux' command restored telemetry.",
        evidenceStrength: "primary",
      },
    ],
    scenes: [
      {
        sceneNumber: 1,
        title: "36.5 Seconds After Liftoff",
        beat: "hook",
        durationSeconds: 13,
        visualDirection: "Stormy sky, rain streaks, Arav looks up startled.",
        narrationDirection: "Urgent, dramatic opening.",
        emotionalTone: "alarm",
        sfxCue: "thunder",
        characterId: "arav_investigator",
        characterAction: "reacting",
        characterExpression: "surprised",
        environmentSetting: "stormy_street",
        cameraMovement: "dolly_push_in",
        transitionType: "iris_reveal",
      },
      {
        sceneNumber: 2,
        title: "The Obscure Switch",
        beat: "escalation",
        durationSeconds: 18,
        visualDirection: "Dark server/control corridor; Arav points to console.",
        narrationDirection: "Focused tension.",
        emotionalTone: "focus",
        sfxCue: "data_blip",
        characterId: "arav_investigator",
        characterAction: "pointing",
        characterExpression: "determined",
        environmentSetting: "dark_server_corridor",
        cameraMovement: "pan_right",
        transitionType: "whip_pan",
      },
      {
        sceneNumber: 3,
        title: "Telemetry Restored",
        beat: "payoff",
        durationSeconds: 14,
        visualDirection: "Glowing lab illuminates as Arav stands confident.",
        narrationDirection: "Triumphant resolution.",
        emotionalTone: "triumph",
        sfxCue: "chime",
        characterId: "arav_investigator",
        characterAction: "reveal_discovery",
        characterExpression: "confident",
        environmentSetting: "glowing_lab",
        cameraMovement: "dramatic_zoom_out",
        transitionType: "dip_to_black",
      },
    ],
  },
];
