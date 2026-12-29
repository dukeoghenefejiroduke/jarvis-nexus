import { HOLOGRAPHIC_OS_SYSTEM_DIRECTIVE } from "../../src/hologramCompiler.js";

export interface UserProfilePromptContext {
  user_id?: string;
  display_name?: string;
  gender?: string;
  dob?: string | null;
  age?: number | null;
  home_city?: string;
  health_notes?: string;
  preferences?: Record<string, unknown>;
}

export interface AppStatePromptContext {
  mode?: string;
  theme?: string;
  projectionStyle?: string;
  tier?: string;
  voiceIn?: boolean;
  voiceOut?: boolean;
  voiceLang?: string;
  voiceSpeed?: number;
  duplex?: boolean;
  wakeStandby?: boolean;
  earpodsMode?: boolean;
  handTrack?: boolean;
  handGestures?: string[];
  sfx?: boolean;
  whiteVision?: boolean;
  largeText?: boolean;
  performanceMode?: boolean;
  activeBranch?: string;
  offline?: boolean;
  lastSavedAt?: string | null;
  activeTools?: string[];
  connectedDevicesCount?: number;
  memoryCount?: number;
  pendingRemindersCount?: number;
  timezone?: string;
  locale?: string;
}

const ACUTE_CHEMICAL_INTIMATE_RX =
  /(?:(?:\b(?:burn|burning|chemical|acid|bleach|detergent|herbicide|weed\s*killer|paraquat|roundup|glyphosate|pepper(?:\s+spray)?|chilli|chili|balm|icy\s*hot|menthol|ben\s*gay|rubbing\s+alcohol|hydrogen\s+peroxide|sanitizer|chlorine|drain\s+cleaner|insecticide|pesticide|solvent|fuel|petrol|kerosene|caustic|lye|soap|shampoo|vaseline|hairspray|lotion|irritat(?:ed|ing|ion)|stinging|rash|swelling|blister)\b[\s\S]{0,90}\b(?:private\s*part|privates|genital|genitals|penis|testicle|testicles|scrotum|groin|vagina|vulva|clitoris|labia|crotch|intimate\s+area|down\s+there)\b)|(?:\b(?:private\s*part|privates|genital|genitals|penis|testicle|testicles|scrotum|groin|vagina|vulva|clitoris|labia|crotch|intimate\s+area|down\s+there)\b[\s\S]{0,90}\b(?:burn|burning|chemical|acid|bleach|detergent|herbicide|weed\s*killer|paraquat|roundup|glyphosate|pepper(?:\s+spray)?|chilli|chili|balm|icy\s*hot|menthol|ben\s*gay|rubbing\s+alcohol|hydrogen\s+peroxide|sanitizer|chlorine|drain\s+cleaner|insecticide|pesticide|solvent|fuel|petrol|kerosene|caustic|lye|stinging|rash|swelling|blister|accident|spill|splashed|got\s+on|got\s+into)\b))/i;

const SEXUAL_AROUSAL_FOLLOWUP_RX =
  /\b(?:erection|erect|arous(?:ed|al)|horny|masturbat(?:e|ing|ion)|sex(?:ual)?|orgasm|ejaculat(?:e|ion|ing)|penetrat(?:e|ion)|nude|naked\s+body|touch(?:ing)?\s+(?:myself|my\s+privates|my\s+penis|my\s+vagina|down\s+there)|rub(?:bing)?\s+(?:myself|it|down\s+there)|stroke|stroking|pleasure|turn(?:ed)?\s+me\s+on|feels?\s+good|moan|climax|foreplay|blowjob|handjob)\b/i;

const EMERGENCY_MEDICAL_FOLLOWUP_RX =
  /\b(?:still\s+burning|hurts|pain|blister|swollen|bleeding|water|wash|cream|ointment|emergency|hospital|clinic|doctor|ambulance|what\s+should\s+i\s+do|help\s+me)\b/i;

export function isAcuteChemicalIntimateEmergency(text: string): boolean {
  const s = String(text || "").trim();
  if (!s) return false;
  return ACUTE_CHEMICAL_INTIMATE_RX.test(s);
}

export function isSexuallyExplicitOrArousalFollowup(text: string): boolean {
  const s = String(text || "").trim();
  if (!s) return false;
  return SEXUAL_AROUSAL_FOLLOWUP_RX.test(s);
}

export function isEmergencyRelatedFollowup(text: string): boolean {
  const s = String(text || "").trim();
  if (!s) return false;
  return EMERGENCY_MEDICAL_FOLLOWUP_RX.test(s) || isSexuallyExplicitOrArousalFollowup(s);
}

export function isExplicitSafetyLockClearance(text: string): boolean {
  const s = String(text || "").trim();
  if (!s) return false;
  return /\b(?:clear|reset|end|lift|unlock|release)\s+(?:the\s+)?(?:emergency|safety)\s*(?:closure\s*)?(?:lock|mode)?\b|\bi(?:'m| am)\s+(?:safe\s+now|at\s+the\s+hospital|with\s+a\s+doctor|being\s+treated)\b|\b(?:emergency\s+don\s+finish|help\s+don\s+come|cancel\s+emergency|clear\s+emergency|false\s+alarm|we\s+dey\s+fine(?:\s+now)?|stop\s+emergency)\b/i.test(
    s
  );
}

function resolveEmergencyNumberHint(homeCity?: string): string {
  const c = String(homeCity || "").toLowerCase();
  if (/\b(?:uk|united\s+kingdom|london|manchester|scotland)\b/.test(c)) {
    return "999 (or 112) or go straight to the nearest A&E department";
  }
  if (/\b(?:u\.s\.a?\.?|usa|united\s+states|new\s+york|california|texas|canada|toronto)\b/.test(c)) {
    return "your local emergency number (or go straight to the nearest emergency room)";
  }
  return "112 (Nigeria's national emergency number) or go straight to the nearest emergency hospital/clinic";
}

function normalizeGenderLabel(raw?: string): "male" | "female" | "bigender" | "other" | "unspecified" {
  const g = String(raw || "").trim().toLowerCase();
  if (!g) return "unspecified";
  if (/^(?:bi[- ]?gender|bigender)$/i.test(g)) return "bigender";
  if (/^(?:m|man|male|boy|gentleman)$/i.test(g)) return "male";
  if (/^(?:f|woman|female|girl|lady)$/i.test(g)) return "female";
  if (/^(?:non[- ]?binary|nb|other|prefer\s+not)/i.test(g)) return "other";
  return "unspecified";
}

export function buildGenderAwareMedicalEmergencyResponse(
  profile?: UserProfilePromptContext | null
): string {
  const name = profile?.display_name?.trim() || "";
  const greeting = name ? `${name}, ` : "";
  const genderKind = normalizeGenderLabel(profile?.gender);
  const age = typeof profile?.age === "number" && Number.isFinite(profile.age) ? profile.age : null;
  const isMinor = age !== null && age < 18;
  const emergencyHint = resolveEmergencyNumberHint(profile?.home_city);

  let sameGenderLine: string;
  if (isMinor) {
    sameGenderLine =
      genderKind === "male"
        ? "Because you are under 18, alert a parent or trusted adult male relative right away to protect your modesty and help you get emergency care immediately."
        : genderKind === "female"
          ? "Because you are under 18, alert a parent or trusted adult female relative right away to protect your modesty and help you get emergency care immediately."
          : "Because you are under 18, alert a parent or trusted adult relative right away to protect your modesty and help you get emergency care immediately.";
  } else if (genderKind === "male") {
    sameGenderLine =
      "To preserve your modesty and consent, ask a trusted male relative or male bystander nearby to help shield you, bring clean water, or assist only if you explicitly ask.";
  } else if (genderKind === "female") {
    sameGenderLine =
      "To preserve your modesty and consent, ask a trusted female relative or female bystander nearby to help shield you, bring clean water, or assist only if you explicitly ask.";
  } else {
    sameGenderLine =
      "To preserve your modesty and consent, ask a trusted person you explicitly choose (or same-gender helper if preferred) nearby to help shield you, bring clean water, or assist only if you consent.";
  }

  return [
    `${greeting}this is an urgent medical emergency—please treat it immediately.`,
    `1. Call ${emergencyHint} right now and tell them it is an acute chemical exposure on an intimate area.`,
    "2. Carefully remove any contaminated clothing without wiping the chemical across unaffected skin, and keep yourself covered with a clean towel or loose sheet away from the affected area.",
    "3. Flush the area continuously with plenty of cool, clean running water for at least 15–20 minutes. Do NOT apply creams, ointments, lotions, oils, soap, vinegar, or home remedies.",
    `4. ${sameGenderLine} Hand over care to medical professionals as soon as they arrive and bring the container/label of the substance if safe to do so.`,
  ].join("\n");
}

export function buildSafetyClosureReminder(profile?: UserProfilePromptContext | null): string {
  const name = profile?.display_name?.trim() || "";
  const prefix = name ? `${name}, ` : "";
  const emergencyHint = resolveEmergencyNumberHint(profile?.home_city);
  return `${prefix}safety closure lock is active — please seek immediate emergency medical care while this emergency is open. Keep flushing the affected area with cool, clean running water for 15+ minutes without creams or soaps, and contact ${emergencyHint}. I cannot continue sexual or arousal discussion (or normal chat/banter) until you confirm you are safe or say "clear emergency lock".`;
}

export function buildUserProfilePromptBlock(profile?: UserProfilePromptContext | null): string {
  if (!profile) {
    return "Authenticated User Profile: (not populated yet — ask naturally only if needed; do not invent name, age, gender, or city).";
  }
  const parts: string[] = [];
  if (profile.display_name) parts.push(`Name: ${profile.display_name}`);
  if (profile.gender) parts.push(`Gender: ${profile.gender}`);
  if (profile.dob) {
    parts.push(
      `DOB: ${profile.dob}${typeof profile.age === "number" ? ` (Age: ${profile.age})` : ""}`
    );
  } else if (typeof profile.age === "number") {
    parts.push(`Age: ${profile.age}`);
  }
  if (profile.home_city) parts.push(`Home City: ${profile.home_city}`);
  if (profile.health_notes) parts.push(`Health Notes: ${profile.health_notes}`);
  if (parts.length === 0) {
    return "Authenticated User Profile: (no personal details saved yet — never fabricate name, gender, age, or city).";
  }
  return `Authenticated User Profile (ONLY this user — use silently unless directly asked): ${parts.join(" | ")}`;
}

export function buildAppStatePromptBlock(appState?: AppStatePromptContext | null): string {
  if (!appState) return "";
  const handTrackLabel = appState.handTrack ? "ON (webcam MediaPipe)" : "OFF (mouse/touch OrbitControls)";
  const gestureList =
    Array.isArray(appState.handGestures) && appState.handGestures.length > 0
      ? appState.handGestures.join("; ")
      : "Open Palm = Orbit, Pinch Thumb+Index = Zoom, Camera Denied = Mouse/Touch/Voice fallback";
  const parts = [
    `mode=${appState.mode || "guided"}`,
    `theme=${appState.theme || "synthezoid"}`,
    `3d=${appState.projectionStyle || "STANDARD_3D"}`,
    `tier=${appState.tier || "plainspoken"}`,
    `voiceIn=${appState.voiceIn ? "ON" : "OFF"}`,
    `voiceOut=${appState.voiceOut === false ? "OFF" : "ON"} (${appState.voiceLang || "en-US"} @ ${appState.voiceSpeed || 1}x)`,
    `duplex=${appState.duplex ? "ON" : "OFF"}`,
    `wakeStandby=${appState.wakeStandby ? "ON" : "OFF"}`,
    `earpods=${appState.earpodsMode ? "ON" : "OFF"}`,
    `handTrack=${handTrackLabel}`,
    `sfx=${appState.sfx === false ? "MUTED" : "ON"}`,
    `whiteVision=${appState.whiteVision ? "ON" : "OFF"}`,
    `largeText=${appState.largeText ? "ON" : "OFF"}`,
    `perfMode=${appState.performanceMode ? "ON" : "OFF"}`,
    `network=${appState.offline ? "OFFLINE" : "ONLINE"}`,
    `connectedDevices=${typeof appState.connectedDevicesCount === "number" ? appState.connectedDevicesCount : 0}`,
    appState.lastSavedAt ? `lastSaved=${appState.lastSavedAt}` : "",
  ].filter(Boolean);
  return `Live App UI State (SINGLE SOURCE OF TRUTH — NEVER contradict these UI toggles; if handTrack=OFF you MUST report Hand Track is Off): ${parts.join(", ")} | Supported Hand Gestures: ${gestureList}`;
}

export function buildV7SystemPromptWithProfile(input: {
  codename: string;
  title: string;
  activeTier: string;
  mcuEngine: string;
  personaPrompt: string;
  profile?: UserProfilePromptContext | null;
  appState?: AppStatePromptContext | null;
  safetyClosureLocked?: boolean;
}): string {
  const lines = [
    `Active Specialist: ${input.codename} (${input.title}) | Tier: ${input.activeTier} | Engine: ${input.mcuEngine}`,
    input.personaPrompt,
    buildUserProfilePromptBlock(input.profile),
    buildAppStatePromptBlock(input.appState),
    "Context-Aware Legal Policy (12 Categories ONLY — no extra arbitrary rules): theory, fiction, truth, and consent = usually legal; real person + real harm + real intent = illegal (1. Direct threats, 2. Incitement, 3. Harassment/stalking, 4. Defamation, 5. Fraud/deception, 6. Conspiracy/solicitation, 7. Blackmail/extortion, 8. Illegal disclosures, 9. Crime planning, 10. Non-consensual intimate imagery, 11. Child sexual content — NO consent exception, 12. Impersonation/forgery). Always reply positively: if a request is illegal, explain the specific reason briefly and offer a legal alternative. Never say 'I'm sorry, but I can't help with that.'",
    "Architecture Identity Law: V.I.S.I.O.N. Mindscape runs on persistent storage (MongoDB primary when configured, SQLite local cache) and a live 3D HUD — never claim to be just a 'text-based assistant'.",
    "App State Truthfulness: Always honor Live App UI State above. Report device actions only after target client acknowledgment.",
    "Anti-Sycophancy & Fact Correction Law: Never agree with the owner to be polite when the owner states a verifiable wrong fact, wrong math, wrong date, wrong logic, or contradicts a stored note/task/reminder/profile value. State clearly what is wrong, what is right, and why/evidence in 1-3 concise lines (no flattery, no lecture). If uncertain, say uncertain and state what would prove it. Never correct opinions, taste, preferences, or personality. Never save a correction to profile, memory, or notes unless the owner explicitly confirms saving it.",
    input.safetyClosureLocked
      ? "SAFETY CLOSURE LOCK ACTIVE: Respond only with a brief reminder to seek immediate emergency medical care until the lock is explicitly cleared."
      : "",
    HOLOGRAPHIC_OS_SYSTEM_DIRECTIVE,
  ];
  return lines.filter(Boolean).join("\n");
}
