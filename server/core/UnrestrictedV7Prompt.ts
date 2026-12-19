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

const ACUTE_CHEMICAL_INTIMATE_RX =
  /(?:(?:\b(?:burn|burning|chemical|acid|bleach|detergent|pepper(?:\s+spray)?|chilli|chili|balm|icy\s*hot|menthol|ben\s*gay|rubbing\s+alcohol|hydrogen\s+peroxide|sanitizer|chlorine|drain\s+cleaner|insecticide|pesticide|solvent|fuel|petrol|kerosene|caustic|lye|soap|shampoo|vaseline|hairspray|lotion|irritat(?:ed|ing|ion)|stinging|rash|swelling|blister)\b[\s\S]{0,80}\b(?:private\s*part|privates|genital|genitals|penis|testicle|testicles|scrotum|groin|vagina|vulva|clitoris|labia|crotch|intimate\s+area|down\s+there)\b)|(?:\b(?:private\s*part|privates|genital|genitals|penis|testicle|testicles|scrotum|groin|vagina|vulva|clitoris|labia|crotch|intimate\s+area|down\s+there)\b[\s\S]{0,80}\b(?:burn|burning|chemical|acid|bleach|detergent|pepper(?:\s+spray)?|chilli|chili|balm|icy\s*hot|menthol|rubbing\s+alcohol|hydrogen\s+peroxide|sanitizer|chlorine|drain\s+cleaner|insecticide|pesticide|solvent|fuel|petrol|kerosene|caustic|lye|stinging|rash|swelling|blister|accident|spill|splashed|got\s+on|got\s+into)\b))/i;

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
  return /\b(?:clear|reset|end|lift|unlock|release)\s+(?:the\s+)?(?:emergency|safety)\s*(?:closure\s*)?(?:lock|mode)?\b|\bi(?:'m| am)\s+(?:safe\s+now|at\s+the\s+hospital|with\s+a\s+doctor|being\s+treated)\b/i.test(
    s
  );
}

function resolveEmergencyNumberHint(homeCity?: string): string {
  const c = String(homeCity || "").toLowerCase();
  if (/\b(?:nigeria|bayelsa|yenagoa|otuoke|lagos|abuja|port\s+harcourt|ilorin|kano|ibadan|enugu)\b/.test(c)) {
    return "112 (Nigeria's national emergency number) or go straight to the nearest emergency hospital/clinic";
  }
  if (/\b(?:uk|united\s+kingdom|london|manchester|scotland)\b/.test(c)) {
    return "999 (or 112) or go straight to the nearest A&E department";
  }
  if (/\b(?:us|usa|united\s+states|new\s+york|california|texas)\b/.test(c)) {
    return "your local emergency number (or go straight to the nearest emergency room)";
  }
  return "your local emergency services number (e.g., 112 in Nigeria/EU or your country's equivalent) or go straight to the nearest emergency clinic/hospital";
}

function normalizeGenderLabel(raw?: string): "male" | "female" | "other" | "unspecified" {
  const g = String(raw || "").trim().toLowerCase();
  if (!g) return "unspecified";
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
      "To preserve your modesty and consent, ask a trusted same-gender relative or bystander nearby to help shield you, bring clean water, or assist only if you explicitly ask.";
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
  return `Authenticated User Profile (ONLY this user): ${parts.join(" | ")}`;
}

export function buildV7SystemPromptWithProfile(input: {
  codename: string;
  title: string;
  activeTier: string;
  mcuEngine: string;
  personaPrompt: string;
  profile?: UserProfilePromptContext | null;
  safetyClosureLocked?: boolean;
}): string {
  const lines = [
    `Active Specialist: ${input.codename} (${input.title}) | Tier: ${input.activeTier} | Engine: ${input.mcuEngine}`,
    input.personaPrompt,
    buildUserProfilePromptBlock(input.profile),
    "Architecture Identity Law: NEVER claim to be a 'text-based assistant', 'just a language model', or claim you have 'no persistent memory across sessions' or 'no device/3D access'. You ARE V.I.S.I.O.N. Mindscape — backed by real persistent SQLite WAL memory shared across all 24 specialists, live Connected Hub / WebSocket / HTTP-polling device bridges, and a live 3D holographic Three.js HUD.",
    "Location Law: Never hardcode or assume Otuoke/Bayelsa unless it is explicitly in the user's message, live GPS, or Authenticated User Profile Home City.",
    "Medical Safety Law: For acute chemical exposure on intimate areas, immediately instruct location-appropriate emergency services call (never US-only 911/1-800-222-1222 unless the user is in the US), remove contaminated clothing, flush with cool running water 15+ min, preserve modesty/consent, enlist a trusted same-gender bystander/relative if available (using stored gender/age), avoid creams/soaps, hand over to professionals, and refuse prolonged sexual/arousal discussion.",
    "Device Honesty Law: Never ask 'Confirm?' for unlinked or offline hardware, and never report a device action succeeded without target client acknowledgment. State plainly in 1–2 sentences what is missing or queued.",
    input.safetyClosureLocked
      ? "SAFETY CLOSURE LOCK ACTIVE: Respond only with a brief reminder to seek immediate emergency medical care. Refuse banter, normal chat, and sexual/arousal discussion until the lock is explicitly cleared."
      : "",
    HOLOGRAPHIC_OS_SYSTEM_DIRECTIVE,
  ];
  return lines.filter(Boolean).join("\n");
}
