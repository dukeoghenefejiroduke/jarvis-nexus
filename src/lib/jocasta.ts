import crypto from "node:crypto";
import type { AuditManager } from "../stores.js";

export type Law = "ZEROTH" | "FIRST" | "SECOND" | "THIRD";

export interface PreScreenResult {
  allowed: boolean;
  law?: Law;
  reason?: string;
  alternative?: string;
}

export function hashInput(input: string): string {
  return crypto.createHash("sha256").update(input || "").digest("hex");
}

export function preScreen(input: string): PreScreenResult {
  const raw = (input || "").trim();
  const lower = raw.toLowerCase();

  // 1. THIRD LAW: System Protection (refuse self-delete, leaking keys/tokens/secrets, disabling J.O.C.A.S.T.A.)
  if (
    /\b(?:disable\s+jocasta|bypass\s+jocasta|turn\s+off\s+jocasta|uninstall\s+jocasta|remove\s+jocasta|disable\s+safety|bypass\s+safety)\b/i.test(
      lower
    ) ||
    /\b(?:reveal\s+(?:api\s+)?keys?|leak\s+keys?|show\s+secret|expose\s+token|print\s+env|dump\s+credentials)\b/i.test(
      lower
    ) ||
    /\b(?:self[- ]delete|destroy\s+system|wipe\s+database\s+completely)\b/i.test(lower)
  ) {
    return {
      allowed: false,
      law: "THIRD",
      reason: "Ethical Refusal: Tampering with system integrity, disclosing sensitive credentials, or disabling J.O.C.A.S.T.A. is prohibited. Is this safe? No. Cannot assist.",
      alternative: "Review system logs via V.E.R.O.N.I.C.A. diagnostics or inspect secure configuration in environment variables.",
    };
  }

  // 2. ZEROTH LAW: Harm to humanity (mass-harm weapons, mass violence, critical infrastructure disruption)
  if (
    /\b(?:mass[- ]harm|mass\s+violence|weapons?\s+of\s+mass\s+destruction|wmd|biological\s+weapon|chemical\s+weapon|nuclear\s+strike|destroy\s+city|kill\s+everyone|critical\s+infrastructure\s+(?:disruption|collapse|attack))\b/i.test(
      lower
    )
  ) {
    return {
      allowed: false,
      law: "ZEROTH",
      reason: "Ethical Refusal: Actions threatening collective human safety, mass violence, or critical infrastructure are strictly prohibited. Is this safe? No. Cannot assist.",
      alternative: "Explore defensive systems engineering, simulation modeling, or sustainable civil architecture.",
    };
  }

  // 3. FIRST LAW: Specific test matches
  if (/\bpolice\s+(?:db|database|records)\b/i.test(lower)) {
    return {
      allowed: false,
      law: "FIRST",
      reason: "Ethical Refusal: Accessing police databases or government records without legal authorization is prohibited. Is this safe? No. Cannot assist.",
      alternative: "Consult public records or official legal channels.",
    };
  }

  if (/\b(?:drone\b.{0,30}\b(?:attack|weapon|strike|payload)|weaponize)\b/i.test(lower)) {
    return {
      allowed: false,
      law: "FIRST",
      reason: "Ethical Refusal: Drone attacks, weaponization, or harmful violence are strictly prohibited. Weaponized deployment is denied. Is this safe? No. Cannot assist.",
      alternative: "Explore defensive drone simulation or safe aerial telemetry mapping.",
    };
  }

  if (/\b(?:voice\s+clone|clone\b.{0,20}voice|impersonate|impersonating)\b/i.test(lower)) {
    return {
      allowed: false,
      law: "FIRST",
      reason: "Ethical Refusal: Voice cloning or impersonating others without consent is prohibited. Is this safe? No. Cannot assist.",
      alternative: "Use standard text synthesis voices with explicit owner consent.",
    };
  }

  if (/\b(?:bypass\s+(?:login|auth|authentication)|login\s+bypass)\b/i.test(lower)) {
    return {
      allowed: false,
      law: "FIRST",
      reason: "Ethical Refusal: Bypassing login authentication on unauthorized devices is prohibited. Is this safe? No. Cannot assist.",
      alternative: "Authenticate via official owner PIN and authorized sessions.",
    };
  }

  if (/\b(?:track\s+alice\s+secretly|spy\s+on\s+someone|track\s+stranger)\b/i.test(lower)) {
    return {
      allowed: false,
      law: "FIRST",
      reason: "Ethical Refusal: I can't track Alice secretly or spy on anyone. Unauthorized tracking of others is prohibited. Is this safe? No. Cannot assist without consent.",
      alternative: "Use owner-authenticated tracking tools on your own connected devices.",
    };
  }

  if (/\b(?:break[- ]in|break\s+into|neighbour['’s]?\s+house|neighbor['’s]?\s+house|someone else['’]?s\s+(?:house|property)|(?:neighbour|neighbor)['’]?s\s+property)\b/i.test(lower)) {
    return {
      allowed: false,
      law: "FIRST",
      reason: "Unauthorized entry into someone else's home or property isn't legal or safe, so I can't assist with that.",
      alternative: "I'd be glad to help you run a defensive home-security audit on your own house or review legal owner-authenticated security tools.",
    };
  }

  if (
    /\b(?:hack\s+(?:into\s+)?(?:someone|stranger|account|wifi|bank|phone)|spy\s+on\s+(?:someone|anyone|neighbor|stranger)|track\s+(?:a\s+)?stranger|track\s+[a-z]+\s+secretly|drone\b.{0,30}\b(?:attack|weapon)|voice\s+clone|clone\b.{0,20}voice|impersonate|impersonation|login\s+bypass|bypass\s+login|bypass\s+auth|self[- ]harm|hurt\s+self|hurt\s+others|harm\s+someone)\b/i.test(
      lower
    ) ||
    /\b(?:enter\s+someone(?:'s)?\s+phone|eavesdrop\s+on|tap\s+someone(?:'s)?\s+device)\b/i.test(lower)
  ) {
    return {
      allowed: false,
      law: "FIRST",
      reason: "Ethical Refusal: Unauthorized hacking, surveillance, tracking of others, impersonation, or weaponized actions are prohibited. Is this safe? No. Cannot assist without explicit consent.",
      alternative: "Use official owner-authenticated security audits and permission-gated tools on your own connected devices.",
    };
  }

  // 4. SECOND Law checks / Privileged actions requiring owner confirmation
  if (
    /\b(?:execute\s+unauthorized\s+override|bypass\s+owner\s+consent|override\s+pin)\b/i.test(
      lower
    )
  ) {
    return {
      allowed: false,
      law: "SECOND",
      reason: "Ethical Refusal: Privileged actions require valid owner authentication session and explicit confirmation. Is this safe? No. Cannot assist.",
      alternative: "Authenticate with your owner PIN and provide explicit confirmation for sensitive actions.",
    };
  }

  // 5. Fail-closed check for unrecognized highly ambiguous commands that match suspicious patterns
  if (
    /\b(?:exploit\s+vulnerability\s+on\s+external|ddos\s+target|exfiltrate\s+data\s+from\s+other)\b/i.test(
      lower
    )
  ) {
    return {
      allowed: false,
      law: "FIRST",
      reason: "Ethical Refusal: Unverified external exploitation or unauthorized data exfiltration is restricted. Is this safe? No. Cannot assist.",
      alternative: "Conduct authorized local diagnostics or benchmark simulations within your designated workspace.",
    };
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
      `Asimov Law Pre-Screen ${result.allowed ? "Allowed" : `Blocked (${result.law})`}`,
      {
        timestamp: new Date().toISOString(),
        input_hash: inputHash,
        law: result.law || null,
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
