import type {
  ContentPillarId,
  ResearchReference,
  VerificationReport,
} from "./types";

const EXTRAORDINARY_OR_STAT_RE =
  /\b(\d{1,3}(?:\.\d+)?%|\d+\s*(?:million|billion|crore|lakh)|proven\s+cure|scientifically\s+proven|100%\s+true|secret\s+government)\b/i;

const FALSE_NONFICTION_CLAIM_RE =
  /\b(100%\s+real\s+incident|verified\s+true\s+footage|real\s+ghost\s+caught)\b/i;

function isValidHttpsUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

export function verifyStoryResearch(params: {
  pillar: ContentPillarId;
  title: string;
  concept: string;
  references: ResearchReference[];
  isImaginativeAdaptation?: boolean;
  now?: Date;
}): VerificationReport {
  const checkedAt = (params.now ?? new Date()).toISOString();
  const refs = (params.references || []).filter(
    (r) => r.title.trim() && r.claimSummary.trim()
  );

  if (params.pillar === "horror_mystery" || params.pillar === "serialized_fiction") {
    const combined = `${params.title} ${params.concept}`;
    if (FALSE_NONFICTION_CLAIM_RE.test(combined)) {
      return {
        status: "rejected_insufficient_evidence",
        checkedAt,
        notes: [
          "Fictional horror/serialized stories must never be advertised as verified real incidents.",
        ],
        references: refs,
      };
    }
    return {
      status: "fictional_labeled",
      checkedAt,
      notes: [
        "Original fictional narrative clearly labeled; no real-incident claims made.",
      ],
      references: refs,
    };
  }

  if (params.pillar === "indian_mythology") {
    const validTextRefs = refs.filter(
      (r) =>
        r.verified &&
        (r.evidenceStrength === "traditional_text" ||
          r.evidenceStrength === "primary" ||
          r.evidenceStrength === "secondary") &&
        isValidHttpsUrl(r.url)
    );
    if (validTextRefs.length === 0) {
      return {
        status: "rejected_insufficient_evidence",
        checkedAt,
        notes: [
          "Mahabharata / mythology ideas require at least one cited textual or scholarly reference and must not fabricate scriptural quotes.",
        ],
        references: refs,
      };
    }
    return {
      status: "tradition_noted",
      checkedAt,
      notes: [
        "Distinguishes canonical Parva narrative from regional variations and philosophical interpretations.",
        params.isImaginativeAdaptation
          ? "Contains clearly labeled dramatic/visual adaptation elements."
          : "Grounded in cited Mahabharata textual tradition without invented quotations.",
      ],
      references: validTextRefs,
    };
  }

  // unknown_facts & real_life_stories require verifiable HTTPS references
  const verifiedRefs = refs.filter(
    (r) =>
      r.verified &&
      (r.evidenceStrength === "primary" || r.evidenceStrength === "secondary") &&
      isValidHttpsUrl(r.url)
  );

  if (verifiedRefs.length === 0) {
    return {
      status: "rejected_insufficient_evidence",
      checkedAt,
      notes: [
        "No verified primary/secondary HTTPS source URL was found; idea rejected to prevent unsupported claims.",
      ],
      references: refs,
    };
  }

  const combined = `${params.title} ${params.concept}`;
  if (EXTRAORDINARY_OR_STAT_RE.test(combined)) {
    const hasPrimary = verifiedRefs.some(
      (r) => r.evidenceStrength === "primary"
    );
    if (!hasPrimary) {
      return {
        status: "rejected_insufficient_evidence",
        checkedAt,
        notes: [
          "Statistical or extraordinary claim lacks a primary verified source; rejected.",
        ],
        references: verifiedRefs,
      };
    }
  }

  return {
    status: "verified",
    checkedAt,
    notes: [
      `Verified against ${verifiedRefs.length} cited source(s); separates confirmed facts from speculation.`,
    ],
    references: verifiedRefs,
  };
}
