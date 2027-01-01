import { type Schema, Type } from "@google/genai";
import type { GroqJsonSchemaSpec } from "@/lib/server/ai/types";

const MEMORY_CATEGORY_ENUM = [
  "rules",
  "identity",
  "projects",
  "fitness",
  "tasks",
  "academic",
  "empowerlife4u",
  "goal",
  "person",
  "reminder",
  "meeting",
  "watchlist",
  "other",
];

const COMMS_CHANNEL_ENUM = [
  "gmail",
  "whatsapp",
  "telegram",
  "sms",
  "facebook",
  "instagram",
];

const COMPUTER_ACTION_ENUM = [
  "browser.navigate",
  "browser.click",
  "browser.type",
  "browser.scroll",
  "browser.press",
  "browser.wait",
  "browser.extract_summary",
  "browser.screenshot",
  "desktop.launch_app",
  "desktop.focus_window",
  "desktop.list_windows",
  "desktop.get_active_window",
  "desktop.click",
  "desktop.double_click",
  "desktop.type_text",
  "desktop.hotkey",
  "desktop.scroll",
  "desktop.screenshot",
];

const COMPUTER_POSTCONDITION_ENUM = [
  "urlMatches",
  "selectorVisible",
  "textContains",
  "activeWindowMatches",
  "screenChanged",
];

export const GEMINI_CHAT_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    reply: { type: Type.STRING },
    spokenReply: { type: Type.STRING },
    memoriesToSave: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          category: {
            type: Type.STRING,
            enum: MEMORY_CATEGORY_ENUM,
          },
          content: { type: Type.STRING },
        },
        required: ["category", "content"],
      },
    },
    calendarProposal: {
      type: Type.OBJECT,
      nullable: true,
      properties: {
        summary: { type: Type.STRING },
        startIso: { type: Type.STRING },
        endIso: { type: Type.STRING },
        description: { type: Type.STRING },
        location: { type: Type.STRING },
      },
      required: ["summary", "startIso", "endIso"],
    },
    commsProposal: {
      type: Type.OBJECT,
      nullable: true,
      properties: {
        channel: {
          type: Type.STRING,
          enum: COMMS_CHANNEL_ENUM,
        },
        to: { type: Type.STRING },
        subject: { type: Type.STRING },
        body: { type: Type.STRING },
        threadId: { type: Type.STRING },
        commsItemId: { type: Type.STRING },
      },
      required: ["channel", "to", "body"],
    },
    callProposal: {
      type: Type.OBJECT,
      nullable: true,
      properties: {
        toName: { type: Type.STRING },
        toPhone: { type: Type.STRING },
        objective: { type: Type.STRING },
        language: { type: Type.STRING },
      },
      required: ["toName", "toPhone", "objective", "language"],
    },
    computerProposal: {
      type: Type.OBJECT,
      nullable: true,
      properties: {
        target: { type: Type.STRING, enum: ["browser", "desktop"] },
        riskTier: { type: Type.STRING, enum: ["low", "medium", "high"] },
        sensitivity: {
          type: Type.STRING,
          enum: ["public", "authenticated", "restricted"],
        },
        summary: { type: Type.STRING },
        steps: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              index: { type: Type.INTEGER },
              kind: { type: Type.STRING, enum: COMPUTER_ACTION_ENUM },
              targetUrl: { type: Type.STRING },
              windowTitle: { type: Type.STRING },
              selector: { type: Type.STRING },
              text: { type: Type.STRING },
              keyCombo: { type: Type.STRING },
              appId: { type: Type.STRING },
              x: { type: Type.NUMBER },
              y: { type: Type.NUMBER },
              postcondition: {
                type: Type.OBJECT,
                properties: {
                  type: { type: Type.STRING, enum: COMPUTER_POSTCONDITION_ENUM },
                  value: { type: Type.STRING },
                },
                required: ["type", "value"],
              },
            },
            required: ["index", "kind"],
          },
        },
      },
      required: ["target", "riskTier", "sensitivity", "summary", "steps"],
    },
  },
  required: ["reply", "spokenReply", "memoriesToSave"],
};

export const GROQ_CHAT_SCHEMA: GroqJsonSchemaSpec = {
  name: "ultron_chat_reply",
  schema: {
    type: "object",
    additionalProperties: false,
    required: [
      "reply",
      "spokenReply",
      "memoriesToSave",
      "calendarProposal",
      "commsProposal",
      "callProposal",
      "computerProposal",
    ],
    properties: {
      reply: { type: "string" },
      spokenReply: { type: "string" },
      memoriesToSave: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["category", "content"],
          properties: {
            category: { type: "string", enum: MEMORY_CATEGORY_ENUM },
            content: { type: "string" },
          },
        },
      },
      calendarProposal: {
        anyOf: [
          {
            type: "object",
            additionalProperties: false,
            required: [
              "summary",
              "startIso",
              "endIso",
              "description",
              "location",
            ],
            properties: {
              summary: { type: "string" },
              startIso: { type: "string" },
              endIso: { type: "string" },
              description: { anyOf: [{ type: "string" }, { type: "null" }] },
              location: { anyOf: [{ type: "string" }, { type: "null" }] },
            },
          },
          { type: "null" },
        ],
      },
      commsProposal: {
        anyOf: [
          {
            type: "object",
            additionalProperties: false,
            required: [
              "channel",
              "to",
              "subject",
              "body",
              "threadId",
              "commsItemId",
            ],
            properties: {
              channel: { type: "string", enum: COMMS_CHANNEL_ENUM },
              to: { type: "string" },
              subject: { anyOf: [{ type: "string" }, { type: "null" }] },
              body: { type: "string" },
              threadId: { anyOf: [{ type: "string" }, { type: "null" }] },
              commsItemId: { anyOf: [{ type: "string" }, { type: "null" }] },
            },
          },
          { type: "null" },
        ],
      },
      callProposal: {
        anyOf: [
          {
            type: "object",
            additionalProperties: false,
            required: ["toName", "toPhone", "objective", "language"],
            properties: {
              toName: { type: "string" },
              toPhone: { type: "string" },
              objective: { type: "string" },
              language: { type: "string" },
            },
          },
          { type: "null" },
        ],
      },
      computerProposal: {
        anyOf: [
          {
            type: "object",
            additionalProperties: false,
            required: ["target", "riskTier", "sensitivity", "summary", "steps"],
            properties: {
              target: { type: "string", enum: ["browser", "desktop"] },
              riskTier: { type: "string", enum: ["low", "medium", "high"] },
              sensitivity: {
                type: "string",
                enum: ["public", "authenticated", "restricted"],
              },
              summary: { type: "string" },
              steps: {
                type: "array",
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: [
                    "index",
                    "kind",
                    "targetUrl",
                    "windowTitle",
                    "selector",
                    "text",
                    "keyCombo",
                    "appId",
                    "x",
                    "y",
                    "postcondition",
                  ],
                  properties: {
                    index: { type: "integer" },
                    kind: { type: "string", enum: COMPUTER_ACTION_ENUM },
                    targetUrl: { anyOf: [{ type: "string" }, { type: "null" }] },
                    windowTitle: { anyOf: [{ type: "string" }, { type: "null" }] },
                    selector: { anyOf: [{ type: "string" }, { type: "null" }] },
                    text: { anyOf: [{ type: "string" }, { type: "null" }] },
                    keyCombo: { anyOf: [{ type: "string" }, { type: "null" }] },
                    appId: { anyOf: [{ type: "string" }, { type: "null" }] },
                    x: { anyOf: [{ type: "number" }, { type: "null" }] },
                    y: { anyOf: [{ type: "number" }, { type: "null" }] },
                    postcondition: {
                      anyOf: [
                        {
                          type: "object",
                          additionalProperties: false,
                          required: ["type", "value"],
                          properties: {
                            type: {
                              type: "string",
                              enum: COMPUTER_POSTCONDITION_ENUM,
                            },
                            value: { type: "string" },
                          },
                        },
                        { type: "null" },
                      ],
                    },
                  },
                },
              },
            },
          },
          { type: "null" },
        ],
      },
    },
  },
};

export const GEMINI_MEETING_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    title: { type: Type.STRING },
    summary: { type: Type.STRING },
    actionItems: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
    keyDecisions: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
    memoriesExtracted: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          category: {
            type: Type.STRING,
            enum: [
              "academic",
              "fitness",
              "empowerlife4u",
              "goal",
              "person",
              "reminder",
              "meeting",
              "other",
            ],
          },
          content: { type: Type.STRING },
        },
        required: ["category", "content"],
      },
    },
  },
  required: [
    "title",
    "summary",
    "actionItems",
    "keyDecisions",
    "memoriesExtracted",
  ],
};

export const GROQ_MEETING_SCHEMA: GroqJsonSchemaSpec = {
  name: "ultron_meeting_summary",
  schema: {
    type: "object",
    additionalProperties: false,
    required: [
      "title",
      "summary",
      "actionItems",
      "keyDecisions",
      "memoriesExtracted",
    ],
    properties: {
      title: { type: "string" },
      summary: { type: "string" },
      actionItems: { type: "array", items: { type: "string" } },
      keyDecisions: { type: "array", items: { type: "string" } },
      memoriesExtracted: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["category", "content"],
          properties: {
            category: {
              type: "string",
              enum: [
                "academic",
                "fitness",
                "empowerlife4u",
                "goal",
                "person",
                "reminder",
                "meeting",
                "other",
              ],
            },
            content: { type: "string" },
          },
        },
      },
    },
  },
};

export const GEMINI_YOUTUBE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    videoIdeas: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING },
          hook: { type: Type.STRING },
          angle: { type: Type.STRING },
        },
        required: ["title", "hook", "angle"],
      },
    },
    commentDrafts: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          commentId: { type: Type.STRING },
          author: { type: Type.STRING },
          originalComment: { type: Type.STRING },
          draftReply: { type: Type.STRING },
        },
        required: ["commentId", "author", "originalComment", "draftReply"],
      },
    },
  },
  required: ["videoIdeas", "commentDrafts"],
};

export const GROQ_YOUTUBE_SCHEMA: GroqJsonSchemaSpec = {
  name: "ultron_youtube_drafts",
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["videoIdeas", "commentDrafts"],
    properties: {
      videoIdeas: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["title", "hook", "angle"],
          properties: {
            title: { type: "string" },
            hook: { type: "string" },
            angle: { type: "string" },
          },
        },
      },
      commentDrafts: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["commentId", "author", "originalComment", "draftReply"],
          properties: {
            commentId: { type: "string" },
            author: { type: "string" },
            originalComment: { type: "string" },
            draftReply: { type: "string" },
          },
        },
      },
    },
  },
};

export const GEMINI_BULK_MEMORIES_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    entries: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          category: {
            type: Type.STRING,
            enum: ["rules", "identity", "projects", "fitness", "tasks"],
          },
          content: { type: Type.STRING },
        },
        required: ["category", "content"],
      },
    },
  },
  required: ["entries"],
};

export const GROQ_BULK_MEMORIES_SCHEMA: GroqJsonSchemaSpec = {
  name: "ultron_bulk_memories",
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["entries"],
    properties: {
      entries: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["category", "content"],
          properties: {
            category: {
              type: "string",
              enum: ["rules", "identity", "projects", "fitness", "tasks"],
            },
            content: { type: "string" },
          },
        },
      },
    },
  },
};

export const GEMINI_VOICE_CALL_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    spokenResponse: { type: Type.STRING },
    endCall: { type: Type.BOOLEAN },
  },
  required: ["spokenResponse", "endCall"],
};

export const GROQ_VOICE_CALL_SCHEMA: GroqJsonSchemaSpec = {
  name: "ultron_voice_call_response",
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["spokenResponse", "endCall"],
    properties: {
      spokenResponse: { type: "string" },
      endCall: { type: "boolean" },
    },
  },
};

export const GEMINI_OUTBOUND_CALL_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    spokenLine: { type: Type.STRING },
    endCall: { type: Type.BOOLEAN },
  },
  required: ["spokenLine", "endCall"],
};

export const GROQ_OUTBOUND_CALL_SCHEMA: GroqJsonSchemaSpec = {
  name: "ultron_outbound_call_dialogue",
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["spokenLine", "endCall"],
    properties: {
      spokenLine: { type: "string" },
      endCall: { type: "boolean" },
    },
  },
};

export const GEMINI_COMMS_DRAFT_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    body: { type: Type.STRING },
  },
  required: ["body"],
};

export const GROQ_COMMS_DRAFT_SCHEMA: GroqJsonSchemaSpec = {
  name: "ultron_comms_reply_draft",
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["body"],
    properties: {
      body: { type: "string" },
    },
  },
};
