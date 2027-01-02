/**
 * V.I.S.I.O.N. Functional Human Brain Architecture (Pure Software Simulation)
 *
 * Implements functional analogues of core human brain systems without any
 * biological consciousness claims:
 *   1. Thalamus & RAS       — sensory gating, novelty / prediction-error, habituation, attention gain
 *   2. Prefrontal Cortex    — 7-slot (Miller's Law) working memory buffer, goal tracking, Go/No-Go inhibition
 *   3. Anterior Cingulate   — conflict & contradiction monitor against canonical memory + active context
 *   4. Dual-Process Control — Basal Ganglia (System 1 fast reflex) vs Prefrontal (System 2 deliberative)
 *   5. Hippocampus          — local deterministic 96-dim semantic embeddings, spreading-activation recall,
 *                             synaptic strengthening, and idle sleep-style memory consolidation
 *   6. Neuromodulators      — transparent software scalars (dopamine, noradrenaline, serotonin, acetylcholine)
 */

import { canonicalizeFactKey, isOperationalMemoryKey } from "./invariants.js";
import type { MemoryStore } from "./stores.js";

export type BrainProcessMode = "system1_reflex" | "system2_deliberative";
export type ConsolidationTier = "working" | "short_term" | "consolidated";

export interface WorkingMemorySlot {
  id: string;
  kind: "topic" | "entity" | "place" | "goal" | "fact" | "pending_action";
  key: string;
  value: string;
  salience: number; // 0..1
  accessCount: number;
  updatedAt: string;
}

export interface BrainConflictSignal {
  detected: boolean;
  conflictScore: number; // 0..1
  reason: string | null;
  contradictions: Array<{
    key: string;
    storedValue: string;
    incomingValue: string;
  }>;
}

export interface HippocampalTrace {
  id: string;
  userId: string;
  summary: string;
  keywords: string[];
  embedding: number[];
  strength: number; // 0..1
  tier: ConsolidationTier;
  recallCount: number;
  emotionalSalience: number; // 0..1
  createdAt: string;
  lastAccessedAt: string;
}

export interface NeuromodulatorState {
  simulated: true;
  dopamine: number; // reward / drive / prediction-error signal (0..1)
  noradrenaline: number; // urgency / arousal alertness (0..1)
  serotonin: number; // calm stability / deliberation balance (0..1)
  acetylcholine: number; // attention / memory encoding plasticity (0..1)
}

export interface ThalamicAttentionState {
  attentionGain: number; // 0.2..1.0
  noveltyScore: number; // 0..1
  habituationScore: number; // 0..1
  predictionError: number; // 0..1
  gatedNoiseCount: number;
  focusLabel: string;
}

export interface BrainCycleSnapshot {
  cycleNumber: number;
  timestamp: string;
  mode: BrainProcessMode;
  modeRationale: string;
  cognitiveLoad: number; // 0..1
  thalamus: ThalamicAttentionState;
  prefrontal: {
    workingMemoryCapacity: number;
    activeSlots: WorkingMemorySlot[];
    activeGoal: string | null;
    inhibitedCount: number;
    lastInhibitionReason: string | null;
  };
  accConflict: BrainConflictSignal;
  hippocampus: {
    traceCount: number;
    consolidatedCount: number;
    associativeEdgeCount: number;
    lastRecalledSummaries: string[];
    consolidationRuns: number;
    lastConsolidatedAt: string | null;
  };
  neuromodulators: NeuromodulatorState;
}

export interface AssociativeRecallMatch {
  id: string;
  source: "hippocampus" | "memory_store";
  key: string;
  value: string;
  score: number;
  tier: ConsolidationTier | "canonical";
  viaAssociation: boolean;
}

export interface ConsolidationReport {
  timestamp: string;
  promotedToShortTerm: number;
  promotedToConsolidated: number;
  mergedDuplicates: number;
  decayedTraces: number;
  totalTracesAfter: number;
  associativeEdges: number;
}

const BRAIN_PERSIST_KEY = "vision_human_brain_state_v1";
const EMBED_DIM = 96;
const WORKING_MEMORY_CAP = 7; // Miller's Law (7 +/- 2)
const MAX_TRACES = 160;
const MAX_ASSOC_EDGES = 260;

const STOP_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "what", "where", "when",
  "which", "who", "whom", "whose", "why", "how", "are", "was", "were", "been",
  "have", "has", "had", "will", "would", "could", "should", "can", "may",
  "might", "must", "shall", "into", "onto", "about", "after", "before", "over",
  "under", "between", "through", "during", "your", "mine", "ours", "theirs",
  "they", "them", "their", "there", "here", "then", "than", "just", "only",
  "also", "very", "much", "more", "most", "some", "any", "each", "both",
  "please", "tell", "give", "show", "make", "take", "know", "think", "want",
]);

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function fnv1aHash(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function stemToken(word: string): string {
  const w = word.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (w.length <= 4) return w;
  return w
    .replace(/(?:ingly|edly|ation|ition|ness|ment|able|ible)$/i, "")
    .replace(/(?:ing|ies|ied|ers|est|ion|ous|ive|s)$/i, "");
}

export function extractBrainTokens(text: string): string[] {
  const raw = String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .map((w) => stemToken(w))
    .filter((w) => w.length >= 2 && !STOP_WORDS.has(w));
  return Array.from(new Set(raw));
}

/**
 * Deterministic 96-dimensional semantic feature vector using stems, bigrams, and character trigrams.
 * Requires zero API keys or external models and runs instantaneously offline.
 */
export function computeSemanticEmbedding(text: string): number[] {
  const vec = new Array<number>(EMBED_DIM).fill(0);
  const normalized = String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!normalized) return vec;

  const words = normalized.split(" ").filter(Boolean);
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (!STOP_WORDS.has(w) && w.length >= 2) {
      const stem = stemToken(w);
      const bucket = fnv1aHash(`w:${stem}`) % EMBED_DIM;
      vec[bucket] += 2.0;

      // Subword character trigrams capture morphological similarity & partial typos
      if (stem.length >= 3) {
        const padded = `_${stem}_`;
        for (let c = 0; c <= padded.length - 3; c++) {
          const tri = padded.slice(c, c + 3);
          const tb = fnv1aHash(`t:${tri}`) % EMBED_DIM;
          vec[tb] += 0.65;
        }
      }
    }
    if (i + 1 < words.length) {
      const a = stemToken(words[i]);
      const b = stemToken(words[i + 1]);
      if (a && b && !STOP_WORDS.has(a) && !STOP_WORDS.has(b)) {
        const bb = fnv1aHash(`bg:${a}_${b}`) % EMBED_DIM;
        vec[bb] += 1.25;
      }
    }
  }

  let normSq = 0;
  for (let i = 0; i < EMBED_DIM; i++) {
    normSq += vec[i] * vec[i];
  }
  const norm = Math.sqrt(normSq);
  if (norm > 0) {
    for (let i = 0; i < EMBED_DIM; i++) {
      vec[i] = Math.round((vec[i] / norm) * 10000) / 10000;
    }
  }
  return vec;
}

export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
  }
  return clamp(dot, 0, 1);
}

interface PersistedHumanBrain {
  cycleNumber: number;
  workingMemory: WorkingMemorySlot[];
  activeGoal: string | null;
  inhibitedCount: number;
  lastInhibitionReason: string | null;
  traces: HippocampalTrace[];
  associations: Record<string, number>;
  neuromodulators: NeuromodulatorState;
  thalamus: ThalamicAttentionState;
  lastMode: BrainProcessMode;
  lastModeRationale: string;
  lastCognitiveLoad: number;
  consolidationRuns: number;
  lastConsolidatedAt: string | null;
}

export class HumanBrainEngine {
  private memoryStore?: MemoryStore;
  private cycleNumber = 0;
  private workingMemory: WorkingMemorySlot[] = [];
  private activeGoal: string | null = null;
  private inhibitedCount = 0;
  private lastInhibitionReason: string | null = null;
  private traces: HippocampalTrace[] = [];
  private associations = new Map<string, number>();
  private neuromodulators: NeuromodulatorState = {
    simulated: true,
    dopamine: 0.52,
    noradrenaline: 0.3,
    serotonin: 0.72,
    acetylcholine: 0.58,
  };
  private thalamus: ThalamicAttentionState = {
    attentionGain: 0.55,
    noveltyScore: 0.3,
    habituationScore: 0.1,
    predictionError: 0.15,
    gatedNoiseCount: 0,
    focusLabel: "Standby executive focus",
  };
  private lastMode: BrainProcessMode = "system1_reflex";
  private lastModeRationale = "Ready for rapid habitual or deliberative routing.";
  private lastCognitiveLoad = 0.22;
  private lastConflict: BrainConflictSignal = {
    detected: false,
    conflictScore: 0,
    reason: null,
    contradictions: [],
  };
  private lastRecalledSummaries: string[] = [];
  private consolidationRuns = 0;
  private lastConsolidatedAt: string | null = null;
  private traceSeq = 1;

  constructor(memoryStore?: MemoryStore) {
    this.memoryStore = memoryStore;
    this.load();
  }

  private load(): void {
    if (!this.memoryStore) return;
    try {
      const rec = this.memoryStore.getMemory(BRAIN_PERSIST_KEY);
      if (!rec?.value) return;
      const parsed = JSON.parse(rec.value) as Partial<PersistedHumanBrain>;
      if (typeof parsed.cycleNumber === "number") this.cycleNumber = parsed.cycleNumber;
      if (Array.isArray(parsed.workingMemory)) {
        this.workingMemory = parsed.workingMemory.slice(0, WORKING_MEMORY_CAP);
      }
      if (typeof parsed.activeGoal === "string" || parsed.activeGoal === null) {
        this.activeGoal = parsed.activeGoal ?? null;
      }
      if (typeof parsed.inhibitedCount === "number") this.inhibitedCount = parsed.inhibitedCount;
      if (typeof parsed.lastInhibitionReason === "string" || parsed.lastInhibitionReason === null) {
        this.lastInhibitionReason = parsed.lastInhibitionReason ?? null;
      }
      if (Array.isArray(parsed.traces)) {
        this.traces = parsed.traces.slice(-MAX_TRACES);
        const maxTraceNum = this.traces.reduce((acc, tr) => {
          const m = /^tr_(\d+)$/.exec(String(tr?.id || ""));
          return m ? Math.max(acc, Number(m[1])) : acc;
        }, 0);
        this.traceSeq = Math.max(1, maxTraceNum + 1);
      }
      if (parsed.associations && typeof parsed.associations === "object") {
        this.associations = new Map(
          Object.entries(parsed.associations)
            .filter(([, v]) => typeof v === "number" && Number.isFinite(v))
            .slice(-MAX_ASSOC_EDGES)
        );
      }
      if (parsed.neuromodulators) {
        this.neuromodulators = { ...this.neuromodulators, ...parsed.neuromodulators, simulated: true };
      }
      if (parsed.thalamus) {
        this.thalamus = { ...this.thalamus, ...parsed.thalamus };
      }
      if (parsed.lastMode) this.lastMode = parsed.lastMode;
      if (parsed.lastModeRationale) this.lastModeRationale = parsed.lastModeRationale;
      if (typeof parsed.lastCognitiveLoad === "number") this.lastCognitiveLoad = parsed.lastCognitiveLoad;
      if (typeof parsed.consolidationRuns === "number") this.consolidationRuns = parsed.consolidationRuns;
      if (typeof parsed.lastConsolidatedAt === "string" || parsed.lastConsolidatedAt === null) {
        this.lastConsolidatedAt = parsed.lastConsolidatedAt ?? null;
      }
    } catch {
      // Ignore corrupt persisted brain state and keep clean defaults
    }
  }

  private save(): void {
    if (!this.memoryStore) return;
    try {
      const payload: PersistedHumanBrain = {
        cycleNumber: this.cycleNumber,
        workingMemory: this.workingMemory.slice(0, WORKING_MEMORY_CAP),
        activeGoal: this.activeGoal,
        inhibitedCount: this.inhibitedCount,
        lastInhibitionReason: this.lastInhibitionReason,
        traces: this.traces.slice(-MAX_TRACES),
        associations: Object.fromEntries(Array.from(this.associations.entries()).slice(-MAX_ASSOC_EDGES)),
        neuromodulators: this.neuromodulators,
        thalamus: this.thalamus,
        lastMode: this.lastMode,
        lastModeRationale: this.lastModeRationale,
        lastCognitiveLoad: this.lastCognitiveLoad,
        consolidationRuns: this.consolidationRuns,
        lastConsolidatedAt: this.lastConsolidatedAt,
      };
      this.memoryStore.saveMemory(BRAIN_PERSIST_KEY, JSON.stringify(payload), "cognitive_core");
    } catch {
      // Non-fatal persistence failure
    }
  }

  private edgeKey(a: string, b: string): string {
    const x = stemToken(a);
    const y = stemToken(b);
    return x <= y ? `${x}::${y}` : `${y}::${x}`;
  }

  private reinforceAssociations(keywords: string[], gain = 0.14): void {
    const uniq = Array.from(new Set(keywords.map(stemToken).filter((k) => k.length >= 3))).slice(0, 8);
    for (let i = 0; i < uniq.length; i++) {
      for (let j = i + 1; j < uniq.length; j++) {
        const k = this.edgeKey(uniq[i], uniq[j]);
        const cur = this.associations.get(k) || 0;
        this.associations.set(k, round3(clamp(cur + gain * (1 - cur * 0.5), 0, 1)));
      }
    }
    if (this.associations.size > MAX_ASSOC_EDGES) {
      const sorted = Array.from(this.associations.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, MAX_ASSOC_EDGES);
      this.associations = new Map(sorted);
    }
  }

  private upsertWorkingMemory(
    slot: Omit<WorkingMemorySlot, "id" | "accessCount" | "updatedAt">
  ): void {
    const now = new Date().toISOString();
    const cleanKey = slot.key.trim().toLowerCase();
    const cleanVal = slot.value.trim().slice(0, 160);
    if (!cleanKey || !cleanVal) return;

    const existing = this.workingMemory.find(
      (s) => s.kind === slot.kind && s.key.toLowerCase() === cleanKey
    );
    if (existing) {
      existing.value = cleanVal;
      existing.salience = round3(clamp(Math.max(existing.salience, slot.salience) + 0.08, 0, 1));
      existing.accessCount += 1;
      existing.updatedAt = now;
    } else {
      this.workingMemory.unshift({
        id: `wm_${Date.now().toString(36)}_${this.workingMemory.length + 1}`,
        kind: slot.kind,
        key: cleanKey,
        value: cleanVal,
        salience: round3(clamp(slot.salience, 0.1, 1)),
        accessCount: 1,
        updatedAt: now,
      });
    }
    this.workingMemory.sort((a, b) => b.salience - a.salience || b.updatedAt.localeCompare(a.updatedAt));
    if (this.workingMemory.length > WORKING_MEMORY_CAP) {
      this.workingMemory.length = WORKING_MEMORY_CAP;
    }
  }

  /**
   * Anterior Cingulate Cortex (ACC) Conflict Monitor:
   * Detects contradictions between user's incoming assertions and canonical stored facts.
   */
  detectConflictWithMemory(text: string): BrainConflictSignal {
    const s = String(text || "").trim();
    if (!s || !this.memoryStore) {
      return { detected: false, conflictScore: 0, reason: null, contradictions: [] };
    }
    const low = s.toLowerCase();
    const explicitCorrection = /\b(?:actually|correction|changed|moved|now|instead|update|replace|no\s+longer)\b/i.test(low);
    const contradictions: BrainConflictSignal["contradictions"] = [];

    const canonicalFacts = this.memoryStore
      .listMemories()
      .filter((m) => !isOperationalMemoryKey(m.key, m.category));

    // 1. Check "my <field> is <val>" or "i live in <val>" / "my name is <val>" assertions against stored values
    const assertions: Array<{ rawKey: string; incoming: string }> = [];
    const liveM = s.match(/\bi\s+(?:live|stay|am\s+based)\s+in\s+([a-zA-Z][a-zA-Z\s,'-]{1,48})/i);
    if (liveM) assertions.push({ rawKey: "home_city", incoming: liveM[1].trim() });

    const nameM = s.match(/\bmy\s+name\s+is\s+([a-zA-Z][a-zA-Z\s'-]{1,40})/i);
    if (nameM) assertions.push({ rawKey: "operator_name", incoming: nameM[1].trim() });

    const genericEqM = s.match(/\bmy\s+([a-z0-9 _-]{2,32}?)\s+(?:is|are|=)\s+([^?.!]{2,64})/i);
    if (genericEqM) {
      assertions.push({
        rawKey: genericEqM[1].trim().replace(/\s+/g, "_"),
        incoming: genericEqM[2].trim(),
      });
    }

    for (const item of assertions) {
      const ck = canonicalizeFactKey(item.rawKey);
      const match = canonicalFacts.find(
        (m) => canonicalizeFactKey(m.key) === ck || m.key.toLowerCase() === item.rawKey.toLowerCase()
      );
      if (match && match.value.trim()) {
        const storedLow = match.value.trim().toLowerCase();
        const incLow = item.incoming.trim().toLowerCase();
        if (storedLow !== incLow && !storedLow.includes(incLow) && !incLow.includes(storedLow)) {
          contradictions.push({
            key: ck,
            storedValue: match.value.trim(),
            incomingValue: item.incoming.trim(),
          });
        }
      }
    }

    if (contradictions.length > 0 && !explicitCorrection) {
      return {
        detected: true,
        conflictScore: round3(clamp(0.72 + contradictions.length * 0.12, 0, 1)),
        reason: `ACC conflict: incoming claim differs from stored record (${contradictions
          .map((c) => `${c.key}="${c.storedValue}"`)
          .join(", ")}).`,
        contradictions,
      };
    }

    return {
      detected: false,
      conflictScore: explicitCorrection && contradictions.length > 0 ? 0.35 : 0,
      reason:
        explicitCorrection && contradictions.length > 0
          ? `User initiated explicit update for ${contradictions.map((c) => c.key).join(", ")}.`
          : null,
      contradictions: explicitCorrection ? contradictions : [],
    };
  }

  /**
   * Executive Go / No-Go Impulse Control Gate
   */
  evaluateInhibition(input: {
    text: string;
    isHighRiskAction?: boolean;
    hasConfirmation?: boolean;
    uncertainty?: number;
  }): { inhibited: boolean; reason: string | null } {
    const low = String(input.text || "").toLowerCase();
    const destructiveIntent = /\b(?:delete\s+all|wipe\s+everything|erase\s+all|reset\s+factory|drop\s+table)\b/i.test(low);
    if ((input.isHighRiskAction || destructiveIntent) && !input.hasConfirmation) {
      this.inhibitedCount += 1;
      this.lastInhibitionReason = "Prefrontal Go/No-Go gate paused high-impact action pending explicit verification.";
      this.save();
      return { inhibited: true, reason: this.lastInhibitionReason };
    }
    if ((input.uncertainty ?? 0) > 0.85 && !/\b(?:guess|estimate|try)\b/i.test(low)) {
      this.inhibitedCount += 1;
      this.lastInhibitionReason = "Prefrontal uncertainty gate flagged low evidence; seek clarification rather than guessing.";
      this.save();
      return { inhibited: true, reason: this.lastInhibitionReason };
    }
    return { inhibited: false, reason: null };
  }

  /**
   * Hippocampus Hybrid Associative Recall:
   * Combines semantic embedding cosine similarity, token overlap, synaptic strength,
   * and 1-hop spreading activation across learned associations.
   */
  recallAssociative(
    query: string,
    options?: { userId?: string; limit?: number }
  ): AssociativeRecallMatch[] {
    const uid = options?.userId || "primary";
    const limit = Math.max(1, Math.min(8, options?.limit ?? 4));
    const qEmb = computeSemanticEmbedding(query);
    const qTokens = extractBrainTokens(query);
    if (qTokens.length === 0 && !String(query || "").trim()) return [];

    // 1-hop spreading activation from query tokens through association graph
    const activatedNeighbors = new Map<string, number>();
    for (const qt of qTokens) {
      for (const [edge, weight] of this.associations.entries()) {
        if (weight < 0.15) continue;
        const [a, b] = edge.split("::");
        if (a === qt && b) {
          activatedNeighbors.set(b, Math.max(activatedNeighbors.get(b) || 0, weight));
        } else if (b === qt && a) {
          activatedNeighbors.set(a, Math.max(activatedNeighbors.get(a) || 0, weight));
        }
      }
    }

    const candidates: AssociativeRecallMatch[] = [];
    const nowIso = new Date().toISOString();

    for (const tr of this.traces) {
      if (tr.userId !== uid) continue;
      const semSim = cosineSimilarity(qEmb, tr.embedding);
      const tokenHits = qTokens.filter((t) => tr.keywords.includes(t)).length;
      const lexicalScore = qTokens.length > 0 ? tokenHits / qTokens.length : 0;
      let assocBoost = 0;
      let viaAssoc = false;
      for (const kw of tr.keywords) {
        const w = activatedNeighbors.get(kw);
        if (w && !qTokens.includes(kw)) {
          assocBoost = Math.max(assocBoost, w * 0.28);
          viaAssoc = true;
        }
      }
      const tierBonus = tr.tier === "consolidated" ? 0.12 : tr.tier === "short_term" ? 0.05 : 0;
      const score = round3(semSim * 0.52 + lexicalScore * 0.26 + assocBoost + tr.strength * 0.12 + tierBonus);
      if (score >= 0.22) {
        candidates.push({
          id: tr.id,
          source: "hippocampus",
          key: `episode_${tr.id}`,
          value: tr.summary,
          score,
          tier: tr.tier,
          viaAssociation: viaAssoc && tokenHits === 0,
        });
      }
    }

    if (this.memoryStore) {
      for (const mem of this.memoryStore.listMemories()) {
        if (isOperationalMemoryKey(mem.key, mem.category)) continue;
        const factText = `${mem.key.replace(/_/g, " ")} ${mem.value}`;
        const fEmb = computeSemanticEmbedding(factText);
        const fTokens = extractBrainTokens(factText);
        const semSim = cosineSimilarity(qEmb, fEmb);
        const hits = qTokens.filter((t) => fTokens.includes(t)).length;
        const lexicalScore = qTokens.length > 0 ? hits / qTokens.length : 0;
        let assocBoost = 0;
        let viaAssoc = false;
        for (const ft of fTokens) {
          const w = activatedNeighbors.get(ft);
          if (w && !qTokens.includes(ft)) {
            assocBoost = Math.max(assocBoost, w * 0.3);
            viaAssoc = true;
          }
        }
        const score = round3(semSim * 0.55 + lexicalScore * 0.3 + assocBoost + 0.1);
        if (score >= 0.24) {
          candidates.push({
            id: `mem_${mem.id}`,
            source: "memory_store",
            key: mem.key,
            value: mem.value,
            score,
            tier: "canonical",
            viaAssociation: viaAssoc && hits === 0,
          });
        }
      }
    }

    const top = candidates
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);

    // Reconsolidation effect: retrieved traces increase synaptic strength on recall
    for (const match of top) {
      if (match.source === "hippocampus") {
        const ref = this.traces.find((t) => t.id === match.id);
        if (ref) {
          ref.recallCount += 1;
          ref.lastAccessedAt = nowIso;
          ref.strength = round3(clamp(ref.strength + 0.08, 0, 1));
          if (ref.tier === "working" && ref.recallCount >= 2) ref.tier = "short_term";
        }
      }
    }
    this.lastRecalledSummaries = top.map((m) => `${m.key}: ${m.value.slice(0, 72)} (${m.score})`);
    return top;
  }

  /**
   * Full Cognitive Brain Cycle (Thalamus -> PFC Working Memory -> ACC Conflict -> Dual-Process -> Hippocampus)
   */
  processTurn(input: {
    text: string;
    userId?: string;
    toolsUsed?: string[];
    isSafetyAlert?: boolean;
    isError?: boolean;
    isCreative?: boolean;
    uncertainty?: number;
    noiseFilteredCount?: number;
    skipMemoryEncode?: boolean;
  }): BrainCycleSnapshot {
    const uid = input.userId || "primary";
    const text = String(input.text || "").trim();
    const now = new Date().toISOString();
    this.cycleNumber += 1;

    // 1. Decay existing Working Memory slots naturally with time/turns (Miller's buffer attrition)
    for (const slot of this.workingMemory) {
      slot.salience = round3(slot.salience * 0.86);
    }
    this.workingMemory = this.workingMemory.filter((s) => s.salience >= 0.14);

    // 2. Thalamus & RAS: compute novelty / prediction error against current working memory
    const inEmb = computeSemanticEmbedding(text);
    const inTokens = extractBrainTokens(text);
    const prevFocusText = this.workingMemory.map((s) => `${s.key} ${s.value}`).join(" ");
    const prevEmb = computeSemanticEmbedding(prevFocusText);
    const topicContinuity = prevFocusText ? cosineSimilarity(inEmb, prevEmb) : 0;
    const noveltyScore = round3(clamp(1 - topicContinuity, 0.08, 1));
    const habituationScore = round3(clamp(topicContinuity * 0.75, 0, 0.85));

    // 3. ACC Conflict Monitoring
    const conflict = this.detectConflictWithMemory(text);
    this.lastConflict = conflict;

    // Update Thalamic attention gain & prediction error
    const urgencySpike = input.isSafetyAlert ? 0.35 : input.isError ? 0.2 : 0;
    const conflictSpike = conflict.detected ? 0.28 : 0;
    const predictionError = round3(clamp(noveltyScore * 0.5 + conflictSpike + urgencySpike, 0, 1));
    const attentionGain = round3(
      clamp(0.42 + predictionError * 0.48 - habituationScore * 0.18, 0.2, 1.0)
    );
    this.thalamus = {
      attentionGain,
      noveltyScore,
      habituationScore,
      predictionError,
      gatedNoiseCount: this.thalamus.gatedNoiseCount + (input.noiseFilteredCount || 0),
      focusLabel: text ? text.slice(0, 80) : this.thalamus.focusLabel,
    };

    // 4. Update Prefrontal Working Memory slots cleanly from current input (no hardcoded words!)
    if (text && !input.skipMemoryEncode) {
      if (inTokens.length > 0) {
        this.upsertWorkingMemory({
          kind: "topic",
          key: "active_topic",
          value: inTokens.slice(0, 5).join(" "),
          salience: 0.78 + attentionGain * 0.15,
        });
      }
      // Track spatial/place prepositional focus for cross-turn reference
      const placeMatch = text.match(/\b(?:in|for|at|around|near|to)\s+([a-zA-Z][a-zA-Z\s'-]{1,36}?)(?:[?.!,]|$)/i);
      if (placeMatch && !/^(?:a|an|the|my|your|this|that|detail|short)\b/i.test(placeMatch[1].trim())) {
        this.upsertWorkingMemory({
          kind: "place",
          key: "active_place",
          value: placeMatch[1].trim(),
          salience: 0.85,
        });
      }
      // Track capitalized proper entities
      const entities = (text.match(/\b[A-Z][a-zA-Z'-]{2,}\b/g) || []).filter(
        (e) => !/^(?:The|This|That|What|Where|When|Why|How|Please|Actually|Check|Tell|Show)$/.test(e)
      );
      for (const ent of entities.slice(0, 2)) {
        this.upsertWorkingMemory({
          kind: "entity",
          key: `entity_${ent.toLowerCase()}`,
          value: ent,
          salience: 0.76,
        });
      }
      // Track active unresolved goal when user states an intention/plan/task
      if (/\b(?:want\s+to|need\s+to|plan\s+to|trying\s+to|working\s+on|build|fix|create|finish)\b/i.test(text)) {
        this.activeGoal = text.slice(0, 120);
        this.upsertWorkingMemory({
          kind: "goal",
          key: "active_goal",
          value: this.activeGoal,
          salience: 0.92,
        });
      }
    }

    // 5. Dual-Process Arbitration: Basal Ganglia (System 1 Reflex) vs Prefrontal (System 2 Deliberative)
    const multiClause = /\b(?:and\s+also|then|because|compare|explain\s+why|analyze|design|plan|tradeoff|strategy)\b/i.test(text);
    const clauseComplexity = text.split(/\s+/).length >= 16 || multiClause ? 0.32 : 0.08;
    const cognitiveLoad = round3(
      clamp(
        clauseComplexity +
          noveltyScore * 0.25 +
          (conflict.detected ? 0.3 : 0) +
          (input.isSafetyAlert ? 0.25 : 0) +
          (input.isCreative ? 0.22 : 0) +
          (input.uncertainty ?? 0.1) * 0.2,
        0.08,
        1.0
      )
    );
    const useSystem2 =
      conflict.detected ||
      Boolean(input.isSafetyAlert) ||
      Boolean(input.isCreative) ||
      multiClause ||
      cognitiveLoad >= 0.56;
    const mode: BrainProcessMode = useSystem2 ? "system2_deliberative" : "system1_reflex";
    const modeRationale = conflict.detected
      ? "Conflict detected against stored knowledge — engaging System 2 verification."
      : input.isSafetyAlert
        ? "Safety urgency engaged — System 2 protective deliberation active."
        : useSystem2
          ? "High novelty/complexity/synthesis — engaged Prefrontal System 2 reasoning."
          : "Familiar/clear direct pattern — Basal Ganglia System 1 reflex routing.";
    this.lastMode = mode;
    this.lastModeRationale = modeRationale;
    this.lastCognitiveLoad = cognitiveLoad;

    // 6. Hippocampus: Associative recall + episodic encoding + Hebbian edge reinforcement
    const recalled = this.recallAssociative(text, { userId: uid, limit: 3 });

    if (text && text.length >= 6 && !input.skipMemoryEncode && inTokens.length >= 2) {
      this.reinforceAssociations(inTokens, 0.14);
      // Merge into most similar recent episode if semantic similarity >= 0.88 (avoids redundant spam)
      const dup = this.traces.find(
        (tr) => tr.userId === uid && cosineSimilarity(inEmb, tr.embedding) >= 0.88
      );
      if (dup) {
        dup.lastAccessedAt = now;
        dup.recallCount += 1;
        dup.strength = round3(clamp(dup.strength + 0.1, 0, 1));
      } else {
        const emotionalSalience = round3(
          clamp((input.isSafetyAlert ? 0.9 : 0.35) + (conflict.detected ? 0.25 : 0) + (input.isCreative ? 0.2 : 0), 0, 1)
        );
        const trace: HippocampalTrace = {
          id: `tr_${this.traceSeq++}`,
          userId: uid,
          summary: text.slice(0, 180),
          keywords: inTokens.slice(0, 12),
          embedding: inEmb,
          strength: round3(clamp(0.45 + attentionGain * 0.3 + emotionalSalience * 0.15, 0.3, 0.95)),
          tier: attentionGain >= 0.78 ? "short_term" : "working",
          recallCount: 1,
          emotionalSalience,
          createdAt: now,
          lastAccessedAt: now,
        };
        this.traces.push(trace);
        if (this.traces.length > MAX_TRACES) {
          // Prune weakest non-consolidated trace (Ebbinghaus forgetting curve)
          let dropIdx = -1;
          let lowestScore = Infinity;
          for (let i = 0; i < this.traces.length - 1; i++) {
            const tr = this.traces[i];
            const retention = tr.strength + (tr.tier === "consolidated" ? 0.5 : tr.tier === "short_term" ? 0.2 : 0);
            if (retention < lowestScore) {
              lowestScore = retention;
              dropIdx = i;
            }
          }
          if (dropIdx >= 0) this.traces.splice(dropIdx, 1);
        }
      }
    }

    // 7. Homeostatic Neuromodulators (EMA smoothed software control scalars)
    const targetDopamine = input.isError ? 0.32 : input.isCreative || (input.toolsUsed?.length || 0) > 0 ? 0.76 : 0.56;
    const targetNoradrenaline = input.isSafetyAlert ? 0.88 : conflict.detected ? 0.72 : clamp(0.24 + cognitiveLoad * 0.45, 0.2, 0.9);
    const targetSerotonin = input.isSafetyAlert ? 0.58 : conflict.detected ? 0.66 : 0.78;
    const targetAcetylcholine = clamp(0.35 + attentionGain * 0.55, 0.25, 0.95);
    const alpha = 0.45;
    this.neuromodulators = {
      simulated: true,
      dopamine: round3(this.neuromodulators.dopamine * (1 - alpha) + targetDopamine * alpha),
      noradrenaline: round3(this.neuromodulators.noradrenaline * (1 - alpha) + targetNoradrenaline * alpha),
      serotonin: round3(this.neuromodulators.serotonin * (1 - alpha) + targetSerotonin * alpha),
      acetylcholine: round3(this.neuromodulators.acetylcholine * (1 - alpha) + targetAcetylcholine * alpha),
    };

    if (recalled.length > 0 && !this.lastRecalledSummaries.length) {
      this.lastRecalledSummaries = recalled.map((m) => `${m.key}: ${m.value.slice(0, 72)} (${m.score})`);
    }

    this.save();
    return this.getSnapshot();
  }

  /**
   * Sleep / Idle Memory Consolidation ("Hippocampal Replay"):
   * Promotes rehearsed or emotionally salient traces to consolidated long-term storage,
   * merges semantic duplicates, decays unreinforced noise, and never deletes canonical facts.
   */
  consolidate(nowMs = Date.now()): ConsolidationReport {
    let promotedToShortTerm = 0;
    let promotedToConsolidated = 0;
    let mergedDuplicates = 0;
    let decayedTraces = 0;

    // 1. Merge semantic near-duplicates (preserving stronger trace & summing recall count)
    const kept: HippocampalTrace[] = [];
    for (const tr of this.traces) {
      const existing = kept.find(
        (k) => k.userId === tr.userId && cosineSimilarity(k.embedding, tr.embedding) >= 0.88
      );
      if (existing) {
        existing.recallCount += tr.recallCount;
        existing.strength = round3(clamp(Math.max(existing.strength, tr.strength) + 0.08, 0, 1));
        existing.emotionalSalience = Math.max(existing.emotionalSalience, tr.emotionalSalience);
        mergedDuplicates++;
      } else {
        kept.push(tr);
      }
    }
    this.traces = kept;

    // 2. Apply promotion & Ebbinghaus forgetting curve across remaining traces
    const surviving: HippocampalTrace[] = [];
    for (const tr of this.traces) {
      const ageHours = Math.max(0, (nowMs - Date.parse(tr.lastAccessedAt || tr.createdAt)) / 3600_000);
      if (tr.tier === "working" && (tr.recallCount >= 2 || tr.emotionalSalience >= 0.65 || tr.strength >= 0.72)) {
        tr.tier = "short_term";
        promotedToShortTerm++;
      }
      if (tr.tier === "short_term" && (tr.recallCount >= 3 || (tr.strength >= 0.82 && tr.emotionalSalience >= 0.6))) {
        tr.tier = "consolidated";
        tr.strength = round3(clamp(tr.strength + 0.08, 0, 1));
        promotedToConsolidated++;
      }

      // Gentle decay only on unreinforced low-salience working/short_term traces
      const decayRate = tr.tier === "consolidated" ? 0.002 : tr.tier === "short_term" ? 0.012 : 0.035;
      const decayedStrength = tr.strength * Math.exp(-decayRate * Math.min(ageHours, 720) * 0.15);
      tr.strength = round3(decayedStrength);
      if (tr.tier === "working" && tr.strength < 0.18 && tr.recallCount <= 1) {
        decayedTraces++;
      } else {
        surviving.push(tr);
      }
    }
    this.traces = surviving;

    // 3. Gently settle neuromodulators toward calm consolidated baseline
    this.neuromodulators = {
      simulated: true,
      dopamine: round3(this.neuromodulators.dopamine * 0.7 + 0.54 * 0.3),
      noradrenaline: round3(this.neuromodulators.noradrenaline * 0.65 + 0.28 * 0.35),
      serotonin: round3(this.neuromodulators.serotonin * 0.7 + 0.78 * 0.3),
      acetylcholine: round3(this.neuromodulators.acetylcholine * 0.7 + 0.58 * 0.3),
    };

    this.consolidationRuns += 1;
    this.lastConsolidatedAt = new Date(nowMs).toISOString();
    this.save();

    return {
      timestamp: this.lastConsolidatedAt,
      promotedToShortTerm,
      promotedToConsolidated,
      mergedDuplicates,
      decayedTraces,
      totalTracesAfter: this.traces.length,
      associativeEdges: this.associations.size,
    };
  }

  buildPromptContext(): string {
    const slots = this.workingMemory
      .slice(0, 4)
      .map((s) => `${s.kind}:${s.value}`)
      .join("; ");
    const conflictNote = this.lastConflict.detected && this.lastConflict.reason
      ? ` Conflict=${this.lastConflict.reason}`
      : "";
    const goalNote = this.activeGoal ? ` Goal="${this.activeGoal}"` : "";
    return `BrainState[mode=${this.lastMode},load=${this.lastCognitiveLoad},attn=${this.thalamus.attentionGain},wm=[${slots || "empty"}]${goalNote}${conflictNote}]`;
  }

  getActivePlaceFromWorkingMemory(): string | null {
    const slot = this.workingMemory.find((s) => s.kind === "place" && s.salience >= 0.3);
    return slot ? slot.value : null;
  }

  getSnapshot(): BrainCycleSnapshot {
    return {
      cycleNumber: this.cycleNumber,
      timestamp: new Date().toISOString(),
      mode: this.lastMode,
      modeRationale: this.lastModeRationale,
      cognitiveLoad: this.lastCognitiveLoad,
      thalamus: { ...this.thalamus },
      prefrontal: {
        workingMemoryCapacity: WORKING_MEMORY_CAP,
        activeSlots: this.workingMemory.map((s) => ({ ...s })),
        activeGoal: this.activeGoal,
        inhibitedCount: this.inhibitedCount,
        lastInhibitionReason: this.lastInhibitionReason,
      },
      accConflict: {
        detected: this.lastConflict.detected,
        conflictScore: this.lastConflict.conflictScore,
        reason: this.lastConflict.reason,
        contradictions: [...this.lastConflict.contradictions],
      },
      hippocampus: {
        traceCount: this.traces.length,
        consolidatedCount: this.traces.filter((t) => t.tier === "consolidated").length,
        associativeEdgeCount: this.associations.size,
        lastRecalledSummaries: [...this.lastRecalledSummaries],
        consolidationRuns: this.consolidationRuns,
        lastConsolidatedAt: this.lastConsolidatedAt,
      },
      neuromodulators: { ...this.neuromodulators },
    };
  }
}
