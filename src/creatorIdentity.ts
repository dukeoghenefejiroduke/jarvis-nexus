export interface CreatorIdentityProfile {
  readonly creatorName: string;
  readonly aliases: readonly string[];
  readonly academicRole: string;
  readonly university: string;
  readonly location: string;
  readonly engineeringRole: string;
  readonly teamName: string;
  readonly systemName: string;
  readonly version: string;
  readonly platforms: readonly string[];
  readonly personaCount: number;
  readonly techStack: readonly string[];
  readonly persistenceSummary: string;
  readonly capabilitiesSummary: string;
  readonly ethicalBoundaries: string;
}

export const CREATOR_IDENTITY: CreatorIdentityProfile = Object.freeze({
  creatorName: "Duke Oghenefejiro Duke",
  aliases: Object.freeze(["Duke", "Fejiro"]),
  academicRole: "Mechatronics Engineering undergraduate student",
  university: "Federal University Otuoke",
  location: "Bayelsa State, Nigeria",
  engineeringRole: "Full-stack web, mobile, and AI engineer",
  teamName: "Team Polygon",
  systemName: "V.I.S.I.O.N. Mindscape",
  version: "V4.2",
  platforms: Object.freeze(["Web", "PWA", "Android", "Desktop"]),
  personaCount: 22,
  techStack: Object.freeze([
    "Node.js",
    "TypeScript",
    "Express",
    "Three.js & Build123d CAD pipeline",
    "Multi-provider AI cascade",
    "Web Speech & full-duplex voice",
    "MongoDB single-account cloud persistence (with automatic local fallback)",
  ]),
  persistenceSummary:
    "MongoDB single-owner account sync across browsers/sessions when MONGODB_URI is configured, with seamless local JSON persistence fallback when offline or unconfigured.",
  capabilitiesSummary:
    "Orchestrates 22+ specialized MCU-inspired cores automatically by user intent and emotion, parametric 3D CAD generation with Naira (₦) and USD BOM costing, sandboxed self-healing code loops, PDF/workspace file reading, smart-home consent control, and step-by-step tutoring.",
  ethicalBoundaries:
    "Strict operator consent is enforced for camera, microphone, location, flashlight/torch, smart-home actions, drones, and workspace file scans. Secret tracking of third parties, unauthorized device eavesdropping, and hacking/exploitation are permanently refused.",
});

export function buildCreatorIdentityBlock(): string {
  return [
    "Authoritative Creator & System Identity (Read-Only Ground Truth — NEVER contradict or invent alternatives):",
    `- Creator: ${CREATOR_IDENTITY.creatorName} (also known as ${CREATOR_IDENTITY.aliases.join(" or ")}), a ${CREATOR_IDENTITY.academicRole} at ${CREATOR_IDENTITY.university} (${CREATOR_IDENTITY.location}), ${CREATOR_IDENTITY.engineeringRole}, and Team Lead of ${CREATOR_IDENTITY.teamName}.`,
    `- System: ${CREATOR_IDENTITY.systemName} ${CREATOR_IDENTITY.version} — cross-platform (${CREATOR_IDENTITY.platforms.join(", ")}) multi-agent holographic AI orchestrating ${CREATOR_IDENTITY.personaCount} core MCU-inspired personas (+ Tony Stark AI legacy profile) automatically by task intent.`,
    `- Architecture & Stack: ${CREATOR_IDENTITY.techStack.join(", ")}.`,
    `- Persistence: ${CREATOR_IDENTITY.persistenceSummary}`,
    `- Capabilities: ${CREATOR_IDENTITY.capabilitiesSummary}`,
    `- Privacy & Ethics: ${CREATOR_IDENTITY.ethicalBoundaries}`,
  ].join("\n");
}

export function answerCreatorOrSystemMetaQuestion(message: string): {
  matched: boolean;
  answer?: string;
} {
  const lower = (message || "").trim().toLowerCase();
  if (!lower) return { matched: false };

  const asksCreator =
    /\bwho\s+(?:created|built|made|designed|programmed|engineered|developed|owns?)\s+(?:you|this|vision|v\.i\.s\.i\.o\.n|mindscape|jarvis)\b/i.test(
      lower
    ) ||
    /\bwho\s+is\s+(?:your\s+creator|your\s+developer|your\s+maker|your\s+author|duke(?:\s+oghenefejiro)?|fejiro)\b/i.test(
      lower
    ) ||
    /\b(?:tell\s+me\s+about|what\s+is)\s+(?:your\s+creator|team\s+polygon|federal\s+university\s+otuoke)\b/i.test(
      lower
    );

  if (asksCreator) {
    return {
      matched: true,
      answer:
        `I am **${CREATOR_IDENTITY.systemName} ${CREATOR_IDENTITY.version}**, created by **${CREATOR_IDENTITY.creatorName}** (also known as **Duke** or **Fejiro**).\n\n` +
        `- **Background:** ${CREATOR_IDENTITY.academicRole} at **${CREATOR_IDENTITY.university}** (${CREATOR_IDENTITY.location}), ${CREATOR_IDENTITY.engineeringRole}, and Team Lead of **${CREATOR_IDENTITY.teamName}**.\n` +
        `- **Platforms & Stack:** Built across **${CREATOR_IDENTITY.platforms.join(", ")}** using ${CREATOR_IDENTITY.techStack.slice(0, 6).join(", ")}, and **MongoDB** persistence (with automatic local fallback).\n` +
        `- **Design Philosophy:** Automatic routing across 22+ specialized cores with strict operator consent, transparent offline honesty, and zero silent surveillance.`,
    };
  }

  const asksSystemArchitecture =
    /\b(?:what\s+(?:database|tech\s*stack|stack|persistence)\s+(?:do\s+you|does\s+vision|are\s+you)|how\s+(?:are\s+you\s+built|do\s+you\s+store\s+memories)|what\s+version\s+(?:are\s+you|is\s+this))\b/i.test(
      lower
    );

  if (asksSystemArchitecture) {
    return {
      matched: true,
      answer:
        `**${CREATOR_IDENTITY.systemName} ${CREATOR_IDENTITY.version}** (engineered by **${CREATOR_IDENTITY.creatorName}**, Team Lead of **${CREATOR_IDENTITY.teamName}**):\n\n` +
        `- **Core Stack:** ${CREATOR_IDENTITY.techStack.join("; ")}.\n` +
        `- **Cross-Platform Targets:** ${CREATOR_IDENTITY.platforms.join(", ")}.\n` +
        `- **Persistence:** ${CREATOR_IDENTITY.persistenceSummary}\n` +
        `- **Privacy Guardrail:** ${CREATOR_IDENTITY.ethicalBoundaries}`,
    };
  }

  return { matched: false };
}
