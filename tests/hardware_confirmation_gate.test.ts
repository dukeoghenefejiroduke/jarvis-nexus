import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { CoreBrainMemory } from "../server/core/CoreBrainMemory.js";
import { HardwareSyncBridge } from "../server/hardware/HardwareSyncBridge.js";
import { getStageToolAllowlist } from "../src/agent.js";
import {
  dispatchWithHonestAckTimeout,
  getRequiredConfirmationPhrase,
  verifySpecificConfirmationPhrase,
} from "../src/hardwareGate.js";

test("Task 7: Hardware gate rejects generic yes/ok/confirm and accepts specific action phrases", () => {
  assert.equal(getRequiredConfirmationPhrase("unlock_door"), "confirm unlock door");
  assert.equal(getRequiredConfirmationPhrase("delete_file"), "confirm delete file");
  assert.equal(getRequiredConfirmationPhrase("torch_on"), "confirm torch on");

  for (const generic of ["yes", "ok", "sure", "confirm", "do it", "proceed", ""]) {
    const r = verifySpecificConfirmationPhrase("unlock_door", generic);
    assert.equal(r.approved, false, `Generic reply '${generic}' must be rejected for unlock_door`);
    assert.equal(r.requiredPhrase, "confirm unlock door");
  }

  assert.equal(
    verifySpecificConfirmationPhrase("unlock_door", "confirm unlock door").approved,
    true
  );
  assert.equal(
    verifySpecificConfirmationPhrase("delete_file", "yes").approved,
    false
  );
  assert.equal(
    verifySpecificConfirmationPhrase("delete_file", "confirm delete file").approved,
    true
  );
  assert.equal(
    verifySpecificConfirmationPhrase("torch_on", "confirm torch on").approved,
    true
  );
});

test("Task 7: Unacknowledged device command times out with honest 'unknown' status", async () => {
  const timedOut = await dispatchWithHonestAckTimeout(
    "ESP32 Front Door",
    async () => new Promise<{ ok: boolean }>(() => {}),
    40
  );
  assert.equal(timedOut.status, "unknown");
  assert.equal(timedOut.acknowledged, false);
  assert.ok(timedOut.message.includes("unknown"));

  const acked = await dispatchWithHonestAckTimeout(
    "Android Phone",
    async () => ({ ok: true, message: "Torch turned on" }),
    200
  );
  assert.equal(acked.status, "acknowledged");
  assert.equal(acked.acknowledged, true);

  // HardwareSyncBridge waitForCommandAckStatus reports unknown on timeout
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-hw-ack-"));
  const mem = new CoreBrainMemory({ dbPath: path.join(tmpDir, "test.db") });
  const bridge = new HardwareSyncBridge(mem);
  const res = await bridge.waitForCommandAckStatus("req_never_acked", 30);
  assert.equal(res.status, "unknown");
  assert.equal(res.ack, null);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("Task 7: U.L.T.R.O.N. is enforced sim-only in code with zero allowed tools", () => {
  const ultronTools = getStageToolAllowlist("ultron");
  assert.deepEqual(ultronTools, []);
});
