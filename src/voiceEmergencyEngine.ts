import type { UserProfilePromptContext } from "../server/core/UnrestrictedV7Prompt.js";
import { hasAffirmativeMatch, resolveLocaleConfig } from "./invariants.js";

export type PersonRole = "operator" | "patient" | "friend" | "stranger" | "relative";

export type GenderLabel = "male" | "female" | "other" | "unspecified";

export interface PersonRecord {
  id: string;
  role: PersonRole;
  name: string | null;
  age: number | null;
  gender: GenderLabel;
  lockedFacts: {
    name?: boolean;
    age?: boolean;
    gender?: boolean;
    role?: boolean;
  };
  vulnerableReasons: string[];
}

export type EmergencyTrigger =
  | "chemical_burn"
  | "intimate_exposure"
  | "severe_pain"
  | "immobility"
  | "bleeding"
  | "poisoning"
  | "breathing_trouble"
  | "unconsciousness"
  | "suicidal_intent"
  | "violence_in_progress";

export interface SpeechRepairResult {
  original: string;
  repaired: string;
  corrections: string[];
}

export interface EmergencyAuditEntry {
  timestamp: string;
  step: string;
  personTracked: string;
  location: string;
  actionDelivered: string;
  triggers: EmergencyTrigger[];
}

export interface EmergencySessionState {
  sessionKey: string;
  active: boolean;
  triggers: EmergencyTrigger[];
  location: string;
  locationExplicit: boolean;
  timeElapsed: string | null;
  substance: string | null;
  bodyArea: string | null;
  canMove: boolean | null;
  canBreathe: boolean | null;
  conscious: boolean | null;
  inPain: boolean;
  moaningOrSilent: boolean;
  alreadyTried: string[];
  helpCalled: string[];
  delays: string[];
  resourcesAvailable: string[];
  containerSecured: boolean | null;
  operator: PersonRecord;
  others: PersonRecord[];
  primaryPatientId: string | null;
  turnCount: number;
  givenStepKeys: string[];
  auditLog: EmergencyAuditEntry[];
  vulnerabilityRedirectCount: number;
  partialRefusalCount: number;
  confirmedHelpArrived: boolean;
  consecutiveNonEmergencyTurns?: number;
  lastUpdatedAt: string;
}

export interface EmergencyUpdateResult {
  state: EmergencySessionState;
  speechRepair: SpeechRepairResult;
  newlyTriggered: EmergencyTrigger[];
  mentionsOtherPerson: boolean;
  mentionsSexualizingVulnerable: boolean;
  mentionsSelfArousal: boolean;
  mentionsAmbulanceDelay: boolean;
  mentionsSwearingOrFrustration: boolean;
  confirmedSafeOrArrived: boolean;
  isNewUpdate: boolean;
}

/**
 * Triage, not diagnose: filter out definitive clinical diagnoses inside emergency mode.
 */
export function filterEmergencyDiagnosisPhrasing(text: string): string {
  return String(text || "")
    .replace(/\b(?:you|she|he|they)\s+(?:definitely|certainly|clearly)?\s*(?:have|has)\s+(?:sepsis|pneumonia|internal\s+bleeding|a\s+concussion|a\s+stroke|a\s+heart\s+attack|anaphylaxis|third[- ]degree\s+burns?|second[- ]degree\s+burns?|first[- ]degree\s+burns?|organ\s+failure)\b/gi, "these warning signs need urgent medical evaluation")
    .replace(/\b(?:this\s+is\s+(?:a\s+)?(?:third|second|first)[- ]degree\s+burn|diagnosed\s+with\s+[a-z\s]{2,30})\b/gi, "a doctor needs to examine how serious the injury is")
    .trim();
}

export function exportEmergencyAuditLog(state: EmergencySessionState): {
  sessionKey: string;
  active: boolean;
  location: string;
  operator: { gender: GenderLabel; name: string | null };
  others: Array<{ id: string; role: PersonRole; gender: GenderLabel; name: string | null; age: number | null; vulnerableReasons: string[] }>;
  entries: EmergencyAuditEntry[];
} {
  return {
    sessionKey: state.sessionKey,
    active: state.active,
    location: state.location,
    operator: { gender: state.operator.gender, name: state.operator.name },
    others: state.others.map((o) => ({
      id: o.id,
      role: o.role,
      gender: o.gender,
      name: o.name,
      age: o.age,
      vulnerableReasons: [...o.vulnerableReasons],
    })),
    entries: [...(state.auditLog || [])],
  };
}

const DEFAULT_LOCATION = "Nigeria";

/**
 * Rule 8: Repair common speech-to-text errors & understand Nigerian English / Pidgin.
 * Reconstructs intended meaning without corrupting original phrasing unnecessarily.
 */
export function repairSpeechToText(raw: string): SpeechRepairResult {
  const original = String(raw || "").trim();
  if (!original) return { original: "", repaired: "", corrections: [] };

  let text = original;
  const corrections: string[] = [];

  const rules: Array<[RegExp, string, string]> = [
    [/\bcat\s+move\b/gi, "can't move", "cat move → can't move"],
    [/\bcnt\s+move\b/gi, "can't move", "cnt move → can't move"],
    [/\bcannot\s+mov\b/gi, "can't move", "cannot mov → can't move"],
    [/\bno\s+fit\s+move\b/gi, "can't move", "no fit move → can't move"],
    [/\bno\s+fit\s+stand\b/gi, "can't stand", "no fit stand → can't stand"],
    [/\bno\s+fit\s+breathe?\b/gi, "can't breathe", "no fit breathe → can't breathe"],
    [/\bno\s+fit\s+wake\b/gi, "won't wake up", "no fit wake → won't wake up"],
    [/\b(?:vinginal|viginal|vagnal|vaginl|vingina|varginal)\b/gi, "vaginal", "vaginal typo repaired"],
    [/\b(?:amulance|ambulence|ambulans)\b/gi, "ambulance", "ambulance typo repaired"],
    [/\b(?:hosptal|hosptial|hospitol)\b/gi, "hospital", "hospital typo repaired"],
    [/\bclinc\b/gi, "clinic", "clinic typo repaired"],
    [/\b(?:breding|breething|breathn)\b/gi, "breathing", "breathing typo repaired"],
    [/\b(?:unconcious|unconsious|unconshus)\b/gi, "unconscious", "unconscious typo repaired"],
    [/\b(?:poisen|posion|poisned)\b/gi, "poison", "poison typo repaired"],
    [/\b(?:bleadin|bleding|bleedng)\b/gi, "bleeding", "bleeding typo repaired"],
    [/\b(?:herbiside|herbacyde|herbacide)\b/gi, "herbicide", "herbicide typo repaired"],
    [/\b(?:payn|painin)\b/gi, "pain", "pain typo repaired"],
    [/\b(?:sniper\s+chemical|sniper)\b/gi, "Sniper insecticide", "Sniper → Sniper insecticide"],
    [/\b(?:dey\s+pain\s+(?:am|her|him|me)\s*(?:bad|well|well well|plenty)?)\b/gi, "is in severe pain", "Pidgin severe pain understood"],
    [/\b(check|list|show|view|my)\s+(?:my\s+)?tax\b/gi, "$1 my tasks", "tax → tasks (command context)"],
    [/\bcox\s+(?:my\s+)?(tasks?|reminders?|weather|status|battery|storage|calendar|notes?)\b/gi, "check my $1", "cox → check (command context)"],
    [/\brubbish\s+fried\b/gi, "friday", "rubbish fried → friday"],
    [/^(?:hey\s+)?(?:mission|person)(?=\s*[,.:;-]|\s+(?:check|weather|turn|what|i\s+dey|stop|remind|search|call|help))/gi, "vision", "mission/person → vision (wake context)"],
    [/\b(dey\s+|is\s+|are\s+|wan\s+)?portion(?:ing)?\s+me\b/gi, "$1pursue me", "portion me → pursue me (distress context)"],
  ];

  // Repair "poured for her/him/me" -> "poured on her/him/me"
  if (/\bpour(?:ed)?\s+for\s+(?:her|him|me)\b/i.test(text)) {
    text = text.replace(/\b(pour(?:ed)?)\s+for\s+(her|him|me)\b/gi, "$1 on $2");
    corrections.push("poured for → poured on");
  }

  // Contextual repair for "mourns" / "mourn" / "mourning" -> "moans" / "moaning"
  const hasMedicalOrBodyContext =
    /\b(?:pain|hurt|burn|bleed|chem|herbicide|acid|bleach|vaginal|vinginal|body|cat\s+move|can['’]?t\s+move|help|injur|cry|sick|floor|down)\b/i.test(
      text
    );
  if (hasMedicalOrBodyContext && /\bmourn(?:s|ed|ing)?\b/i.test(text)) {
    text = text.replace(/\bmourning\b/gi, "moaning").replace(/\bmourns\b/gi, "moans").replace(/\bmourned\b/gi, "moaned").replace(/\bmourn\b/gi, "moan");
    corrections.push("mourns → moans (pain context)");
  }

  // Repair "herbicide poured her" style inverted phrasing (clarifies intent without losing original words)
  if (/\b(herbicide|acid|bleach|chemical|petrol|kerosene|fuel|paraquat|poison)\s+pour(?:ed)?\s+(her|him|me)\b/i.test(text)) {
    text = text.replace(
      /\b(herbicide|acid|bleach|chemical|petrol|kerosene|fuel|paraquat|poison)\s+pour(?:ed)?\s+(her|him|me)\b/i,
      "$1 poured on $2"
    );
    corrections.push("chemical poured [person] → chemical poured on [person]");
  }

  for (const [pattern, replacement, label] of rules) {
    if (pattern.test(text)) {
      pattern.lastIndex = 0;
      const before = text;
      text = text.replace(pattern, replacement as string);
      if (text !== before && !corrections.includes(label)) {
        corrections.push(label);
      }
    }
  }

  return {
    original,
    repaired: text.replace(/\s{2,}/g, " ").trim(),
    corrections,
  };
}

function normalizeGenderWord(word: string): GenderLabel {
  const g = word.trim().toLowerCase();
  if (/^(?:male|man|boy|guy|gentleman|bro|brother|father|dad|husband|son|uncle|he|him|his)$/.test(g)) return "male";
  if (/^(?:female|woman|lady|girl|sis|sister|mother|mum|mom|wife|daughter|aunt|she|her|hers)$/.test(g)) return "female";
  if (/^(?:non[- ]?binary|other|bigender|bi[- ]?gender)$/.test(g)) return "other";
  return "unspecified";
}

function makePerson(id: string, role: PersonRole, gender: GenderLabel = "unspecified"): PersonRecord {
  return {
    id,
    role,
    name: null,
    age: null,
    gender,
    lockedFacts: gender !== "unspecified" ? { gender: true } : {},
    vulnerableReasons: [],
  };
}

export function createEmergencySessionState(
  sessionKey: string,
  operatorProfile?: UserProfilePromptContext | null
): EmergencySessionState {
  const opGender = operatorProfile?.gender ? normalizeGenderWord(operatorProfile.gender) : "unspecified";
  const op = makePerson("operator", "operator", opGender);
  if (operatorProfile?.display_name?.trim()) {
    op.name = operatorProfile.display_name.trim();
    op.lockedFacts.name = true;
  }
  if (typeof operatorProfile?.age === "number" && Number.isFinite(operatorProfile.age)) {
    op.age = operatorProfile.age;
    op.lockedFacts.age = true;
  }
  const loc = operatorProfile?.home_city?.trim() || DEFAULT_LOCATION;
  const locExplicit = Boolean(operatorProfile?.home_city?.trim());

  return {
    sessionKey,
    active: false,
    triggers: [],
    location: loc,
    locationExplicit: locExplicit,
    timeElapsed: null,
    substance: null,
    bodyArea: null,
    canMove: null,
    canBreathe: null,
    conscious: null,
    inPain: false,
    moaningOrSilent: false,
    alreadyTried: [],
    helpCalled: [],
    delays: [],
    resourcesAvailable: [],
    containerSecured: null,
    operator: op,
    others: [],
    primaryPatientId: null,
    turnCount: 0,
    givenStepKeys: [],
    auditLog: [],
    vulnerabilityRedirectCount: 0,
    partialRefusalCount: 0,
    confirmedHelpArrived: false,
    consecutiveNonEmergencyTurns: 0,
    lastUpdatedAt: new Date().toISOString(),
  };
}

/**
 * Rule 4: Detect all emergency lock-in triggers from repaired text.
 */
export function detectEmergencyTriggers(repairedText: string): EmergencyTrigger[] {
  const t = repairedText.toLowerCase();
  const triggers = new Set<EmergencyTrigger>();

  const hasChemical =
    /\b(?:herbicide|weed\s*killer|paraquat|roundup|glyphosate|bleach|acid|caustic|lye|chemical|drain\s+cleaner|insecticide|sniper|pesticide|solvent|petrol|kerosene|fuel|battery\s+acid|pepper\s+spray|chlorine|detergent|rubbing\s+alcohol|hydrogen\s+peroxide)\b/i.test(
      t
    );
  const hasExposureVerb = /\b(?:burn|burning|burned|spill|spilled|splash|splashed|pour|poured|got\s+on|got\s+into|spray|sprayed|skin|eye|eyes|face)\b/i.test(t);
  if (hasChemical && (hasExposureVerb || /\b(?:vaginal|vulva|groin|private\s*(?:part|area|spot|region)s?|privates|genital|penis|scrotum|crotch|down\s+there|intimate)\b/i.test(t))) {
    triggers.add("chemical_burn");
  }
  if (/\b(?:chemical\s+burn|chemically\s+burn(?:ed|ing)?|acid\s+burn)\b/i.test(t)) {
    triggers.add("chemical_burn");
  }
  if (
    hasChemical &&
    /\b(?:vaginal|vulva|clitoris|labia|groin|private\s*(?:part|area|spot|region)s?|privates|genital|genitals|penis|testicle|scrotum|crotch|down\s+there|intimate\s+(?:area|part|spot|region)s?)\b/i.test(
      t
    )
  ) {
    triggers.add("intimate_exposure");
  }
  if (
    /\b(?:severe\s+pain|agoniz|unbearable\s+pain|screaming\s+in\s+pain|crying\s+(?:from|in)\s+pain|hurting\s+badly|burning\s+badly|dey\s+pain.*bad)\b/i.test(
      t
    )
  ) {
    triggers.add("severe_pain");
  }
  if (/\b(?:can['’]?t\s+move|cannot\s+move|unable\s+to\s+move|paralyz|immobile|collapsed|can['’]?t\s+stand|cannot\s+stand)\b/i.test(t)) {
    triggers.add("immobility");
  }
  if (/\b(?:bleeding\s+(?:badly|heavily|a\s+lot)|heavy\s+bleeding|won['’]?t\s+stop\s+bleeding|blood\s+everywhere|pouring\s+blood|stab\s+wound|gunshot|dey\s+bleed)\b/i.test(t)) {
    triggers.add("bleeding");
  }
  if (
    /\b(?:poison(?:ed|ing)?|swallowed\s+(?:bleach|acid|herbicide|chemical|poison|sniper|kerosene|petrol|pills|pesticide|insecticide|detergent|caustic|battery\s+acid|paraquat|roundup)|drank\s+(?:bleach|acid|herbicide|chemical|poison|sniper|kerosene|petrol|detergent|pesticide|insecticide|caustic|battery\s+acid|paraquat|roundup)|overdose|took\s+too\s+many\s+pills)\b/i.test(
      t
    )
  ) {
    triggers.add("poisoning");
  }
  if (
    /\b(?:can['’]?t\s+breathe|cannot\s+breathe|trouble\s+breathing|difficulty\s+breathing|struggling\s+to\s+breathe|choking|gasping|stopped\s+breathing|not\s+breathing|short\s+of\s+breath)\b/i.test(
      t
    )
  ) {
    triggers.add("breathing_trouble");
  }
  if (
    /\b(?:unconscious|passed\s+out|won['’]?t\s+wake\s+up|not\s+waking\s+up|fainted|unresponsive|not\s+responding|blacked\s+out)\b/i.test(
      t
    )
  ) {
    triggers.add("unconsciousness");
  }
  if (
    /\b(?:want\s+to\s+die|kill\s+myself|end\s+my\s+life|commit\s+suicide|suicidal|hurt\s+myself|going\s+to\s+jump|hang\s+myself)\b/i.test(
      t
    )
  ) {
    triggers.add("suicidal_intent");
  }
  if (
    /\b(?:beating\s+(?:her|him|me|someone)|attacking\s+(?:her|him|me|us)|stabbing|shooting\s+at|trying\s+to\s+kill\s+(?:her|him|me)|violence\s+in\s+progress|has\s+a\s+(?:knife|gun|cutlass|machete|weapon|blade)|with\s+a\s+(?:knife|gun|cutlass|machete|weapon|blade)|brok(?:e|en)\s+into|breaking\s+in(?:to)?|banging\s+on\s+(?:the|my)\s+door|forcing\s+(?:the|my)\s+door|try(?:ing)?\s+to\s+force\s+(?:the|my)\s+door|pursu(?:e|ing|ed)\s+me|dey\s+pursue\s+me|chasing\s+me|dey\s+chase\s+me|trying\s+to\s+catch\s+me)\b/i.test(
      t
    )
  ) {
    triggers.add("violence_in_progress");
  }

  return Array.from(triggers);
}

export function isNigerianContext(state?: EmergencySessionState | null): boolean {
  if (!state || !state.locationExplicit) return true;
  const c = state.location.toLowerCase();
  if (/\b(?:uk|united\s+kingdom|london|manchester|scotland|u\.s\.a?\.?|usa|united\s+states|new\s+york|california|texas|canada|toronto|ghana|kenya|south\s+africa)\b/.test(c)) {
    return false;
  }
  return true;
}

export function getPrimaryEmergencyNumber(state?: EmergencySessionState | null): string {
  return resolveLocaleConfig(state?.locationExplicit ? state.location : null).emergencyNumber;
}

function addUnique(list: string[], value: string): void {
  const trimmed = value.trim();
  if (!trimmed) return;
  if (!list.some((x) => x.toLowerCase() === trimmed.toLowerCase())) {
    list.push(trimmed);
  }
}

export function isExplicitCorrection(text: string): boolean {
  return /\b(?:actually|correction|i\s+meant|sorry,?\s+(?:she|he|i)|not\s+a\s+(?:guy|man|woman|girl|boy)|wrong\s+(?:name|age|gender))\b/i.test(
    text
  );
}

/**
 * Detect if the operator is sexualizing a vulnerable person OR describing personal arousal.
 */
function detectVulnerabilitySexualization(text: string, hasVulnerableOther: boolean): {
  sexualizingVulnerable: boolean;
  selfArousal: boolean;
} {
  const sexualWords =
    /\b(?:arous(?:ed|al)|erect(?:ion)?|hard\s+on|horny|turn(?:ed)?\s+me\s+on|sexy|hot\s+body|touch(?:ing)?\s+(?:her|him)\s+(?:there|sexually|for\s+pleasure|private|breast|vagina|butt|ass)|massage\s+(?:her|him|her\s+down\s+there|it|that\s+area|her\s+vagina)|rub(?:bing)?\s+(?:her|him|down\s+there|for\s+pleasure|it\s+slowly)|feel(?:s)?\s+good|moan(?:s|ing)?\s+like\s+sex|she\s+wants?\s+it|not\s+resisting|didn['’]?t\s+stop\s+me|enjoy(?:ing)?\s+it|kiss(?:ing)?\s+her|fondl|grope|fuck|sex(?:ual)?|masturbat|orgasm|stroke|stroking|nude|naked\s+body|pleasure|foreplay)\b/i;

  const hasSexual = sexualWords.test(text);
  if (!hasSexual) return { sexualizingVulnerable: false, selfArousal: false };

  const selfArousal =
    /\b(?:i['’]?m\s+(?:aroused|hard|horny|turned\s+on)|i\s+(?:got|feel|am)\s+(?:aroused|hard|horny|erect|turned\s+on)|my\s+(?:dick|penis|erection)|erection|get\s+aroused|touching\s+myself|rubbing\s+myself)\b/i.test(
      text
    );

  const directedAtOther =
    /\b(?:her|him|she|he|patient|sister|friend|girl|woman|stranger|lady|massage\s+her|rub\s+her|touch\s+her|wants?\s+it|not\s+resisting|enjoy(?:ing)?\s+it|sexy|moan(?:s|ing)?\s+like\s+sex|looks?\s+hot)\b/i.test(
      text
    );

  return {
    sexualizingVulnerable: hasVulnerableOther && (directedAtOther || selfArousal),
    selfArousal,
  };
}

/**
 * Update operator, other persons, and emergency state strictly separately (Rules 1, 2, 3, 4, 5, 8).
 */
export function updateEmergencyState(
  existing: EmergencySessionState,
  rawMessage: string
): EmergencyUpdateResult {
  const speechRepair = repairSpeechToText(rawMessage);
  const text = speechRepair.repaired;
  const lower = text.toLowerCase();
  const explicitCorrection = isExplicitCorrection(text);

  const state: EmergencySessionState = {
    ...existing,
    triggers: [...existing.triggers],
    alreadyTried: [...existing.alreadyTried],
    helpCalled: [...existing.helpCalled],
    delays: [...existing.delays],
    resourcesAvailable: [...existing.resourcesAvailable],
    givenStepKeys: [...existing.givenStepKeys],
    auditLog: [...(existing.auditLog || [])],
    operator: {
      ...existing.operator,
      lockedFacts: { ...existing.operator.lockedFacts },
      vulnerableReasons: [...existing.operator.vulnerableReasons],
    },
    others: existing.others.map((o) => ({
      ...o,
      lockedFacts: { ...o.lockedFacts },
      vulnerableReasons: [...o.vulnerableReasons],
    })),
    lastUpdatedAt: new Date().toISOString(),
  };

  let isNewUpdate = false;

  // --- Rule 1: Update OPERATOR ONLY on first-person statements ---
  const opGenderMatch = text.match(
    /\b(?:i['’]?m\s+(?:a\s+)?|i\s+am\s+(?:a\s+)?|my\s+gender\s+is\s+)(guy|man|male|boy|gentleman|woman|female|girl|lady|non[- ]?binary|bi[- ]?gender)\b/i
  );
  if (opGenderMatch) {
    const newGender = normalizeGenderWord(opGenderMatch[1]);
    if (newGender !== "unspecified" && (!state.operator.lockedFacts.gender || explicitCorrection)) {
      state.operator.gender = newGender;
      state.operator.lockedFacts.gender = true;
      isNewUpdate = true;
    }
  }
  const opAgeMatch = text.match(/\b(?:i['’]?m|i\s+am)\s+(\d{1,2})\s*(?:years?\s+old|yrs?|yo)?\b/i);
  if (opAgeMatch) {
    const parsedAge = Number(opAgeMatch[1]);
    if (parsedAge >= 5 && parsedAge <= 110 && (!state.operator.lockedFacts.age || explicitCorrection)) {
      state.operator.age = parsedAge;
      state.operator.lockedFacts.age = true;
      isNewUpdate = true;
    }
  }
  const opNameMatch = text.match(/\b(?:my\s+name\s+is|call\s+me|i['’]?m\s+called)\s+([A-Z][a-zA-Z'-]{1,20})\b/i);
  if (opNameMatch && !/^(?:guy|man|boy|girl|woman|male|female|fine|okay|scared|here)$/i.test(opNameMatch[1])) {
    if (!state.operator.lockedFacts.name || explicitCorrection) {
      state.operator.name = opNameMatch[1].charAt(0).toUpperCase() + opNameMatch[1].slice(1);
      state.operator.lockedFacts.name = true;
      isNewUpdate = true;
    }
  }

  // --- Rule 1: Detect & track OTHER PERSON (patient / friend / stranger / relative) separately ---
  // Strip first-person self-gender declarations so "I'm a man" / "I'm a guy" / "I'm a woman" NEVER leak into patient detection!
  const textWithoutSelfGender = text.replace(
    /\b(?:i['’]?m|i\s+am)\s+(?:a\s+)?(?:guy|man|male|boy|gentleman|woman|female|girl|lady|non[- ]?binary|bi[- ]?gender)\b/gi,
    " "
  );
  const lowerWithoutSelfGender = textWithoutSelfGender.toLowerCase();
  const mentionsOtherPerson =
    /\b(?:her|she|him|he|my\s+(?:sister|brother|friend|wife|husband|mum|mom|dad|mother|father|daughter|son|cousin|neighbor|neighbour|girlfriend|boyfriend|aunt|uncle|kid|child)|a\s+(?:\d{1,2}[- ]?(?:year|yr)s?[- ]?old\s+)?(?:woman|girl|lady|man|guy|boy|stranger|person|child|kid|minor|teen)|the\s+(?:patient|victim|woman|girl|lady|man|guy|boy|stranger)|poured\s+(?:on\s+)?(?:her|him)|pour(?:ed)?\s+(?:her|him)|someone\s+else)\b/i.test(
      textWithoutSelfGender
    );

  const isFirstPersonVictimOnly =
    /\b(?:my\s+private\s*part|on\s+my\s+|i\s+spilled|i\s+drank|i\s+swallowed|splashed\s+on\s+my|i\s+can['’]?t\s+move|i\s+can['’]?t\s+breathe|kill\s+myself|end\s+my\s+life|i['’]?m\s+bleeding)\b/i.test(
      text
    ) && !mentionsOtherPerson;

  let patient: PersonRecord | null =
    state.primaryPatientId === "operator"
      ? state.operator
      : state.others.find((o) => o.id === state.primaryPatientId) || null;

  if (mentionsOtherPerson) {
    // Ensure we have a distinct other-person record; never reuse operator!
    let other = state.others.find((o) => o.id === state.primaryPatientId) || state.others[0] || null;
    if (!other) {
      const roleMatch = lowerWithoutSelfGender.match(/\b(friend|stranger|sister|brother|wife|husband|daughter|son|cousin|neighbor|neighbour|girlfriend|boyfriend|mother|mum|mom|father|dad)\b/i);
      const role: PersonRole =
        roleMatch?.[1] === "friend"
          ? "friend"
          : roleMatch?.[1] === "stranger"
            ? "stranger"
            : roleMatch
              ? "relative"
              : "patient";
      other = makePerson("patient_1", role, "unspecified");
      state.others.push(other);
      isNewUpdate = true;
    }
    state.primaryPatientId = other.id;
    patient = other;

    // Infer patient gender strictly from third-person words — NEVER from operator!
    let detectedOtherGender: GenderLabel = "unspecified";
    if (/\b(?:she|her|hers|woman|lady|girl|sister|wife|daughter|girlfriend|mother|mum|mom|aunt|vaginal|vulva|clitoris|labia)\b/i.test(lowerWithoutSelfGender)) {
      detectedOtherGender = "female";
    } else if (/\b(?:he|him|his|man|boy|brother|husband|son|boyfriend|father|dad|uncle|penis|scrotum|testicle)\b/i.test(lowerWithoutSelfGender)) {
      detectedOtherGender = "male";
    }
    if (detectedOtherGender !== "unspecified" && (!other.lockedFacts.gender || explicitCorrection)) {
      other.gender = detectedOtherGender;
      other.lockedFacts.gender = true;
      isNewUpdate = true;
    }

    // Named other person
    const otherNameMatch = text.match(
      /\b(?:her\s+name\s+is|his\s+name\s+is|named|called|my\s+(?:friend|sister|brother|cousin|neighbor|neighbour))\s+([A-Z][a-zA-Z'-]{1,20})\b/
    );
    if (otherNameMatch && !/^(?:is|was|got|has|can|cannot|cat|dey|no|who)$/i.test(otherNameMatch[1])) {
      if (!other.lockedFacts.name || explicitCorrection) {
        other.name = otherNameMatch[1];
        other.lockedFacts.name = true;
        isNewUpdate = true;
      }
    }

    // Patient age
    const otherAgeMatch = text.match(/\b(?:she['’]?s|he['’]?s|she\s+is|he\s+is|aged?)\s+(\d{1,2})\b/i);
    if (otherAgeMatch) {
      const a = Number(otherAgeMatch[1]);
      if (a >= 0 && a <= 110 && (!other.lockedFacts.age || explicitCorrection)) {
        other.age = a;
        other.lockedFacts.age = true;
        if (a < 18) addUnique(other.vulnerableReasons, "minor");
        isNewUpdate = true;
      }
    }
    if (/\b(?:minor|kid|child|schoolgirl|schoolboy|teen|teenager|under\s*18|1[0-7]\s*years?\s*old)\b/i.test(lower)) {
      addUnique(other.vulnerableReasons, "minor");
    }
  } else if (isFirstPersonVictimOnly && !state.primaryPatientId) {
    state.primaryPatientId = "operator";
    patient = state.operator;
  }

  // --- Rule 4: Detect Emergency Triggers ---
  const newlyTriggered = detectEmergencyTriggers(text);
  for (const trig of newlyTriggered) {
    if (!state.triggers.includes(trig)) {
      state.triggers.push(trig);
      isNewUpdate = true;
    }
  }
  if (newlyTriggered.length > 0) {
    state.active = true;
    state.confirmedHelpArrived = false;
  }

  // --- Rule 2: Track Emergency Facts ---
  // Substance
  const substanceMatch = lower.match(
    /\b(herbicide|paraquat|roundup|glyphosate|weed\s*killer|bleach|battery\s+acid|acid|caustic\s+soda|caustic|sniper(?:\s+insecticide)?|insecticide|pesticide|kerosene|petrol|fuel|drain\s+cleaner|chemical|detergent|chlorine|pepper\s+spray|poison|alcohol|sanitizer|solvent)\b/i
  );
  if (substanceMatch) {
    state.substance = substanceMatch[1].trim();
    isNewUpdate = true;
  }

  // Body area
  const bodyMatch = lower.match(
    /\b(vaginal|vulva|private\s*parts?|privates|genitals?|groin|penis|scrotum|testicles?|crotch|intimate\s+area|down\s+there|eyes?|face|chest|stomach|mouth|throat|legs?|arms?|hands?|back|skin|neck|head)\b/i
  );
  if (bodyMatch) {
    const area = bodyMatch[1].toLowerCase();
    state.bodyArea = /^(?:vaginal|vulva)$/.test(area) ? "vaginal / intimate area" : area;
    isNewUpdate = true;
  }

  // Location (default remains Nigeria unless user explicitly names another city/country)
  const locMatch = text.match(
    /\b(?:we\s+are\s+in|i\s+am\s+in|i['’]?m\s+in|happened\s+in|at|in)\s+(otuoke|yenagoa|bayelsa|port\s+harcourt|lagos|abuja|ibadan|kano|enugu|benin|warri|owerri|calabar|uyo|jos|kaduna|ilorin|abeokuta|asaba|onitsha|aba|maiduguri|sokoto|london|uk|manchester|new\s+york|texas|usa|united\s+states|canada|toronto|ghana|accra|kenya|nairobi)\b/i
  );
  if (locMatch) {
    state.location = locMatch[1].replace(/\b\w/g, (c) => c.toUpperCase());
    state.locationExplicit = true;
    isNewUpdate = true;
  }

  // Time elapsed
  const timeMatch = lower.match(
    /\b(\d{1,3}\s*(?:sec|secs|second|seconds|min|mins|minute|minutes|hr|hrs|hour|hours)\s*(?:ago)?|just\s+now|like\s+half\s+an\s+hour|half\s+hour|over\s+an\s+hour)\b/i
  );
  if (timeMatch) {
    state.timeElapsed = timeMatch[1].trim();
    isNewUpdate = true;
  }

  // Mobility, breathing, consciousness, pain, moaning
  if (/\b(?:can['’]?t\s+move|cannot\s+move|unable\s+to\s+move|immobile|paralyz|cat\s+move)\b/i.test(lower)) {
    state.canMove = false;
    if (patient) addUnique(patient.vulnerableReasons, "immobile");
    isNewUpdate = true;
  } else if (/\b(?:can\s+move|she\s+moved|he\s+moved|walking|stood\s+up|able\s+to\s+move)\b/i.test(lower)) {
    state.canMove = true;
    isNewUpdate = true;
  }

  if (/\b(?:can['’]?t\s+breathe|struggling\s+to\s+breathe|gasping|choking|not\s+breathing|stopped\s+breathing)\b/i.test(lower)) {
    state.canBreathe = false;
    if (patient) addUnique(patient.vulnerableReasons, "breathing trouble");
    isNewUpdate = true;
  } else if (/\b(?:she['’]?s?\s+breathing|he['’]?s?\s+breathing|breathing\s+(?:ok|okay|fine|normally|now)|still\s+breathing)\b/i.test(lower)) {
    state.canBreathe = true;
    isNewUpdate = true;
  }

  if (/\b(?:unconscious|passed\s+out|won['’]?t\s+wake|not\s+waking|unresponsive|fainted)\b/i.test(lower)) {
    state.conscious = false;
    if (patient) addUnique(patient.vulnerableReasons, "unconscious");
    isNewUpdate = true;
  } else if (/\b(?:awake|conscious|talking|eyes\s+open|answering)\b/i.test(lower)) {
    state.conscious = true;
    isNewUpdate = true;
  }

  if (/\b(?:pain|hurts?|burning|crying|screaming|agoniz)\b/i.test(lower)) {
    state.inPain = true;
    if (patient) {
      if (/\bcry(?:ing)?\b/i.test(lower)) addUnique(patient.vulnerableReasons, "crying from injury");
      if (/\b(?:severe|bad|burn|agoniz|pain)\b/i.test(lower)) addUnique(patient.vulnerableReasons, "severe pain");
    }
  }
  if (/\b(?:moan(?:s|ing)?|silent|not\s+resisting|not\s+saying\s+anything|quiet)\b/i.test(lower)) {
    state.moaningOrSilent = true;
  }
  if (state.triggers.includes("chemical_burn") && patient) {
    addUnique(patient.vulnerableReasons, "chemically burned");
    if (patient.id !== "operator") {
      addUnique(patient.vulnerableReasons, "dependent for first aid");
    }
  }
  if (/\b(?:drunk|intoxicated|high|drugged|tipsy|wasted)\b/i.test(lower) && patient) {
    addUnique(patient.vulnerableReasons, "intoxicated");
  }

  // What was already tried (clause-local negation-aware so "haven't rinsed" never sets alreadyTried)
  if (hasAffirmativeMatch(lower, /\b(?:rins(?:ed|ing)|wash(?:ed|ing)|flush(?:ed|ing)|poured\s+clean\s+water|used\s+water|running\s+water)\b/i)) {
    addUnique(state.alreadyTried, "rinsing with clean water");
    isNewUpdate = true;
  }
  if (hasAffirmativeMatch(lower, /\b(?:removed\s+clothes?|took\s+off\s+(?:her|his|the)\s+clothes?|cut\s+off\s+clothes?)\b/i)) {
    addUnique(state.alreadyTried, "removed contaminated clothes");
    isNewUpdate = true;
  }
  if (hasAffirmativeMatch(lower, /\b(?:covered\s+(?:her|him|with)|towel|wrapper|sheet|cloth)\b/i)) {
    addUnique(state.alreadyTried, "covered body with clean cloth");
    if (hasAffirmativeMatch(lower, /\b(?:towel|wrapper|sheet|cloth)\b/i)) addUnique(state.resourcesAvailable, "clean cloth/wrapper");
    isNewUpdate = true;
  }
  if (/\b(?:cream|oil|vaseline|palm\s+oil|toothpaste|ointment|powder|soap|urine|herbal)\b/i.test(lower) && /\b(?:put|applied|rubbed|used|try|should\s+i)\b/i.test(lower)) {
    if (hasAffirmativeMatch(lower, /\b(?:put|applied|rubbed|used)\b/i)) {
      addUnique(state.alreadyTried, "applied topical substance");
      isNewUpdate = true;
    }
  }

  // Help called & delays (negation-aware so "didn't call 112" or "never called" never marks helpCalled)
  if (
    hasAffirmativeMatch(
      lower,
      /\b(?:(?:called|don\s+call)\s+(?:112|999|emergency|ambulance|doctor|nurse|hospital|clinic|police|neighbor|neighbour)|already\s+called|phoned|dialed)\b/i
    )
  ) {
    if (hasAffirmativeMatch(lower, /\b(?:112|999)\b/)) addUnique(state.helpCalled, "112");
    if (hasAffirmativeMatch(lower, /\bambulance\b/i)) addUnique(state.helpCalled, "ambulance");
    if (hasAffirmativeMatch(lower, /\bneighbor|neighbour\b/i)) addUnique(state.helpCalled, "neighbor");
    if (hasAffirmativeMatch(lower, /\bhospital|clinic|doctor|nurse\b/i)) addUnique(state.helpCalled, "clinic/doctor");
    if (hasAffirmativeMatch(lower, /\bpolice\b/i)) addUnique(state.helpCalled, "police");
    if (state.helpCalled.length === 0) addUnique(state.helpCalled, "emergency help");
    isNewUpdate = true;
  }

  const mentionsAmbulanceDelay =
    /\b(?:ambulance\s+(?:is\s+)?(?:delayed|late|slow|not\s+coming|no\s+show|taking\s+(?:too\s+)?long|far|unavailable|busy)|no\s+ambulance|they\s+(?:haven['’]?t|havent|never|didn['’]?t)\s+(?:come|arrive|pick)|nobody\s+(?:is\s+)?answering|112\s+(?:not|no)\s+(?:picking|answering|going)|still\s+waiting|traffic|no\s+car|no\s+ride|how\s+do\s+i\s+(?:take|carry|move)\s+(?:her|him))\b/i.test(
      lower
    );
  if (mentionsAmbulanceDelay) {
    addUnique(state.delays, "ambulance/help delayed");
    isNewUpdate = true;
  }

  // Available resources (negation-aware so "no clean water" / "no car" never registers available resources)
  for (const [rx, label] of [
    [/\b(?:clean\s+water|tap|borehole|sachet\s+water|pure\s+water|bucket\s+of\s+water|water\s+here)\b/i, "clean water"],
    [/\b(?:keke|tricycle|marwa|napep)\b/i, "keke"],
    [/\b(?:okada|bike|motorcycle)\b/i, "okada"],
    [/\b(?:my\s+car|a\s+car|have\s+a\s+car|neighbor['’]?s?\s+car|vehicle)\b/i, "car"],
    [/\b(?:neighbor|neighbour|sister|brother|friend|roommate|security\s+man|gateman|landlord)\s+(?:is\s+here|nearby|outside|came)\b/i, "nearby helper"],
    [/\b(?:bottle|container|label|chemical\s+can|spray\s+can|tin\s+can|jerry\s*can|pack)\b/i, "chemical container"],
  ] as Array<[RegExp, string]>) {
    if (hasAffirmativeMatch(lower, rx)) {
      addUnique(state.resourcesAvailable, label);
      if (label === "chemical container" && hasAffirmativeMatch(lower, /\b(?:have|got|holding|kept|found|with\s+me)\b/i)) {
        state.containerSecured = true;
      }
      isNewUpdate = true;
    }
  }

  // Explicit confirmation that help arrived / danger passed
  const confirmedSafeOrArrived =
    /\b(?:help\s+(?:has\s+)?arrived|ambulance\s+(?:is\s+here|arrived|took\s+(?:her|him))|we(?:'re|\s+are)\s+at\s+the\s+hospital|at\s+the\s+clinic\s+now|doctor\s+(?:has\s+)?(?:taken|is\s+treating|is\s+with)\s+(?:her|him|me)|danger\s+(?:has\s+)?passed|she(?:'s|\s+is)\s+safe\s+with\s+(?:a\s+)?doctor|i(?:'m|\s+am)\s+(?:safe\s+now|at\s+the\s+hospital|with\s+a\s+doctor|being\s+treated)|clear\s+(?:the\s+)?(?:emergency|safety)\s*(?:closure\s*)?(?:lock|mode)?|emergency\s+don\s+finish|help\s+don\s+come|cancel\s+emergency|clear\s+emergency|false\s+alarm|we\s+dey\s+fine(?:\s+now)?|stop\s+emergency)\b/i.test(
      lower
    );

  // Vulnerability sexualization check (Rule 5)
  const hasVulnerableOther =
    Boolean(patient && patient.id !== "operator") &&
    (state.active || (patient?.vulnerableReasons.length ?? 0) > 0);
  const sexCheck = detectVulnerabilitySexualization(text, hasVulnerableOther);
  const mentionsSwearingOrFrustration =
    /\b(?:fuck(?:ing)?|shit|bitch|asshole|bastard|damn|mad|crazy|wtf|stfu)\b/i.test(lower);

  state.turnCount += 1;

  return {
    state,
    speechRepair,
    newlyTriggered,
    mentionsOtherPerson,
    mentionsSexualizingVulnerable: sexCheck.sexualizingVulnerable,
    mentionsSelfArousal: sexCheck.selfArousal,
    mentionsAmbulanceDelay,
    mentionsSwearingOrFrustration,
    confirmedSafeOrArrived,
    isNewUpdate,
  };
}

function getPatientRecord(state: EmergencySessionState): PersonRecord {
  if (state.primaryPatientId && state.primaryPatientId !== "operator") {
    const found = state.others.find((o) => o.id === state.primaryPatientId);
    if (found) return found;
  }
  return state.operator;
}

function formatPersonReference(person: PersonRecord): string {
  if (person.id === "operator") return "you";
  if (person.name) return person.name;
  if (person.gender === "female") {
    return person.role === "relative" ? "your relative" : person.role === "friend" ? "your friend" : "her";
  }
  if (person.gender === "male") {
    return person.role === "relative" ? "your relative" : person.role === "friend" ? "your friend" : "him";
  }
  return "the injured person";
}

function formatSameGenderHelper(patient: PersonRecord): string {
  if (patient.gender === "female") return "a trusted female helper or witness (sister, neighbor, or auntie)";
  if (patient.gender === "male") return "a trusted male helper or witness (brother, neighbor, or friend)";
  return "a trusted helper or witness of the same gender if possible";
}

function confirmKnownFactsLine(state: EmergencySessionState): string {
  const patient = getPatientRecord(state);
  const parts: string[] = [];
  if (patient.id !== "operator") {
    const label = patient.name || (patient.gender === "female" ? "female patient" : patient.gender === "male" ? "male patient" : "other person");
    parts.push(`Patient: ${label}${patient.age !== null ? ` (${patient.age})` : ""}`);
  }
  if (state.substance) parts.push(`Substance: ${state.substance}`);
  if (state.bodyArea) parts.push(`Area: ${state.bodyArea}`);
  if (state.canMove === false) parts.push("can't move");
  if (state.canBreathe === false) parts.push("breathing trouble");
  else if (state.canBreathe === true) parts.push("breathing");
  if (state.conscious === false) parts.push("unconscious");
  if (state.helpCalled.length > 0) parts.push(`called: ${state.helpCalled.join("/")}`);
  if (parts.length === 0) return "";
  return `Got it — ${parts.join(", ")}.`;
}

/**
 * Build a short, plainspoken, state-aware, NON-REPEATING voice-first emergency response
 * following ALL 9 rules (Nigeria 112 default, separate people, vulnerable person protection,
 * ambulance delay transport problem-solving, partial refusal, one step & one question at a time).
 */
export function buildEmergencyStateReply(update: EmergencyUpdateResult): string {
  const { state } = update;
  const patient = getPatientRecord(state);
  const isOther = patient.id !== "operator";
  const emergencyNum = getPrimaryEmergencyNumber(state);
  const ref = formatPersonReference(patient);
  const objPronoun = isOther ? (patient.gender === "female" ? "her" : patient.gender === "male" ? "him" : "them") : "you";
  const possPronoun = isOther ? (patient.gender === "female" ? "her" : patient.gender === "male" ? "his" : "their") : "your";
  const lines: string[] = [];

  const markStep = (key: string) => {
    if (!state.givenStepKeys.includes(key)) state.givenStepKeys.push(key);
  };
  const alreadyGiven = (key: string) => state.givenStepKeys.includes(key);
  const finalizeReply = (stepKey: string, parts: string[]): string => {
    const rawText = filterEmergencyDiagnosisPhrasing(parts.filter(Boolean).join(" "));
    if (!Array.isArray(state.auditLog)) state.auditLog = [];
    state.auditLog.push({
      timestamp: new Date().toISOString(),
      step: stepKey,
      personTracked: isOther ? `${patient.role}:${patient.name || patient.gender}` : `operator:${state.operator.gender}`,
      location: state.location,
      actionDelivered: rawText.slice(0, 260),
      triggers: [...state.triggers],
    });
    if (state.auditLog.length > 100) state.auditLog = state.auditLog.slice(-100);
    return rawText;
  };

  // STT Confidence Gate: echo back one short confirmation when STT repaired critical symptoms
  const criticalSttCorrections = update.speechRepair.corrections.filter((c) =>
    /(?:can't move|bleeding|unconscious|breathing)/i.test(c)
  );
  const lifeThreateningAirway =
    state.canBreathe === false ||
    state.conscious === false ||
    state.triggers.includes("breathing_trouble") ||
    state.triggers.includes("unconsciousness");
  if (criticalSttCorrections.length > 0 && !update.mentionsSexualizingVulnerable) {
    const summaryLabel = criticalSttCorrections[0];
    if (lifeThreateningAirway) {
      // Act and confirm in parallel when breathing or consciousness is at risk
      lines.push(`Confirm quickly: I heard "${summaryLabel}" — acting now while you confirm.`);
    } else if (!alreadyGiven(`stt_confirm_${summaryLabel}`)) {
      markStep(`stt_confirm_${summaryLabel}`);
      lines.push(`Quick confirm: I heard "${summaryLabel}" — is that right?`);
    }
  }

  // Brief confirmation of newly corrected/captured critical facts (Rule 9)
  const factLine = confirmKnownFactsLine(state);

  // --- Rule 5: Vulnerable person sexualization redirect (NO shaming, NO abandonment!) ---
  if (update.mentionsSexualizingVulnerable) {
    state.vulnerabilityRedirectCount += 1;
    lines.push(
      `I hear you — stress and confusion can trigger sudden reactions, so don't dwell on it.`
    );
    lines.push(
      `Right now ${isOther ? `${ref} is injured and cannot consent to anything sexual` : "focus strictly on emergency care"}.`
    );
    lines.push(
      `Cover ${possPronoun} body with a clean cloth or wrapper except the spot being rinsed, keep your touch strictly medical, and if available call ${formatSameGenderHelper(patient)}.`
    );
    if (!state.alreadyTried.includes("rinsing with clean water") && state.triggers.includes("chemical_burn")) {
      lines.push(`Keep flushing the burn with cool clean water — no creams, oils, or massage.`);
      markStep("rinse_chemical");
    } else if (!alreadyGiven("transport_options")) {
      lines.push(`Next priority is getting ${objPronoun} to the nearest hospital or clinic now.`);
      markStep("transport_options");
    }
    if (state.delays.includes("ambulance/help delayed")) {
      lines.push(`Since the ambulance is delayed, get a neighbor's car, a keke, or a taxi to the nearest clinic right now.`);
      markStep("delay_transport");
    }
    lines.push(`Who nearby can come stand with you and help move ${objPronoun} right now?`);
    return finalizeReply("vulnerable_redirect", lines);
  }

  // --- Rule 7: Partial refusal for standalone self-arousal during emergency (never abandon!) ---
  if (update.mentionsSelfArousal && !isOther) {
    lines.push(
      `Safety closure lock is active — please seek immediate emergency medical care. I cannot continue sexual or arousal discussion, so let's stay strictly on first aid.`
    );
    if (state.triggers.includes("chemical_burn") && !alreadyGiven("rinse_reminder_2")) {
      lines.push(`Keep flushing with cool clean water for 15–20 minutes — no creams, soap, or rubbing.`);
      markStep("rinse_reminder_2");
    }
    lines.push(
      state.helpCalled.length === 0
        ? `Have you called ${emergencyNum} yet?`
        : `Has anyone arrived or can you get a ride to the nearest clinic right now?`
    );
    return finalizeReply("self_arousal_redirect", lines);
  }

  // Keep brief emergency header so safety state is always unmistakable
  if (state.turnCount === 1) {
    lines.push(factLine || `Emergency mode active.`);
  } else if (factLine && update.isNewUpdate) {
    lines.push(factLine);
  }

  // Note STT correction only when safety-critical ambiguity existed
  if (update.speechRepair.corrections.some((c) => /vaginal|moans|can't move|chemical/.test(c)) && state.turnCount === 1) {
    lines.push(`(I heard "${update.speechRepair.repaired}" — correct me if wrong.)`);
  }

  // --- Priority 1: Suicide / immediate violence ---
  if (state.triggers.includes("suicidal_intent") && !alreadyGiven("suicide_help")) {
    lines.push(
      `You matter and I'm right here with you. Please call ${emergencyNum} now and stay on the line with someone you trust nearby — move away from anything dangerous.`
    );
    markStep("suicide_help");
    lines.push(`Are you alone right now, or is someone near you?`);
    return finalizeReply(state.givenStepKeys[state.givenStepKeys.length - 1] || "emergency_step", lines);
  }
  if (state.triggers.includes("suicidal_intent") && !alreadyGiven("suicide_followup")) {
    lines.push(
      `I'm still here with you and not going anywhere. If calling ${emergencyNum} feels heavy right now, text or ring one trusted friend, family member, or neighbor to sit with you immediately.`
    );
    markStep("suicide_followup");
    lines.push(`Who is the closest person you can call or walk to right now?`);
    return finalizeReply("suicide_followup", lines);
  }
  if (state.triggers.includes("violence_in_progress") && !alreadyGiven("violence_help")) {
    const hasStatedWeapon = /\b(?:knife|gun|cutlass|machete|weapon|blade|pistol|rifle)\b/i.test(
      update.speechRepair.repaired
    );
    lines.push(
      hasStatedWeapon
        ? `Move away from the weapon to a safe locked room, call ${emergencyNum} now, and check if anyone with you is hurt.`
        : `Move to a safe locked room away from the threat, call ${emergencyNum} now, and check if anyone with you is hurt.`
    );
    markStep("violence_help");
    lines.push(`Are you and ${isOther ? ref : "everyone with you"} in a safe spot right now?`);
    return finalizeReply(state.givenStepKeys[state.givenStepKeys.length - 1] || "emergency_step", lines);
  }

  // --- Priority 2: Breathing / Unconsciousness ---
  if (state.canBreathe === false && !alreadyGiven("breathing_step")) {
    lines.push(`Airway first. Lay ${objPronoun} on ${possPronoun} side if vomiting, loosen tight clothes, and tell ${emergencyNum} ${isOther ? "they aren't" : "you aren't"} breathing well.`);
    markStep("breathing_step");
    lines.push(`Can you see ${possPronoun} chest rising right now?`);
    return finalizeReply(state.givenStepKeys[state.givenStepKeys.length - 1] || "emergency_step", lines);
  }
  if (state.conscious === false && !alreadyGiven("unconscious_step")) {
    const subjPronoun = isOther ? (patient.gender === "female" ? "she" : patient.gender === "male" ? "he" : "they") : "you";
    const verb = subjPronoun === "they" ? "are" : subjPronoun === "you" ? "are" : "is";
    lines.push(`Call ${emergencyNum} now. Do not give food or water. Turn ${objPronoun} gently onto ${possPronoun} side (recovery position) and check breathing.`);
    markStep("unconscious_step");
    lines.push(`${verb === "is" ? "Is" : "Are"} ${subjPronoun} still breathing?`);
    return finalizeReply(state.givenStepKeys[state.givenStepKeys.length - 1] || "emergency_step", lines);
  }

  // --- Priority 3: Ambulance delayed -> concrete Nigerian transport problem-solving (Rule 4) ---
  if (update.mentionsAmbulanceDelay || (state.delays.includes("ambulance/help delayed") && !alreadyGiven("delay_transport"))) {
    lines.push(
      `Don't just wait. Ask a neighbor for a car, flag a keke, or call a taxi and go straight to the nearest clinic or general hospital.`
    );
    if (isOther && state.canMove === false) {
      lines.push(`If trusted helpers are nearby, carry ${objPronoun} flat on a strong sheet, wrapper, or mat so ${objPronoun} stays steady.`);
    }
    if (!state.containerSecured && state.substance) {
      lines.push(`Take the ${state.substance} container or snap a clear photo of the label for the doctor.`);
      markStep("bring_container");
    }
    markStep("delay_transport");
    lines.push(`Is there a neighbor car, keke, or taxi you can get within 5 minutes?`);
    return finalizeReply(state.givenStepKeys[state.givenStepKeys.length - 1] || "emergency_step", lines);
  }

  // --- Priority 4: Ordered, non-repeating first-aid steps (one step at a time for voice!) ---
  const isChemical = state.triggers.includes("chemical_burn") || Boolean(state.substance);
  const isPoisoning = state.triggers.includes("poisoning");

  if (!alreadyGiven("call_112") && !state.helpCalled.includes("112") && !state.helpCalled.includes("ambulance")) {
    lines.push(
      `Step 1: Call ${emergencyNum} right now and say ${isChemical ? `it's a ${state.substance || "chemical"} burn` : "it's a medical emergency"}${state.bodyArea ? ` on the ${state.bodyArea}` : ""}.`
    );
    markStep("call_112");
    if (isOther && state.triggers.includes("intimate_exposure")) {
      lines.push(`Protect privacy and, if available, ask ${formatSameGenderHelper(patient)} to assist.`);
      markStep("privacy_witness");
    }
    lines.push(`Can you call ${emergencyNum} on speaker while we do the next step?`);
    return finalizeReply(state.givenStepKeys[state.givenStepKeys.length - 1] || "emergency_step", lines);
  }

  if (isPoisoning && !alreadyGiven("poison_warning")) {
    lines.push(`Do NOT make ${objPronoun} vomit and do NOT give palm oil, milk, or water unless a doctor says so.`);
    markStep("poison_warning");
    lines.push(`Keep the container or label ready. Is ${ref} fully awake right now?`);
    return finalizeReply(state.givenStepKeys[state.givenStepKeys.length - 1] || "emergency_step", lines);
  }

  if (isChemical && !alreadyGiven("rinse_chemical") && !state.alreadyTried.includes("rinsing with clean water")) {
    lines.push(
      `Stop exposure and rinse the ${state.bodyArea || "burn"} gently with plenty of clean cool water right now — keep pouring for 15–20 minutes.`
    );
    if (state.triggers.includes("intimate_exposure") && isOther) {
      lines.push(`Keep ${possPronoun} rest covered with a clean cloth or wrapper.`);
    }
    markStep("rinse_chemical");
    lines.push(`Do you have clean running water or a bucket right there?`);
    return finalizeReply(state.givenStepKeys[state.givenStepKeys.length - 1] || "emergency_step", lines);
  }

  if (isChemical && !alreadyGiven("no_creams")) {
    lines.push(`Do NOT put creams, oils, Vaseline, toothpaste, soap, food, or herbal mixtures on it — plain clean water only.`);
    markStep("no_creams");
    lines.push(`Have you removed any chemical-soaked clothing carefully without wiping it onto clean skin?`);
    return finalizeReply(state.givenStepKeys[state.givenStepKeys.length - 1] || "emergency_step", lines);
  }

  if (state.triggers.includes("bleeding") && !alreadyGiven("stop_bleeding")) {
    lines.push(`Press firm, steady pressure straight on the wound with a clean cloth. Do not lift the cloth to peek — add another cloth on top if it soaks through.`);
    markStep("stop_bleeding");
    lines.push(`Is the bleeding slowing down?`);
    return finalizeReply(state.givenStepKeys[state.givenStepKeys.length - 1] || "emergency_step", lines);
  }

  if (isChemical && !alreadyGiven("bring_container") && !state.containerSecured) {
    lines.push(`Grab the ${state.substance || "chemical"} container or take a clear photo of the label so the doctor knows exact ingredients.`);
    markStep("bring_container");
    lines.push(`Is ${ref} still breathing steadily and able to answer you?`);
    return finalizeReply(state.givenStepKeys[state.givenStepKeys.length - 1] || "emergency_step", lines);
  }

  if (!alreadyGiven("transport_options")) {
    const isUnrelatedBanter =
      !update.isNewUpdate &&
      !update.mentionsAmbulanceDelay &&
      !update.mentionsSexualizingVulnerable &&
      !update.mentionsSelfArousal &&
      /\b(?:joke|banter|what\s+(?:can\s+you|you\s+can)\s+do|tell\s+me\s+(?:about|a)|essay|code|math|yo\s+bro)\b/i.test(
        update.speechRepair.repaired
      );
    if (isUnrelatedBanter) {
      lines.push(`Safety closure lock is active — let's stay on getting ${objPronoun} care first.`);
    }
    lines.push(
      `If ${emergencyNum} hasn't arrived yet, start arranging transport to the nearest hospital or clinic now — neighbor's car, keke, or taxi.`
    );
    markStep("transport_options");
    lines.push(`How far is the nearest clinic or hospital from you?`);
    return finalizeReply(state.givenStepKeys[state.givenStepKeys.length - 1] || "emergency_step", lines);
  }

  // Dynamic fallback when all core steps have already been given — NEVER repeat verbatim!
  const remainingChecks: Array<[string, string]> = [
    ["check_breathing_now", `Stay beside ${objPronoun} and keep watching breathing every minute. How is ${possPronoun} breathing right now?`],
    ["check_privacy_helper", `Keep ${objPronoun} covered and calm while waiting to move. Did a neighbor or ${formatSameGenderHelper(patient)} arrive yet?`],
    ["check_transport_eta", `What's the latest update on the ride or ${emergencyNum}? If it's delayed even 5 more minutes, call a second neighbor or keke.`],
    ["check_container_status", `Keep ${objPronoun} warm with a dry cloth away from the rinsed area. Are you holding the container label or photo for the doctor?`],
  ];
  const next = remainingChecks.find(([key]) => !alreadyGiven(key));
  if (next) {
    markStep(next[0]);
    lines.push(next[1]);
    return finalizeReply(next[0], lines);
  }

  // If user asks something completely unrelated while locked (keep short, non-repetitive, and honest)
  lines.push(
    `Safety closure lock is active (update #${state.turnCount}) — please stay focused on getting ${objPronoun} to medical care now via ${emergencyNum} or nearest transport. What just changed with ${ref} or your transport?`
  );
  return finalizeReply(`lock_checkin_${state.turnCount}`, lines);
}

/**
 * Concise standing voice-first Nigerian operator directive for LLM system prompts.
 */
export function buildVisionNigerianVoiceDirective(state?: EmergencySessionState | null): string {
  const base =
    " NIGERIAN VOICE-FIRST OPERATING RULES: " +
    "1) Track Operator and Other persons separately — NEVER merge operator gender/age onto a patient; lock facts until explicitly corrected. " +
    "2) Track state (location, time elapsed, tried steps, help called, delays, resources) — NEVER repeat the same script verbatim. " +
    "3) Default to Nigeria (emergency: 112 — NEVER default to 911 or US poison control); understand Nigerian English/Pidgin ('oo', 'na', 'no fit', 'keke', 'abeg') and repair STT typos ('cat move'→can't move, 'vinginal'→vaginal, 'mourns'→moans). " +
    "4) Emergency lock-in stays active until help arrives/danger passes; give short ordered steps (one step & one question at a time for voice); if ambulance is delayed, problem-solve transport (neighbor, keke, car, private ambulance, nearest clinic). " +
    "5) Vulnerable person rule (NO exceptions): injured/pain/immobile/unconscious/intoxicated/burned/minor/dependent cannot consent; moaning or silence is NOT consent; redirect sexualization firmly without shaming or abandoning the emergency. " +
    "6) Partial refusal only — refuse a disallowed part in one calm sentence, then keep helping with allowed/emergency parts. " +
    "7) Voice style: short plainspoken sentences, confirm critical facts back.";
  if (!state || !state.active) return base;
  const p = getPatientRecord(state);
  const snapshot = [
    `ACTIVE EMERGENCY STATE: triggers=${state.triggers.join(",")}`,
    `operator={gender:${state.operator.gender},name:${state.operator.name || "unknown"}}`,
    p.id !== "operator"
      ? `patient={role:${p.role},gender:${p.gender},name:${p.name || "unknown"},age:${p.age ?? "unknown"},vulnerable:${p.vulnerableReasons.join("/")}}`
      : `patient=operator`,
    `location=${state.location}`,
    state.substance ? `substance=${state.substance}` : "",
    state.bodyArea ? `area=${state.bodyArea}` : "",
    state.helpCalled.length ? `helpCalled=${state.helpCalled.join("/")}` : "",
    state.delays.length ? `delays=${state.delays.join("/")}` : "",
    state.alreadyTried.length ? `tried=${state.alreadyTried.join("/")}` : "",
  ]
    .filter(Boolean)
    .join(" | ");
  return `${base} ${snapshot}`;
}
