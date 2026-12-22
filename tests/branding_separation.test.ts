import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { CoreBrainMemory } from "../server/core/CoreBrainMemory.js";
import {
  BRANDING_THEME_PACKS,
  getActiveThemePackId,
  getInternalFaceId,
  resolveFaceDisplayName,
  setActiveThemePack,
} from "../src/branding.js";
import { buildCoreSelfFacePrompt, getBrandedAgentDisplayName } from "../src/mindscape.js";

test("Task 9: Swapping theme packs changes display names while internal IDs and memory remain untouched", () => {
  const originalPack = getActiveThemePackId();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-branding-"));
  const mem = new CoreBrainMemory({ dbPath: path.join(tmpDir, "test.db") });

  try {
    // Verify canonical internal ID mapping
    assert.equal(getInternalFaceId("vision"), "face_vision");
    assert.equal(getInternalFaceId("face_vision"), "face_vision");
    assert.equal(getInternalFaceId("jarvis"), "face_jarvis");
    assert.equal(getInternalFaceId("friday"), "face_friday");
    assert.equal(getInternalFaceId("edith"), "face_edith");

    // Default theme pack uses familiar tactical names
    setActiveThemePack("mcu_default");
    assert.equal(resolveFaceDisplayName("face_jarvis"), "J.A.R.V.I.S.");
    assert.equal(getBrandedAgentDisplayName("friday"), "F.R.I.D.A.Y.");
    const defaultPrompt = buildCoreSelfFacePrompt("jarvis", "diagnostics");
    assert.ok(defaultPrompt.startsWith("You are V.I.S.I.O.N. Mindscape speaking as J.A.R.V.I.S."));

    // Save memory under stable internal face ID
    const owner = mem.registerFleetOwner({
      username: "brand_user",
      pin: "1357",
      deviceId: "dev_brand_1",
      platform: "web",
    });
    mem.recordCoreMemory(owner.user.user_id, {
      key: "project_code",
      value: "Alpha-9",
      source_face: "face_jarvis",
      epistemic_tag: "memory",
    });

    // Switch to original neutral (IP-free) theme pack
    setActiveThemePack("original_neutral");
    assert.equal(resolveFaceDisplayName("face_jarvis"), "Aegis");
    assert.equal(getBrandedAgentDisplayName("friday"), "Tempo");
    assert.equal(resolveFaceDisplayName("face_edith"), "Optic");
    const neutralPrompt = buildCoreSelfFacePrompt("jarvis", "diagnostics");
    assert.ok(neutralPrompt.startsWith("You are Mindscape Core speaking as Aegis"));

    // Internal ID and stored memory remain completely unchanged after theme swap
    assert.equal(getInternalFaceId("jarvis"), "face_jarvis");
    const recalled = mem.recallCoreMemories(owner.user.user_id);
    assert.equal(recalled.length, 1);
    assert.equal(recalled[0].source_face, "face_jarvis");
    assert.equal(recalled[0].value, "Alpha-9");

    // Both theme packs cover all 24 canonical face IDs
    const defaultKeys = Object.keys(BRANDING_THEME_PACKS.mcu_default.faceDisplayNames).sort();
    const neutralKeys = Object.keys(BRANDING_THEME_PACKS.original_neutral.faceDisplayNames).sort();
    assert.deepEqual(defaultKeys, neutralKeys);
    assert.equal(defaultKeys.length, 24);
  } finally {
    setActiveThemePack(originalPack);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
