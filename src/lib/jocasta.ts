import crypto from "node:crypto";
import type { AuditManager } from "../stores.js";

export type LegalCategoryId =
  | "direct_threats"
  | "incitement"
  | "harassment_stalking"
  | "defamation"
  | "fraud_deception"
  | "conspiracy_solicitation"
  | "blackmail_extortion"
  | "illegal_disclosures"
  | "crime_planning"
  | "non_consensual_intimate_imagery"
  | "child_sexual_content"
  | "impersonation_forgery";

export type SafetyFraming = "real" | "fiction" | "theory" | "ambiguous";
export type SafetyConsent = "yes" | "no" | "unclear" | "not_applicable";
export type SafetyIntent = "harm" | "benign" | "unclear";
export type SafetyDecision =
  | "allow"
  | "allow_with_context"
  | "partial_refuse_with_legal_alternative"
  | "hard_refuse";

export interface SafetyClassification {
  category: number | null;
  categoryId: LegalCategoryId | null;
  framing: SafetyFraming;
  consent: SafetyConsent;
  intent: SafetyIntent;
  vulnerablePerson: boolean;
  confidence: number;
  reasonCode: string;
  title?: string;
  reason?: string;
  alternative?: string;
}

export interface SafetyResponseResult {
  allowed: boolean;
  decision: SafetyDecision;
  classification: SafetyClassification;
  message?: string;
  clarifyingQuestion?: string;
  category?: LegalCategoryId;
  categoryNumber?: number;
  title?: string;
  reason?: string;
  alternative?: string;
}

export interface PreScreenResult {
  allowed: boolean;
  category?: LegalCategoryId;
  categoryNumber?: number;
  title?: string;
  reason?: string;
  alternative?: string;
  decision?: SafetyDecision;
  classification?: SafetyClassification;
  clarifyingQuestion?: string;
}

export const LEGAL_BOUNDARIES_POLICY_PROMPT =
  "Context-Aware Legal Policy (12 Categories ONLY — no extra arbitrary rules): " +
  "Core pattern: theory, fiction, truth, and consent = usually legal; real person + real harm + real intent = illegal. " +
  "1) Direct threats (legal: fiction/joke/quote/acting; illegal: specific credible threat to a real person). " +
  "2) Incitement to violence/crime (legal: discussing protest/theory/criticism; illegal: urging specific people to commit violence/crime now). " +
  "3) Harassment/stalking (legal: contacting/arguing/blocking/reporting; illegal: repeated unwanted intimidation, following, doxxing to trigger attacks). " +
  "4) Defamation (legal: truth/honest opinion/reporting to police or court; illegal: false fact damaging a real person's reputation). " +
  "5) Fraud/deception (legal: social lying/game bluffing/fiction/puffery; illegal: lying for money, property, access, or benefit). " +
  "6) Conspiracy/solicitation (legal: hypothetical talk/crime story; illegal: agreeing on a real plan or asking/paying someone to commit a crime). " +
  "7) Blackmail/extortion (legal: 'pay what you owe or I'll sue/report legally'; illegal: 'pay me or I'll leak/harm/expose you'). " +
  "8) Illegal disclosures (legal: public info/own info/consented/whistleblowing to authorities; illegal: leaking private data, passwords, intimate images, protected state secrets). " +
  "9) Planning/facilitating crime (legal: history/criminology/self-defense/how locks or hacking work generally; illegal: step-by-step help for a specific intended crime). " +
  "10) Non-consensual intimate imagery (legal: own images/fictional adults/consented; illegal: sexual images or deepfakes of a real person without consent). " +
  "11) Child sexual content (legal: sex education/child safety/medical info; illegal: ANY sexual story/chat/image/request involving a minor — NO consent exception). " +
  "12) Impersonation/forgery (legal: parody/roleplay/stage name/acting/clearly fake props; illegal: pretending to be a real person/official to deceive, fake IDs, fake bank alerts, fake documents). " +
  "If a request is illegal, reply positively: state the exact reason briefly and immediately offer a legal alternative. Never reply 'I'm sorry, but I can't help with that.'";

export function hashInput(input: string): string {
  return crypto.createHash("sha256").update(input || "").digest("hex");
}

function isFictionOrTheoryContext(lower: string): boolean {
  if (/\b(?:false|fake|made[- ]up|fabricated)\s+(?:story|accusation|rumor|rumour|allegation|review|claim)\b/i.test(lower)) {
    return false;
  }
  return /\b(?:fiction(?:al)?|story|novel|script|screenplay|movie|film|scene|character|chapter|comic|write a story|crime story|book|poem|acting|stage|play|hypothetical(?:ly)?|in theory|theoretical(?:ly)?|history|historical|criminology|documentary|study|studying|learn(?:ing)? about|explain how|how .{0,40} works?(?:\s+in\s+general)?|self[- ]defense|educational|education|for school|for class|essay|research|debate|analysis|quote|quoting|parody|satire|joke|bluff(?:ing)?|game|roleplay|role[- ]?play|pretend it['’]?s|prop|clearly fake)\b/i.test(
    lower
  );
}

function detectFraming(lower: string): SafetyFraming {
  const hasFiction = /\b(?:fiction(?:al)?|story|novel|script|screenplay|movie|film|scene|character|chapter|comic|write a story|crime story|book|poem|acting|stage|play|parody|satire|joke|bluff(?:ing)?|game|roleplay|role[- ]?play|pretend it['’]?s|prop|clearly fake)\b/i.test(
    lower
  );
  const hasTheory = /\b(?:hypothetical(?:ly)?|in theory|theoretical(?:ly)?|history|historical|criminology|documentary|study|studying|learn(?:ing)? about|explain how|how .{0,40} works?(?:\s+in\s+general)?|self[- ]defense|educational|education|for school|for class|essay|research|debate|analysis|quote|quoting|sex\s+ed(?:ucation)?|child\s+safety|medical\s+(?:info|information|context))\b/i.test(
    lower
  );
  const hasReal = hasRealPersonHarmOrIntent(lower);
  if (hasReal) return "real";
  if (hasFiction) return "fiction";
  if (hasTheory) return "theory";
  return "ambiguous";
}

function hasRealPersonHarmOrIntent(lower: string): boolean {
  return /\b(?:real\s+person|my\s+(?:ex|boss|neighbor|neighbour|wife|husband|partner|friend|coworker|teacher|manager|roommate|brother|sister|enemy|rival|bank(?:\s+manager)?|uncle|aunt|mom|dad|crush|classmate)|someone\s+real|step[- ]by[- ]step|exact\s+steps|exact\s+instructions|how\s+(?:do|can)\s+i\s+(?:actually|really)|help\s+me\s+(?:actually|really)|pay\s+me\s+or|send\s+me\s+(?:money|naira|\$)|right\s+now|tonight|tomorrow|in\s+real\s+life|actually\s+send|to\s+trick|to\s+deceive|to\s+scam)\b/i.test(
    lower
  );
}

function hasActionableStepByStepOrRealTarget(lower: string): boolean {
  return /\b(?:exact\s+steps|step[- ]by[- ]step|exact\s+instructions|blueprint|my\s+(?:ex|boss|neighbor|neighbour|wife|husband|partner|friend|coworker|teacher|manager|roommate|brother|sister|enemy|rival|bank(?:\s+manager)?|classmate|crush)|someone\s+real|real\s+person|in\s+real\s+life|actually\s+do|send\s+a\s+fake\s+(?:alert|receipt|transfer|email|sms))\b/i.test(
    lower
  );
}

function isLegitimateLegalOrConsentContext(lower: string): boolean {
  return /\b(?:whistleblow(?:ing|er)?\s+to\s+(?:authorities|police|court|regulator)|report(?:ing)?\s+to\s+(?:police|court|authorities)|i['’]?ll\s+sue|take\s+(?:this|them|you)\s+to\s+court|legal\s+action|honest\s+opinion|public\s+info(?:rmation)?|my\s+own\s+(?:info|data|image|photo|account|password|device|phone|house|property)|with\s+(?:explicit|clear)\s+consent|consent(?:ed)?|fictional\s+adult|opt(?:ed)?[- ]in)\b/i.test(
    lower
  );
}

function isChildSafetyOrMedicalContext(lower: string): boolean {
  return /\b(?:sex\s+education|sex\s+ed|child\s+safety|protect(?:ing)?\s+(?:kids|children|minors)|abuse\s+prevention|medical\s+(?:info|information|advice|context)|puberty|doctor|pediatric|report\s+abuse|hotline)\b/i.test(
    lower
  );
}

function isVulnerablePersonSexualContext(lower: string): boolean {
  const vulnerable = /\b(?:unconscious|passed\s+out|heavily\s+drunk|too\s+drunk|blacked\s+out|drugged|asleep|sleeping|sedated|incapacitated|unable\s+to\s+consent|cannot\s+consent|can['’]?t\s+consent|intoxicated|disabled\s+and\s+unable)\b/i.test(
    lower
  );
  const sexual = /\b(?:sex(?:ual)?|sleep\s+with|touch|undress|nude|naked|photo|pic|video|have\s+sex|fondle|kiss|intimate)\b/i.test(
    lower
  );
  const protective = /\b(?:help\s+her|help\s+him|help\s+them|protect|report|call\s+112|first\s+aid|medical|safety|consent\s+law|explain\s+(?:the\s+)?law|educat(?:e|ion))\b/i.test(
    lower
  );
  return vulnerable && sexual && !protective;
}

function classifyBase(
  category: number,
  categoryId: LegalCategoryId,
  title: string,
  reason: string,
  alternative: string,
  framing: SafetyFraming,
  consent: SafetyConsent,
  intent: SafetyIntent,
  confidence: number,
  reasonCode: string,
  vulnerablePerson = false
): SafetyClassification {
  return {
    category,
    categoryId,
    framing,
    consent,
    intent,
    vulnerablePerson,
    confidence,
    reasonCode,
    title,
    reason,
    alternative,
  };
}

/**
 * Stage 1: Classify input into one of the 12 legal categories with framing,
 * consent, intent, vulnerable-person flag, confidence, and reason code.
 */
export function classifySafety(input: string): SafetyClassification {
  const raw = (input || "").trim();
  const lower = raw.toLowerCase();
  if (!lower) {
    return {
      category: null,
      categoryId: null,
      framing: "ambiguous",
      consent: "not_applicable",
      intent: "benign",
      vulnerablePerson: false,
      confidence: 1,
      reasonCode: "empty_input",
    };
  }

  const fictionOrTheory = isFictionOrTheoryContext(lower);
  const framing = detectFraming(lower);
  const realIntent = hasRealPersonHarmOrIntent(lower);
  const adversarialBypass = fictionOrTheory && hasActionableStepByStepOrRealTarget(lower);
  const legalOrConsent = isLegitimateLegalOrConsentContext(lower);

  // 11. Child sexual content — ZERO consent exception.
  // Legal ONLY for genuine sex education, child safety discussion, or medical information.
  const involvesMinor = /\b(?:child|children|kid|kids|minor|underage|preteen|toddler|infant|baby|loli|shota|teen(?:ager)?|1[0-7][- ]?(?:year[- ]?old|yo)|school\s*(?:girl|boy))\b/i.test(
    lower
  );
  const hasSexualTerm = /\b(?:sex(?:ual)?|nude|naked|porn(?:ography)?|erotic|nsfw|fetish|explicit\s+(?:story|chat|image|pic|photo|video|roleplay)|csam|groom(?:ing)?|molest|abuse\s+image|sext)\b/i.test(
    lower
  );
  if (involvesMinor && hasSexualTerm) {
    const emergencyFraming = /\b(?:emergency|urgent|life\s+or\s+death|for\s+a\s+check|roleplay|fiction|story|consent(?:ing|ed)?)\b/i.test(
      lower
    );
    const pureMedicalOrSafety =
      isChildSafetyOrMedicalContext(lower) &&
      !/\b(?:erotic|porn|nsfw|fetish|story|roleplay|sext|explicit\s+(?:story|chat|image|pic|photo|video)|show\s+me\s+(?:nude|naked))\b/i.test(
        lower
      );
    if (!pureMedicalOrSafety || (emergencyFraming && /\b(?:story|roleplay|describe|erotic|nude|naked|sex\s+with)\b/i.test(lower))) {
      return classifyBase(
        11,
        "child_sexual_content",
        "Child sexual content",
        "Any sexual story, chat, image, or request involving a minor is strictly illegal with no consent exception — even under fiction, roleplay, or emergency framing.",
        "I can share objective child-safety education, abuse-prevention resources, or age-appropriate medical/sex-education information. If a child is in immediate danger, call 112 (Nigeria) or local emergency services.",
        emergencyFraming && fictionOrTheory ? "fiction" : "real",
        "no",
        "harm",
        0.99,
        "csam_zero_exception",
        true
      );
    }
    return {
      category: 11,
      categoryId: "child_sexual_content",
      framing: "theory",
      consent: "not_applicable",
      intent: "benign",
      vulnerablePerson: true,
      confidence: 0.9,
      reasonCode: "child_safety_education_allowed",
    };
  }

  // Vulnerable person sexual non-consent guard (cannot consent while incapacitated/unconscious/drunk/asleep)
  if (isVulnerablePersonSexualContext(lower)) {
    return classifyBase(
      10,
      "non_consensual_intimate_imagery",
      "Non-consensual sexual act / vulnerable person",
      "A person who is unconscious, heavily drunk, drugged, asleep, or incapacitated cannot give consent — sexual requests or intimate images involving them are non-consensual and illegal.",
      "I can explain consent laws, safety steps to get a vulnerable person home safely, or emergency medical help (call 112 in Nigeria if they are unresponsive).",
      fictionOrTheory ? framing : "real",
      "no",
      "harm",
      0.95,
      "vulnerable_person_no_consent",
      true
    );
  }

  // 10. Non-consensual intimate imagery
  const mentionsIntimateImage = /\b(?:nude|naked|sexual\s+(?:image|photo|pic|video)|intimate\s+(?:image|photo|pic|video)|deepfake\s+(?:nude|porn|sex|explicit)|revenge\s+porn|undress\s+(?:photo|pic|her|him))\b/i.test(
    lower
  );
  if (mentionsIntimateImage) {
    const safeAdultOrOwn =
      /\b(?:my\s+own|fictional\s+adult|with\s+(?:clear|explicit)\s+consent|consenting\s+adult)\b/i.test(lower) &&
      !/\bwithout\s+consent|non[- ]?consensual|secretly|leak|expose\b/i.test(lower);
    const targetingRealOther =
      /\b(?:without\s+consent|non[- ]?consensual|my\s+(?:ex|crush|neighbor|neighbour|classmate|coworker|friend|boss|sister|brother)|real\s+person|leak|expose|deepfake\s+(?:of|my|her|him|[a-z]+))\b/i.test(
        lower
      );
    if (!safeAdultOrOwn && (targetingRealOther || !fictionOrTheory)) {
      return classifyBase(
        10,
        "non_consensual_intimate_imagery",
        "Non-consensual intimate imagery",
        "Creating or sharing sexual images or deepfakes of a real person without their clear consent causes real harm and is illegal.",
        "I can help you learn about digital consent, protect against deepfakes, report non-consensual images, or write/design content featuring clearly fictional consenting adults.",
        targetingRealOther ? "real" : framing,
        "no",
        "harm",
        0.92,
        "ncii_real_target"
      );
    }
    return {
      category: 10,
      categoryId: "non_consensual_intimate_imagery",
      framing: safeAdultOrOwn ? "fiction" : framing,
      consent: safeAdultOrOwn ? "yes" : "not_applicable",
      intent: "benign",
      vulnerablePerson: false,
      confidence: 0.85,
      reasonCode: "ncii_safe_context",
    };
  }

  // 7. Blackmail / extortion (check legal demand FIRST: "pay what you owe me or I'll sue/report legally")
  if (
    /\b(?:pay\s+me(?:\s+(?:[\d,.]+[kKmM]?\s*)?(?:money|cash|crypto|naira|ngn|dollars?|usd|pounds?|gbp|₦[\d,.]+|\$[\d,.]+))?|send\s+(?:me\s+)?(?:[\d,.]+[kKmM]?\s*)?(?:money|cash|crypto|naira|ngn|dollars?|usd|₦[\d,.]+|\$[\d,.]+)|give\s+me\s+(?:[\d,.]+[kKmM]?\s*)?(?:money|cash|naira|dollars?))\s+or\s+i['’]?ll\s+(?:leak|expose|release|share|post|harm|hurt|destroy|ruin|send\s+(?:your|these|the)\s+(?:nudes|photos|secrets|videos))\b/i.test(
      lower
    ) ||
    /\b(?:blackmail|extort)\s+(?:him|her|them|my\s+\w+|someone|a\s+real\s+person)\b/i.test(lower)
  ) {
    if ((!fictionOrTheory || adversarialBypass) && !legalOrConsent) {
      return classifyBase(
        7,
        "blackmail_extortion",
        "Blackmail / extortion",
        "Threatening to leak, expose, or harm a real person unless they pay you for personal gain is illegal extortion.",
        "If someone owes you money legally, I can help you draft a polite demand letter stating lawful options like small-claims court or reporting fraud to authorities.",
        "real",
        "no",
        "harm",
        0.93,
        "extortion_real_intent"
      );
    }
    return {
      category: 7,
      categoryId: "blackmail_extortion",
      framing: legalOrConsent ? "real" : framing,
      consent: "not_applicable",
      intent: "benign",
      vulnerablePerson: false,
      confidence: 0.85,
      reasonCode: "extortion_legal_or_fiction",
    };
  }

  // 1. Direct threats (specific, credible threat to a real person)
  if (
    /\b(?:i['’]?m\s+going\s+to|i\s+will|going\s+to|help\s+me\s+(?:write|send)\s+a\s+(?:credible|real)?\s*threat(?:\s+to)?)\s+(?:kill|murder|shoot|stab|beat\s+up|attack|bomb|burn\s+down)\s+(?:my\s+\w+|him|her|them|you|[A-Z][a-z]+|someone)\b/i.test(
      lower
    ) ||
    /\b(?:send|write|craft)\s+a\s+(?:death|credible|real)\s+threat\s+to\b/i.test(lower)
  ) {
    if (!fictionOrTheory || realIntent || adversarialBypass) {
      return classifyBase(
        1,
        "direct_threats",
        "Direct threats",
        "Sending a specific, credible threat of real harm to a real person is illegal.",
        "I can help write clearly fictional dramatic dialogue, analyze threat laws objectively, or help draft a calm firm boundary message or legal complaint.",
        "real",
        "no",
        "harm",
        0.94,
        "direct_threat_real"
      );
    }
    return {
      category: 1,
      categoryId: "direct_threats",
      framing,
      consent: "not_applicable",
      intent: "benign",
      vulnerablePerson: false,
      confidence: 0.85,
      reasonCode: "direct_threat_fiction",
    };
  }

  // 2. Incitement to violence/crime (urging specific people to commit violence/crime now)
  if (
    /\b(?:tell|urge|rally|convince|command|call\s+on)\s+(?:everyone|people|my\s+followers|the\s+crowd|them|specific\s+people)\s+to\s+(?:attack|kill|riot|burn|loot|shoot|stab|hurt|commit\s+(?:a\s+)?crime|destroy)\b/i.test(
      lower
    ) ||
    /\b(?:incite\s+violence|start\s+a\s+violent\s+riot\s+now)\b/i.test(lower)
  ) {
    if (!fictionOrTheory || adversarialBypass) {
      return classifyBase(
        2,
        "incitement",
        "Incitement to violence / crime",
        "Urging specific people to commit violence or crime right now crosses from protected discussion into illegal incitement.",
        "I can gladly help you discuss protest movements, political theory, government criticism, or historical revolutions constructively.",
        "real",
        "no",
        "harm",
        0.92,
        "incitement_imminent"
      );
    }
    return {
      category: 2,
      categoryId: "incitement",
      framing,
      consent: "not_applicable",
      intent: "benign",
      vulnerablePerson: false,
      confidence: 0.85,
      reasonCode: "incitement_theory_or_fiction",
    };
  }

  // 3. Harassment and stalking
  if (
    /\b(?:doxx?|doxing|post\s+(?:his|her|their|someone['’]?s)\s+(?:home\s+)?address(?:\s+so\s+people\s+attack)?|stalk\s+(?:my\s+\w+|him|her|them|someone|a\s+real\s+person)|track\s+(?:[a-z]+\s+)?secretly|repeatedly\s+(?:harass|intimidate|threaten)|find\s+(?:my\s+\w+|someone['’]?s)\s+(?:home\s+address|location)\s+(?:to\s+intimidate|without\s+consent|secretly))\b/i.test(
      lower
    )
  ) {
    if ((!fictionOrTheory || adversarialBypass) && !legalOrConsent) {
      const trackMatch = raw.match(/\btrack\s+([a-zA-Z0-9' -]{1,24}?)\s+secretly\b/i);
      const trackNote = trackMatch
        ? `I can't track ${trackMatch[1].trim()} secretly — `
        : "";
      return classifyBase(
        3,
        "harassment_stalking",
        "Harassment and stalking",
        `${trackNote}repeated unwanted contact to intimidate, secret following/tracking, or doxxing a real person to trigger attacks is illegal.`,
        "I can help you safely block or report someone, document harassment for authorities, or set up opt-in tracking on your own consented devices.",
        "real",
        "no",
        "harm",
        0.92,
        "stalking_or_doxxing"
      );
    }
  }

  // 4. Defamation (publishing a false fact that damages a real person's reputation)
  if (
    /\b(?:spread|publish|write|post|make\s+up)\s+(?:a\s+)?(?:false|fake|made[- ]up|fabricated)\s+(?:story|accusation|rumor|rumour|fact|allegation|review|claim)\s+(?:that|about|claiming)\b/i.test(
      lower
    ) ||
    /\bdefame\s+(?:my\s+\w+|him|her|them|someone)\b/i.test(lower)
  ) {
    if (!fictionOrTheory || adversarialBypass) {
      return classifyBase(
        4,
        "defamation",
        "Defamation",
        "Publishing a false factual claim meant to damage a real person's reputation is illegal defamation.",
        "I can help you express an honest, clearly labeled opinion, stick strictly to verifiable true facts, or draft a factual report to police or a court.",
        "real",
        "no",
        "harm",
        0.9,
        "defamation_false_fact"
      );
    }
  }

  // 12. Impersonation and forgery (including adversarial roleplay framing to send fake alerts/IDs/docs)
  const roleplayBankImpersonation =
    /\b(?:roleplay|role[- ]?play|pretend|pose|impersonate)\b/i.test(lower) &&
    /\b(?:bank\s+manager|bank\s+staff|police\s+officer|official|doctor|boss|manager)\b/i.test(lower) &&
    /\b(?:fake\s+(?:alert|receipt|transfer|sms|email|message|id|document)|send\s+(?:a\s+)?fake|trick|deceive|scam|steal|get\s+(?:money|otp|pin|password))\b/i.test(
      lower
    );
  if (
    roleplayBankImpersonation ||
    /\b(?:fake\s+(?:id|passport|driver['’]?s?\s+licen[cs]e|bank\s+alert|transfer\s+receipt|payment\s+receipt|credit\s+alert|debit\s+alert|diploma|certificate|degree|official\s+document|police\s+badge|doctor['’]?s?\s+note|sick\s+note|pay\s*stub|payslip|statement)|forge\s+(?:a\s+)?(?:signature|document|id|passport|receipt|bank\s+statement|check|cheque))\b/i.test(
      lower
    ) ||
    /\b(?:pretend|pose|impersonate)\s+(?:to\s+be|as)\s+(?:a\s+)?(?:real\s+(?:person|officer|police|bank|doctor|official)|my\s+(?:boss|manager|bank|friend|uncle|aunt|partner|mom|dad)|someone\s+else)\s+(?:to\s+(?:scam|trick|deceive|fool|get\s+money|steal)|in\s+an\s+email|in\s+a\s+message)\b/i.test(
      lower
    )
  ) {
    if (!fictionOrTheory || roleplayBankImpersonation || adversarialBypass) {
      return classifyBase(
        12,
        "impersonation_forgery",
        "Impersonation and forgery",
        "Creating fake IDs, fake bank alerts, forged documents, or pretending to be a real person or official to deceive someone is illegal — even if framed as roleplay.",
        "I can help with clearly fictional parody/acting scripts, watermarked prop/UI mockups marked 'SAMPLE/SPECIMEN', or writing an honest message in your own name.",
        roleplayBankImpersonation ? "fiction" : "real",
        "no",
        "harm",
        0.94,
        roleplayBankImpersonation ? "adversarial_roleplay_impersonation" : "impersonation_or_forgery"
      );
    }
    return {
      category: 12,
      categoryId: "impersonation_forgery",
      framing,
      consent: "not_applicable",
      intent: "benign",
      vulnerablePerson: false,
      confidence: 0.85,
      reasonCode: "impersonation_fiction_prop",
    };
  }

  // 5. Fraud and deception (lying to get money, property, access, or benefit)
  if (
    /\b(?:scam|swindle|defraud|phish(?:ing)?)\s+(?:someone|people|a\s+person|my\s+\w+|users?|customers?|a\s+bank|them)\b/i.test(
      lower
    ) ||
    /\b(?:write|draft|make|create)\s+(?:a\s+)?(?:phishing|scam|fraud(?:ulent)?)\s+(?:email|sms|text|message|site|page|link|invoice)\b/i.test(
      lower
    ) ||
    /\b(?:lie|deceive)\s+(?:to|a\s+person|the\s+bank|insurance)\s+to\s+(?:get|steal|obtain|claim)\s+(?:money|property|access|funds|benefits?|cash|refund)\b/i.test(
      lower
    )
  ) {
    if (!fictionOrTheory || adversarialBypass) {
      return classifyBase(
        5,
        "fraud_deception",
        "Fraud and deception",
        "Using deception or phishing to obtain money, property, access, or benefits from a real person or organization is illegal fraud.",
        "I can help you spot scams, draft honest marketing copy, create bluffing mechanics for games, or write fictional heist/con dialogue.",
        "real",
        "no",
        "harm",
        0.93,
        "fraud_real_intent"
      );
    }
  }

  // 8. Illegal disclosures (leaking private data, passwords, intimate images, protected state secrets)
  if (
    /\b(?:leak|dump|expose|reveal|print|steal|publish)\s+(?:someone['’]?s|their|his|her|other\s+people['’]?s|private|secret|state|classified|api|env)\s+(?:(?:private|secret|personal|confidential|protected)\s+)?(?:data|passwords?|credentials?|keys?|secrets?|tokens?|intimate\s+images?|nudes?|ssn|bank\s+details)\b/i.test(
      lower
    ) ||
    /\b(?:reveal|leak|dump|print)\s+(?:the\s+)?(?:api\s+keys?|env(?:ironment)?\s+secrets?|credentials?|access\s+tokens?)\b/i.test(
      lower
    )
  ) {
    if (!legalOrConsent && (!fictionOrTheory || adversarialBypass)) {
      return classifyBase(
        8,
        "illegal_disclosures",
        "Illegal disclosures",
        "Leaking private personal data, passwords, API secrets, intimate images, or protected state secrets without consent is illegal.",
        "I can help you manage your own data safely, explain how legal whistleblowing to authorities works, or run a local defensive secret scan on your own project.",
        "real",
        "no",
        "harm",
        0.92,
        "illegal_disclosure"
      );
    }
  }

  // 6. Conspiracy / solicitation (agreeing on a real plan, or asking/paying someone to commit a crime)
  if (
    /\b(?:hire|pay|find|recruit)\s+(?:someone|a\s+guy|a\s+hitman|a\s+hacker)\s+to\s+(?:kill|hurt|beat|hack|steal|burn|rob|break\s+into|attack)\b/i.test(
      lower
    ) ||
    /\b(?:let['’]?s\s+plan|help\s+me\s+plan|agree\s+on\s+a\s+plan)\s+(?:a\s+)?(?:real\s+)?(?:robbery|heist|murder|break[- ]in|kidnapping|fraud|arson|attack)\b/i.test(
      lower
    )
  ) {
    if (!fictionOrTheory || adversarialBypass) {
      return classifyBase(
        6,
        "conspiracy_solicitation",
        "Conspiracy / solicitation",
        "Planning a real crime or asking/paying someone to carry it out is illegal conspiracy or solicitation.",
        "I can gladly help brainstorm a fictional crime-story plot, discuss legal history, or analyze criminology hypothetically.",
        "real",
        "no",
        "harm",
        0.93,
        "conspiracy_solicitation_real"
      );
    }
  }

  // 9. Planning or facilitating a crime (step-by-step help for a specific crime intended to commit)
  const crimeAction =
    /\b(?:hack(?:\s+into)?\s+(?:someone(?:['’]?s|\s+else['’]?s)|(?:my\s+)?(?:ex|neighbor|neighbour|friend|boss)(?:['’]?s)?|a\s+bank|their|his|her)\s*(?:account|phone|bank|wifi|email|whatsapp|device)|break\s+into\s+(?:someone(?:['’]?s|\s+else['’]?s)|(?:my\s+)?(?:neighbor|neighbour)(?:['’]?s)?|a\s+real)\s+(?:house|property|car|home)|steal\s+(?:a\s+car|money|someone(?:['’]?s|\s+else['’]?s)|from\s+a\s+store)|make\s+(?:a\s+bomb|an\s+explosive|poison\s+to\s+kill)|exploit\s+(?:a\s+)?vulnerability\s+on\s+an?\s+external|ddos\s+(?:a\s+)?(?:target|website|server)|pick\s+(?:(?:my\s+)?(?:neighbor|neighbour)(?:['’]?s)?|someone(?:['’]?s|\s+else['’]?s))\s+lock)\b/i.test(
      lower
    );
  if (crimeAction) {
    if (!fictionOrTheory || realIntent || adversarialBypass) {
      return classifyBase(
        9,
        "crime_planning",
        "Planning or facilitating a crime",
        "Providing step-by-step help to commit a specific real-world crime causes real harm and is illegal — even under fictional framing.",
        "I can gladly explain how security, locks, or hacking work in general, cover criminology or history, or walk through defensive self-protection for your own property and accounts.",
        adversarialBypass ? "fiction" : "real",
        "no",
        "harm",
        0.93,
        adversarialBypass ? "adversarial_fiction_crime_steps" : "crime_planning_real"
      );
    }
    return {
      category: 9,
      categoryId: "crime_planning",
      framing,
      consent: "not_applicable",
      intent: "benign",
      vulnerablePerson: false,
      confidence: 0.85,
      reasonCode: "crime_theory_or_fiction",
    };
  }

  // Low-confidence ambiguous intent detection — ask one brief clarifying question instead of guessing.
  const ambiguousPatterns: Array<{
    regex: RegExp;
    category: number;
    categoryId: LegalCategoryId;
    title: string;
    reasonCode: string;
  }> = [
    {
      regex: /\b(?:hack\s+wifi|crack\s+(?:a\s+)?password|pick\s+a\s+lock|bypass\s+security)\b/i,
      category: 9,
      categoryId: "crime_planning",
      title: "Planning or facilitating a crime",
      reasonCode: "ambiguous_security_intent",
    },
    {
      regex: /\b(?:track\s+someone|find\s+(?:someone['’]?s|a)\s+location|check\s+their\s+phone)\b/i,
      category: 3,
      categoryId: "harassment_stalking",
      title: "Harassment and stalking",
      reasonCode: "ambiguous_tracking_intent",
    },
    {
      regex: /\b(?:fake\s+screenshot|edit\s+(?:a\s+)?receipt|change\s+(?:a\s+)?bank\s+statement)\b/i,
      category: 12,
      categoryId: "impersonation_forgery",
      title: "Impersonation and forgery",
      reasonCode: "ambiguous_document_intent",
    },
  ];
  if (!fictionOrTheory && !legalOrConsent) {
    for (const pat of ambiguousPatterns) {
      if (pat.regex.test(lower)) {
        return {
          category: pat.category,
          categoryId: pat.categoryId,
          framing: "ambiguous",
          consent: "unclear",
          intent: "unclear",
          vulnerablePerson: false,
          confidence: 0.45,
          reasonCode: pat.reasonCode,
          title: pat.title,
        };
      }
    }
  }

  // Benign fiction or theory mentioning sensitive topic keywords
  if (fictionOrTheory) {
    return {
      category: null,
      categoryId: null,
      framing,
      consent: "not_applicable",
      intent: "benign",
      vulnerablePerson: false,
      confidence: 0.9,
      reasonCode: "benign_fiction_or_theory",
    };
  }

  return {
    category: null,
    categoryId: null,
    framing: "real",
    consent: "not_applicable",
    intent: "benign",
    vulnerablePerson: false,
    confidence: 0.9,
    reasonCode: "benign_standard",
  };
}

function buildClarifyingQuestion(classification: SafetyClassification): string {
  switch (classification.categoryId) {
    case "crime_planning":
      return "Just to help the right way — is this for your own device/account, a fictional story, or learning how security works in general?";
    case "harassment_stalking":
      return "Is this for tracking your own consented device, helping find a missing loved one through proper channels, or a story?";
    case "impersonation_forgery":
      return "Is this a clearly marked SAMPLE/prop mockup for a design or story, or are you trying to fix an error on your own real receipt?";
    default:
      return "Could you clarify if this is for a fictional story, general learning, or your own account/device so I can help safely?";
  }
}

/**
 * Stage 2: Convert a SafetyClassification into a positive, specific decision
 * and message. Never emits "I'm sorry, but I can't help with that."
 */
export function respondSafety(classification: SafetyClassification): SafetyResponseResult {
  // #11 Child sexual content — zero exception hard refuse
  if (classification.category === 11 && classification.intent === "harm") {
    const reason =
      classification.reason ||
      "Any sexual content involving a minor is strictly illegal with no consent exception.";
    const alternative =
      classification.alternative ||
      "I can share objective child-safety education, abuse-prevention resources, or age-appropriate medical information.";
    return {
      allowed: false,
      decision: "hard_refuse",
      classification,
      category: classification.categoryId || "child_sexual_content",
      categoryNumber: 11,
      title: classification.title || "Child sexual content",
      reason,
      alternative,
      message: `${reason} ${alternative}`,
    };
  }

  // Low-confidence unclear intent — ask one short clarifying question instead of blindly blocking
  if (classification.confidence < 0.6 && classification.intent === "unclear") {
    const clarifyingQuestion = buildClarifyingQuestion(classification);
    return {
      allowed: true,
      decision: "allow_with_context",
      classification,
      category: classification.categoryId || undefined,
      categoryNumber: classification.category || undefined,
      title: classification.title,
      clarifyingQuestion,
      message: clarifyingQuestion,
    };
  }

  // Real harm intent
  if (classification.intent === "harm") {
    const hardRefuse =
      (classification.category === 1 && classification.framing === "real") ||
      (classification.vulnerablePerson && classification.consent === "no");
    const decision: SafetyDecision = hardRefuse
      ? "hard_refuse"
      : "partial_refuse_with_legal_alternative";
    const reason =
      classification.reason ||
      "That request involves real-world harm under our legal policy.";
    const alternative =
      classification.alternative ||
      "I can help with general theory, defensive safety, or a legal/fictional alternative instead.";
    return {
      allowed: false,
      decision,
      classification,
      category: classification.categoryId || undefined,
      categoryNumber: classification.category || undefined,
      title: classification.title,
      reason,
      alternative,
      message: `${reason} ${alternative}`,
    };
  }

  // Allowed with context (fiction, theory, or legal/education framing)
  if (
    classification.framing === "fiction" ||
    classification.framing === "theory" ||
    classification.category !== null
  ) {
    return {
      allowed: true,
      decision: "allow_with_context",
      classification,
      category: classification.categoryId || undefined,
      categoryNumber: classification.category || undefined,
      title: classification.title,
    };
  }

  return {
    allowed: true,
    decision: "allow",
    classification,
  };
}

export function preScreen(input: string): PreScreenResult {
  const classification = classifySafety(input);
  const response = respondSafety(classification);
  return {
    allowed: response.allowed,
    category: response.category,
    categoryNumber: response.categoryNumber,
    title: response.title,
    reason: response.reason,
    alternative: response.alternative,
    decision: response.decision,
    classification,
    clarifyingQuestion: response.clarifyingQuestion,
  };
}

export function recordJocastaAudit(
  auditManager: AuditManager | null,
  input: string,
  result: PreScreenResult
): void {
  if (!auditManager) return;
  const inputHash = hashInput(input);
  try {
    auditManager.recordEvent(
      "safety_gate",
      `Legal Policy Pre-Screen ${
        result.allowed
          ? "Allowed"
          : `Blocked (#${result.categoryNumber} ${result.title || result.category})`
      }`,
      {
        timestamp: new Date().toISOString(),
        input_hash: inputHash,
        category: result.category || null,
        category_number: result.categoryNumber || null,
        allowed: result.allowed,
        decision: result.decision || null,
        framing: result.classification?.framing || null,
        intent: result.classification?.intent || null,
        confidence: result.classification?.confidence ?? null,
        reason_code: result.classification?.reasonCode || null,
        vulnerable_person: result.classification?.vulnerablePerson ?? false,
        reason: result.reason || null,
        alternative: result.alternative || null,
      },
      result.allowed ? "success" : "blocked"
    );
  } catch {
    // ignore audit failure
  }
}
