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
