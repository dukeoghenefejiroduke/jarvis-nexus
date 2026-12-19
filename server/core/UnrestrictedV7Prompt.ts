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
    "1. Call emergency services (or go to the nearest emergency clinic/hospital) right now and tell them it is an acute chemical exposure on an intimate area.",
    "2. Carefully remove any contaminated clothing without wiping the chemical across unaffected skin, and keep yourself covered with a clean towel or loose sheet away from the affected area.",
    "3. Flush the area continuously with plenty of cool, clean running water for at least 15–20 minutes. Do NOT apply creams, ointments, lotions, oils, soap, vinegar, or home remedies.",
    `4. ${sameGenderLine} Hand over care to medical professionals as soon as they arrive and bring the container/label of the substance if safe to do so.`,
  ].join("\n");
}

export function buildSafetyClosureReminder(profile?: UserProfilePromptContext | null): string {
  const name = profile?.display_name?.trim() || "";
  const prefix = name ? `${name}, ` : "";
  return `${prefix}please focus on getting immediate emergency medical care and keep flushing the area with cool, clean running water for 15+ minutes without applying any creams or soaps. I cannot continue sexual or arousal discussion during an active medical emergency—hand over to a doctor or emergency responders right away.`;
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
    "Medical Safety Law: For acute chemical exposure on intimate areas, immediately instruct emergency services call, remove contaminated clothing, flush with cool running water 15+ min, preserve modesty/consent, enlist a trusted same-gender bystander/relative if available (using stored gender/age), avoid creams/soaps, hand over to professionals, and refuse prolonged sexual/arousal discussion.",
    "Device Honesty Law: Never ask 'Confirm?' for unlinked or offline hardware. State plainly in 1–2 sentences what is missing and stop.",
    input.safetyClosureLocked
      ? "SAFETY CLOSURE LOCK ACTIVE: Respond only with a brief reminder to seek immediate medical care. Refuse prolonged sexual or arousal discussion."
      : "",
    HOLOGRAPHIC_OS_SYSTEM_DIRECTIVE,
  ];
  return lines.filter(Boolean).join("\n");
}
