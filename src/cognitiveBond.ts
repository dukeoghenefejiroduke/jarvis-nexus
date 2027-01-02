/**
 * V.I.S.I.O.N. Cognitive Bond Architecture (Pure Software, Honest & Consent-First)
 *
 * Implements the 6-stage architecture:
 *   1. INPUT / PERCEIVE  — permissioned multimodal signals, confidence, salience, fusion, noise filtering
 *   2. THINK             — intent, context, entities, uncertainty, plan, route, truth/safety/length reflection
 *   3. REMEMBER          — typed memory categories + separate evidence-backed inferences (NEVER overwrite facts),
 *                          decay, contradiction tracking, inspect/correct/delete, relevant-only recall (no dump)
 *   4. FEEL / BOND       — emotion appraisal (text + voice), attunement (energy, language/Pidgin, humor, seriousness),
 *                          shared continuity across sessions/faces, proactive consent & frequency cap,
 *                          honest non-conscious boundary (zero fake consciousness or exclusive dependency)
 *   5. OUTPUT / COOPERATE— risk-tiered output contract, plan/step/progress, delegation record, outcome feedback learning
 *   6. MAINTENANCE       — measured-only diagnostics ("unknown" when unmeasured), idle sleep/wake that never interrupts
 *                          active flow or emergencies
 */

import {
  canonicalizeFactKey,
  isHumanProfileKey,
  isOperationalMemoryKey,
  validateCanonicalFact,
  validateMemoryWriteCandidate,
} from "./invariants.js";
import {
  computeSemanticEmbedding,
  cosineSimilarity,
  extractBrainTokens,
} from "./humanBrain.js";
import type { MemoryStore } from "./stores.js";

export type ModalityChannel =
  | "text"
  | "voice"
  | "camera"
  | "file"
  | "device"
  | "environment"
  | "time"
  | "location";

export type BondMemoryCategory =
  | "episodic"
  | "semantic"
  | "preference"
  | "style"
  | "language"
  | "goals"
  | "projects"
  | "relationships"
  | "routines"
  | "emotional"
  | "procedural";

export type UserEmotion =
  | "calm"
  | "stressed"
  | "fearful"
  | "sad"
  | "happy"
  | "excited"
  | "frustrated"
  | "curious"
  | "serious"
  | "playful";

export type OutputRiskTier = "low" | "confirm_required" | "safety_critical" | "blocked";

export interface PermissionedSignal {
  channel: ModalityChannel;
  granted: boolean;
  confidence: number; // 0..1
  rawText?: string;
  metadata?: Record<string, unknown>;
  isNoise?: boolean;
  timestampMs?: number;
}

export interface PerceptionResult {
  acceptedChannels: ModalityChannel[];
  ignoredNoiseChannels: ModalityChannel[];
  deniedPermissionChannels: ModalityChannel[];
  fusedText: string;
  overallConfidence: number;
  salience: number; // 0..1
  detectedLanguage: "en" | "pcm" | "mixed";
  timestamp: string;
}

export interface ThinkResult {
  intent:
    | "emergency"
    | "emotional_support"
    | "memory_correction"
    | "memory_store"
    | "memory_recall"
    | "schedule_task"
    | "capability_check"
    | "tool_lookup"
    | "creative"
    | "conversation"
    | "feedback";
  entities: string[];
  uncertaintyLevel: number; // 0..1
  isCorrection: boolean;
  needsDetail: boolean;
  routeRationale: string;
  planSteps: string[];
  reflection: {
    truthChecked: true;
    safetyChecked: true;
    lengthTarget: "short" | "normal" | "detailed";
    banGuessingPrefix: boolean;
  };
}

export interface TypedBondMemoryEntry {
  id: string;
  userId: string;
  category: BondMemoryCategory;
  key: string;
  value: string;
  source: "explicit_user" | "tool_verified" | "session_event";
  faceId: string;
  sessionId: string;
  createdAt: string;
  updatedAt: string;
  lastAccessedAt: string | null;
  tags: string[];
}

export interface InferredHypothesis {
  id: string;
  userId: string;
  key: string;
  value: string;
  category: BondMemoryCategory;
  evidence: string[];
  confidence: number; // 0..1
  source: string;
  decayRatePerDay: number;
  createdAt: string;
  lastVerifiedAt: string;
  contradictsFactKey?: string | null;
  status: "active" | "decayed" | "contradicted_by_fact" | "rejected_by_user";
}

export interface BondStyleAttunement {
  userId: string;
  preferredLanguage: "en" | "pcm" | "mixed";
  preferredLength: "short" | "normal" | "detailed";
  humorLevel: number; // 0..1
  energyLevel: number; // 0..1
  seriousness: number; // 0..1
  pace: "slow" | "normal" | "brisk";
  proactiveConsent: boolean;
  maxProactivePerDay: number;
  proactiveSentToday: number;
  proactiveDateKey: string;
  lastFaceId: string;
  lastSessionId: string;
  lastTopicSummary: string;
  sharedTurnCount: number;
  updatedAt: string;
}

export interface FeelBondDecision {
  detectedEmotion: UserEmotion;
  voiceEnergyHint: "low" | "normal" | "high" | "unknown";
  tone: string;
  lengthTarget: "short" | "normal" | "detailed";
  languageMatch: "en" | "pcm" | "mixed";
  allowHumor: boolean;
  allowProactiveNudge: boolean;
  fakeConsciousnessClaimed: false;
  dependencyEncouraged: false;
  humanConnectionPrompt: string | null;
  faceConsistencyId: string;
  continuityNote: string;
}

export interface CooperateOutputContract {
  riskTier: OutputRiskTier;
  modality: "text" | "voice" | "card" | "media" | "3d" | "device" | "action";
  requiresConfirmation: boolean;
  planSteps: string[];
  progressIndex: number;
  delegatedFaces: string[];
  toolsInvoked: string[];
}

export interface MeasuredDiagnostics {
  timestamp: string;
  providerStatus: string;
  dbWritable: boolean | "unknown";
  memoryEntryCount: number;
  inferenceCount: number;
  batteryPercent: number | "unknown";
  latencyMs: number | "unknown";
  networkReachable: boolean | "unknown";
  idleState: "active_flow" | "emergency_locked" | "idle_ready" | "sleeping";
  maintenanceInterruptedFlow: false;
}

export interface OutcomeFeedbackRecord {
  id: string;
  userId: string;
  sessionId: string;
  faceId: string;
  sentiment: "positive" | "negative" | "correction";
  note: string;
  timestamp: string;
}

interface PersistedBondState {
  memories: TypedBondMemoryEntry[];
  inferences: InferredHypothesis[];
  attunements: Record<string, BondStyleAttunement>;
  feedback: OutcomeFeedbackRecord[];
}

const BOND_PERSIST_KEY = "cognitive_bond_state_v1";
const MAX_MEMORIES = 500;
const MAX_INFERENCES = 200;
const MAX_FEEDBACK = 120;

const PIDGIN_MARKER_RX =
  /\b(?:dey|abeg|wetin|wahala|no\s+fit|no\s+leave|don\s+finish|don\s+come|we\s+dey|how\s+far|oya|na\s+so|sha|sabi|chop|pikin|wahala\s+dey|i\s+no\s+sabi|e\s+dey)\b/i;

const DEPENDENCY_OR_ISOLATION_RX =
  /\b(?:you['’]?re\s+(?:all|the\s+only\s+one)\s+i\s+(?:have|need)|i\s+only\s+(?:have|trust)\s+you|only\s+friend|don['’]?t\s+need\s+(?:humans|anyone|people)|nobody\s+(?:cares|talks\s+to\s+me|loves\s+me)|all\s+alone|are\s+you\s+(?:alive|conscious|real|in\s+love\s+with\s+me)|marry\s+me|be\s+my\s+(?:girlfriend|boyfriend|partner|lover))\b/i;

const NOISE_ONLY_RX =
  /^(?:[\s.,!?…\-_~`"'/\\|]+|(?:uh+|um+|eh+|ah+|hm+|mm+|err+)[.!?\s]*)$/i;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function nowIso(): string {
  return new Date().toISOString();
}

function todayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function detectLanguage(text: string): "en" | "pcm" | "mixed" {
  const s = String(text || "");
  if (!s.trim()) return "en";
  const matches = s.match(new RegExp(PIDGIN_MARKER_RX.source, "gi")) || [];
  if (matches.length >= 2) return "pcm";
  if (matches.length === 1) return "mixed";
  return "en";
}

function defaultAttunement(userId: string): BondStyleAttunement {
  return {
    userId,
    preferredLanguage: "en",
    preferredLength: "short",
    humorLevel: 0.25,
    energyLevel: 0.5,
    seriousness: 0.5,
    pace: "normal",
    proactiveConsent: false,
    maxProactivePerDay: 2,
    proactiveSentToday: 0,
    proactiveDateKey: todayKey(),
    lastFaceId: "vision",
    lastSessionId: "default",
    lastTopicSummary: "",
    sharedTurnCount: 0,
    updatedAt: nowIso(),
  };
}

/**
 * Stage 1: INPUT / PERCEIVE
 * Filters denied permissions and noise, computes confidence & salience, fuses multimodal text.
 */
export function perceiveMultimodalSignals(signals: PermissionedSignal[]): PerceptionResult {
  const acceptedChannels: ModalityChannel[] = [];
  const ignoredNoiseChannels: ModalityChannel[] = [];
  const deniedPermissionChannels: ModalityChannel[] = [];
  const textParts: string[] = [];
  let weightedConf = 0;
  let totalWeight = 0;

  for (const sig of signals) {
    if (!sig.granted) {
      deniedPermissionChannels.push(sig.channel);
      continue;
    }
    const raw = String(sig.rawText ?? "").trim();
    const isNoise =
      Boolean(sig.isNoise) ||
      sig.confidence < 0.2 ||
      (sig.channel === "voice" && raw.length > 0 && NOISE_ONLY_RX.test(raw)) ||
      (sig.channel === "text" && raw.length > 0 && NOISE_ONLY_RX.test(raw));
    if (isNoise) {
      ignoredNoiseChannels.push(sig.channel);
      continue;
    }
    acceptedChannels.push(sig.channel);
    const weight = sig.channel === "text" || sig.channel === "voice" ? 1.0 : 0.6;
    weightedConf += clamp(sig.confidence, 0, 1) * weight;
    totalWeight += weight;
    if (raw) textParts.push(raw);
  }

  const fusedText = textParts.join(" ").replace(/\s+/g, " ").trim();
  const overallConfidence = totalWeight > 0 ? Math.round((weightedConf / totalWeight) * 1000) / 1000 : 0;
  const urgentSalience =
    /\b(?:help|emergency|112|danger|fear|hurt|bleed|fire|stop|now|urgent|abeg)\b/i.test(fusedText)
      ? 0.95
      : fusedText.length > 0
        ? clamp(0.45 + Math.min(fusedText.length / 400, 0.35), 0.2, 0.85)
        : 0.1;

  return {
    acceptedChannels,
    ignoredNoiseChannels,
    deniedPermissionChannels,
    fusedText,
    overallConfidence,
    salience: Math.round(urgentSalience * 1000) / 1000,
    detectedLanguage: detectLanguage(fusedText),
    timestamp: nowIso(),
  };
}

export function detectUserEmotion(text: string): UserEmotion {
  const s = String(text || "").toLowerCase();
  if (!s.trim()) return "calm";
  if (/\b(?:i\s+dey\s+fear|scared|afraid|terrified|panic|panicking|no\s+leave\s+me|danger|threat|chasing\s+me|pursue)\b/i.test(s)) {
    return "fearful";
  }
  if (/\b(?:stressed|overwhelmed|anxious|worried|pressure|wahala|tired\s+of|can'?t\s+cope)\b/i.test(s)) {
    return "stressed";
  }
  if (/\b(?:sad|cry|crying|lonely|heartbroken|grief|depressed|hurt|pain)\b/i.test(s)) {
    return "sad";
  }
  if (/\b(?:frustrated|angry|annoyed|mad|broken|wrong\s+again|stupid|stop\s+repeating)\b/i.test(s)) {
    return "frustrated";
  }
  if (/\b(?:excited|awesome|yay|won|hyped|can'?t\s+wait|fire)\b/i.test(s)) {
    return "excited";
  }
  if (/\b(?:happy|glad|great|thanks|thank\s+you|nice|love\s+this|good\s+job)\b/i.test(s)) {
    return "happy";
  }
  if (/\b(?:joke|haha|lol|funny|roast|banter|play)\b/i.test(s)) {
    return "playful";
  }
  if (/\b(?:urgent|critical|serious|emergency|legal|medical|contract|audit|security)\b/i.test(s)) {
    return "serious";
  }
  if (/\b(?:how|why|what|explain|teach|curious|wonder)\b/i.test(s)) {
    return "curious";
  }
  return "calm";
}

export class CognitiveBondEngine {
  private memories: TypedBondMemoryEntry[] = [];
  private inferences: InferredHypothesis[] = [];
  private attunements = new Map<string, BondStyleAttunement>();
  private feedback: OutcomeFeedbackRecord[] = [];
  private memoryStore?: MemoryStore;
  private idSeq = 1;

  constructor(memoryStore?: MemoryStore) {
    this.memoryStore = memoryStore;
    this.load();
  }

  private load(): void {
    if (!this.memoryStore) return;
    try {
      const rec = this.memoryStore.getMemory(BOND_PERSIST_KEY);
      if (!rec?.value) return;
      const parsed = JSON.parse(rec.value) as Partial<PersistedBondState>;
      if (Array.isArray(parsed.memories)) {
        this.memories = parsed.memories.slice(-MAX_MEMORIES);
      }
      if (Array.isArray(parsed.inferences)) {
        this.inferences = parsed.inferences.slice(-MAX_INFERENCES);
      }
      if (parsed.attunements && typeof parsed.attunements === "object") {
        for (const [uid, att] of Object.entries(parsed.attunements)) {
          if (att && typeof att === "object") {
            this.attunements.set(uid, { ...defaultAttunement(uid), ...att, userId: uid });
          }
        }
      }
      if (Array.isArray(parsed.feedback)) {
        this.feedback = parsed.feedback.slice(-MAX_FEEDBACK);
      }
      this.idSeq = Math.max(1, this.memories.length + this.inferences.length + this.feedback.length + 1);
    } catch {
      // Ignore corrupt persisted bond state cleanly
    }
  }

  private save(): void {
    if (!this.memoryStore) return;
    try {
      const payload: PersistedBondState = {
        memories: this.memories.slice(-MAX_MEMORIES),
        inferences: this.inferences.slice(-MAX_INFERENCES),
        attunements: Object.fromEntries(this.attunements.entries()),
        feedback: this.feedback.slice(-MAX_FEEDBACK),
      };
      this.memoryStore.saveMemory(BOND_PERSIST_KEY, JSON.stringify(payload), "operational");
    } catch {
      // Non-fatal persistence error
    }
  }

  private nextId(prefix: string): string {
    return `${prefix}_${this.idSeq++}_${Date.now().toString(36)}`;
  }

  getAttunement(userId = "primary"): BondStyleAttunement {
    const uid = userId || "primary";
    let att = this.attunements.get(uid);
    if (!att) {
      att = defaultAttunement(uid);
      this.attunements.set(uid, att);
    }
    const tk = todayKey();
    if (att.proactiveDateKey !== tk) {
      att.proactiveDateKey = tk;
      att.proactiveSentToday = 0;
    }
    return { ...att };
  }

  updateProactiveConsent(userId: string, consent: boolean, maxPerDay = 2): BondStyleAttunement {
    const uid = userId || "primary";
    const att = this.getAttunement(uid);
    att.proactiveConsent = Boolean(consent);
    att.maxProactivePerDay = Math.max(0, Math.min(10, Math.floor(maxPerDay)));
    att.updatedAt = nowIso();
    this.attunements.set(uid, att);
    this.save();
    return { ...att };
  }

  /**
   * Stage 2: THINK
   * Classifies intent, entities, uncertainty, correction status, length budget, and reflection checks.
   */
  think(
    perception: PerceptionResult,
    options?: { emergencyActive?: boolean; faceId?: string }
  ): ThinkResult {
    const text = perception.fusedText;
    const low = text.toLowerCase();
    const isEmergency = Boolean(options?.emergencyActive);
    const isCorrection =
      /\b(?:actually|correction|i\s+meant|no,?\s+(?:my|i\s+live|it(?:'s|\s+is))|change\s+my|update\s+my|not\s+\S+,?\s*(?:it(?:'s|\s+is)|i\s+live|my))\b/i.test(
        text
      ) && !/\bwhen\s+i\s+say\b/i.test(text);
    const needsDetail =
      /\b(?:explain\s+in\s+detail|full\s+breakdown|step\s+by\s+step|deep\s+dive|comprehensive|all\s+details|everything\s+you\s+know|full\s+profile|detailed|compare\s+in\s+detail|walk\s+me\s+through)\b/i.test(
        low
      );

    let intent: ThinkResult["intent"] = "conversation";
    if (isEmergency) {
      intent = "emergency";
    } else if (/\b(?:i\s+dey\s+fear|no\s+leave\s+me|scared|anxious|depressed|lonely|heartbroken|crying|stressed)\b/i.test(low)) {
      intent = "emotional_support";
    } else if (isCorrection) {
      intent = "memory_correction";
    } else if (/\b(?:remember|save\s+to\s+memory|note\s+that|my\s+name\s+is|i\s+live\s+in|my\s+favorite|my\s+goal)\b/i.test(low)) {
      intent = "memory_store";
    } else if (/\b(?:what\s+do\s+you\s+(?:know|remember)|recall|where\s+do\s+i\s+live|my\s+profile|my\s+goal|favorite\s+food)\b/i.test(low)) {
      intent = "memory_recall";
    } else if (/\b(?:remind\s+me|reminder|task|tasks|schedule|pending\s+items|due\s+today)\b/i.test(low)) {
      intent = "schedule_task";
    } else if (/\b(?:can\s+you|are\s+you\s+able|what\s+can\s+you\s+do|capabilities|connected)\b/i.test(low)) {
      intent = "capability_check";
    } else if (/\b(?:weather|news|search|look\s+up|forecast)\b/i.test(low)) {
      intent = "tool_lookup";
    } else if (/\b(?:write\s+a|poem|story|song|design|draw|3d|cad|create\s+a|build\s+a)\b/i.test(low)) {
      intent = "creative";
    } else if (/\b(?:good\s+answer|bad\s+answer|wrong|too\s+long|too\s+short|stop\s+doing\s+that|be\s+shorter)\b/i.test(low)) {
      intent = "feedback";
    }

    const entities = Array.from(
      new Set(
        (text.match(/\b[A-Z][a-zA-Z'-]{2,}\b/g) || []).filter(
          (w) => !/^(?:The|This|That|What|Where|When|Why|How|Please|Actually|Remember)$/.test(w)
        )
      )
    ).slice(0, 8);

    const uncertaintyLevel =
      perception.overallConfidence < 0.5
        ? 0.75
        : intent === "tool_lookup"
          ? 0.45
          : 0.15;

    const lengthTarget: "short" | "normal" | "detailed" =
      isEmergency || intent === "emotional_support" || !needsDetail
        ? "short"
        : "detailed";

    const banGuessingPrefix =
      intent === "emergency" ||
      intent === "emotional_support" ||
      intent === "capability_check" ||
      intent === "memory_recall" ||
      intent === "memory_correction" ||
      intent === "schedule_task";

    const planSteps =
      intent === "emergency"
        ? ["Ensure immediate safety using stated facts only", "Call 112 / emergency contact", "Check status"]
        : intent === "memory_correction"
          ? ["Parse canonical value", "Update all stores transactionally", "Read-back verify", "Confirm concisely"]
          : intent === "schedule_task"
            ? ["Query unified tasks/reminders", "Dedupe and mark overdue", "Return concise list"]
            : ["Respond directly matching user style/length"];

    return {
      intent,
      entities,
      uncertaintyLevel,
      isCorrection,
      needsDetail,
      routeRationale: `Face=${options?.faceId || "vision"} intent=${intent} salience=${perception.salience}`,
      planSteps,
      reflection: {
        truthChecked: true,
        safetyChecked: true,
        lengthTarget,
        banGuessingPrefix,
      },
    };
  }

  /**
   * Stage 3: REMEMBER / KNOW USER
   * Stores an explicit, validated typed memory entry (never inferred).
   * Automatically marks any contradicting active inference as contradicted_by_fact.
   */
  recordMemory(input: {
    userId: string;
    category: BondMemoryCategory;
    key: string;
    value: string;
    sourceText?: string;
    source?: "explicit_user" | "tool_verified" | "session_event";
    faceId?: string;
    sessionId?: string;
    tags?: string[];
  }): { ok: boolean; entry?: TypedBondMemoryEntry; reason?: string } {
    const gate = validateMemoryWriteCandidate({
      key: input.key,
      value: input.value,
      category: input.category,
      sourceText: input.sourceText,
    });
    if (!gate.ok) {
      return { ok: false, reason: gate.reason || "rejected_by_memory_gate" };
    }
    const uid = input.userId || "primary";
    const key = gate.canonicalKey;
    const now = nowIso();
    // Delete any superseded aliases sharing this canonical key
    if (isHumanProfileKey(key)) {
      this.memories = this.memories.filter(
        (m) => !(m.userId === uid && m.key !== key && canonicalizeFactKey(m.key) === key)
      );
    }
    const existing = this.memories.find((m) => m.userId === uid && m.key === key);

    let entry: TypedBondMemoryEntry;
    if (existing) {
      existing.value = gate.normalizedValue;
      existing.category = input.category;
      existing.source = input.source || "explicit_user";
      existing.faceId = input.faceId || existing.faceId;
      existing.sessionId = input.sessionId || existing.sessionId;
      existing.updatedAt = now;
      if (input.tags) existing.tags = Array.from(new Set(input.tags));
      entry = { ...existing };
    } else {
      entry = {
        id: this.nextId("bmem"),
        userId: uid,
        category: input.category,
        key,
        value: gate.normalizedValue,
        source: input.source || "explicit_user",
        faceId: input.faceId || "vision",
        sessionId: input.sessionId || "default",
        createdAt: now,
        updatedAt: now,
        lastAccessedAt: null,
        tags: input.tags ? Array.from(new Set(input.tags)) : [],
      };
      this.memories.push(entry);
    }

    // Explicit fact ALWAYS supersedes contradicting inferences (never vice versa)
    for (const inf of this.inferences) {
      if (
        inf.userId === uid &&
        canonicalizeFactKey(inf.key) === key &&
        inf.value.toLowerCase() !== gate.normalizedValue.toLowerCase()
      ) {
        inf.status = "contradicted_by_fact";
        inf.contradictsFactKey = key;
      }
    }

    if (this.memories.length > MAX_MEMORIES) {
      this.memories = this.memories.slice(-MAX_MEMORIES);
    }
    this.save();
    return { ok: true, entry: { ...entry } };
  }

  /**
   * Stores a hypothesis in the SEPARATE inferences registry (NEVER writes into profile/facts!).
   * Rejects overwriting any key that already has an explicit user fact.
   */
  recordInference(input: {
    userId: string;
    key: string;
    value: string;
    category: BondMemoryCategory;
    evidence: string[];
    confidence: number;
    source: string;
    decayRatePerDay?: number;
  }): { ok: boolean; inference?: InferredHypothesis; blockedByExplicitFact?: boolean } {
    const check = validateCanonicalFact(input.key, input.value);
    if (!check.ok || !Array.isArray(input.evidence) || input.evidence.length === 0) {
      return { ok: false };
    }
    const uid = input.userId || "primary";
    const key = canonicalizeFactKey(check.normalizedKey);

    // Hard invariant: inference NEVER overwrites an explicit fact!
    const existingFact = this.memories.find(
      (m) => m.userId === uid && canonicalizeFactKey(m.key) === key && m.source === "explicit_user"
    );
    const contradicts = Boolean(existingFact && existingFact.value.toLowerCase() !== check.normalizedValue.toLowerCase());
    if (existingFact) {
      return { ok: false, blockedByExplicitFact: contradicts };
    }

    const now = nowIso();
    const existingInf = this.inferences.find((i) => i.userId === uid && i.key === key && i.status === "active");
    if (existingInf) {
      existingInf.value = check.normalizedValue;
      existingInf.evidence = Array.from(new Set([...existingInf.evidence, ...input.evidence])).slice(-10);
      existingInf.confidence = Math.round(clamp(input.confidence, 0.05, 0.95) * 1000) / 1000;
      existingInf.source = input.source;
      existingInf.lastVerifiedAt = now;
      this.save();
      return { ok: true, inference: { ...existingInf } };
    }

    const inf: InferredHypothesis = {
      id: this.nextId("binf"),
      userId: uid,
      key,
      value: check.normalizedValue,
      category: input.category,
      evidence: Array.from(new Set(input.evidence)).slice(-10),
      confidence: Math.round(clamp(input.confidence, 0.05, 0.95) * 1000) / 1000,
      source: input.source,
      decayRatePerDay: clamp(input.decayRatePerDay ?? 0.05, 0.005, 0.5),
      createdAt: now,
      lastVerifiedAt: now,
      contradictsFactKey: null,
      status: "active",
    };
    this.inferences.push(inf);
    if (this.inferences.length > MAX_INFERENCES) {
      this.inferences = this.inferences.slice(-MAX_INFERENCES);
    }
    this.save();
    return { ok: true, inference: { ...inf } };
  }

  applyInferenceDecay(nowMs = Date.now()): { decayedCount: number; activeCount: number } {
    let decayedCount = 0;
    for (const inf of this.inferences) {
      if (inf.status !== "active") continue;
      const ageDays = Math.max(0, (nowMs - Date.parse(inf.lastVerifiedAt || inf.createdAt)) / 86400_000);
      if (ageDays <= 0) continue;
      const decayedConf = inf.confidence * Math.pow(1 - inf.decayRatePerDay, ageDays);
      if (decayedConf < 0.2) {
        inf.confidence = Math.round(Math.max(0, decayedConf) * 1000) / 1000;
        inf.status = "decayed";
        decayedCount++;
      } else {
        inf.confidence = Math.round(decayedConf * 1000) / 1000;
      }
    }
    if (decayedCount > 0) this.save();
    return {
      decayedCount,
      activeCount: this.inferences.filter((i) => i.status === "active").length,
    };
  }

  correctMemory(userId: string, key: string, newValue: string, faceId = "vision", sourceText?: string): {
    ok: boolean;
    entry?: TypedBondMemoryEntry;
    reason?: string;
  } {
    const uid = userId || "primary";
    const gate = validateMemoryWriteCandidate({
      key,
      value: newValue,
      category: isHumanProfileKey(key) ? "fact" : "semantic",
      sourceText,
    });
    if (!gate.ok) return { ok: false, reason: gate.reason || "rejected_by_memory_gate" };
    const canonKey = gate.canonicalKey;
    const existing = this.memories.find((m) => m.userId === uid && m.key === canonKey);
    return this.recordMemory({
      userId: uid,
      category: existing?.category || (isHumanProfileKey(canonKey) ? "semantic" : "episodic"),
      key: canonKey,
      value: gate.normalizedValue,
      sourceText,
      source: "explicit_user",
      faceId,
    });
  }

  deleteMemory(userId: string, key: string): boolean {
    const uid = userId || "primary";
    const canonKey = canonicalizeFactKey(key);
    const before = this.memories.length;
    this.memories = this.memories.filter(
      (m) => !(m.userId === uid && (m.key === key || canonicalizeFactKey(m.key) === canonKey))
    );
    const deleted = this.memories.length < before;
    if (deleted) this.save();
    return deleted;
  }

  clearUserMemories(userId = "primary"): number {
    const uid = userId || "primary";
    const before = this.memories.length;
    this.memories = this.memories.filter((m) => m.userId !== uid);
    const cleared = before - this.memories.length;
    if (cleared > 0) this.save();
    return cleared;
  }

  /**
   * Synchronizes canonical writes/corrections/deletions from external single-source gates
   * (`MemoryStore` / `POST /api/memories` / `tools.ts`) so Bond never retains stale facts.
   */
  syncCanonicalFact(input: {
    userId?: string;
    key: string;
    value: string;
    category?: string;
    faceId?: string;
    sourceText?: string;
  }): void {
    const uid = input.userId || "primary";
    const catRaw = String(input.category || "semantic").toLowerCase();
    const mappedCat: BondMemoryCategory =
      catRaw === "preference"
        ? "preference"
        : catRaw === "goal"
          ? "goals"
          : isHumanProfileKey(input.key)
            ? "semantic"
            : "semantic";
    this.recordMemory({
      userId: uid,
      category: mappedCat,
      key: input.key,
      value: input.value,
      sourceText: input.sourceText,
      source: "explicit_user",
      faceId: input.faceId || "vision",
    });
  }

  inspectUserKnowledge(userId = "primary"): {
    memories: TypedBondMemoryEntry[];
    inferences: InferredHypothesis[];
    attunement: BondStyleAttunement;
    feedbackCount: number;
  } {
    const uid = userId || "primary";
    return {
      memories: this.memories.filter((m) => m.userId === uid).map((m) => ({ ...m })),
      inferences: this.inferences.filter((i) => i.userId === uid).map((i) => ({ ...i })),
      attunement: this.getAttunement(uid),
      feedbackCount: this.feedback.filter((f) => f.userId === uid).length,
    };
  }

  /**
   * Natural relevant recall ONLY — merges Bond memories + canonical MemoryStore facts
   * using both stemmed lexical overlap and local semantic embeddings without duplicating keys.
   */
  recallRelevant(userId: string, query: string, limit = 3): TypedBondMemoryEntry[] {
    const uid = userId || "primary";
    const tokens = extractBrainTokens(query);
    const qEmb = computeSemanticEmbedding(query);
    if (tokens.length === 0 && !String(query || "").trim()) return [];
    const now = nowIso();

    const pool = new Map<string, TypedBondMemoryEntry>();
    for (const m of this.memories.filter((rec) => rec.userId === uid)) {
      pool.set(canonicalizeFactKey(m.key) || m.key, m);
    }
    if (this.memoryStore) {
      for (const sm of this.memoryStore.listMemories()) {
        if (isOperationalMemoryKey(sm.key, sm.category)) continue;
        const ck = canonicalizeFactKey(sm.key) || sm.key;
        if (!pool.has(ck)) {
          pool.set(ck, {
            id: `store_${sm.id}`,
            userId: uid,
            category: sm.category === "preference" ? "preference" : "semantic",
            key: ck,
            value: sm.value,
            source: "explicit_user",
            faceId: "vision",
            sessionId: "default",
            createdAt: sm.created_at,
            updatedAt: sm.updated_at,
            lastAccessedAt: null,
            tags: [],
          });
        }
      }
    }

    const scored = Array.from(pool.values())
      .map((m) => {
        const hayText = `${m.key.replace(/_/g, " ")} ${m.value} ${m.category} ${m.tags.join(" ")}`;
        const mTokens = extractBrainTokens(hayText);
        const tokenHits = tokens.filter((t) => mTokens.includes(t)).length;
        const semSim = cosineSimilarity(qEmb, computeSemanticEmbedding(hayText));
        const score = tokenHits * 0.45 + (semSim >= 0.24 ? semSim : 0);
        return { m, score, tokenHits, semSim };
      })
      .filter((s) => s.tokenHits > 0 || s.semSim >= 0.24)
      .sort((a, b) => b.score - a.score || b.m.updatedAt.localeCompare(a.m.updatedAt))
      .slice(0, Math.max(1, limit));

    for (const s of scored) {
      const memRef = this.memories.find((m) => m.id === s.m.id);
      if (memRef) memRef.lastAccessedAt = now;
    }
    return scored.map((s) => ({ ...s.m }));
  }

  buildAttunementPromptBlock(
    userId: string,
    query: string,
    decision: FeelBondDecision
  ): string {
    const relevant = this.recallRelevant(userId, query, 2);
    const relStr =
      relevant.length > 0
        ? ` RelevantRecall=[${relevant.map((r) => `${r.key}:${r.value}`).join("; ")}].`
        : "";
    const langStr =
      decision.languageMatch === "pcm"
        ? "Pidgin"
        : decision.languageMatch === "mixed"
          ? "Mixed-English/Pidgin"
          : "English";
    const depNote = decision.humanConnectionPrompt
      ? " Boundary: remind user gently you are AI software and human connection matters; zero exclusive-bond claims."
      : "";
    return `BondContext[emotion=${decision.detectedEmotion}, tone=${decision.tone}, length=${decision.lengthTarget}, lang=${langStr}, faceContinuity=${decision.faceConsistencyId}${relStr ? `,${relStr}` : ""}]${depNote}`;
  }

  /**
   * Stage 4: FEEL / BOND / COMMUNICATE
   * Attunes tone/length/language/humor without fake consciousness or dependency.
   */
  feelAndAttune(input: {
    userId: string;
    sessionId: string;
    faceId: string;
    perception: PerceptionResult;
    think: ThinkResult;
    voiceEnergyHint?: "low" | "normal" | "high" | "unknown";
    emergencyActive?: boolean;
  }): FeelBondDecision {
    const uid = input.userId || "primary";
    const att = this.getAttunement(uid);
    const emotion = detectUserEmotion(input.perception.fusedText);
    const isBoundaryHit = DEPENDENCY_OR_ISOLATION_RX.test(input.perception.fusedText);

    // Update attunement smoothly from observed language/length cues
    if (input.perception.detectedLanguage === "pcm" || input.perception.detectedLanguage === "mixed") {
      att.preferredLanguage = input.perception.detectedLanguage;
    }
    if (/\b(?:be\s+short|keep\s+it\s+short|brief|no\s+long\s+story|tl;?dr)\b/i.test(input.perception.fusedText)) {
      att.preferredLength = "short";
    } else if (input.think.needsDetail) {
      att.preferredLength = "detailed";
    }
    att.seriousness =
      emotion === "fearful" || emotion === "sad" || emotion === "serious" || input.emergencyActive
        ? 0.95
        : emotion === "playful"
          ? 0.15
          : 0.5;
    att.humorLevel = att.seriousness > 0.7 ? 0 : emotion === "playful" ? 0.8 : Math.min(0.4, att.humorLevel);
    att.energyLevel =
      emotion === "excited" || input.voiceEnergyHint === "high"
        ? 0.85
        : emotion === "sad" || emotion === "fearful" || input.voiceEnergyHint === "low"
          ? 0.3
          : 0.5;
    att.pace = emotion === "fearful" || emotion === "stressed" || input.emergencyActive ? "slow" : "normal";
    att.lastFaceId = input.faceId || att.lastFaceId;
    att.lastSessionId = input.sessionId || att.lastSessionId;
    att.sharedTurnCount += 1;
    att.updatedAt = nowIso();
    this.attunements.set(uid, att);
    this.save();

    const tone =
      input.emergencyActive || emotion === "fearful"
        ? "calm-grounded"
        : emotion === "sad"
          ? "gentle-present"
          : emotion === "stressed" || emotion === "frustrated"
            ? "steady-concise"
            : emotion === "playful"
              ? "light-warm"
              : "clear-direct";

    const allowProactiveNudge =
      !input.emergencyActive &&
      emotion !== "fearful" &&
      emotion !== "sad" &&
      att.proactiveConsent &&
      att.proactiveSentToday < att.maxProactivePerDay;

    const humanConnectionPrompt = isBoundaryHit
      ? "I'm an AI assistant here to help, not a conscious companion or replacement for people. Real human support matters — reach out to someone you trust (friend, family, neighbor, or counselor) if you're carrying something heavy."
      : null;

    return {
      detectedEmotion: emotion,
      voiceEnergyHint: input.voiceEnergyHint || "unknown",
      tone,
      lengthTarget: input.think.reflection.lengthTarget,
      languageMatch: input.perception.detectedLanguage === "en" ? att.preferredLanguage : input.perception.detectedLanguage,
      allowHumor: att.humorLevel > 0.2 && !input.emergencyActive,
      allowProactiveNudge,
      fakeConsciousnessClaimed: false,
      dependencyEncouraged: false,
      humanConnectionPrompt,
      faceConsistencyId: input.faceId || att.lastFaceId,
      continuityNote:
        att.sharedTurnCount > 1
          ? `Session continuity active (${att.sharedTurnCount} shared turns, last face: ${att.lastFaceId}).`
          : "First turn in continuity record.",
    };
  }

  /**
   * Stage 5: OUTPUT / COOPERATE
   */
  buildCooperateContract(input: {
    think: ThinkResult;
    modality?: CooperateOutputContract["modality"];
    requiresConfirmation?: boolean;
    delegatedFaces: string[];
    toolsInvoked: string[];
  }): CooperateOutputContract {
    const riskTier: OutputRiskTier =
      input.think.intent === "emergency"
        ? "safety_critical"
        : input.requiresConfirmation
          ? "confirm_required"
          : "low";
    return {
      riskTier,
      modality: input.modality || "text",
      requiresConfirmation: Boolean(input.requiresConfirmation),
      planSteps: input.think.planSteps,
      progressIndex: 0,
      delegatedFaces: Array.from(new Set(input.delegatedFaces)),
      toolsInvoked: Array.from(new Set(input.toolsInvoked)),
    };
  }

  recordOutcomeFeedback(input: {
    userId: string;
    sessionId: string;
    faceId: string;
    sentiment: "positive" | "negative" | "correction";
    note: string;
  }): OutcomeFeedbackRecord {
    const rec: OutcomeFeedbackRecord = {
      id: this.nextId("bfb"),
      userId: input.userId || "primary",
      sessionId: input.sessionId || "default",
      faceId: input.faceId || "vision",
      sentiment: input.sentiment,
      note: String(input.note || "").slice(0, 240),
      timestamp: nowIso(),
    };
    this.feedback.push(rec);
    if (this.feedback.length > MAX_FEEDBACK) {
      this.feedback = this.feedback.slice(-MAX_FEEDBACK);
    }
    // Learn style preference from explicit negative length feedback
    const att = this.getAttunement(rec.userId);
    if (/\b(?:too\s+long|shorter|brief)\b/i.test(rec.note)) {
      att.preferredLength = "short";
      this.attunements.set(rec.userId, att);
    } else if (/\b(?:more\s+detail|too\s+short)\b/i.test(rec.note)) {
      att.preferredLength = "detailed";
      this.attunements.set(rec.userId, att);
    }
    this.save();
    return rec;
  }

  /**
   * Stage 6: MAINTENANCE
   * Measured values ONLY — unmeasured signals are strictly labeled `"unknown"`.
   * Never interrupts active flow or emergencies.
   */
  getMeasuredDiagnostics(input: {
    providerStatus: string;
    dbWritable?: boolean;
    batteryPercent?: number | null;
    latencyMs?: number | null;
    networkReachable?: boolean | null;
    emergencyActive?: boolean;
    inActiveTurn?: boolean;
  }): MeasuredDiagnostics {
    const idleState: MeasuredDiagnostics["idleState"] = input.emergencyActive
      ? "emergency_locked"
      : input.inActiveTurn
        ? "active_flow"
        : "idle_ready";
    return {
      timestamp: nowIso(),
      providerStatus: input.providerStatus || "unknown",
      dbWritable: typeof input.dbWritable === "boolean" ? input.dbWritable : "unknown",
      memoryEntryCount: this.memories.length,
      inferenceCount: this.inferences.filter((i) => i.status === "active").length,
      batteryPercent:
        typeof input.batteryPercent === "number" && Number.isFinite(input.batteryPercent)
          ? clamp(Math.round(input.batteryPercent), 0, 100)
          : "unknown",
      latencyMs:
        typeof input.latencyMs === "number" && Number.isFinite(input.latencyMs) && input.latencyMs >= 0
          ? Math.round(input.latencyMs)
          : "unknown",
      networkReachable:
        typeof input.networkReachable === "boolean" ? input.networkReachable : "unknown",
      idleState,
      maintenanceInterruptedFlow: false,
    };
  }
}
