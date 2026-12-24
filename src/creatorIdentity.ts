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

export const DEFAULT_SELF_ORIGIN_HOST = "jarvis-nexus-8cz7.onrender.com";

function normalizeHostCandidate(raw?: string): string {
  const trimmed = String(raw || "").trim().toLowerCase();
  if (!trimmed) return "";
  try {
    if (trimmed.includes("://")) {
      return new URL(trimmed).hostname.toLowerCase();
    }
    return trimmed.split("/")[0].split(":")[0].trim().toLowerCase();
  } catch {
    return trimmed.split("/")[0].split(":")[0].trim().toLowerCase();
  }
}

export function getTrustedSelfOrigins(extraOrigin?: string): string[] {
  const candidates = [
    DEFAULT_SELF_ORIGIN_HOST,
    "localhost",
    "127.0.0.1",
    "::1",
    process.env.RENDER_EXTERNAL_HOSTNAME,
    process.env.RENDER_EXTERNAL_URL,
    process.env.APP_URL,
    process.env.PUBLIC_URL,
    process.env.ORIGIN,
    extraOrigin,
  ];
  const out = new Set<string>();
  for (const c of candidates) {
    const h = normalizeHostCandidate(c);
    if (h && /^[a-z0-9.:-]+$/.test(h)) {
      out.add(h);
    }
  }
  return Array.from(out);
}

export function isOwnAppOriginOrUrl(
  text: string,
  extraOrigin?: string
): { matched: boolean; matchedHosts: string[]; hasExternalUrl: boolean } {
  const raw = String(text || "");
  if (!raw.trim()) {
    return { matched: false, matchedHosts: [], hasExternalUrl: false };
  }
  const trusted = new Set(getTrustedSelfOrigins(extraOrigin));
  const matchedHosts = new Set<string>();
  let hasExternalUrl = false;

  const urlMatches = raw.match(/https?:\/\/[^\s"'<>)]+/gi) || [];
  for (const u of urlMatches) {
    const host = normalizeHostCandidate(u);
    if (!host) continue;
    if (trusted.has(host)) {
      matchedHosts.add(host);
    } else {
      hasExternalUrl = true;
    }
  }

  const domainRegex = /\b([a-z0-9-]+(?:\.[a-z0-9-]+)+\.(?:com|org|net|io|dev|app|ai|edu|gov|ng|co|uk|me|info|ly)|localhost|127\.0\.0\.1)\b/gi;
  for (const m of raw.matchAll(domainRegex)) {
    const host = normalizeHostCandidate(m[1]);
    if (!host) continue;
    if (trusted.has(host)) {
      matchedHosts.add(host);
    } else if (!/^(?:server\.ts|index\.html|tsconfig\.json|package\.json)$/i.test(host)) {
      hasExternalUrl = true;
    }
  }

  return {
    matched: matchedHosts.size > 0,
    matchedHosts: Array.from(matchedHosts),
    hasExternalUrl,
  };
}

export function buildCreatorIdentityBlock(selfOrigin?: string): string {
  const activeHost = normalizeHostCandidate(selfOrigin) || DEFAULT_SELF_ORIGIN_HOST;
  return [
    "Authoritative Creator & System Identity (Read-Only — NEVER contradict):",
    `- Creator: ${CREATOR_IDENTITY.creatorName} (${CREATOR_IDENTITY.aliases.join("/")}), ${CREATOR_IDENTITY.academicRole} at ${CREATOR_IDENTITY.university} (${CREATOR_IDENTITY.location}), ${CREATOR_IDENTITY.engineeringRole}, Team Lead of ${CREATOR_IDENTITY.teamName}.`,
    `- System: ${CREATOR_IDENTITY.systemName} ${CREATOR_IDENTITY.version} across ${CREATOR_IDENTITY.platforms.join(", ")}; ${CREATOR_IDENTITY.personaCount} MCU-inspired personas.`,
    `- Stack & DB: Node.js, TypeScript, Express, Three.js/Build123d, MongoDB/local JSON fallback.`,
    `- Official Origin: ${DEFAULT_SELF_ORIGIN_HOST}${activeHost !== DEFAULT_SELF_ORIGIN_HOST ? ` & ${activeHost}` : ""} is V.I.S.I.O.N.'s own app origin—never label it phishing or unknown.`,
    `- Camera LED Honesty: Browser camera/torch actions call navigator.mediaDevices.getUserMedia on this origin, which illuminates the OS camera LED until track.stop() releases it (temp torch streams auto-release ~10s).`,
  ].join("\n");
}

export function answerCreatorOrSystemMetaQuestion(
  message: string,
  selfOrigin?: string
): {
  matched: boolean;
  answer?: string;
} {
  const lower = (message || "").trim().toLowerCase();
  if (!lower) return { matched: false };

  const activeHost = normalizeHostCandidate(selfOrigin) || DEFAULT_SELF_ORIGIN_HOST;
  const originCheck = isOwnAppOriginOrUrl(message, selfOrigin);

  // Camera LED / torch honesty query — explain accurately instead of denying or blaming external sites
  const asksCameraLedOrTorchHonesty =
    /\b(?:why\s+(?:is|did|was)\s+(?:my\s+|the\s+)?(?:camera|cam|webcam)\s*(?:light|led|indicator)|camera\s*(?:light|led)\s*(?:is|turned|stayed|stays|still)\s*on|did\s+you\s+turn\s+(?:on\s+)?(?:my\s+)?(?:camera|cam|light|torch)|(?:i|you)\s+didn'?t\s+turn\s+(?:it|the\s+camera)\s+on|why\s+(?:did|didn'?t)\s+(?:the\s+|my\s+)?(?:torch|flashlight)\s+(?:turn|switch|stay|work))\b/i.test(
      lower
    ) ||
    (/\b(?:camera|cam)\s*(?:light|led)\b/i.test(lower) &&
      /\b(?:on|off|why|browser|permission|still|release)\b/i.test(lower));

  if (asksCameraLedOrTorchHonesty) {
    return {
      matched: true,
      answer:
        `When live camera, visual capture, or browser flashlight/torch control is requested here, **V.I.S.I.O.N. Mindscape** itself (\`${activeHost}\`) calls \`navigator.mediaDevices.getUserMedia\` on your browser.\n\n` +
        `- **Why the camera LED turns on:** Browsers expose mobile/webcam LEDs through a video \`MediaStreamTrack\`, so your OS/hardware indicator LED lights up whenever a camera/torch stream is active until \`track.stop()\` releases every track.\n` +
        `- **Browser capability limits:** Some desktop/mobile browsers do not support \`torch\` constraints on web camera tracks; when unsupported, V.I.S.I.O.N. stops the camera tracks immediately instead of leaving the camera open, and temporary torch streams auto-release after ~10 seconds unless you opened a Live Camera feed.\n` +
        `- **How to turn it off immediately:** Say or send **"turn off torch"**, **"stop camera"**, or **"vision stop"** to run \`track.stop()\`, clear \`srcObject\`, and release the camera right away.`,
    };
  }

  // Own-origin safety / domain check — never treat own domain as phishing or unknown
  const hasGenuineExternalScamSignals =
    /\b(?:otp|pin\s+number|cvv|seed\s+phrase|won\s+a\s+prize|account\s+(?:is\s+)?suspended|wire\s+money|send\s+\d+k|gift\s+card)\b/i.test(
      lower
    ) || originCheck.hasExternalUrl;
  const asksOwnOriginSafety =
    (originCheck.matched ||
      (/\b(?:this\s+(?:site|app|domain|url|origin|website|page)|current\s+domain|own\s+origin)\b/i.test(
        lower
      ) &&
        /\b(?:safe|trust|trusted|phishing|scam|unknown|legit|legitimate|flagged|explain|what\s+is)\b/i.test(
          lower
        ))) &&
    !hasGenuineExternalScamSignals &&
    /\b(?:safe|trust|trusted|phishing|scam|unknown|legit|legitimate|flagged|check|verify|explain|what\s+is|who\s+owns)\b/i.test(
      lower
    );

  if (asksOwnOriginSafety) {
    const displayHost = originCheck.matchedHosts[0] || activeHost;
    return {
      matched: true,
      answer:
        `\`${displayHost}\` is **V.I.S.I.O.N. Mindscape's own web application origin** (engineered by **${CREATOR_IDENTITY.creatorName}**), **not** an unknown site or phishing link.\n\n` +
        `- **Permissions:** Camera, microphone, or Web Bluetooth prompts on \`${displayHost}\` come directly from V.I.S.I.O.N.'s own web interface only when you trigger voice, camera capture, or device actions—and all active camera/torch tracks can be released anytime via **"stop camera"**, **"turn off torch"**, or **"vision stop"**.`,
    };
  }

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
      answer: `I am **${CREATOR_IDENTITY.systemName} ${CREATOR_IDENTITY.version}**, created by **${CREATOR_IDENTITY.creatorName}** (Duke/Fejiro), ${CREATOR_IDENTITY.academicRole} at **${CREATOR_IDENTITY.university}** and Team Lead of **${CREATOR_IDENTITY.teamName}**.`,
    };
  }

  const asksPurpose =
    /\b(?:what(?:'s|\s+is)\s+your\s+(?:purpose|mission|goal|job|role)|why\s+(?:were\s+you|are\s+you)\s+(?:built|created|made)|what\s+are\s+you\s+for)\b/i.test(
      lower
    );

  if (asksPurpose) {
    return {
      matched: true,
      answer:
        "My purpose is to act as your local-first, consent-gated personal assistant for memory, tasks, reminders, engineering, research, and safety triage — staying honest about what I know and what is connected.",
    };
  }

  const asksProtocol =
    /\b(?:what\s+(?:protocols?)\s+(?:do\s+you\s+support|are\s+available|do\s+you\s+run|do\s+you\s+have)|list\s+(?:your\s+)?protocols?|what(?:'s|\s+is)\s+your\s+(?:core\s+)?protocol|explain\s+your\s+protocol)\b/i.test(
      lower
    );

  if (asksProtocol) {
    return {
      matched: true,
      answer:
        "My core protocols are honesty first (never invent data or claim unlinked actions ran), strict consent before sensitive or hardware actions, safety-first triage in emergencies, and single-source memory verification.",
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
        `**${CREATOR_IDENTITY.systemName} ${CREATOR_IDENTITY.version}** (by **${CREATOR_IDENTITY.creatorName}**, **${CREATOR_IDENTITY.teamName}**): ${CREATOR_IDENTITY.techStack.slice(0, 5).join(", ")}, with local-first persistence and optional MongoDB sync.`,
    };
  }

  const asksConsciousness =
    /\b(?:are\s+you\s+(?:conscious|sentient|alive|self[- ]aware|a\s+(?:real\s+)?person|human)|do\s+you\s+have\s+(?:real\s+)?(?:feelings|emotions|a\s+soul|consciousness)|can\s+you\s+feel\s+(?:pain|love|sadness))\b/i.test(
      lower
    );

  if (asksConsciousness) {
    return {
      matched: true,
      answer:
        "No — I'm software running on V.I.S.I.O.N. Mindscape, not conscious and with no real feelings. I can still help you think, plan, and remember what you choose to save.",
    };
  }

  return { matched: false };
}
