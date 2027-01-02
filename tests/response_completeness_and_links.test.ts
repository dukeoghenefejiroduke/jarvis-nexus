import assert from "node:assert/strict";
import test from "node:test";

import { GeminiProvider } from "../src/geminiProvider.js";
import { GroqProvider } from "../src/groqProvider.js";
import { validateFinalResponse } from "../src/invariants.js";
import {
  checkPublicLinkStatus,
  validateAndAnnotateLinksInResponse,
} from "../src/webAndSelfHeal.js";

test("GroqProvider uses 4096 max_tokens and auto-continues once on finish_reason=length without overlap", async () => {
  const seenPayloads: Array<Record<string, unknown>> = [];
  const fakeFetch: typeof fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body || "{}")) as Record<string, unknown>;
    seenPayloads.push(body);
    if (seenPayloads.length === 1) {
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: "length",
              message: {
                content: "Step 1: Check the power rail carefully before touching any",
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
    return new Response(
      JSON.stringify({
        choices: [
          {
            finish_reason: "stop",
            message: {
              content: "before touching any exposed wiring and confirm voltage is zero.",
            },
          },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  };

  const groq = new GroqProvider({
    apiKey: "gsk_test_key_1234567890",
    models: ["openai/gpt-oss-120b"],
    fetchFn: fakeFetch,
  });

  const out = await groq.generate([{ role: "user", content: "Explain safety steps" }], "Be accurate.");
  assert.equal(seenPayloads.length, 2);
  assert.equal(seenPayloads[0].max_tokens, 4096);
  assert.equal(
    out.content,
    "Step 1: Check the power rail carefully before touching any exposed wiring and confirm voltage is zero."
  );
});

test("GeminiProvider detects incomplete output and auto-continues once seamlessly", async () => {
  let callCount = 0;
  const mockClient = {
    interactions: {
      create: async () => {
        callCount++;
        if (callCount === 1) {
          return {
            status: "incomplete",
            steps: [
              {
                type: "model_output",
                content: [{ type: "text", text: "First verify the circuit breaker" }],
              },
            ],
          };
        }
        return {
          status: "completed",
          steps: [
            {
              type: "model_output",
              content: [{ type: "text", text: "and then test the outlet load." }],
            },
          ],
        };
      },
    },
  };

  const gemini = new GeminiProvider({
    apiKey: "AIzaTestKey1234567890",
    models: ["gemini-3.5-flash-lite"],
    client: mockClient as never,
  });

  const out = await gemini.generate([{ role: "user", content: "How to check an outlet?" }], "Be helpful.");
  assert.equal(callCount, 2);
  assert.equal(out.content, "First verify the circuit breaker and then test the outlet load.");
});

test("checkPublicLinkStatus enforces SSRF guard, detects 404, detects frame blocks, and falls back from HEAD 405", async () => {
  const blocked = await checkPublicLinkStatus("http://127.0.0.1:3000/secret");
  assert.equal(blocked.status, "blocked");
  assert.equal(blocked.ok, false);

  const notFound = await checkPublicLinkStatus("https://example.org/missing-page", async () => {
    return new Response("Not found", { status: 404 });
  });
  assert.equal(notFound.status, "not_found");
  assert.equal(notFound.http_status, 404);
  assert.equal(notFound.embeddable, false);

  const frameBlocked = await checkPublicLinkStatus("https://example.org/no-frame", async (_u, init) => {
    if (init?.method === "HEAD") return new Response("", { status: 405 });
    return new Response("<html></html>", {
      status: 200,
      headers: { "x-frame-options": "SAMEORIGIN", "content-type": "text/html" },
    });
  });
  assert.equal(frameBlocked.status, "ok");
  assert.equal(frameBlocked.ok, true);
  assert.equal(frameBlocked.embeddable, false);
  assert.match(String(frameBlocked.frame_blocked_reason), /sameorigin/i);
});

test("validateAndAnnotateLinksInResponse removes dead 404 links and preserves live links and code blocks", async () => {
  const input = [
    "See [Broken Docs](https://example.org/dead-404) and [Live Docs](https://example.org/live).",
    "```python",
    'url = "https://example.org/dead-404"',
    "```",
  ].join("\n");

  const fakeFetch: typeof fetch = async (url) => {
    if (String(url).includes("dead-404")) return new Response("", { status: 404 });
    return new Response("", { status: 200 });
  };

  const out = await validateAndAnnotateLinksInResponse(input, new Set(), fakeFetch);
  assert.doesNotMatch(out, /\[Broken Docs\]\(https:\/\/example\.org\/dead-404\)/);
  assert.match(out, /Broken Docs \*\(link unavailable — HTTP 404\)\*/);
  assert.match(out, /\[Live Docs\]\(https:\/\/example\.org\/live\)/);
  assert.match(out, /url = "https:\/\/example\.org\/dead-404"/);
});

test("validateFinalResponse neutralizes dangling click-here promises and truncated markdown links", () => {
  const dangling = validateFinalResponse("Click here to open your settings or tap the link below.");
  assert.doesNotMatch(dangling, /\bclick here\b|\btap the link below\b/i);

  const validWithUrl = validateFinalResponse(
    "Click here to view [Docs](https://example.org/docs)."
  );
  assert.match(validWithUrl, /https:\/\/example\.org\/docs/);

  const cutLink = validateFinalResponse("Read the guide: [Full Reference](https://example.org/partial");
  assert.doesNotMatch(cutLink, /\]\(https:\/\/example\.org\/partial$/);
  assert.match(cutLink, /Full Reference/);
});
