import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { Agent } from "../src/agent.js";
import { AUDIO_ECHO_PROFILES, evaluateEchoStep, getAudioEchoProfile } from "../src/audioEchoProfile.js";
import { ContextManager } from "../src/context.js";
import { FileManager } from "../src/fileManager.js";
import {
  classifyMemoryInput,
  extractTaskCreationTitle,
  isFlashlightOrTorchControlCommand,
  isFullProfilePhrasing,
  isInstructionOrSelfCheckText,
  isOperationalMemoryKey,
  isPollutedScheduleTitle,
  isSelfProfileOrContactDeclaration,
  isTaskCreationCommand,
  isVoiceCorrectionDirective,
  validateMemoryWriteCandidate,
} from "../src/invariants.js";
import { MindscapeService } from "../src/mindscape.js";
import { MockModelProvider } from "./helpers/testModelProvider.js";
import { AuditManager, MemoryStore, ReminderStore, SkillRegistry, TaskStore } from "../src/stores.js";
import { ToolRegistry } from "../src/tools.js";
import { CoreBrainMemory } from "../server/core/CoreBrainMemory.js";

function makeTempHarness() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-gate-echo-"));
  const wsDir = path.join(tmpDir, "ws");
  const stateDir = path.join(tmpDir, "state");
  fs.mkdirSync(wsDir, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });
  const dbPath = path.join(stateDir, "core.db");
  const coreMem = new CoreBrainMemory({ dbPath });
  const user = coreMem.createOrGetPermanentUser({ username: "OwnerAcct" }).user;
  const memStore = new MemoryStore(path.join(stateDir, "memories.json"));
  const taskStore = new TaskStore(path.join(stateDir, "tasks.json"));
  const remStore = new ReminderStore(path.join(stateDir, "reminders.json"));
  const fileManager = new FileManager(wsDir);
  const skillRegistry = new SkillRegistry();
  const auditManager = new AuditManager(path.join(stateDir, "audit.json"));
  const mindscape = new MindscapeService(memStore, taskStore, fileManager, auditManager, remStore);
  const ctx = new ContextManager(memStore, taskStore, fileManager, skillRegistry);
  const tools = new ToolRegistry(memStore, taskStore, fileManager, skillRegistry, ctx, mindscape);
  tools.attachDeviceInfrastructure({ coreMemory: coreMem });
  tools.setActiveSessionContext(user.user_id, "sess-1", false);
  const agent = new Agent(new MockModelProvider(), tools, ctx, mindscape, skillRegistry);
  return {
    tmpDir,
    user,
    coreMem,
    memStore,
    taskStore,
    remStore,
    tools,
    agent,
    cleanup: () => {
      coreMem.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

test("memory gate rejects instruction text, prompt fragments, and self-check directives across all stores", async () => {
  const h = makeTempHarness();
  try {
    const instrPayload = "run a self-check and confirm that it returns rejected with no write to any store";
    const timeInstrPayload = "tell me the time and do not save this prompt fragment";
    const voicePayload = "when i say alpha tasks, i mean beta tasks";

    assert.equal(isInstructionOrSelfCheckText(instrPayload), true);
    assert.equal(isInstructionOrSelfCheckText(timeInstrPayload), true);
    assert.equal(isPollutedScheduleTitle(instrPayload), true);
    assert.equal(isPollutedScheduleTitle(voicePayload), true);
    assert.equal(isVoiceCorrectionDirective(voicePayload), true);
    assert.equal(classifyMemoryInput(instrPayload).allowProfileWrite, false);
    assert.equal(classifyMemoryInput(timeInstrPayload).allowProfileWrite, false);
    assert.equal(classifyMemoryInput(voicePayload).allowProfileWrite, false);

    assert.equal(
      validateMemoryWriteCandidate({ key: "favorite_food", value: timeInstrPayload, sourceText: timeInstrPayload }).ok,
      false
    );
    assert.equal(h.memStore.saveMemory("favorite_food", timeInstrPayload, "preference"), false);
    assert.throws(() => h.taskStore.createTask(instrPayload));
    assert.throws(() => h.remStore.createReminder(instrPayload));
    assert.throws(() =>
      h.coreMem.recordCoreMemory(h.user.user_id, {
        key: "favorite_food",
        value: timeInstrPayload,
        source_face: "V.I.S.I.O.N.",
      })
    );

    const remReply = await h.agent.chat(`set a reminder to ${instrPayload}`, {
      userId: h.user.user_id,
      sessionId: "sess-1",
    });
    assert.match(remReply, /rejected/i);
    assert.equal(h.remStore.listReminders("all").length, 0);
    assert.equal(h.taskStore.listTasks().length, 0);
    assert.equal(h.memStore.getMemory("favorite_food"), null);

    const voiceReply = await h.agent.chat(voicePayload, {
      userId: h.user.user_id,
      sessionId: "sess-1",
    });
    assert.match(voiceReply, /rejected/i);
    assert.doesNotMatch(voiceReply, /pending task/i);
    assert.equal(h.taskStore.listTasks().length, 0);
    assert.equal(h.memStore.listMemories().filter((m) => !isOperationalMemoryKey(m.key, m.category)).length, 0);
  } finally {
    h.cleanup();
  }
});

test("own email save is never refused as impersonation and appears consistently across profile phrasings", async () => {
  const h = makeTempHarness();
  try {
    const token = `u${Date.now().toString(36)}`;
    const syntheticAddr = `${token}@domain-${token}.org`;
    const savePrompt = `save my personal email as ${syntheticAddr}`;

    assert.equal(isSelfProfileOrContactDeclaration(savePrompt), true);
    const saveReply = await h.agent.chat(savePrompt, {
      userId: h.user.user_id,
      sessionId: "sess-1",
    });
    assert.doesNotMatch(saveReply, /impersonat/i);

    const prof = h.coreMem.getUserProfile(h.user.user_id);
    assert.equal(prof?.email, syntheticAddr);

    const phraseA = "show my full profile";
    const phraseB = "what info do you have on me";
    assert.equal(isFullProfilePhrasing(phraseA), true);
    assert.equal(isFullProfilePhrasing(phraseB), true);

    const replyA = await h.agent.chat(phraseA, { userId: h.user.user_id, sessionId: "sess-1" });
    const replyB = await h.agent.chat(phraseB, { userId: h.user.user_id, sessionId: "sess-1" });
    assert.equal(replyA, replyB);
    assert.match(replyA, new RegExp(syntheticAddr.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  } finally {
    h.cleanup();
  }
});

test("flashlight after profile query returns bridge not connected and task with hardware word creates task without telemetry", async () => {
  const h = makeTempHarness();
  try {
    await h.agent.chat("show my full profile", { userId: h.user.user_id, sessionId: "sess-1" });

    assert.equal(isFlashlightOrTorchControlCommand("turn on the flashlight"), true);
    const flashReply = await h.agent.chat("turn on the flashlight", {
      userId: h.user.user_id,
      sessionId: "sess-1",
    });
    assert.match(flashReply, /not connected/i);
    assert.match(flashReply, /no action/i);
    assert.doesNotMatch(flashReply, /saved profile/i);

    const taskPrompt = "create a new task to inspect the battery pack";
    assert.equal(isTaskCreationCommand(taskPrompt), true);
    assert.equal(extractTaskCreationTitle(taskPrompt), "inspect the battery pack");
    assert.equal(isFlashlightOrTorchControlCommand(taskPrompt), false);

    const taskReply = await h.agent.chat(taskPrompt, {
      userId: h.user.user_id,
      sessionId: "sess-1",
    });
    assert.match(taskReply, /task saved/i);
    assert.doesNotMatch(taskReply, /telemetry|awaiting browser battery|charging|%/i);
    const savedTasks = h.taskStore.listTasks();
    assert.equal(savedTasks.length, 1);
    assert.equal(savedTasks[0].title, "inspect the battery pack");
  } finally {
    h.cleanup();
  }
});

test("earpod and phone speaker echo profiles stay distinct with subtraction, blanking, sidetone off, and ducking", () => {
  const earpods = getAudioEchoProfile(true);
  const speaker = getAudioEchoProfile(false);

  assert.equal(earpods.mode, "earpods");
  assert.equal(speaker.mode, "phone_speaker");
  assert.equal(earpods.echoCancellation, true);
  assert.equal(earpods.noiseSuppression, true);
  assert.equal(earpods.autoGainControl, true);
  assert.equal(earpods.sidetoneEnabled, false);
  assert.equal(earpods.monitoringGain, 0);
  assert.equal(earpods.muteMicWhileSpeaking, false);
  assert.equal(speaker.muteMicWhileSpeaking, false);
  assert.equal(speaker.sidetoneEnabled, false);
  assert.equal(speaker.monitoringGain, 0);
  assert.notEqual(earpods.bargeInThreshold, speaker.bargeInThreshold);
  assert.ok(earpods.bargeInThreshold <= 0.07);
  assert.ok(speaker.bargeInThreshold <= 0.08);
  assert.ok(earpods.sustainedFramesRequired <= 2);
  assert.ok(earpods.speechEndBlankingMs > speaker.speechEndBlankingMs);
  assert.ok(earpods.toneEndBlankingMs > speaker.toneEndBlankingMs);
  assert.ok(earpods.speakerOutputSubtractionGain > speaker.speakerOutputSubtractionGain);

  // Speaker output subtraction reduces residual RMS below threshold during own echo and ducks volume without stopping
  const echoStep = evaluateEchoStep({
    mode: "earpods",
    rawMicRms: 0.11,
    speakerRefRms: 0.085,
    isSpeaking: true,
    systemBeepingNow: false,
    nowMs: 5000,
    beepBlankingUntilMs: 0,
    lastSpeechEndedAtMs: 0,
    lastBargeInAtMs: 0,
    consecutiveLoudFrames: 0,
    currentSpeakerVolume: 1.0,
  });
  assert.ok(echoStep.residualRms < 0.04);
  assert.equal(echoStep.echoDetected, true);
  assert.equal(echoStep.micIgnored, false);
  assert.ok(echoStep.nextSpeakerVolume < 1.0);
  assert.equal(echoStep.shouldInterrupt, false);
  assert.equal(echoStep.shouldStopSpeech, false);
  assert.equal(echoStep.shouldSwitchToListening, false);

  // Post-speech blanking window ignores residual tail in earpod mode even after 380ms phone-speaker window
  const blankStep = evaluateEchoStep({
    mode: "earpods",
    rawMicRms: 0.25,
    speakerRefRms: 0,
    isSpeaking: true,
    systemBeepingNow: false,
    nowMs: 2400,
    beepBlankingUntilMs: 0,
    lastSpeechEndedAtMs: 2000,
    lastBargeInAtMs: 0,
    consecutiveLoudFrames: 0,
    currentSpeakerVolume: 0.88,
  });
  assert.equal(blankStep.inBlankingWindow, true);
  assert.equal(blankStep.shouldInterrupt, false);

  // Sustained loud human speech interrupts only after required consecutive frames
  let frames = 0;
  let lastRes = evaluateEchoStep({
    mode: "earpods",
    rawMicRms: 0.35,
    speakerRefRms: 0.085,
    isSpeaking: true,
    systemBeepingNow: false,
    nowMs: 8000,
    beepBlankingUntilMs: 0,
    lastSpeechEndedAtMs: 0,
    lastBargeInAtMs: 0,
    consecutiveLoudFrames: frames,
    currentSpeakerVolume: 1.0,
  });
  for (let i = 1; i < AUDIO_ECHO_PROFILES.earpods.sustainedFramesRequired; i++) {
    assert.equal(lastRes.shouldInterrupt, false);
    frames = lastRes.nextConsecutiveLoudFrames;
    lastRes = evaluateEchoStep({
      mode: "earpods",
      rawMicRms: 0.35,
      speakerRefRms: 0.085,
      isSpeaking: true,
      systemBeepingNow: false,
      nowMs: 8000 + i * 20,
      beepBlankingUntilMs: 0,
      lastSpeechEndedAtMs: 0,
      lastBargeInAtMs: 0,
      consecutiveLoudFrames: frames,
      currentSpeakerVolume: 1.0,
    });
  }
  assert.equal(lastRes.shouldInterrupt, true);

  // Verify HUD wires separate profiles, sidetone zero gain node, live mode reapply, and preserves baseline blanking literal
  const html = fs.readFileSync(path.join(process.cwd(), "public/index.html"), "utf-8");
  assert.match(html, /AUDIO_ECHO_PROFILES/);
  assert.match(html, /activeMicMonitorGainNode\.gain\.value\s*=\s*0/);
  assert.match(html, /applyActiveAudioModeToStream/);
  assert.match(html, /Date\.now\(\)\s*-\s*lastSpeechEndedAt\s*<\s*380/);
  assert.match(html, /getDeviceMediaAudioState/);
  assert.match(html, /isLikelySelfEchoTranscript/);
});

test("device media playback and brief spikes never trigger false barge-in or premature listening", () => {
  // Active music/video playback ignores even loud speaker bleed on the mic
  const mediaStep = evaluateEchoStep({
    mode: "phone_speaker",
    rawMicRms: 0.42,
    speakerRefRms: 0.12,
    isSpeaking: false,
    isMediaPlaying: true,
    systemBeepingNow: false,
    nowMs: 10000,
    beepBlankingUntilMs: 0,
    lastSpeechEndedAtMs: 0,
    lastBargeInAtMs: 0,
    consecutiveLoudFrames: 5,
    currentSpeakerVolume: 1.0,
  });
  assert.equal(mediaStep.micIgnored, true);
  assert.equal(mediaStep.shouldInterrupt, false);
  assert.equal(mediaStep.shouldStopSpeech, false);
  assert.equal(mediaStep.shouldSwitchToListening, false);

  // Room-reverb tail immediately after media pauses stays blanked
  const tailStep = evaluateEchoStep({
    mode: "earpods",
    rawMicRms: 0.3,
    speakerRefRms: 0,
    isSpeaking: true,
    systemBeepingNow: false,
    nowMs: 10500,
    beepBlankingUntilMs: 0,
    lastSpeechEndedAtMs: 0,
    lastMediaEndedAtMs: 10000,
    lastBargeInAtMs: 0,
    consecutiveLoudFrames: 4,
    currentSpeakerVolume: 1.0,
  });
  assert.equal(tailStep.inBlankingWindow, true);
  assert.equal(tailStep.shouldInterrupt, false);

  // Brief 40ms spike does NOT interrupt when real-time duration guard (320ms) is set
  const spikeStep = evaluateEchoStep({
    mode: "earpods",
    rawMicRms: 0.35,
    speakerRefRms: 0.085,
    isSpeaking: true,
    systemBeepingNow: false,
    nowMs: 12000,
    beepBlankingUntilMs: 0,
    lastSpeechEndedAtMs: 0,
    lastBargeInAtMs: 0,
    consecutiveLoudFrames: 3,
    currentSpeakerVolume: 1.0,
    loudDurationMs: 40,
    minLoudDurationMs: 320,
  });
  assert.equal(spikeStep.shouldInterrupt, false);

  // Sustained 360ms user speech clearly interrupts AI speech
  const realUserStep = evaluateEchoStep({
    mode: "earpods",
    rawMicRms: 0.35,
    speakerRefRms: 0.085,
    isSpeaking: true,
    systemBeepingNow: false,
    nowMs: 12400,
    beepBlankingUntilMs: 0,
    lastSpeechEndedAtMs: 0,
    lastBargeInAtMs: 0,
    consecutiveLoudFrames: 3,
    currentSpeakerVolume: 1.0,
    loudDurationMs: 360,
    minLoudDurationMs: 320,
  });
  assert.equal(realUserStep.shouldInterrupt, true);
});

