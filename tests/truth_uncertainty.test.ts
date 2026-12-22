import assert from "node:assert/strict";
import test from "node:test";
import { sanitizeModelResponseText } from "../src/agent.js";
import {
  attachSearchMetadata,
  EPISTEMIC_PHRASES,
  formatEpistemicVoice,
  hasUncertaintyMarker,
} from "../src/epistemic.js";
import { webSearchQuick } from "../src/webAndSelfHeal.js";

test("Task 4: Epistemic tags map to natural spoken phrases without leaking tags", () => {
  assert.equal(EPISTEMIC_PHRASES.memory, "I remember");
  assert.equal(EPISTEMIC_PHRASES.searched, "I just checked");
  assert.equal(EPISTEMIC_PHRASES.inferred, "I'm guessing");
  assert.equal(EPISTEMIC_PHRASES.unknown, "I don't know");

  const m = formatEpistemicVoice("memory", "You live in Lagos.");
  assert.equal(m.tag, "memory");
  assert.equal(m.text, "I remember, you live in Lagos.");
  assert.ok(!m.text.includes("[memory]"));

  const s = formatEpistemicVoice("searched", "Fuel price changed today.", {
    source: "duckduckgo_instant",
    date: "2026-12-22",
  });
  assert.equal(s.tag, "searched");
  assert.equal(s.source, "duckduckgo_instant");
  assert.equal(s.date, "2026-12-22");
  assert.ok(s.text.startsWith("I just checked"));

  const i = formatEpistemicVoice("inferred", "Traffic might be heavy on Third Mainland.");
  assert.ok(i.text.startsWith("I'm guessing"));

  const u = formatEpistemicVoice("unknown", "the exact time the shop opens.");
  assert.equal(u.text, "I don't know the exact time the shop opens.");
});

test("Task 4: sanitizeModelResponseText preserves uncertainty phrases", () => {
  const samples = [
    "I don't know the exact figure yet.",
    "I'm not sure about that date, let me check.",
    "It might be raining in Port Harcourt right now.",
    "It will probably take about twenty minutes.",
  ];
  for (const sample of samples) {
    const cleaned = sanitizeModelResponseText(sample);
    assert.ok(
      hasUncertaintyMarker(cleaned),
      `Expected uncertainty marker preserved in: "${sample}" -> "${cleaned}"`
    );
  }
});

test("Task 4: Search payloads always carry source and date metadata for HUD", async () => {
  const offlineRes = await webSearchQuick("weather in Abuja", async () => {
    throw new Error("offline");
  });
  assert.equal(offlineRes.status, "success");
  assert.ok(typeof offlineRes.source === "string" && offlineRes.source.length > 0);
  assert.ok(typeof offlineRes.date === "string" && offlineRes.date.length > 0);
  assert.equal(offlineRes.epistemicTag, "searched");

  const tagged = attachSearchMetadata({ summary: "short result" }, "custom_index", "2026-12-22");
  assert.equal(tagged.source, "custom_index");
  assert.equal(tagged.date, "2026-12-22");
  assert.equal(tagged.epistemicTag, "searched");
});
