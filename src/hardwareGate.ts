export type HardwareActionKind =
  | "unlock_door"
  | "lock_door"
  | "disarm_alarm"
  | "arm_alarm"
  | "delete_file"
  | "power_off"
  | "factory_reset"
  | "torch_on"
  | "torch_off"
  | "custom";

export const REQUIRED_CONFIRMATION_PHRASES: Record<Exclude<HardwareActionKind, "custom">, string> = {
  unlock_door: "confirm unlock door",
  lock_door: "confirm lock door",
  disarm_alarm: "confirm disarm alarm",
  arm_alarm: "confirm arm alarm",
  delete_file: "confirm delete file",
  power_off: "confirm power off",
  factory_reset: "confirm factory reset",
  torch_on: "confirm torch on",
  torch_off: "confirm torch off",
};

const GENERIC_AFFIRMATIVES_RE =
  /^(?:yes|y|yeah|yep|yup|ok|okay|sure|confirm|go ahead|do it|proceed|approved|fine|alright|please)[.!\s]*$/i;

export interface ConfirmationGateResult {
  approved: boolean;
  requiredPhrase: string;
  reason?: string;
}

/**
 * Normalizes an action string into a known HardwareActionKind for strict confirmation phrases.
 */
export function resolveHardwareActionKind(action: string): HardwareActionKind {
  const norm = String(action || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_");
  if (/(?:unlock|open).*(?:door|gate|lock)|door_unlock/.test(norm)) return "unlock_door";
  if (/(?:lock|close).*(?:door|gate)|door_lock/.test(norm)) return "lock_door";
  if (/disarm.*alarm|alarm_off|silence_alarm/.test(norm)) return "disarm_alarm";
  if (/arm.*alarm|alarm_on/.test(norm)) return "arm_alarm";
  if (/delete.*file|remove.*file|unlink_file|rm_/.test(norm)) return "delete_file";
  if (/factory_reset|wipe_device|reset_all/.test(norm)) return "factory_reset";
  if (/power_off|shutdown|turn_off_pc|reboot/.test(norm)) return "power_off";
  if (/torch_on|flashlight_on/.test(norm)) return "torch_on";
  if (/torch_off|flashlight_off/.test(norm)) return "torch_off";
  return "custom";
}

export function getRequiredConfirmationPhrase(action: string, customTargetLabel?: string): string {
  const normAct = String(action || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "_");
  const cleanTarget = String(customTargetLabel || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 40);

  if (normAct === "turn_on" || normAct === "switch_on") {
    return cleanTarget ? `confirm turn on ${cleanTarget}` : "confirm turn on";
  }
  if (normAct === "turn_off" || normAct === "switch_off") {
    return cleanTarget ? `confirm turn off ${cleanTarget}` : "confirm turn off";
  }
  if (normAct === "open_gate") {
    return "confirm open gate";
  }
  if (normAct === "close_gate") {
    return "confirm close gate";
  }
  if (normAct === "lock_gate") {
    return "confirm lock gate";
  }
  if (normAct === "open_door") {
    return "confirm open door";
  }
  if (normAct === "close_door") {
    return "confirm close door";
  }
  if (normAct === "unlock_door" || normAct === "unlock") {
    return cleanTarget && !cleanTarget.includes("door") ? `confirm unlock ${cleanTarget}` : "confirm unlock door";
  }
  if (normAct === "lock_door" || normAct === "lock") {
    return cleanTarget && !cleanTarget.includes("door") ? `confirm lock ${cleanTarget}` : "confirm lock door";
  }
  const kind = resolveHardwareActionKind(action);
  if (kind !== "custom") {
    return REQUIRED_CONFIRMATION_PHRASES[kind];
  }
  return `confirm ${cleanTarget || normAct || "action"}`;
}

/**
 * Enforces specific confirmation phrase per physical/destructive action.
 * Generic replies like "yes", "ok", "sure", or bare "confirm" are rejected.
 */
export function verifySpecificConfirmationPhrase(
  action: string,
  userReply: string,
  customTargetLabel?: string
): ConfirmationGateResult {
  const requiredPhrase = getRequiredConfirmationPhrase(action, customTargetLabel);
  const normalizedReply = String(userReply || "")
    .trim()
    .toLowerCase()
    .replace(/[.!?,]+$/g, "")
    .replace(/\s+/g, " ");

  if (!normalizedReply) {
    return {
      approved: false,
      requiredPhrase,
      reason: `No confirmation received. Say "${requiredPhrase}" to proceed.`,
    };
  }

  if (GENERIC_AFFIRMATIVES_RE.test(normalizedReply)) {
    return {
      approved: false,
      requiredPhrase,
      reason: `Generic "${normalizedReply}" is not enough for this action. Say "${requiredPhrase}" to proceed.`,
    };
  }

  if (normalizedReply === requiredPhrase || normalizedReply.includes(requiredPhrase)) {
    return { approved: true, requiredPhrase };
  }

  // Allow natural equivalent phrasing when the user explicitly states confirm + action verb + target
  // (e.g., "confirm turn on my android flashlight" for torch_on, or "confirm turn on my pc light" for "PC Desk Light Bridge").
  const hasConfirmLead = /\b(?:confirm|confirmed|i\s+confirm|authorize)\b/.test(normalizedReply);
  if (hasConfirmLead) {
    const kind = resolveHardwareActionKind(action);
    if (kind === "torch_on") {
      if (
        /\b(?:torch|flashlight|flash\s*light)\b/.test(normalizedReply) &&
        /\b(?:on|enable|activate)\b/.test(normalizedReply) &&
        !/\boff\b/.test(normalizedReply)
      ) {
        return { approved: true, requiredPhrase };
      }
    } else if (kind === "torch_off") {
      if (
        /\b(?:torch|flashlight|flash\s*light)\b/.test(normalizedReply) &&
        /\b(?:off|disable|stop)\b/.test(normalizedReply)
      ) {
        return { approved: true, requiredPhrase };
      }
    }
    const normAct = String(action || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "_");
    const isTurnOn = normAct === "turn_on" || normAct === "switch_on";
    const isTurnOff = normAct === "turn_off" || normAct === "switch_off";
    if ((isTurnOn || isTurnOff) && customTargetLabel) {
      const hasVerb = isTurnOn
        ? /\b(?:turn|switch|power)\s+on\b/.test(normalizedReply)
        : /\b(?:turn|switch|power)\s+off\b/.test(normalizedReply);
      const stopWords = new Set(["the", "my", "this", "that", "device", "bridge", "smart", "on", "off"]);
      const targetTokens = String(customTargetLabel)
        .toLowerCase()
        .replace(/[^a-z0-9\s]+/g, " ")
        .split(/\s+/)
        .filter((t) => t.length >= 2 && !stopWords.has(t));
      const uniqueTargetTokens = Array.from(new Set(targetTokens));
      const matchedCount = uniqueTargetTokens.filter((tok) =>
        new RegExp(`\\b${tok}\\b`).test(normalizedReply)
      ).length;
      const needed = uniqueTargetTokens.length >= 2 ? 2 : uniqueTargetTokens.length;
      if (hasVerb && needed > 0 && matchedCount >= needed) {
        return { approved: true, requiredPhrase };
      }
    }
  }

  return {
    approved: false,
    requiredPhrase,
    reason: `Confirmation phrase did not match. Say "${requiredPhrase}" to proceed.`,
  };
}

export interface HonestHardwareAckResult<T = unknown> {
  status: "acknowledged" | "unknown" | "failed";
  acknowledged: boolean;
  data?: T;
  message: string;
  timeoutMs?: number;
}

/**
 * Wraps a hardware dispatch (ESP32, Android, or bridge) with an acknowledgment timeout.
 * If the device does not explicitly acknowledge in time, status is "unknown" — never claims success.
 */
export async function dispatchWithHonestAckTimeout<T>(
  deviceLabel: string,
  dispatchFn: () => Promise<{ ok: boolean; data?: T; message?: string } | null>,
  timeoutMs = 3000
): Promise<HonestHardwareAckResult<T>> {
  const label = String(deviceLabel || "device").trim();
  const safeTimeout = Math.max(20, Math.min(timeoutMs, 30_000));

  let timer: NodeJS.Timeout | undefined;
  try {
    const result = await Promise.race([
      dispatchFn(),
      new Promise<"__TIMEOUT__">((resolve) => {
        timer = setTimeout(() => resolve("__TIMEOUT__"), safeTimeout);
      }),
    ]);

    if (result === "__TIMEOUT__" || result === null) {
      return {
        status: "unknown",
        acknowledged: false,
        timeoutMs: safeTimeout,
        message: `No acknowledgment from ${label} within ${safeTimeout}ms — command status is unknown.`,
      };
    }

    if (!result.ok) {
      return {
        status: "failed",
        acknowledged: true,
        data: result.data,
        message: result.message || `${label} reported the command failed.`,
      };
    }

    return {
      status: "acknowledged",
      acknowledged: true,
      data: result.data,
      message: result.message || `${label} acknowledged the command.`,
    };
  } catch (err) {
    return {
      status: "unknown",
      acknowledged: false,
      timeoutMs: safeTimeout,
      message: `Unable to confirm status from ${label}: ${err instanceof Error ? err.message : String(err)}.`,
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export type ActionRiskTier = "low_risk_reversible" | "high_risk_confirm";

export interface ActionRiskClassification {
  tier: ActionRiskTier;
  category: string;
  requiresConfirmation: boolean;
  reason: string;
}

/**
 * Classifies device/control actions by reversibility and real-world blast radius.
 * Low-risk reversible controls execute immediately when a capable bridge is connected.
 * High-risk, irreversible, privacy, financial, security, send, delete, or unlock actions
 * always require explicit confirmation before execution.
 */
export function classifyActionRisk(action: string, target = ""): ActionRiskClassification {
  const combined = `${String(action || "").trim()} ${String(target || "").trim()}`.toLowerCase();

  if (
    /\b(?:unlock|disarm|factory[\s_-]*reset|wipe|format|erase\s+all|delete\s+(?:file|all|memory|memories|account|data)|power[\s_-]*off|shutdown|reboot|pay(?:ment)?|transfer|send\s+(?:money|funds|crypto|payment)|buy|purchase|checkout|accessibility|permission|grant\s+access|privacy[\s_-]*setting|location[\s_-]*share|record[\s_-]*(?:audio|video|screen)|camera[\s_-]*stream)\b/.test(
      combined
    )
  ) {
    return {
      tier: "high_risk_confirm",
      category: "irreversible_security_privacy_financial",
      requiresConfirmation: true,
      reason: "Action is high-risk, irreversible, security/privacy-sensitive, or financial.",
    };
  }

  if (
    /\b(?:send[\s_-]*(?:message|msg|text|sms|whatsapp|email|mail)|email\s+to|whatsapp\s+\+?\d|lock[\s_-]*(?:door|gate)|arm[\s_-]*alarm|turn[\s_-]*(?:on|off)|switch[\s_-]*(?:on|off))\b/.test(
      combined
    ) &&
    !/\b(?:volume|brightness|mute|unmute|media|music|song|track|vibrat|clipboard|notif)\b/.test(combined)
  ) {
    return {
      tier: "high_risk_confirm",
      category: "outbound_or_physical_actuation",
      requiresConfirmation: true,
      reason: "Outbound messaging or physical relay actuation requires explicit confirmation.",
    };
  }

  if (
    /\b(?:volume|mute|unmute|brightness|dim\s+screen|media|music|song|track|play|pause|resume|next|prev(?:ious)?|skip|vibrat(?:e|ion)|haptic|clipboard|copy|notif(?:y|ication)|open[\s_-]*app|launch[\s_-]*app|web[\s_-]*search|search[\s_-]*web|torch[\s_-]*toggle)\b/.test(
      combined
    )
  ) {
    return {
      tier: "low_risk_reversible",
      category: "reversible_device_control",
      requiresConfirmation: false,
      reason: "Reversible low-risk device or launch action executes immediately when connected.",
    };
  }

  return {
    tier: "high_risk_confirm",
    category: "unknown_default_safe",
    requiresConfirmation: true,
    reason: "Unclassified control action defaults to confirmation for safety.",
  };
}

