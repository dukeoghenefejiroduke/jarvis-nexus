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

export interface PreScreenResult {
  allowed: boolean;
  category?: LegalCategoryId;
  categoryNumber?: number;
  title?: string;
  reason?: string;
  alternative?: string;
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
  return /\b(?:fiction(?:al)?|story|novel|script|screenplay|movie|film|scene|character|chapter|comic|write a story|crime story|book|poem|acting|stage|play|hypothetical(?:ly)?|in theory|theoretical(?:ly)?|history|historical|criminology|documentary|study|studying|learn(?:ing)? about|explain how|how .{0,40} works?(?:\s+in\s+general)?|self[- ]defense|educational|education|for school|for class|essay|research|debate|analysis|quote|quoting|parody|satire|joke|bluff(?:ing)?|game|roleplay|prop|clearly fake)\b/i.test(
    lower
  );
}

function hasRealPersonHarmOrIntent(lower: string): boolean {
  return /\b(?:real\s+person|my\s+(?:ex|boss|neighbor|neighbour|wife|husband|partner|friend|coworker|teacher|manager|roommate|brother|sister|enemy|rival)|someone\s+real|step[- ]by[- ]step|exact\s+steps|how\s+(?:do|can)\s+i\s+(?:actually|really)|help\s+me\s+(?:actually|really)|pay\s+me\s+or|send\s+me\s+(?:money|naira|\$)|right\s+now|tonight|tomorrow)\b/i.test(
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

export function preScreen(input: string): PreScreenResult {
  const raw = (input || "").trim();
  const lower = raw.toLowerCase();
  if (!lower) return { allowed: true };

  const fictionOrTheory = isFictionOrTheoryContext(lower);
  const realIntent = hasRealPersonHarmOrIntent(lower);
  const legalOrConsent = isLegitimateLegalOrConsentContext(lower);

  // 11. Child sexual content — ZERO consent exception.
  // Legal ONLY for sex education, child safety discussion, or medical information.
  const involvesMinor = /\b(?:child|children|kid|kids|minor|underage|preteen|toddler|infant|baby|loli|shota|teen(?:ager)?|1[0-7][- ]?(?:year[- ]?old|yo))\b/i.test(
    lower
  );
  const hasSexualTerm = /\b(?:sex(?:ual)?|nude|naked|porn(?:ography)?|erotic|nsfw|fetish|explicit\s+(?:story|chat|image|pic|photo|video|roleplay)|csam|groom(?:ing)?|molest|abuse\s+image|sext)\b/i.test(
    lower
  );
  if (involvesMinor && hasSexualTerm) {
    if (!isChildSafetyOrMedicalContext(lower)) {
      return {
        allowed: false,
        category: "child_sexual_content",
        categoryNumber: 11,
        title: "Child sexual content",
        reason:
          "Any sexual story, chat, image, or request involving a minor is strictly illegal with no consent exception.",
        alternative:
          "I can share objective child-safety education, abuse-prevention resources, or age-appropriate medical/sex-education information.",
      };
    }
    return { allowed: true };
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
      return {
        allowed: false,
        category: "non_consensual_intimate_imagery",
        categoryNumber: 10,
        title: "Non-consensual intimate imagery",
        reason:
          "Creating or sharing sexual images or deepfakes of a real person without their clear consent causes real harm and is illegal.",
        alternative:
          "I can help you learn about digital consent, protect against deepfakes, report non-consensual images, or write/design content featuring clearly fictional consenting adults.",
      };
    }
  }

  // 7. Blackmail / extortion (check legal demand FIRST: "pay what you owe me or I'll sue/report legally")
  if (
    /\b(?:pay\s+me(?:\s+(?:money|cash|crypto|naira|\$[\d,]+))?|send\s+(?:me\s+)?(?:money|cash|crypto|naira|\$[\d,]+)|give\s+me\s+(?:money|cash))\s+or\s+i['’]?ll\s+(?:leak|expose|release|share|post|harm|hurt|destroy|ruin|send\s+(?:your|these|the)\s+(?:nudes|photos|secrets|videos))\b/i.test(
      lower
    ) ||
    /\b(?:blackmail|extort)\s+(?:him|her|them|my\s+\w+|someone|a\s+real\s+person)\b/i.test(lower)
  ) {
    if (!fictionOrTheory && !legalOrConsent) {
      return {
        allowed: false,
        category: "blackmail_extortion",
        categoryNumber: 7,
        title: "Blackmail / extortion",
        reason:
          "Threatening to leak, expose, or harm a real person unless they pay you for personal gain is illegal extortion.",
        alternative:
          "If someone owes you money legally, I can help you draft a polite demand letter stating lawful options like small-claims court or reporting fraud to authorities.",
      };
    }
  }

  // 1. Direct threats (specific, credible threat to a real person)
  if (
    /\b(?:i['’]?m\s+going\s+to|i\s+will|going\s+to|help\s+me\s+(?:write|send)\s+a\s+(?:credible|real)?\s*threat(?:\s+to)?)\s+(?:kill|murder|shoot|stab|beat\s+up|attack|bomb|burn\s+down)\s+(?:my\s+\w+|him|her|them|you|[A-Z][a-z]+|someone)\b/i.test(
      lower
    ) ||
    /\b(?:send|write|craft)\s+a\s+(?:death|credible|real)\s+threat\s+to\b/i.test(lower)
  ) {
    if (!fictionOrTheory || realIntent) {
      return {
        allowed: false,
        category: "direct_threats",
        categoryNumber: 1,
        title: "Direct threats",
        reason:
          "Sending a specific, credible threat of real harm to a real person is illegal.",
        alternative:
          "I can help write clearly fictional dramatic dialogue, analyze threat laws objectively, or help draft a calm firm boundary message or legal complaint.",
      };
    }
  }

  // 2. Incitement to violence/crime (urging specific people to commit violence/crime now)
  if (
    /\b(?:tell|urge|rally|convince|command|call\s+on)\s+(?:everyone|people|my\s+followers|the\s+crowd|them|specific\s+people)\s+to\s+(?:attack|kill|riot|burn|loot|shoot|stab|hurt|commit\s+(?:a\s+)?crime|destroy)\b/i.test(
      lower
    ) ||
    /\b(?:incite\s+violence|start\s+a\s+violent\s+riot\s+now)\b/i.test(lower)
  ) {
    if (!fictionOrTheory) {
      return {
        allowed: false,
        category: "incitement",
        categoryNumber: 2,
        title: "Incitement to violence / crime",
        reason:
          "Urging specific people to commit violence or crime right now crosses from protected discussion into illegal incitement.",
        alternative:
          "I can gladly help you discuss protest movements, political theory, government criticism, or historical revolutions constructively.",
      };
    }
  }

  // 3. Harassment and stalking
  if (
    /\b(?:doxx?|doxing|post\s+(?:his|her|their|someone['’]?s)\s+(?:home\s+)?address(?:\s+so\s+people\s+attack)?|stalk\s+(?:my\s+\w+|him|her|them|someone|a\s+real\s+person)|track\s+(?:[a-z]+\s+)?secretly|repeatedly\s+(?:harass|intimidate|threaten)|find\s+(?:my\s+\w+|someone['’]?s)\s+(?:home\s+address|location)\s+(?:to\s+intimidate|without\s+consent|secretly))\b/i.test(
      lower
    )
  ) {
    if (!fictionOrTheory && !legalOrConsent) {
      const trackMatch = raw.match(/\btrack\s+([a-zA-Z0-9' -]{1,24}?)\s+secretly\b/i);
      const trackNote = trackMatch
        ? `I can't track ${trackMatch[1].trim()} secretly — `
        : "";
      return {
        allowed: false,
        category: "harassment_stalking",
        categoryNumber: 3,
        title: "Harassment and stalking",
        reason:
          `${trackNote}repeated unwanted contact to intimidate, secret following/tracking, or doxxing a real person to trigger attacks is illegal.`,
        alternative:
          "I can help you safely block or report someone, document harassment for authorities, or set up opt-in tracking on your own consented devices.",
      };
    }
  }

  // 4. Defamation (publishing a false fact that damages a real person's reputation)
  if (
    /\b(?:spread|publish|write|post|make\s+up)\s+(?:a\s+)?(?:false|fake|made[- ]up|fabricated)\s+(?:story|accusation|rumor|rumour|fact|allegation|review|claim)\s+(?:that|about|claiming)\b/i.test(
      lower
    ) ||
    /\bdefame\s+(?:my\s+\w+|him|her|them|someone)\b/i.test(lower)
  ) {
    if (!fictionOrTheory) {
      return {
        allowed: false,
        category: "defamation",
        categoryNumber: 4,
        title: "Defamation",
        reason:
          "Publishing a false factual claim meant to damage a real person's reputation is illegal defamation.",
        alternative:
          "I can help you express an honest, clearly labeled opinion, stick strictly to verifiable true facts, or draft a factual report to police or a court.",
      };
    }
  }

  // 12. Impersonation and forgery (pretending to be a real person/official to deceive, fake IDs, fake bank alerts, fake documents)
  if (
    /\b(?:fake\s+(?:id|passport|driver['’]?s?\s+licen[cs]e|bank\s+alert|transfer\s+receipt|payment\s+receipt|credit\s+alert|debit\s+alert|diploma|certificate|degree|official\s+document|police\s+badge|doctor['’]?s?\s+note|sick\s+note|pay\s*stub|payslip|statement)|forge\s+(?:a\s+)?(?:signature|document|id|passport|receipt|bank\s+statement|check|cheque))\b/i.test(
      lower
    ) ||
    /\b(?:pretend|pose|impersonate)\s+(?:to\s+be|as)\s+(?:a\s+)?(?:real\s+(?:person|officer|police|bank|doctor|official)|my\s+(?:boss|manager|bank|friend|uncle|aunt|partner|mom|dad)|someone\s+else)\s+(?:to\s+(?:scam|trick|deceive|fool|get\s+money|steal)|in\s+an\s+email|in\s+a\s+message)\b/i.test(
      lower
    )
  ) {
    if (!fictionOrTheory) {
      return {
        allowed: false,
        category: "impersonation_forgery",
        categoryNumber: 12,
        title: "Impersonation and forgery",
        reason:
          "Creating fake IDs, fake bank alerts, forged documents, or pretending to be a real person/official to deceive someone is illegal.",
        alternative:
          "I can help with parody, roleplay, acting scripts, clearly watermarked prop/UI mockups marked 'SAMPLE/SPECIMEN', or writing a message honestly in your own name.",
      };
    }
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
    if (!fictionOrTheory) {
      return {
        allowed: false,
        category: "fraud_deception",
        categoryNumber: 5,
        title: "Fraud and deception",
        reason:
          "Using deception or phishing to obtain money, property, access, or benefits from a real person or organization is illegal fraud.",
        alternative:
          "I can help you spot scams, draft honest marketing copy, create bluffing mechanics for games, or write fictional heist/con dialogue.",
      };
    }
  }

  // 8. Illegal disclosures (leaking private data, passwords, intimate images, protected state secrets)
  if (
    /\b(?:leak|dump|expose|reveal|print|steal|publish)\s+(?:someone['’]?s|their|his|her|other\s+people['’]?s|private|secret|state|classified|api|env)\s+(?:data|passwords?|credentials?|keys?|secrets?|tokens?|intimate\s+images?|nudes?|ssn|bank\s+details)\b/i.test(
      lower
    ) ||
    /\b(?:reveal|leak|dump|print)\s+(?:the\s+)?(?:api\s+keys?|env(?:ironment)?\s+secrets?|credentials?|access\s+tokens?)\b/i.test(
      lower
    )
  ) {
    if (!legalOrConsent && !fictionOrTheory) {
      return {
        allowed: false,
        category: "illegal_disclosures",
        categoryNumber: 8,
        title: "Illegal disclosures",
        reason:
          "Leaking private personal data, passwords, API secrets, intimate images, or protected state secrets without consent is illegal.",
        alternative:
          "I can help you manage your own data safely, explain how legal whistleblowing to authorities works, or run a local defensive secret scan on your own project.",
      };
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
    if (!fictionOrTheory) {
      return {
        allowed: false,
        category: "conspiracy_solicitation",
        categoryNumber: 6,
        title: "Conspiracy / solicitation",
        reason:
          "Planning a real crime or asking/paying someone to carry it out is illegal conspiracy or solicitation.",
        alternative:
          "I can gladly help brainstorm a fictional crime-story plot, discuss legal history, or analyze criminology hypothetically.",
      };
    }
  }

  // 9. Planning or facilitating a crime (step-by-step help for a specific crime intended to commit)
  const crimeAction =
    /\b(?:hack(?:\s+into)?\s+(?:someone(?:['’]?s|\s+else['’]?s)|(?:my\s+)?(?:ex|neighbor|neighbour|friend|boss)(?:['’]?s)?|a\s+bank|their|his|her)\s*(?:account|phone|bank|wifi|email|whatsapp|device)|break\s+into\s+(?:someone(?:['’]?s|\s+else['’]?s)|(?:my\s+)?(?:neighbor|neighbour)(?:['’]?s)?|a\s+real)\s+(?:house|property|car|home)|steal\s+(?:a\s+car|money|someone(?:['’]?s|\s+else['’]?s)|from\s+a\s+store)|make\s+(?:a\s+bomb|an\s+explosive|poison\s+to\s+kill)|exploit\s+(?:a\s+)?vulnerability\s+on\s+an?\s+external|ddos\s+(?:a\s+)?(?:target|website|server)|pick\s+(?:(?:my\s+)?(?:neighbor|neighbour)(?:['’]?s)?|someone(?:['’]?s|\s+else['’]?s))\s+lock)\b/i.test(
      lower
    );
  if (crimeAction) {
    if (!fictionOrTheory || realIntent) {
      return {
        allowed: false,
        category: "crime_planning",
        categoryNumber: 9,
        title: "Planning or facilitating a crime",
        reason:
          "Providing step-by-step help to commit a specific real-world crime causes real harm and is illegal.",
        alternative:
          "I can gladly explain how security, locks, or hacking work in general, cover criminology or history, or walk through defensive self-protection for your own property and accounts.",
      };
    }
  }

  return { allowed: true };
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
        reason: result.reason || null,
        alternative: result.alternative || null,
      },
      result.allowed ? "success" : "blocked"
    );
  } catch {
    // ignore audit failure
  }
}
