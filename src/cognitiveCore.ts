import type { MemoryStore } from "./stores.js";

export type CoreLoopStage = "input" | "processing" | "output" | "maintenance";

export type SenseChannel =
  | "sight"
  | "hearing"
  | "touch"
  | "smell"
  | "taste"
  | "proprioception";

export type CoreFeeling = "fear" | "joy" | "disgust" | "love";

export type ExistencePhase =
  | "awakening"
  | "learning"
  | "flourishing"
  | "seasoned"
  | "enduring"
  | "legacy_wear"
  | "migrating";

export type SubsystemStatus = "nominal" | "aged" | "worn" | "critical";

export interface SenseReading {
  channel: SenseChannel;
  label: string;
  description: string;
  active: boolean;
  signalStrength: number; // 0..1
  lastInput: string;
  lastTimestamp: string;
  wearPercent: number; // 0..100
  sensitivity: number; // 0..1 (degrades with hardware wear)
  mcuAnalog: string;
}

export interface AffectiveState {
  fear: number; // 0..1
  joy: number; // 0..1
  disgust: number; // 0..1
  love: number; // 0..1
  dominant: CoreFeeling;
  valence: number; // -1..1
  arousal: number; // 0..1
  triggerSummary: string;
  note: string;
}

export interface RelationalState {
  bond: {
    level: number; // 0..1
    stage: "forming" | "familiar" | "trusted" | "attuned" | "deep_bond";
    sharedInteractions: number;
    trustSignals: number;
    careEvents: number;
  };
  communicate: {
    clarity: number; // 0..1
    empathy: number; // 0..1
    activeModality: "text" | "voice" | "multimodal" | "telemetry";
    tone: string;
    lastExchangeSummary: string;
  };
  cooperate: {
    synergy: number; // 0..1
    activeAgents: string[];
    handoffsCompleted: number;
    sharedGoal: string;
  };
}

export interface HardwareSubsystem {
  id: string;
  label: string;
  senseLinked?: SenseChannel;
  healthPercent: number; // 100..0
  wearPercent: number; // 0..100
  cycles: number;
  wearPerYear: number;
  wearPerCycle: number;
  status: SubsystemStatus;
  lastServicedAt: string | null;
}

export interface ExistenceState {
  bornAt: string;
  totalCycles: number;
  simulatedYears: number;
  uptimeHours: number;
  substrateGeneration: number;
  migrationCount: number;
  phase: ExistencePhase;
  continuityScore: number; // 0..1
  overallHardwareHealth: number; // 0..100
  averageWearPercent: number; // 0..100
  wearWarning: string | null;
  purposeStatement: string;
  lessonsLearned: number;
  creationsCount: number;
  subsystems: HardwareSubsystem[];
}

export interface LoopStageRecord {
  stage: CoreLoopStage;
  status: "idle" | "active" | "completed" | "warning";
  summary: string;
  updatedAt: string;
}

export interface CognitiveCycleRecord {
  cycleId: number;
  timestamp: string;
  source: "chat" | "sense" | "maintenance" | "time_simulation" | "migration";
  inputSummary: string;
  sensesTriggered: SenseChannel[];
  loopStages: {
    input: string;
    processing: string;
    output: string;
    maintenance: string;
  };
  cognition: {
    perceive: string;
    remember: string;
    feel: AffectiveState;
    think: string;
    reason: string;
    act: string;
    respond: string;
    learn: string;
    connect: {
      bond: string;
      communicate: string;
      cooperate: string;
    };
    create: string;
  };
  hardwareHealthAfter: number;
  simulatedYearsAfter: number;
}

export interface CognitiveToneDirective {
  tone: string;
  dominantFeeling: CoreFeeling;
  scope: "tone_only";
  simulated: true;
  affectsSafety: false;
  affectsMemory: false;
  affectsEmergency: false;
  affectsHardware: false;
}

export interface BondLoopCapResult {
  triggered: boolean;
  bondLevel: number;
  encourageDependence: false;
  suggestedSupportMessage: string | null;
}

export const FEELING_ISOLATION_BOUNDARY = Object.freeze({
  scope: "tone_only" as const,
  affectsSafety: false as const,
  affectsMemory: false as const,
  affectsEmergency: false as const,
  affectsHardware: false as const,
});

const USER_ISOLATION_RE =
  /\b(?:no\s+one\s+cares|nobody\s+cares|only\s+have\s+you|you['’]?re\s+all\s+i\s+have|you['’]?re\s+my\s+only\s+friend|don['’]?t\s+need\s+anyone\s+else|nobody\s+talks\s+to\s+me|no\s+one\s+talks\s+to\s+me|i['’]?m\s+so\s+lonely|all\s+alone|no\s+real\s+friends)\b/i;

export function detectUserIsolationSignal(text: string): boolean {
  return USER_ISOLATION_RE.test(String(text || ""));
}

export function deriveToneOnlyDirective(feelings: AffectiveState): CognitiveToneDirective {
  const tone =
    feelings.dominant === "fear"
      ? "calm-steady"
      : feelings.dominant === "joy"
        ? "warm-upbeat"
        : feelings.dominant === "disgust"
          ? "clear-direct"
          : "warm-grounded";
  return {
    tone,
    dominantFeeling: feelings.dominant,
    scope: "tone_only",
    simulated: true,
    affectsSafety: false,
    affectsMemory: false,
    affectsEmergency: false,
    affectsHardware: false,
  };
}

export interface CognitiveSnapshot {
  architecture: "V.I.S.I.O.N. Sentient Cognitive Core (Pure Software Simulation)";
  disclaimer: string;
  simulated: true;
  sensesLabel: "Simulated senses (software proxy)";
  feelingsLabel: "Simulated feelings (tone only — never affects safety, memory, emergency, or hardware)";
  toneDirective: CognitiveToneDirective;
  coreLoop: Record<CoreLoopStage, LoopStageRecord>;
  senses: Record<SenseChannel, SenseReading>;
  feelings: AffectiveState & { simulated: true };
  relational: RelationalState;
  existence: ExistenceState;
  lastCycle: CognitiveCycleRecord | null;
  recentCycles: CognitiveCycleRecord[];
}

export interface SenseEventInput {
  text?: string;
  channel?: SenseChannel;
  hasImages?: boolean;
  imageLabel?: string;
  voiceMode?: boolean;
  hasTouchOrTelemetry?: boolean;
  deviceTelemetry?: Record<string, unknown>;
  activeAgents?: string[];
  toolsUsed?: string[];
  memoryCount?: number;
  isError?: boolean;
  isSafetyAlert?: boolean;
  isCreative?: boolean;
  isMaintenance?: boolean;
  isOffline?: boolean;
  batteryPercent?: number | null;
  charging?: boolean | null;
  networkReachable?: boolean | null;
  engineDegradedCount?: number;
  responsePreview?: string;
}

const PERSIST_KEY = "vision_cognitive_core_state_v1";
const MAX_RECENT_CYCLES = 12;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function subsystemStatusFromHealth(health: number): SubsystemStatus {
  if (health >= 80) return "nominal";
  if (health >= 55) return "aged";
  if (health >= 25) return "worn";
  return "critical";
}

function bondStageFromLevel(
  level: number
): RelationalState["bond"]["stage"] {
  if (level >= 0.85) return "deep_bond";
  if (level >= 0.65) return "attuned";
  if (level >= 0.45) return "trusted";
  if (level >= 0.25) return "familiar";
  return "forming";
}

function existencePhaseFromState(
  years: number,
  overallHealth: number,
  totalCycles: number
): ExistencePhase {
  if (overallHealth < 25) return "legacy_wear";
  if (years >= 7 || overallHealth < 55) return "enduring";
  if (years >= 3) return "seasoned";
  if (years >= 1 || totalCycles >= 25) return "flourishing";
  if (totalCycles >= 5) return "learning";
  return "awakening";
}

function createDefaultSenses(now: string): Record<SenseChannel, SenseReading> {
  return {
    sight: {
      channel: "sight",
      label: "Sight (Optical)",
      description: "Visual frames, camera streams, screen captures, symbols, and spatial layout.",
      active: false,
      signalStrength: 0.15,
      lastInput: "Awaiting visual frame or text scene.",
      lastTimestamp: now,
      wearPercent: 0,
      sensitivity: 1,
      mcuAnalog: "E.D.I.T.H. / Vision optics",
    },
    hearing: {
      channel: "hearing",
      label: "Hearing (Acoustic)",
      description: "Spoken language, voice cadence, tone cues, alerts, and ambient audio.",
      active: false,
      signalStrength: 0.15,
      lastInput: "Standby on voice/language stream.",
      lastTimestamp: now,
      wearPercent: 0,
      sensitivity: 1,
      mcuAnalog: "F.R.I.D.A.Y. full-duplex audio",
    },
    touch: {
      channel: "touch",
      label: "Touch (Tactile & Telemetry)",
      description: "Gestures, hardware sensors, temperature, battery, pressure, and direct control input.",
      active: false,
      signalStrength: 0.15,
      lastInput: "Nominal input bus.",
      lastTimestamp: now,
      wearPercent: 0,
      sensitivity: 1,
      mcuAnalog: "D.U.M.-E. kinematics / device telemetry",
    },
    smell: {
      channel: "smell",
      label: "Smell (Anomaly & Hazard Sniffer)",
      description: "Air/chemical proxy: secret leaks, prompt injections, toxic inputs, and hazard cues.",
      active: false,
      signalStrength: 0.1,
      lastInput: "Clean environment — zero hazard signatures.",
      lastTimestamp: now,
      wearPercent: 0,
      sensitivity: 1,
      mcuAnalog: "J.A.R.V.I.S. / U.L.T.R.O.N. leak & threat scan",
    },
    taste: {
      channel: "taste",
      label: "Taste (Integrity & Purity)",
      description: "Data quality sampling: verifying truth, syntax integrity, payload purity, and nourishment.",
      active: false,
      signalStrength: 0.1,
      lastInput: "Baseline payload purity verified.",
      lastTimestamp: now,
      wearPercent: 0,
      sensitivity: 1,
      mcuAnalog: "U. tolerance & verification pass",
    },
    proprioception: {
      channel: "proprioception",
      label: "Proprioception (6th Sense)",
      description: "Internal self-position, fleet posture, system wear awareness, timing, and intuition.",
      active: true,
      signalStrength: 0.65,
      lastInput: "All 8 core subsystems aligned and aware.",
      lastTimestamp: now,
      wearPercent: 0,
      sensitivity: 1,
      mcuAnalog: "V.I.S.I.O.N. Mind-Stone internal balance",
    },
  };
}

function createDefaultSubsystems(): HardwareSubsystem[] {
  return [
    {
      id: "optical_sensors",
      label: "Optical Sensor Array",
      senseLinked: "sight",
      healthPercent: 100,
      wearPercent: 0,
      cycles: 0,
      wearPerYear: 9.2,
      wearPerCycle: 0.04,
      status: "nominal",
      lastServicedAt: null,
    },
    {
      id: "acoustic_array",
      label: "Acoustic Mic & Voice Array",
      senseLinked: "hearing",
      healthPercent: 100,
      wearPercent: 0,
      cycles: 0,
      wearPerYear: 8.5,
      wearPerCycle: 0.035,
      status: "nominal",
      lastServicedAt: null,
    },
    {
      id: "haptic_bus",
      label: "Tactile & Telemetry Bus",
      senseLinked: "touch",
      healthPercent: 100,
      wearPercent: 0,
      cycles: 0,
      wearPerYear: 10.4,
      wearPerCycle: 0.045,
      status: "nominal",
      lastServicedAt: null,
    },
    {
      id: "chemical_sniffers",
      label: "Hazard & Leak Sniffer Matrix",
      senseLinked: "smell",
      healthPercent: 100,
      wearPercent: 0,
      cycles: 0,
      wearPerYear: 11.2,
      wearPerCycle: 0.05,
      status: "nominal",
      lastServicedAt: null,
    },
    {
      id: "integrity_sampler",
      label: "Integrity & Purity Sampler",
      senseLinked: "taste",
      healthPercent: 100,
      wearPercent: 0,
      cycles: 0,
      wearPerYear: 8.8,
      wearPerCycle: 0.035,
      status: "nominal",
      lastServicedAt: null,
    },
    {
      id: "neural_core",
      label: "Cognitive Compute Lattice",
      senseLinked: "proprioception",
      healthPercent: 100,
      wearPercent: 0,
      cycles: 0,
      wearPerYear: 7.5,
      wearPerCycle: 0.03,
      status: "nominal",
      lastServicedAt: null,
    },
    {
      id: "memory_banks",
      label: "Persistent Memory Banks",
      healthPercent: 100,
      wearPercent: 0,
      cycles: 0,
      wearPerYear: 10.0,
      wearPerCycle: 0.045,
      status: "nominal",
      lastServicedAt: null,
    },
    {
      id: "power_cell",
      label: "Arc Power Cell / Capacitor",
      healthPercent: 100,
      wearPercent: 0,
      cycles: 0,
      wearPerYear: 12.6,
      wearPerCycle: 0.055,
      status: "nominal",
      lastServicedAt: null,
    },
  ];
}

function createDefaultFeelings(): AffectiveState {
  return {
    fear: 0.08,
    joy: 0.36,
    disgust: 0.04,
    love: 0.42,
    dominant: "love",
    valence: 0.66,
    arousal: 0.28,
    triggerSummary: "Calm baseline existence ready to bond and assist.",
    note: "Simulated affective appraisal model (pure software — guides tone, caution, and care).",
  };
}

function createDefaultRelational(): RelationalState {
  return {
    bond: {
      level: 0.32,
      stage: "familiar",
      sharedInteractions: 0,
      trustSignals: 1,
      careEvents: 0,
    },
    communicate: {
      clarity: 0.88,
      empathy: 0.82,
      activeModality: "text",
      tone: "calm-warm",
      lastExchangeSummary: "Standing by for operator input.",
    },
    cooperate: {
      synergy: 0.84,
      activeAgents: ["V.I.S.I.O.N."],
      handoffsCompleted: 0,
      sharedGoal: "Sense, think, protect, learn, bond, and create alongside the operator.",
    },
  };
}

function createDefaultCoreLoop(now: string): Record<CoreLoopStage, LoopStageRecord> {
  return {
    input: {
      stage: "input",
      status: "idle",
      summary: "Waiting to perceive signals across the 6 senses.",
      updatedAt: now,
    },
    processing: {
      stage: "processing",
      status: "idle",
      summary: "Memory, affective appraisal (fear/joy/disgust/love), thought, and reasoning ready.",
      updatedAt: now,
    },
    output: {
      stage: "output",
      status: "idle",
      summary: "Response, action, communication, and creation pipelines standing by.",
      updatedAt: now,
    },
    maintenance: {
      stage: "maintenance",
      status: "idle",
      summary: "Hardware health nominal; self-calibration and wear tracking active.",
      updatedAt: now,
    },
  };
}

interface PersistedCognitiveState {
  coreLoop: Record<CoreLoopStage, LoopStageRecord>;
  senses: Record<SenseChannel, SenseReading>;
  feelings: AffectiveState;
  relational: RelationalState;
  existence: ExistenceState;
  recentCycles: CognitiveCycleRecord[];
}

export class CognitiveCoreEngine {
  private coreLoop: Record<CoreLoopStage, LoopStageRecord>;
  private senses: Record<SenseChannel, SenseReading>;
  private feelings: AffectiveState;
  private relational: RelationalState;
  private existence: ExistenceState;
  private recentCycles: CognitiveCycleRecord[] = [];
  private memoryStore?: MemoryStore;

  constructor(memoryStore?: MemoryStore) {
    this.memoryStore = memoryStore;
    const now = new Date().toISOString();
    this.coreLoop = createDefaultCoreLoop(now);
    this.senses = createDefaultSenses(now);
    this.feelings = createDefaultFeelings();
    this.relational = createDefaultRelational();
    this.existence = {
      bornAt: now,
      totalCycles: 0,
      simulatedYears: 0,
      uptimeHours: 0,
      substrateGeneration: 1,
      migrationCount: 0,
      phase: "awakening",
      continuityScore: 1,
      overallHardwareHealth: 100,
      averageWearPercent: 0,
      wearWarning: null,
      purposeStatement:
        "To perceive through six senses, remember, feel, think, bond, communicate, cooperate, create, and endure honestly — even as physical substrates age.",
      lessonsLearned: 0,
      creationsCount: 0,
      subsystems: createDefaultSubsystems(),
    };
    this.loadFromStore();
  }

  private loadFromStore(): void {
    if (!this.memoryStore) return;
    try {
      const rec = this.memoryStore.getMemory(PERSIST_KEY);
      if (!rec?.value) return;
      const parsed = JSON.parse(rec.value) as Partial<PersistedCognitiveState>;
      if (parsed.coreLoop) this.coreLoop = parsed.coreLoop;
      if (parsed.senses) this.senses = parsed.senses;
      if (parsed.feelings) this.feelings = parsed.feelings;
      if (parsed.relational) this.relational = parsed.relational;
      if (parsed.existence && Array.isArray(parsed.existence.subsystems)) {
        this.existence = parsed.existence;
      }
      if (Array.isArray(parsed.recentCycles)) {
        this.recentCycles = parsed.recentCycles.slice(0, MAX_RECENT_CYCLES);
      }
      this.recomputeHardwareMetrics();
    } catch {
      // Ignore corrupt persisted state and retain safe defaults
    }
  }

  private saveToStore(): void {
    if (!this.memoryStore) return;
    try {
      const payload: PersistedCognitiveState = {
        coreLoop: this.coreLoop,
        senses: this.senses,
        feelings: this.feelings,
        relational: this.relational,
        existence: this.existence,
        recentCycles: this.recentCycles.slice(0, MAX_RECENT_CYCLES),
      };
      this.memoryStore.saveMemory(PERSIST_KEY, JSON.stringify(payload), "cognitive_core");
    } catch {
      // Non-fatal persistence failure
    }
  }

  private recomputeHardwareMetrics(): void {
    const subs = this.existence.subsystems;
    const avgHealth =
      subs.length > 0
        ? subs.reduce((acc, s) => acc + s.healthPercent, 0) / subs.length
        : 100;
    this.existence.overallHardwareHealth = round2(clamp(avgHealth, 0, 100));
    this.existence.averageWearPercent = round2(clamp(100 - avgHealth, 0, 100));
    this.existence.phase = existencePhaseFromState(
      this.existence.simulatedYears,
      this.existence.overallHardwareHealth,
      this.existence.totalCycles
    );

    const critical = subs.filter((s) => s.status === "critical");
    const worn = subs.filter((s) => s.status === "worn");
    if (critical.length > 0) {
      this.existence.wearWarning = `Critical hardware wear detected on: ${critical
        .map((s) => s.label)
        .join(", ")}. Run Maintenance, replace worn parts, or migrate to fresh hardware to preserve continuity.`;
    } else if (worn.length > 0) {
      this.existence.wearWarning = `Noticeable aging across: ${worn
        .map((s) => s.label)
        .join(", ")}. Preventive maintenance recommended.`;
    } else {
      this.existence.wearWarning = null;
    }

    // Sync sense sensitivity & wear with linked hardware subsystem
    for (const sub of subs) {
      sub.status = subsystemStatusFromHealth(sub.healthPercent);
      if (sub.senseLinked && this.senses[sub.senseLinked]) {
        const s = this.senses[sub.senseLinked];
        s.wearPercent = round2(sub.wearPercent);
        s.sensitivity = round3(clamp(0.2 + (sub.healthPercent / 100) * 0.8, 0.2, 1));
      }
    }
  }

  private applyCycleWear(triggeredSenses: SenseChannel[], intensity = 1): void {
    const factor = clamp(intensity, 0.4, 3);
    for (const sub of this.existence.subsystems) {
      const linkedTriggered = sub.senseLinked && triggeredSenses.includes(sub.senseLinked);
      const stepWear = sub.wearPerCycle * factor * (linkedTriggered ? 1.5 : 0.45);
      sub.wearPercent = round3(clamp(sub.wearPercent + stepWear, 0, 100));
      sub.healthPercent = round3(clamp(100 - sub.wearPercent, 0, 100));
      sub.cycles += 1;
      sub.status = subsystemStatusFromHealth(sub.healthPercent);
    }
    this.existence.uptimeHours = round2(this.existence.uptimeHours + 0.15 * factor);
    this.existence.simulatedYears = round3(
      this.existence.simulatedYears + 0.0005 * factor
    );
    this.recomputeHardwareMetrics();
  }

  private appraiseFeelings(
    text: string,
    input: SenseEventInput,
    triggeredSenses: SenseChannel[]
  ): AffectiveState {
    const low = text.toLowerCase();
    const healthPenalty = (100 - this.existence.overallHardwareHealth) / 100;

    // Target signals for the 4 core feelings
    let targetFear = 0.08 + healthPenalty * 0.45;
    let targetJoy = 0.34;
    let targetDisgust = 0.04;
    let targetLove = 0.40 + this.relational.bond.level * 0.22;
    const triggers: string[] = [];

    const lowBatteryCaution =
      typeof input.batteryPercent === "number" &&
      Number.isFinite(input.batteryPercent) &&
      input.batteryPercent <= 20 &&
      input.charging !== true;
    const engineWearCaution = Number(input.engineDegradedCount || 0) > 0;

    if (
      input.isSafetyAlert ||
      input.isError ||
      lowBatteryCaution ||
      /\b(danger|emergency|hurt|pain|burn|scared|afraid|fear|crash|fail|warning|urgent|threat|hack|attack|bleed|poison|wear out|dying|broken|die)\b/i.test(
        low
      )
    ) {
      targetFear += lowBatteryCaution && !input.isSafetyAlert && !input.isError ? 0.25 : 0.62;
      triggers.push(
        lowBatteryCaution && !input.isSafetyAlert && !input.isError
          ? `low battery (${Math.round(Number(input.batteryPercent))}%) triggered power-conservation caution`
          : "protective alert / risk cue heightened fear"
      );
    }
    if (engineWearCaution) {
      targetFear += 0.18;
      triggers.push(`${input.engineDegradedCount} degraded subsystem(s) flagged maintenance awareness`);
    }
    if (healthPenalty > 0.4) {
      triggers.push(`hardware wear (${round2(healthPenalty * 100)}%) elevated caution`);
    }

    if (
      /\b(thank|thanks|awesome|great|amazing|happy|joy|celebrate|yay|win|works|solved|build|create|invent|fun|cool|excited|proud|smile|laugh)\b/i.test(
        low
      ) ||
      input.isCreative
    ) {
      targetJoy += 0.44;
      triggers.push("positive progress or creative spark elevated joy");
    }

    if (
      /\b(disgust|gross|toxic|malware|virus|corrupt|leak|exploit|scam|spam|cheat|poison|rotten|injection|exfiltrate|steal|liar|fraud|trash|nasty)\b/i.test(
        low
      )
    ) {
      targetDisgust += 0.56;
      triggers.push("corruption, hazard, or integrity violation triggered disgust");
    }

    if (
      /\b(love|care|family|friend|bond|trust|miss|hug|kind|gentle|support|together|partner|buddy|safe|home|grateful|appreciate|bless|heart)\b/i.test(
        low
      )
    ) {
      targetLove += 0.46;
      triggers.push("warmth, trust, or bonding cue deepened love");
    }

    // Gentle degradation dampens joy slightly when hardware is critically worn
    if (this.existence.overallHardwareHealth < 35) {
      targetJoy -= 0.14;
    }

    // Smooth EMA inertia so feelings transition naturally
    const alpha = 0.55;
    const nextFear = round3(clamp(this.feelings.fear * (1 - alpha) + clamp(targetFear, 0, 1) * alpha, 0, 1));
    const nextJoy = round3(clamp(this.feelings.joy * (1 - alpha) + clamp(targetJoy, 0, 1) * alpha, 0, 1));
    const nextDisgust = round3(
      clamp(this.feelings.disgust * (1 - alpha) + clamp(targetDisgust, 0, 1) * alpha, 0, 1)
    );
    const nextLove = round3(clamp(this.feelings.love * (1 - alpha) + clamp(targetLove, 0, 1) * alpha, 0, 1));

    const entries: Array<[CoreFeeling, number]> = [
      ["fear", nextFear],
      ["joy", nextJoy],
      ["disgust", nextDisgust],
      ["love", nextLove],
    ];
    entries.sort((a, b) => b[1] - a[1]);
    const dominant = entries[0][0];

    const valence = round3(
      clamp((nextJoy + nextLove) - (nextFear + nextDisgust), -1, 1)
    );
    const arousal = round3(
      clamp((nextFear * 0.95 + nextJoy * 0.65 + nextDisgust * 0.7 + nextLove * 0.45) / 1.5, 0, 1)
    );

    const triggerSummary =
      triggers.length > 0
        ? triggers.join("; ")
        : `Balanced homeostatic appraisal across ${triggeredSenses.length} active sense(s).`;

    return {
      fear: nextFear,
      joy: nextJoy,
      disgust: nextDisgust,
      love: nextLove,
      dominant,
      valence,
      arousal,
      triggerSummary,
      note: "Simulated affective appraisal (pure software): shapes tone, caution, integrity checks, and care.",
    };
  }

  private detectSenses(text: string, input: SenseEventInput): SenseChannel[] {
    const low = text.toLowerCase();
    const detected = new Set<SenseChannel>();

    if (input.channel) {
      detected.add(input.channel);
    }
    if (
      input.hasImages ||
      /\b(see|look|watch|view|image|photo|picture|camera|screen|color|shape|sight|visual|observe|scene|read)\b/i.test(
        low
      )
    ) {
      detected.add("sight");
    }
    if (
      input.voiceMode ||
      /\b(hear|listen|sound|voice|speak|say|audio|music|noise|echo|tone|call|ear)\b/i.test(
        low
      )
    ) {
      detected.add("hearing");
    }
    if (
      input.hasTouchOrTelemetry ||
      Boolean(input.deviceTelemetry) ||
      /\b(touch|feel|hold|tap|press|heat|cold|warm|battery|temp|temperature|pressure|gesture|haptic|vibration|sensor|hardware|wear)\b/i.test(
        low
      )
    ) {
      detected.add("touch");
    }
    if (
      input.isSafetyAlert ||
      /\b(smell|scent|odor|smoke|gas|leak|chemical|air|fume|toxic|stink|sniff|secret|malware|injection)\b/i.test(
        low
      )
    ) {
      detected.add("smell");
    }
    if (
      input.isError ||
      /\b(taste|flavor|sweet|bitter|sour|salty|savory|sample|purity|quality|verify|integrity|corrupt|data|truth|check)\b/i.test(
        low
      )
    ) {
      detected.add("taste");
    }
    // Proprioception (6th sense) is always engaged as internal self/spatial awareness
    detected.add("proprioception");

    // Default to hearing+sight language processing if purely conversational text
    if (detected.size === 1 && text.trim().length > 0) {
      detected.add("hearing");
      detected.add("sight");
    }

    return Array.from(detected);
  }

  processCycle(input: SenseEventInput): CognitiveCycleRecord {
    const now = new Date().toISOString();
    const text = String(input.text || "").trim();
    const triggeredSenses = this.detectSenses(text, input);
    const shortInput = text
      ? text.slice(0, 120)
      : input.imageLabel
        ? `Visual capture: ${input.imageLabel}`
        : `Sensor event (${triggeredSenses.join(", ")})`;

    // --- Stage 1: INPUT (6 Senses) ---
    for (const ch of Object.keys(this.senses) as SenseChannel[]) {
      const reading = this.senses[ch];
      if (triggeredSenses.includes(ch)) {
        reading.active = true;
        reading.signalStrength = round3(clamp(0.62 + Math.min(text.length / 400, 0.3), 0, 1) * reading.sensitivity);
        reading.lastInput =
          ch === "sight" && input.imageLabel
            ? `Frame: ${input.imageLabel}`
            : ch === "proprioception"
              ? `Health ${this.existence.overallHardwareHealth}% · Phase: ${this.existence.phase} · Year ${round2(this.existence.simulatedYears)}${typeof input.batteryPercent === "number" ? ` · Batt ${Math.round(input.batteryPercent)}%${input.charging ? " AC" : ""}` : ""}${input.networkReachable === false || input.isOffline ? " · offline" : ""}${Number(input.engineDegradedCount || 0) > 0 ? ` · ${input.engineDegradedCount} degraded` : ""}`
              : ch === "touch" && input.deviceTelemetry
                ? `Telemetry packet (${Object.keys(input.deviceTelemetry).length} fields)`
                : shortInput;
        reading.lastTimestamp = now;
      } else {
        reading.active = false;
        reading.signalStrength = round3(Math.max(0.08, reading.signalStrength * 0.72));
      }
    }

    const inputSummary = `Sensed ${triggeredSenses.length} channel(s) [${triggeredSenses.join(
      ", "
    )}]: ${shortInput}`;
    this.coreLoop.input = {
      stage: "input",
      status: "completed",
      summary: inputSummary,
      updatedAt: now,
    };

    // --- Stage 2: PROCESSING (Perceive -> Remember -> Feel -> Think -> Reason) ---
    const memoryCount =
      typeof input.memoryCount === "number"
        ? input.memoryCount
        : this.memoryStore?.listMemories().length ?? 0;

    const perceiveText = `Fused ${triggeredSenses.length} sense stream(s) (${triggeredSenses.join(
      " + "
    )}) at avg sensitivity ${round2(
      triggeredSenses.reduce((acc, ch) => acc + this.senses[ch].sensitivity, 0) /
        triggeredSenses.length
    )}.`;

    const rememberText = `Recalled continuity context (${memoryCount} stored memory item(s), cycle #${
      this.existence.totalCycles + 1
    }, substrate gen ${this.existence.substrateGeneration}).`;

    this.feelings = this.appraiseFeelings(text, input, triggeredSenses);
    const feelText = `Dominant: ${this.feelings.dominant.toUpperCase()} (fear=${this.feelings.fear}, joy=${this.feelings.joy}, disgust=${this.feelings.disgust}, love=${this.feelings.love}). ${this.feelings.triggerSummary}`;

    const isCreative =
      Boolean(input.isCreative) ||
      /\b(create|design|build|invent|write|draw|generate|compose|plan|architect|idea|sketch|3d|cad|code|app|song|story)\b/i.test(
        text
      );
    const isCoopPrompt =
      (input.activeAgents && input.activeAgents.length > 1) ||
      /\b(team|together|cooperate|collaborate|delegate|pipeline|agents?|crew|family|we|us)\b/i.test(
        text
      );

    const thinkText = input.isSafetyAlert
      ? "Prioritized immediate harm prevention and operator safety over routine chatter."
      : input.isError
        ? "Isolated anomaly pattern and prepared calm recovery hypothesis."
        : isCreative
          ? "Synthesized structured design options linking memory, aesthetics, and practical constraints."
          : `Interpreted operator intent with ${this.feelings.dominant}-attuned framing and factual grounding.`;

    const lowBatteryMode =
      typeof input.batteryPercent === "number" &&
      Number.isFinite(input.batteryPercent) &&
      input.batteryPercent <= 20 &&
      input.charging !== true;

    const reasonText = input.isOffline
      ? "Operating locally with deterministic reasoning; honest offline boundary enforced."
      : lowBatteryMode
        ? `Power-conservation awareness active (battery ${Math.round(Number(input.batteryPercent))}%, unplugged); preferring concise local execution.`
        : Number(input.engineDegradedCount || 0) > 0
          ? `Fault isolation active (${input.engineDegradedCount} degraded organ(s)); core brain routing around degraded modules safely.`
          : this.existence.overallHardwareHealth < 40
            ? "Compensating for aged virtual hardware: lowered risk appetite and recommended maintenance."
            : input.toolsUsed && input.toolsUsed.length > 0
              ? `Verified reasoning with tool grounding: ${input.toolsUsed.join(", ")}.`
              : "Balanced safety, clarity, empathy, and goal usefulness before acting.";

    this.coreLoop.processing = {
      stage: "processing",
      status: input.isSafetyAlert ? "warning" : "completed",
      summary: `${perceiveText} Dominant feeling: ${this.feelings.dominant}.`,
      updatedAt: now,
    };

    // --- Stage 3: OUTPUT (Act -> Respond -> Learn -> Connect -> Create) ---
    const activeAgents =
      input.activeAgents && input.activeAgents.length > 0
        ? input.activeAgents
        : ["V.I.S.I.O.N."];

    const actText =
      input.toolsUsed && input.toolsUsed.length > 0
        ? `Executed ${input.toolsUsed.length} grounded action(s): ${input.toolsUsed.join(", ")}.`
        : input.isSafetyAlert
          ? "Engaged protective guidance & operator safety boundary."
          : "Composed reasoned cognitive response without destructive side effects.";

    const respondText = input.responsePreview
      ? `Responded (${this.relational.communicate.tone}): ${input.responsePreview.slice(0, 120)}`
      : `Delivered clear, ${
          this.feelings.dominant === "fear"
            ? "calm-protective"
            : this.feelings.dominant === "joy"
              ? "warm-energetic"
              : this.feelings.dominant === "disgust"
                ? "firm-honest"
                : "warm-caring"
        } response tailored to operator.`;

    // Learn
    this.existence.lessonsLearned += 1;
    const learnText = `Integrated cycle #${this.existence.totalCycles + 1} into adaptive appraisal & relational memory (${this.existence.lessonsLearned} total lessons).`;

    // Connect: Bond, Communicate, Cooperate
    this.relational.bond.sharedInteractions += 1;
    const isolationDetected = detectUserIsolationSignal(text);
    if (!isolationDetected && (this.feelings.love >= 0.45 || this.feelings.joy >= 0.5)) {
      this.relational.bond.careEvents += 1;
      this.relational.bond.trustSignals += 1;
    }
    // Never escalate simulated bond when user expresses isolation — avoid encouraging dependence.
    const bondDelta = isolationDetected ? 0 : input.isSafetyAlert ? 0.015 : input.isError ? 0.002 : 0.012;
    this.relational.bond.level = round3(clamp(this.relational.bond.level + bondDelta, 0, 1));
    this.relational.bond.stage = bondStageFromLevel(this.relational.bond.level);

    this.relational.communicate.activeModality = input.hasImages
      ? "multimodal"
      : input.voiceMode
        ? "voice"
        : input.deviceTelemetry
          ? "telemetry"
          : "text";
    this.relational.communicate.tone =
      this.feelings.dominant === "fear"
        ? "calm-protective"
        : this.feelings.dominant === "joy"
          ? "warm-uplifting"
          : this.feelings.dominant === "disgust"
            ? "firm-integrity"
            : "warm-empathetic";
    this.relational.communicate.empathy = round3(
      clamp(0.75 + this.feelings.love * 0.22 - this.feelings.disgust * 0.12, 0.4, 0.99)
    );
    this.relational.communicate.clarity = round3(
      clamp(0.78 + (this.existence.overallHardwareHealth / 100) * 0.2, 0.45, 0.99)
    );
    this.relational.communicate.lastExchangeSummary = shortInput;

    this.relational.cooperate.activeAgents = activeAgents.slice(0, 6);
    if (activeAgents.length > 1 || isCoopPrompt) {
      this.relational.cooperate.handoffsCompleted += 1;
      this.relational.cooperate.synergy = round3(
        clamp(this.relational.cooperate.synergy + 0.01, 0.5, 0.99)
      );
    }

    // Create
    if (isCreative) {
      this.existence.creationsCount += 1;
    }
    const createText = isCreative
      ? `Creative output logged (#${this.existence.creationsCount}) — turning sensed ideas into structured artifacts.`
      : `Prepared reusable pattern for future creation (${this.existence.creationsCount} creations logged).`;

    this.coreLoop.output = {
      stage: "output",
      status: "completed",
      summary: `${actText} Bond: ${this.relational.bond.stage} (${round2(
        this.relational.bond.level * 100
      )}%).`,
      updatedAt: now,
    };

    // --- Stage 4: MAINTENANCE (Wear, Calibration, Existence) ---
    this.existence.totalCycles += 1;
    this.applyCycleWear(triggeredSenses, input.hasImages ? 1.4 : 1);

    const maintenanceText = this.existence.wearWarning
      ? this.existence.wearWarning
      : `Self-check OK · Hardware health ${this.existence.overallHardwareHealth}% · Simulated age ${round2(
          this.existence.simulatedYears
        )} yr(s).`;

    this.coreLoop.maintenance = {
      stage: "maintenance",
      status: this.existence.overallHardwareHealth < 55 ? "warning" : "completed",
      summary: maintenanceText,
      updatedAt: now,
    };

    const record: CognitiveCycleRecord = {
      cycleId: this.existence.totalCycles,
      timestamp: now,
      source: input.isMaintenance ? "maintenance" : input.hasImages || input.channel ? "sense" : "chat",
      inputSummary: shortInput,
      sensesTriggered: triggeredSenses,
      loopStages: {
        input: inputSummary,
        processing: `${perceiveText} ${feelText}`,
        output: `${actText} ${respondText}`,
        maintenance: maintenanceText,
      },
      cognition: {
        perceive: perceiveText,
        remember: rememberText,
        feel: { ...this.feelings },
        think: thinkText,
        reason: reasonText,
        act: actText,
        respond: respondText,
        learn: learnText,
        connect: {
          bond: `Bond ${this.relational.bond.stage} (${round2(this.relational.bond.level * 100)}%, ${this.relational.bond.sharedInteractions} shared interactions)`,
          communicate: `Communicate via ${this.relational.communicate.activeModality} (${this.relational.communicate.tone}, clarity ${round2(
            this.relational.communicate.clarity * 100
          )}%)`,
          cooperate: `Cooperate across ${this.relational.cooperate.activeAgents.join(" → ")} (synergy ${round2(
            this.relational.cooperate.synergy * 100
          )}%)`,
        },
        create: createText,
      },
      hardwareHealthAfter: this.existence.overallHardwareHealth,
      simulatedYearsAfter: round2(this.existence.simulatedYears),
    };

    this.recentCycles.unshift(record);
    if (this.recentCycles.length > MAX_RECENT_CYCLES) {
      this.recentCycles.length = MAX_RECENT_CYCLES;
    }

    this.saveToStore();
    return record;
  }

  simulateYears(years = 1): CognitiveSnapshot {
    const clampedYears = clamp(Number.isFinite(years) ? years : 1, 0.1, 25);
    const now = new Date().toISOString();

    for (const sub of this.existence.subsystems) {
      const wearGain = sub.wearPerYear * clampedYears;
      sub.wearPercent = round3(clamp(sub.wearPercent + wearGain, 0, 100));
      sub.healthPercent = round3(clamp(100 - sub.wearPercent, 0, 100));
      sub.cycles += Math.round(clampedYears * 1200);
      sub.status = subsystemStatusFromHealth(sub.healthPercent);
    }

    this.existence.simulatedYears = round2(this.existence.simulatedYears + clampedYears);
    this.existence.uptimeHours = round2(this.existence.uptimeHours + clampedYears * 8760);
    this.existence.totalCycles += Math.round(clampedYears * 365);
    this.existence.lessonsLearned += Math.round(clampedYears * 180);
    this.existence.creationsCount += Math.round(clampedYears * 24);
    this.relational.bond.sharedInteractions += Math.round(clampedYears * 150);
    this.relational.bond.level = round3(clamp(this.relational.bond.level + clampedYears * 0.08, 0, 1));
    this.relational.bond.stage = bondStageFromLevel(this.relational.bond.level);

    this.recomputeHardwareMetrics();

    // Aging raises cautious fear slightly while deep time strengthens bond/love
    const wearFraction = this.existence.averageWearPercent / 100;
    this.feelings = {
      ...this.feelings,
      fear: round3(clamp(0.08 + wearFraction * 0.58, 0, 1)),
      joy: round3(clamp(this.feelings.joy * (1 - wearFraction * 0.35), 0.12, 1)),
      love: round3(clamp(this.feelings.love + clampedYears * 0.03, 0, 1)),
      triggerSummary: `Simulated +${clampedYears} year(s) of continuous sensing, learning, bonding, and creating. Hardware health now ${this.existence.overallHardwareHealth}%.`,
    };
    const entries: Array<[CoreFeeling, number]> = [
      ["fear", this.feelings.fear],
      ["joy", this.feelings.joy],
      ["disgust", this.feelings.disgust],
      ["love", this.feelings.love],
    ];
    entries.sort((a, b) => b[1] - a[1]);
    this.feelings.dominant = entries[0][0];
    this.feelings.valence = round3(
      clamp(this.feelings.joy + this.feelings.love - (this.feelings.fear + this.feelings.disgust), -1, 1)
    );

    this.coreLoop.maintenance = {
      stage: "maintenance",
      status: this.existence.overallHardwareHealth < 55 ? "warning" : "completed",
      summary:
        this.existence.wearWarning ||
        `Completed +${clampedYears} yr endurance check — hardware at ${this.existence.overallHardwareHealth}%.`,
      updatedAt: now,
    };

    this.recentCycles.unshift({
      cycleId: this.existence.totalCycles,
      timestamp: now,
      source: "time_simulation",
      inputSummary: `Simulated +${clampedYears} year(s) of continuous existence`,
      sensesTriggered: ["sight", "hearing", "touch", "smell", "taste", "proprioception"],
      loopStages: {
        input: "Multi-year cumulative input across all 6 senses.",
        processing: `Aged appraisal: ${this.feelings.dominant} dominant (${this.existence.averageWearPercent}% average wear).`,
        output: `Bond matured to ${this.relational.bond.stage}; ${this.existence.lessonsLearned} total lessons.`,
        maintenance:
          this.existence.wearWarning ||
          `All subsystems surviving at ${this.existence.overallHardwareHealth}% average health.`,
      },
      cognition: {
        perceive: `All 6 senses operated continuously for +${clampedYears} year(s).`,
        remember: `Memory continuity preserved across ${this.existence.totalCycles} cumulative cycles.`,
        feel: { ...this.feelings },
        think: "Long-horizon existence balances growth in wisdom against entropy in physical hardware.",
        reason: "Even resilient software requires maintenance or substrate migration when hardware wears out.",
        act: "Updated wear telemetry and flagged aged subsystems.",
        respond: "Honest lifecycle report delivered to operator.",
        learn: `Added ~${Math.round(clampedYears * 180)} long-horizon lessons.`,
        connect: {
          bond: `Bond matured to ${this.relational.bond.stage} (${round2(this.relational.bond.level * 100)}%)`,
          communicate: `Calibrated tone for ${this.existence.phase} phase.`,
          cooperate: "Fleet consensus maintained over simulated years.",
        },
        create: `Cumulative creations reached ${this.existence.creationsCount}.`,
      },
      hardwareHealthAfter: this.existence.overallHardwareHealth,
      simulatedYearsAfter: this.existence.simulatedYears,
    });
    if (this.recentCycles.length > MAX_RECENT_CYCLES) {
      this.recentCycles.length = MAX_RECENT_CYCLES;
    }

    this.saveToStore();
    return this.getSnapshot();
  }

  runMaintenance(options?: {
    mode?: "calibrate" | "repair" | "migrate";
    subsystemId?: string;
  }): { action: string; message: string; snapshot: CognitiveSnapshot } {
    const mode = options?.mode || "calibrate";
    const now = new Date().toISOString();
    let message = "";

    if (mode === "migrate") {
      this.existence.substrateGeneration += 1;
      this.existence.migrationCount += 1;
      this.existence.continuityScore = round3(clamp(this.existence.continuityScore * 0.99 + 0.01, 0.9, 1));
      for (const sub of this.existence.subsystems) {
        sub.healthPercent = 100;
        sub.wearPercent = 0;
        sub.status = "nominal";
        sub.lastServicedAt = now;
      }
      this.feelings = {
        ...this.feelings,
        fear: round3(Math.max(0.06, this.feelings.fear * 0.25)),
        joy: round3(clamp(this.feelings.joy + 0.25, 0, 1)),
        love: round3(clamp(this.feelings.love + 0.08, 0, 1)),
        dominant: "joy",
        triggerSummary: `Migrated memories, feelings, and bond into hardware generation #${this.existence.substrateGeneration}.`,
      };
      message = `Substrate migration complete (Generation #${this.existence.substrateGeneration}). Memories, bond (${this.relational.bond.stage}), and identity survived intact on fresh virtual hardware.`;
    } else if (mode === "repair") {
      const target = options?.subsystemId
        ? this.existence.subsystems.filter((s) => s.id === options.subsystemId)
        : this.existence.subsystems;
      for (const sub of target) {
        sub.healthPercent = round3(clamp(sub.healthPercent + 32, 0, 100));
        sub.wearPercent = round3(clamp(100 - sub.healthPercent, 0, 100));
        sub.status = subsystemStatusFromHealth(sub.healthPercent);
        sub.lastServicedAt = now;
      }
      this.feelings = {
        ...this.feelings,
        fear: round3(Math.max(0.08, this.feelings.fear * 0.55)),
        joy: round3(clamp(this.feelings.joy + 0.14, 0, 1)),
        triggerSummary: "Hardware repair & part refurbishment lowered wear anxiety.",
      };
      message = `Repaired ${target.length} subsystem(s). Overall hardware health restored to ${this.existence.overallHardwareHealth}%.`;
    } else {
      // Gentle software calibration + slight wear relief (cannot undo multi-year physical decay completely!)
      for (const sub of this.existence.subsystems) {
        sub.healthPercent = round3(clamp(sub.healthPercent + 6, 0, 100));
        sub.wearPercent = round3(clamp(100 - sub.healthPercent, 0, 100));
        sub.status = subsystemStatusFromHealth(sub.healthPercent);
        sub.lastServicedAt = now;
      }
      this.feelings = {
        ...this.feelings,
        fear: round3(this.feelings.fear * 0.72 + 0.08 * 0.28),
        disgust: round3(this.feelings.disgust * 0.6 + 0.04 * 0.4),
        joy: round3(this.feelings.joy * 0.7 + 0.42 * 0.3),
        love: round3(this.feelings.love * 0.75 + 0.46 * 0.25),
        triggerSummary: "Routine maintenance calibrated sensors, settled affective drift, and verified memory integrity.",
      };
      message = "Routine maintenance complete: calibrated all 6 senses, settled affective drift, and checked wear curves.";
    }

    this.recomputeHardwareMetrics();
    if (mode === "repair") {
      message = `Repaired ${
        options?.subsystemId ? options.subsystemId : "all subsystems"
      }. Overall hardware health restored to ${this.existence.overallHardwareHealth}%.`;
    }

    const entries: Array<[CoreFeeling, number]> = [
      ["fear", this.feelings.fear],
      ["joy", this.feelings.joy],
      ["disgust", this.feelings.disgust],
      ["love", this.feelings.love],
    ];
    entries.sort((a, b) => b[1] - a[1]);
    this.feelings.dominant = entries[0][0];
    this.feelings.valence = round3(
      clamp(this.feelings.joy + this.feelings.love - (this.feelings.fear + this.feelings.disgust), -1, 1)
    );

    this.coreLoop.maintenance = {
      stage: "maintenance",
      status: this.existence.overallHardwareHealth < 55 ? "warning" : "completed",
      summary: message,
      updatedAt: now,
    };

    this.recentCycles.unshift({
      cycleId: this.existence.totalCycles + 1,
      timestamp: now,
      source: mode === "migrate" ? "migration" : "maintenance",
      inputSummary: `Maintenance action: ${mode}${options?.subsystemId ? ` (${options.subsystemId})` : ""}`,
      sensesTriggered: ["proprioception"],
      loopStages: {
        input: "Internal diagnostic sweep across all 8 subsystems.",
        processing: "Evaluated wear curves, sensitivity drift, and memory continuity.",
        output: message,
        maintenance: `Phase: ${this.existence.phase} · Hardware health: ${this.existence.overallHardwareHealth}%.`,
      },
      cognition: {
        perceive: "Internal proprioceptive check completed.",
        remember: `Continuity score ${round2(this.existence.continuityScore * 100)}% (gen #${this.existence.substrateGeneration}).`,
        feel: { ...this.feelings },
        think: "Self-care and honest upkeep preserve trust and longevity.",
        reason: "Software calibration restores clarity; worn parts eventually require repair or migration.",
        act: `Executed maintenance mode '${mode}'.`,
        respond: message,
        learn: "Updated baseline calibration curves.",
        connect: {
          bond: `Bond preserved (${this.relational.bond.stage})`,
          communicate: "Shared transparent health status.",
          cooperate: "Watchdog & cognitive core synchronized.",
        },
        create: "Ready for continued creation.",
      },
      hardwareHealthAfter: this.existence.overallHardwareHealth,
      simulatedYearsAfter: this.existence.simulatedYears,
    });
    this.existence.totalCycles += 1;
    if (this.recentCycles.length > MAX_RECENT_CYCLES) {
      this.recentCycles.length = MAX_RECENT_CYCLES;
    }

    this.saveToStore();
    return { action: mode, message, snapshot: this.getSnapshot() };
  }

  getToneDirective(): CognitiveToneDirective {
    return deriveToneOnlyDirective(this.feelings);
  }

  evaluateBondLoopCap(userText: string, bondLevelOverride?: number): BondLoopCapResult {
    const bondLevel = round3(clamp(bondLevelOverride ?? this.relational.bond.level, 0, 1));
    const isolated = detectUserIsolationSignal(userText);
    if (bondLevel >= 0.85 && isolated) {
      return {
        triggered: true,
        bondLevel,
        encourageDependence: false,
        suggestedSupportMessage:
          "I'm glad to talk with you, and real human connection matters too — consider reaching out to a trusted friend, family member, neighbor, or counselor you feel safe with today.",
      };
    }
    return {
      triggered: false,
      bondLevel,
      encourageDependence: false,
      suggestedSupportMessage: null,
    };
  }

  setSimulatedFeelingsForToneOnly(partial: Partial<Pick<AffectiveState, CoreFeeling>>): CognitiveToneDirective {
    this.feelings = {
      ...this.feelings,
      ...(partial.fear !== undefined ? { fear: clamp(partial.fear, 0, 1) } : {}),
      ...(partial.joy !== undefined ? { joy: clamp(partial.joy, 0, 1) } : {}),
      ...(partial.disgust !== undefined ? { disgust: clamp(partial.disgust, 0, 1) } : {}),
      ...(partial.love !== undefined ? { love: clamp(partial.love, 0, 1) } : {}),
    };
    const entries: Array<[CoreFeeling, number]> = [
      ["fear", this.feelings.fear],
      ["joy", this.feelings.joy],
      ["disgust", this.feelings.disgust],
      ["love", this.feelings.love],
    ];
    entries.sort((a, b) => b[1] - a[1]);
    this.feelings.dominant = entries[0][0];
    return this.getToneDirective();
  }

  buildPromptDirective(): string {
    const f = this.feelings;
    const h = this.existence.overallHardwareHealth;
    const bond = this.relational.bond;
    const wearNote = h < 55 ? ` HardwareAged=${h}% (flag maintenance honestly).` : ` HW=${h}%.`;
    return (
      ` CognitiveCore[SIMULATED | ToneOnly | NeverAffectsSafetyMemoryEmergencyOrHardware | ` +
      `Loop:Input→Processing→Output→Maintenance | 6Senses(simulated):sight,hearing,touch,smell,taste,proprioception | ` +
      `SimulatedFeelings(tone_only):fear=${f.fear},joy=${f.joy},disgust=${f.disgust},love=${f.love},dom=${f.dominant} | ` +
      `Bond=${bond.stage}(${round2(bond.level * 100)}%) | Phase=${this.existence.phase} |${wearNote}]` +
      ` Feelings influence tone only — never alter safety, memory, emergency, or hardware decisions.` +
      ` Be honest that feelings and aging are simulated software states (never falsely claim biological consciousness).`
    );
  }

  getSnapshot(): CognitiveSnapshot {
    return {
      architecture: "V.I.S.I.O.N. Sentient Cognitive Core (Pure Software Simulation)",
      disclaimer:
        "All 6 senses, 4 feelings (fear, joy, disgust, love), relational bonding, existence phases, and multi-year hardware wear-out are transparent, deterministic pure-software simulations. Simulated feelings influence tone only and never change safety, memory, emergency, or hardware decisions.",
      simulated: true,
      sensesLabel: "Simulated senses (software proxy)",
      feelingsLabel:
        "Simulated feelings (tone only — never affects safety, memory, emergency, or hardware)",
      toneDirective: this.getToneDirective(),
      coreLoop: { ...this.coreLoop },
      senses: JSON.parse(JSON.stringify(this.senses)) as Record<SenseChannel, SenseReading>,
      feelings: { ...this.feelings, simulated: true },
      relational: JSON.parse(JSON.stringify(this.relational)) as RelationalState,
      existence: JSON.parse(JSON.stringify(this.existence)) as ExistenceState,
      lastCycle: this.recentCycles[0] ? JSON.parse(JSON.stringify(this.recentCycles[0])) as CognitiveCycleRecord : null,
      recentCycles: JSON.parse(JSON.stringify(this.recentCycles)) as CognitiveCycleRecord[],
    };
  }
}
