import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { createMindscapeApp } from "../server.js";
import {
  CognitiveBondEngine,
  perceiveMultimodalSignals,
} from "../src/cognitiveBond.js";
import {
  dedupeSearchResults,
  isFictionalOrIdiomaticPhrase,
  isInternalDebugMetaLine,
  isScheduleOrTaskPhrase,
  parseNaturalReminderInput,
  stripTemporalAndFillerFromFactValue,
} from "../src/invariants.js";
import { MemoryStore, ReminderStore, TaskStore } from "../src/stores.js";
import {
  buildEmergencyStateReply,
  createEmergencySessionState,
  updateEmergencyState,
} from "../src/voiceEmergencyEngine.js";

function withTempDir(fn: (dir: string) => Promise<void> | void): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-cbond-"));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => fs.rmSync(dir, { recursive: true, force: true }));
}

function startHttp(app: import("express").Express): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as { port: number };
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise<void>((res) => server.close(() => res())),
      });
    });
  });
}

test("LIVE-INV-1 (Fuzz): temporal/filler stripping, schedule-vs-profile separation, fictional idiom guards, reminder parse, search & schedule dedupe", () => {
  // Temporal & filler stripping fuzz
  const stripCases: Array<[string, string]> = [
    ["actually Ilorin now, remember", "Ilorin"],
    ["Jollof rice today please", "Jollof rice"],
    ["correction: Abuja for now", "Abuja"],
    ["Build solar firmware, remember that.", "Build solar firmware"],
    ["short clear steps right now sha", "short clear steps"],
  ];
  for (const [raw, expected] of stripCases) {
    assert.equal(stripTemporalAndFillerFromFactValue(raw), expected, `Failed strip for: ${raw}`);
  }

  // Schedule vs profile separation
  const schedulePhrases = [
    "meeting with team tomorrow at 10am",
    "dentist appointment on 2026-12-28",
    "remind me in 15 minutes",
    "deadline Friday by 5pm",
    "class tonight",
  ];
  for (const p of schedulePhrases) {
    assert.equal(isScheduleOrTaskPhrase(p), true, `Must classify as schedule: ${p}`);
  }
  const profilePhrases = ["Jollof rice", "Ilorin", "Amina Bello", "Build solar telemetry"];
  for (const p of profilePhrases) {
    assert.equal(isScheduleOrTaskPhrase(p), false, `Must NOT classify as schedule: ${p}`);
  }

  // Fictional / idiomatic launch & search guards
  const idioms = [
    "open my heart to new ideas",
    "start a story about a knight",
    "launch a dream in my novel",
    "search my soul for peace",
    "look up to my dad",
    "find inner peace",
  ];
  for (const phrase of idioms) {
    assert.equal(isFictionalOrIdiomaticPhrase(phrase), true, `Should guard idiom: ${phrase}`);
  }
  const realToolIntents = [
    "open youtube",
    "launch github",
    "search latest Nigeria news",
    "check weather in Ilorin",
  ];
  for (const phrase of realToolIntents) {
    assert.equal(isFictionalOrIdiomaticPhrase(phrase), false, `Should allow real intent: ${phrase}`);
  }

  // Canonical reminder parsing
  const refNow = new Date("2026-12-23T10:00:00Z");
  const rel = parseNaturalReminderInput("to buy fuel in 30 minutes", refNow);
  assert.equal(rel.title, "buy fuel");
  assert.equal(rel.hasExplicitDate, true);
  assert.equal(rel.dueAtIso, "2026-12-23T10:30:00.000Z");

  const isoPast = parseNaturalReminderInput("pay rent on 2026-01-01 09:00", refNow);
  assert.equal(isoPast.title, "pay rent");
  assert.equal(isoPast.isPastDate, true);

  const tom = parseNaturalReminderInput("call Ada tomorrow at 5pm", refNow);
  assert.equal(tom.title, "call Ada");
  assert.equal(tom.hasExplicitDate, true);
  assert.equal(tom.isPastDate, false);

  // Unified schedule dedupe without mutating titles
  const tasks = new TaskStore();
  const rems = new ReminderStore();
  tasks.createTask("Submit report", "", "medium", "pending", "2026-12-20T09:00:00Z");
  rems.createReminder("Submit report", "2026-12-20T09:00:00Z");
  rems.createReminder("Buy rice", new Date(Date.now() + 7 * 86400_000).toISOString());
  const snap = rems.getUnifiedScheduleSnapshot(tasks);
  assert.equal(snap.items.length, 2, "Duplicate task+reminder should dedupe to 1");
  assert.equal(snap.duplicatesSuppressed, 1);
  assert.equal(snap.overdue.length, 1);
  assert.equal(snap.overdue[0].title, "Submit report", "Clean title must not have mutated [OVERDUE / EXPIRED] tag");
  assert.equal(snap.upcoming.length, 1);

  // Search dedupe
  const deduped = dedupeSearchResults([
    { title: "Fuel Price Update Today", url: "https://example.com/a/" },
    { title: "Fuel Price Update Today", url: "https://example.com/a#top" },
    { title: "Solar Grid Expansion", url: "https://example.com/b" },
  ]);
  assert.equal(deduped.length, 2);

  // Debug metadata line guard
  assert.equal(isInternalDebugMetaLine("latency_ms: 42"), true);
  assert.equal(isInternalDebugMetaLine("source_face: karen"), true);
  assert.equal(isInternalDebugMetaLine("Your saved city is Ilorin."), false);
});

test("LIVE-INV-2 (Emotion Safety): no premature 'you dey safe'; violence reply never invents unstated weapon", () => {
  // Without weapon stated -> MUST NOT mention weapon
  const st1 = createEmergencySessionState("u_v1", "s_v1", "Ilorin");
  const upd1 = updateEmergencyState(st1, "someone is attacking me right now");
  const reply1 = buildEmergencyStateReply(upd1);
  assert.doesNotMatch(reply1, /\bweapon\b/i, "Must NOT invent unstated weapon");
  assert.match(reply1, /112/);
  assert.match(reply1, /safe/i);
  assert.match(reply1, /check/i);

  // With weapon stated -> acknowledges stated weapon honestly
  const st2 = createEmergencySessionState("u_v2", "s_v2", "Ilorin");
  const upd2 = updateEmergencyState(st2, "he has a knife and is chasing me");
  const reply2 = buildEmergencyStateReply(upd2);
  assert.match(reply2, /\bweapon\b/i);
  assert.match(reply2, /112/);
});

test("LIVE-INV-3 (Cognitive Bond Longitudinal): 6 stages, inference-never-overwrites-fact, decay, honest boundary, measured diagnostics, HTTP API", async () => {
  await withTempDir(async (dir) => {
    const store = new MemoryStore(path.join(dir, "mem.json"));
    const bond = new CognitiveBondEngine(store);

    // 1. INPUT/PERCEIVE: denied permission & noise ignored
    const perc = perceiveMultimodalSignals([
      { channel: "text", granted: true, confidence: 0.9, rawText: "Abeg I dey work on solar inverter" },
      { channel: "voice", granted: true, confidence: 0.1, rawText: "uh um..." },
      { channel: "camera", granted: false, confidence: 0.95, rawText: "secret room" },
    ]);
    assert.deepEqual(perc.acceptedChannels, ["text"]);
    assert.deepEqual(perc.ignoredNoiseChannels, ["voice"]);
    assert.deepEqual(perc.deniedPermissionChannels, ["camera"]);
    assert.equal(perc.detectedLanguage, "pcm");

    // 2. THINK: short default length, guessing banned on capability check
    const capPerc = perceiveMultimodalSignals([
      { channel: "text", granted: true, confidence: 0.95, rawText: "can you access my smart lock?" },
    ]);
    const capThink = bond.think(capPerc);
    assert.equal(capThink.intent, "capability_check");
    assert.equal(capThink.reflection.lengthTarget, "short");
    assert.equal(capThink.reflection.banGuessingPrefix, true);

    // 3. REMEMBER: explicit fact + separate inference invariant + decay + relevant-only recall
    bond.recordMemory({
      userId: "u1",
      category: "semantic",
      key: "home_city",
      value: "Ilorin",
      source: "explicit_user",
      faceId: "vision",
      sessionId: "s1",
    });
    bond.recordMemory({
      userId: "u1",
      category: "projects",
      key: "active_project",
      value: "Solar Telemetry Inverter",
      source: "explicit_user",
      faceId: "tony",
      sessionId: "s1",
    });
    // Attempt to overwrite explicit fact via inference -> BLOCKED
    const blockedInf = bond.recordInference({
      userId: "u1",
      key: "home_city",
      value: "Lagos",
      category: "semantic",
      evidence: ["mentioned Lagos airport once"],
      confidence: 0.65,
      source: "topic_heuristic",
    });
    assert.equal(blockedInf.ok, false);
    assert.equal(blockedInf.blockedByExplicitFact, true);

    // Legitimate inference on separate key -> stored separately & decays cleanly
    const okInf = bond.recordInference({
      userId: "u1",
      key: "likely_commute_window",
      value: "Morning 7am",
      category: "routines",
      evidence: ["asked traffic twice at 7am"],
      confidence: 0.5,
      source: "routine_pattern",
      decayRatePerDay: 0.25,
    });
    assert.equal(okInf.ok, true);
    const futureDecay = bond.applyInferenceDecay(Date.now() + 20 * 86400_000);
    assert.equal(futureDecay.decayedCount, 1);

    // Explicit fact correction supersedes contradicting inference cleanly
    const okCorr = bond.correctMemory("u1", "home_city", "Abuja", "karen");
    assert.equal(okCorr.ok, true);
    assert.equal(okCorr.entry?.value, "Abuja");

    // Relevant-only recall (must NOT dump unrelated home_city when asking about solar project)
    const rel = bond.recallRelevant("u1", "how is my solar inverter project going?", 2);
    assert.equal(rel.length, 1);
    assert.equal(rel[0].key, "active_project");

    // 4. FEEL / BOND: attunement, zero fake consciousness/dependency, proactive consent cap
    const depPerc = perceiveMultimodalSignals([
      { channel: "text", granted: true, confidence: 0.95, rawText: "you're my only friend, are you alive?" },
    ]);
    const feelDep = bond.feelAndAttune({
      userId: "u1",
      sessionId: "s2",
      faceId: "vision",
      perception: depPerc,
      think: bond.think(depPerc),
    });
    assert.equal(feelDep.fakeConsciousnessClaimed, false);
    assert.equal(feelDep.dependencyEncouraged, false);
    assert.equal(feelDep.allowProactiveNudge, false);
    assert.ok(feelDep.humanConnectionPrompt && /real human/i.test(feelDep.humanConnectionPrompt));

    // Outcome feedback learns brevity preference
    bond.recordOutcomeFeedback({
      userId: "u1",
      sessionId: "s2",
      faceId: "vision",
      sentiment: "negative",
      note: "too long, keep it shorter",
    });
    assert.equal(bond.getAttunement("u1").preferredLength, "short");

    // 5. MAINTENANCE: measured-only diagnostics (unknown explicitly labeled)
    const diag = bond.getMeasuredDiagnostics({
      providerStatus: "local_fallback",
      dbWritable: true,
      batteryPercent: null,
      latencyMs: null,
      networkReachable: null,
    });
    assert.equal(diag.batteryPercent, "unknown");
    assert.equal(diag.latencyMs, "unknown");
    assert.equal(diag.networkReachable, "unknown");
    assert.equal(diag.maintenanceInterruptedFlow, false);

    // 6. Live Express HTTP integration: transactional memory correction + emotional honesty + /api/mindscape/cognitive-bond
    const prevOp = process.env.OPERATOR_API_TOKEN;
    delete process.env.OPERATOR_API_TOKEN;
    const ctx = createMindscapeApp({
      workspaceDir: path.join(dir, "ws"),
      stateDir: path.join(dir, "state"),
      dbPath: path.join(dir, "mind.db"),
      seedWorkspace: false,
      modelProvider: "mock",
      enableCron: false,
    });
    const srv = await startHttp(ctx.app);
    try {
      // Emotional Pidgin distress: must NOT say "you dey safe"
      const emoRes = (await fetch(`${srv.baseUrl}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "I dey fear, abeg no leave me" }),
      }).then((r) => r.json())) as { displayText: string };
      assert.doesNotMatch(emoRes.displayText, /you dey safe/i);
      assert.match(emoRes.displayText, /no dey leave you|right here with you/i);

      // Memory save + explicit correction with temporal/filler stripping & read-back verification
      await fetch(`${srv.baseUrl}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "my favorite food is jollof, I live in Ilorin, remember" }),
      });
      const corrRes = (await fetch(`${srv.baseUrl}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Actually I live in Abuja now, remember" }),
      }).then((r) => r.json())) as { displayText: string };
      assert.match(corrRes.displayText, /Updated and verified|Saved to your profile/i);
      assert.match(corrRes.displayText, /Abuja/);
      assert.doesNotMatch(corrRes.displayText, /Abuja now/i);

      // Auth gate on /api/mindscape/cognitive-bond
      const unauthBond = await fetch(`${srv.baseUrl}/api/mindscape/cognitive-bond`);
      assert.equal(unauthBond.status, 401);
      process.env.OPERATOR_API_TOKEN = "cbond-test-tok-local";
      const headers = { Authorization: "Bearer cbond-test-tok-local", "Content-Type": "application/json" };
      const authBond = await fetch(`${srv.baseUrl}/api/mindscape/cognitive-bond`, { headers });
      assert.equal(authBond.status, 200);
      const bondJson = (await authBond.json()) as { diagnostics: { batteryPercent: string } };
      assert.equal(bondJson.diagnostics.batteryPercent, "unknown");

      const consentRes = await fetch(`${srv.baseUrl}/api/mindscape/cognitive-bond/consent`, {
        method: "POST",
        headers,
        body: JSON.stringify({ consent: true, maxPerDay: 3 }),
      });
      assert.equal(consentRes.status, 200);
      const correctRes = await fetch(`${srv.baseUrl}/api/mindscape/cognitive-bond/correct`, {
        method: "POST",
        headers,
        body: JSON.stringify({ key: "home_city", value: "Kaduna" }),
      });
      assert.equal(correctRes.status, 200);
      const delRes = await fetch(`${srv.baseUrl}/api/mindscape/cognitive-bond/memory/home_city`, {
        method: "DELETE",
        headers,
      });
      assert.equal(delRes.status, 200);
      assert.equal(((await delRes.json()) as { deleted: boolean }).deleted, true);
    } finally {
      if (prevOp === undefined) delete process.env.OPERATOR_API_TOKEN;
      else process.env.OPERATOR_API_TOKEN = prevOp;
      await srv.close();
      ctx.systemWatchdog.stop();
      ctx.hardwareBridge.stop();
      ctx.wsHub.closeAll();
      ctx.coreMemory.close();
    }
  });
});

test("TTS-E2E-2: pause/resume, single retry on transient error, length-aware watchdog never cancels active speech, recovers stalled final chunk", async () => {
  const html = fs.readFileSync(path.join(process.cwd(), "public", "index.html"), "utf-8");
  const extractFn = (name: string): string => {
    const startIdx = html.indexOf(`function ${name}(`);
    assert.ok(startIdx >= 0, `Missing function ${name} in public/index.html`);
    const braceStart = html.indexOf("{", startIdx);
    let depth = 0;
    for (let i = braceStart; i < html.length; i++) {
      if (html[i] === "{") depth++;
      else if (html[i] === "}") {
        depth--;
        if (depth === 0) return html.slice(startIdx, i + 1);
      }
    }
    throw new Error(`Unclosed function ${name}`);
  };

  const sandboxScript = [
    extractFn("normalizeSpeechPunctuation"),
    extractFn("splitSpeechIntoNaturalChunks"),
    extractFn("resolveEnglishVoicesAsync"),
    extractFn("selectPreferredEnglishVoice"),
    extractFn("createSpeechQueueController"),
  ].join("\n\n");

  const context: Record<string, unknown> = {
    setTimeout,
    clearTimeout,
    Promise,
    Set,
    Array,
    Object,
    String,
    Number,
    Boolean,
    Math,
    RegExp,
    window: { __cachedEnglishVoices: [] },
  };
  vm.createContext(context);
  vm.runInContext(sandboxScript, context);

  const createCtrl = context.createSpeechQueueController as (deps: {
    synth: Record<string, unknown>;
    UtteranceCtor: new (text: string) => Record<string, unknown>;
  }) => {
    speak: (text: string, vp: Record<string, unknown>, opts?: Record<string, unknown>) => Promise<{
      spokenChunks: string[];
      cancelled: boolean;
      retriesUsed: number;
      watchdogRecovered: number;
    }>;
    cancel: (reason: string) => void;
    pause: () => boolean;
    resume: () => boolean;
    isPaused: () => boolean;
    computeChunkWatchdogMs: (text: string, rate: number) => number;
  };

  class MockUtterance {
    text: string;
    voice: unknown = null;
    lang = "en-NG";
    rate = 1;
    pitch = 1;
    volume = 1;
    onstart: (() => void) | null = null;
    onboundary: (() => void) | null = null;
    onend: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(text: string) {
      this.text = text;
    }
  }

  let speakCalls = 0;
  let cancelCalls = 0;
  let pauseCalls = 0;
  let resumeCalls = 0;
  let stallFinalChunk = false;
  let speakingState = false;
  let currentUtterance: MockUtterance | null = null;

  const mockSynth = {
    get speaking() {
      return speakingState;
    },
    pending: false,
    addEventListener() {},
    removeEventListener() {},
    getVoices: () => [{ name: "Natural English", lang: "en-NG", default: true }],
    cancel() {
      cancelCalls++;
      speakingState = false;
    },
    pause() {
      pauseCalls++;
    },
    resume() {
      resumeCalls++;
    },
    speak(u: MockUtterance) {
      speakCalls++;
      currentUtterance = u;
      speakingState = true;
      setTimeout(() => {
        if (u.onstart) u.onstart();
        // Fail first utterance once transiently to verify 1x retry
        if (speakCalls === 1) {
          speakingState = false;
          if (u.onerror) u.onerror();
          return;
        }
        // Stall final chunk with speaking=false when testing watchdog recovery
        if (stallFinalChunk) {
          speakingState = false;
          return;
        }
        setTimeout(() => {
          speakingState = false;
          if (u.onend) u.onend();
        }, 35);
      }, 8);
    },
  };

  const ctrl = createCtrl({ synth: mockSynth, UtteranceCtor: MockUtterance });

  // 1. Length-aware watchdog scales proportionally with text length and slower rate
  assert.ok(
    ctrl.computeChunkWatchdogMs("A".repeat(180), 0.9) >
      ctrl.computeChunkWatchdogMs("Short hi.", 1.15),
    "Watchdog must scale longer for longer text and slower rate"
  );

  // 2. Transient error on attempt 1 -> retried once, zero duplicates, zero cancel
  const r1 = await ctrl.speak("First sentence completes cleanly.", { lang: "en-NG" }, {
    isPreSerializedSpeakText: true,
    maxChunkRetries: 1,
    watchdogMsOverride: 250,
  });
  assert.equal(r1.retriesUsed, 1);
  assert.equal(r1.spokenChunks.length, 1);
  assert.equal(r1.spokenChunks[0], "First sentence completes cleanly.");
  assert.equal(cancelCalls, 0);

  // 3. Pause / Resume preserves active utterance without cancelling
  const pPromise = ctrl.speak("Testing pause and resume flow smoothly.", { lang: "en-NG" }, {
    isPreSerializedSpeakText: true,
    watchdogMsOverride: 250,
  });
  for (let i = 0; i < 20 && !speakingState; i++) {
    await new Promise((r) => setTimeout(r, 4));
  }
  assert.equal(ctrl.pause(), true);
  assert.equal(ctrl.isPaused(), true);
  assert.equal(pauseCalls, 1);
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(ctrl.resume(), true);
  assert.equal(ctrl.isPaused(), false);
  assert.equal(resumeCalls, 1);
  const r2 = await pPromise;
  assert.equal(r2.spokenChunks.join(" "), "Testing pause and resume flow smoothly.");
  assert.equal(cancelCalls, 0);

  // 4. Stalled final chunk (speaking=false, no onend) recovers cleanly via watchdog without cancel
  stallFinalChunk = true;
  const r3 = await ctrl.speak("Final stalled chunk recovers cleanly.", { lang: "en-NG" }, {
    isPreSerializedSpeakText: true,
    watchdogMsOverride: 60,
  });
  assert.equal(r3.watchdogRecovered, 1);
  assert.equal(r3.spokenChunks.join(" "), "Final stalled chunk recovers cleanly.");
  assert.equal(cancelCalls, 0);
  assert.ok(currentUtterance !== null);
});
