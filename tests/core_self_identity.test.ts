import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { CoreBrainMemory } from "../server/core/CoreBrainMemory.js";
import {
  buildCoreSelfFacePrompt,
  evaluateFaceRoutingLock,
} from "../src/mindscape.js";

function makeTempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-core-self-"));
  const dbPath = path.join(dir, "core.db");
  const core = new CoreBrainMemory({ dbPath });
  return { dir, core };
}

test("Task 1: Core Self identity sits above faces and uses unified shared-brain prompt", () => {
  const { dir, core } = makeTempDb();
  try {
    const self = core.getCoreSelf("u_self");
    assert.equal(self.core_name, "V.I.S.I.O.N. Mindscape");
    assert.ok(self.core_values.length >= 3);
    assert.ok(self.operator_relationship.length > 5);

    const prompt = buildCoreSelfFacePrompt("J.A.R.V.I.S.", "Household & Workflow", "Poised and warm.");
    assert.match(
      prompt,
      /You are V\.I\.S\.I\.O\.N\. Mindscape speaking as J\.A\.R\.V\.I\.S\. for Household & Workflow\. You share one brain and memory across all faces\./
    );
  } finally {
    core.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Task 1: Face routing lock blocks auto-switch during locks/emotion and logs explicit switches", () => {
  const { dir, core } = makeTempDb();
  try {
    // Blocked during emergency lock
    const rEmerg = evaluateFaceRoutingLock({
      currentFace: "jocasta",
      proposedFace: "jarvis",
      explicitOperatorCommand: false,
      clearIntentChange: true,
      emergencyLockActive: true,
      pendingActionActive: false,
      safetyClosureLockActive: false,
      emotionalConversation: false,
    });
    assert.equal(rEmerg.selectedFace, "jocasta");
    assert.equal(rEmerg.switched, false);
    assert.equal(rEmerg.locked, true);

    // Blocked during pending_action
    const rPend = evaluateFaceRoutingLock({
      currentFace: "wizey",
      proposedFace: "dume",
      explicitOperatorCommand: false,
      clearIntentChange: true,
      emergencyLockActive: false,
      pendingActionActive: true,
      safetyClosureLockActive: false,
      emotionalConversation: false,
    });
    assert.equal(rPend.selectedFace, "wizey");
    assert.equal(rPend.locked, true);

    // Blocked during emotional conversation
    const rEmot = evaluateFaceRoutingLock({
      currentFace: "karen",
      proposedFace: "ultron",
      explicitOperatorCommand: false,
      clearIntentChange: true,
      emergencyLockActive: false,
      pendingActionActive: false,
      safetyClosureLockActive: false,
      emotionalConversation: true,
    });
    assert.equal(rEmot.selectedFace, "karen");
    assert.equal(rEmot.locked, true);

    // Allowed on explicit operator command & logged in session state
    const rCmd = evaluateFaceRoutingLock({
      currentFace: "jarvis",
      proposedFace: "karen",
      explicitOperatorCommand: true,
      clearIntentChange: true,
      emergencyLockActive: false,
      pendingActionActive: false,
      safetyClosureLockActive: false,
      emotionalConversation: false,
    });
    assert.equal(rCmd.selectedFace, "karen");
    assert.equal(rCmd.switched, true);
    core.logFaceSwitch("u_lock", "s_lock", {
      from: "jarvis",
      to: rCmd.selectedFace,
      reason: rCmd.reason,
      timestamp: rCmd.timestamp,
    });
    const st = core.getSessionState("u_lock", "s_lock");
    assert.equal(st.face_switch_log?.length, 1);
    assert.equal(st.face_switch_log![0].from, "jarvis");
    assert.equal(st.face_switch_log![0].to, "karen");
    assert.equal(st.face_switch_log![0].reason, "explicit_operator_command");
    assert.ok(st.face_switch_log![0].timestamp);
  } finally {
    core.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Task 1: Cross-face continuity — J.A.R.V.I.S. learns a fact and K.A.R.E.N. recalls it with source", () => {
  const { dir, core } = makeTempDb();
  try {
    core.recordCoreMemory("u_cont", {
      key: "thesis_deadline",
      value: "Friday at 4pm WAT",
      source_face: "J.A.R.V.I.S.",
      epistemic_tag: "memory",
    });

    const recalled = core.recallCoreMemories("u_cont", "thesis");
    assert.equal(recalled.length, 1);
    assert.equal(recalled[0].value, "Friday at 4pm WAT");
    assert.equal(recalled[0].source_face, "J.A.R.V.I.S.");
    const karenReply = `I remember from when you spoke with ${recalled[0].source_face}: your thesis deadline is ${recalled[0].value}.`;
    assert.match(karenReply, /J\.A\.R\.V\.I\.S\./);
    assert.match(karenReply, /Friday at 4pm WAT/);
  } finally {
    core.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
