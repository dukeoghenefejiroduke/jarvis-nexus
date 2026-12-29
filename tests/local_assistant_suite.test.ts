import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { FileManager } from "../src/fileManager.js";
import { GroqProvider } from "../src/groqProvider.js";
import { isVoiceCorrectionDirective } from "../src/invariants.js";
import { LocalAssistantSuite, SUITE_ROUTE_CATALOG } from "../src/localAssistantSuite.js";
import { RouterModelProvider } from "../src/models.js";
import { MemoryStore, ReminderStore, TaskStore, TimerStore } from "../src/stores.js";
import { classifyCoreIntent, routeSuiteChatCommand } from "../src/suiteChatRouter.js";

function makeTempSuite() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-suite-test-"));
  const events: Array<{ event: string; data: Record<string, unknown> }> = [];
  const taskStore = new TaskStore(path.join(dir, "tasks.json"));
  const reminderStore = new ReminderStore(path.join(dir, "reminders.json"));
  const timerStore = new TimerStore(path.join(dir, "timers.json"));
  const fileManager = new FileManager(path.join(dir, "workspace"));

  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes("feeds.bbci.co.uk") || url.includes("npr.org") || url.includes("arstechnica.com")) {
      return new Response(
        `<rss version="2.0"><channel><item><title>Alpha Headline</title><link>https://example.org/a</link><description>Brief update.</description><pubDate>Mon, 01 Jan 2026 10:00:00 GMT</pubDate></item></channel></rss>`,
        { status: 200, headers: { "Content-Type": "application/xml" } }
      );
    }
    if (url.includes("geocoding-api.open-meteo.com")) {
      return new Response(
        JSON.stringify({ results: [{ name: "Testville", country: "NG", latitude: 6.5, longitude: 3.4, timezone: "Africa/Lagos" }] }),
        { status: 200 }
      );
    }
    if (url.includes("api.open-meteo.com")) {
      return new Response(
        JSON.stringify({
          timezone: "Africa/Lagos",
          current: { time: "2026-01-01T10:00", temperature_2m: 29, relative_humidity_2m: 70, wind_speed_10m: 12, weather_code: 2 },
          daily: {
            time: ["2026-01-01", "2026-01-02"],
            weather_code: [2, 61],
            temperature_2m_max: [32, 30],
            temperature_2m_min: [24, 23],
            precipitation_probability_max: [20, 75],
          },
        }),
        { status: 200 }
      );
    }
    if (url.includes("discoveryprovider.audius.co")) {
      return new Response(
        JSON.stringify({ data: [{ id: "track1", title: "Ambient Flow", duration: 180, user: { name: "Creator A" } }] }),
        { status: 200 }
      );
    }
    if (url.includes("api.mymemory.translated.net")) {
      return new Response(JSON.stringify({ responseData: { translatedText: "Hola" } }), { status: 200 });
    }
    if (url.includes("open.er-api.com")) {
      return new Response(JSON.stringify({ rates: { EUR: 0.9, NGN: 1500 } }), { status: 200 });
    }
    if (url.includes("nominatim.openstreetmap.org")) {
      return new Response(JSON.stringify([{ lat: "6.52", lon: "3.37", display_name: "Point A" }]), { status: 200 });
    }
    if (url.includes("router.project-osrm.org")) {
      return new Response(
        JSON.stringify({
          routes: [
            {
              distance: 5400,
              duration: 720,
              legs: [{ steps: [{ distance: 2000, name: "Main Road", maneuver: { type: "turn", modifier: "right" } }] }],
            },
          ],
        }),
        { status: 200 }
      );
    }
    if (url.includes("ntfy.sh")) {
      return new Response("ok", { status: 200 });
    }
    return new Response("not found", { status: 404 });
  };

  const suite = new LocalAssistantSuite({
    stateDir: dir,
    taskStore,
    reminderStore,
    broadcastSse: (event, data) => events.push({ event, data }),
    enableScheduler: false,
    fetchImpl: fakeFetch,
  });

  const cleanup = () => {
    suite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };

  return { suite, taskStore, reminderStore, timerStore, fileManager, events, cleanup };
}

test("routines, proactive check-in, calendar ICS, and 10m alert work cleanly", async () => {
  const { suite, taskStore, reminderStore, events, cleanup } = makeTempSuite();
  try {
    const r = suite.createRoutine({ owner_id: "u1", name: "Morning Set", trigger_time: "07:00", actions: ["check news"] });
    assert.equal(r.enabled, true);
    assert.equal(suite.setRoutineEnabled("u1", r.id, false)?.enabled, false);
    assert.equal(suite.listRoutines("u1").length, 1);
    assert.equal(suite.deleteRoutine("u1", r.id), true);

    taskStore.createTask("Finish report");
    reminderStore.createReminder("Call desk");
    const ci = suite.buildCheckInMessage("u1");
    assert.equal(ci.top_task, "Finish report");
    assert.equal(ci.top_reminder, "Call desk");
    assert.equal(suite.setCheckInConfig("u1", { enabled: false }).enabled, false);

    const soonIso = new Date(Date.now() + 5 * 60 * 1000).toISOString();
    const ev = suite.createCalendarEvent({ owner_id: "u1", title: "Review Sync", start_at: soonIso });
    await suite.runTick(new Date());
    assert.ok(events.some((e) => e.event === "calendar_reminder" && e.data.event_id === ev.id));

    const ics = suite.exportIcsText("u1");
    assert.match(ics, /BEGIN:VCALENDAR/);
    const imported = suite.importIcsText("u2", ics);
    assert.equal(imported.imported, 1);
    assert.equal(suite.deleteCalendarEvent("u1", ev.id), true);
  } finally {
    cleanup();
  }
});

test("notes, alarms, focus mode, shortcuts, handoff, email encryption, and photos stay isolated", async () => {
  const { suite, events, cleanup } = makeTempSuite();
  try {
    const n = suite.saveNote("u1", "Draft project outline");
    assert.equal(suite.listNotes("u1").length, 1);
    assert.equal(suite.listNotes("u2").length, 0);
    assert.equal(suite.deleteNote("u1", n.id), true);

    const alarm = suite.createAlarm("u1", new Date(Date.now() - 1000).toISOString(), "Wake");
    await suite.runFastTick(new Date());
    assert.ok(events.some((e) => e.event === "alarm_ring" && e.data.alarm_id === alarm.id));

    const focus = suite.startFocusSession("u1", 25, "Deep Block");
    assert.equal(suite.isFocusMutingActive("u1"), true);
    assert.equal(suite.stopFocusSession("u1"), true);
    assert.equal(suite.isFocusMutingActive("u1"), false);
    assert.ok(focus.id > 0);

    const sc = suite.saveVoiceShortcut("u1", "desk mode", ["focus 15 minutes"]);
    assert.equal(suite.matchVoiceShortcut("u1", "desk mode")?.id, sc.id);
    assert.equal(suite.deleteVoiceShortcut("u1", sc.id), true);

    suite.appendHandoffMessage({ owner_id: "u1", role: "user", content: "hi", device_id: "devA" });
    assert.equal(suite.getHandoffHistory("u1").length, 1);
    assert.equal(suite.getHandoffHistory("u2").length, 0);

    const emailCfg = suite.saveEmailConfig({ owner_id: "u1", host: "imap.example.org", user: "a@example.org", pass: "secretpass" });
    assert.equal(emailCfg.configured, true);
    assert.ok(!("pass" in emailCfg));

    const tinyPng = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    const photo = suite.savePhotoDataUrl("u1", tinyPng, "single pixel");
    assert.ok(suite.getPhotoFilePath("u1", photo.id));
    assert.equal(suite.deletePhoto("u1", photo.id), true);
  } finally {
    cleanup();
  }
});

test("news, weather, music, translate, unit/currency, navigation, and SOS gate work end-to-end", async () => {
  const { suite, fileManager, timerStore, cleanup } = makeTempSuite();
  try {
    const news = await suite.getNewsBriefing("u1", ["tech"]);
    assert.equal(news.status, "success");
    assert.ok(news.headlines.length >= 1);

    const weather = await suite.getWeatherBriefing("Testville");
    assert.equal(weather.status, "success");
    assert.ok(weather.today && weather.tomorrow);

    const music = await suite.searchPlayableMusic("ambient");
    assert.equal(music.status, "success");
    assert.ok(music.tracks[0].stream_url?.includes("audius"));

    const tr = await suite.translateText("Hello", "spanish");
    assert.equal(tr.status, "success");
    assert.equal(tr.translated, "Hola");

    const unit = suite.convertUnits(10, "km", "miles");
    assert.equal(unit.status, "success");
    assert.ok(Math.abs((unit.result || 0) - 6.2137) < 0.01);

    const cur = await suite.convertCurrency(10, "USD", "EUR");
    assert.equal(cur.status, "success");
    assert.equal(cur.result, 9);

    const nav = await suite.getNavigationRoute("Origin", "Dest");
    assert.equal(nav.status, "success");
    assert.equal(nav.distance_km, 5.4);

    // SOS must ask confirmation first before sending
    suite.saveEmergencyConfig({ owner_id: "u1", contact_label: "Trusted One", ntfy_topic: "unit_test_topic_01" });
    const req1 = await routeSuiteChatCommand({
      message: "call for help",
      ownerId: "u1",
      isGuest: false,
      suite,
      fileManager,
      timerStore,
    });
    assert.equal(req1.handled, true);
    assert.match(req1.response || "", /confirm/i);
    assert.equal(suite.hasPendingSos("u1"), true);

    const req2 = await routeSuiteChatCommand({
      message: "confirm sos",
      ownerId: "u1",
      isGuest: false,
      suite,
      fileManager,
      timerStore,
    });
    assert.equal(req2.handled, true);
    assert.match(req2.response || "", /sent/i);
    assert.equal(suite.hasPendingSos("u1"), false);

    // Core voice correction directive must NEVER be hijacked
    const vc = await routeSuiteChatCommand({
      message: "stop interrupting my voice",
      ownerId: "u1",
      isGuest: false,
      suite,
      fileManager,
      timerStore,
    });
    assert.equal(vc.handled, false);
  } finally {
    cleanup();
  }
});

test("regression guards: voice correction directive, IMAP private-host block, CRLF ICS, and non-music play phrases", async () => {
  const { suite, fileManager, timerStore, cleanup } = makeTempSuite();
  try {
    assert.equal(isVoiceCorrectionDirective("stop interrupting my voice"), true);
    assert.equal(isVoiceCorrectionDirective("don't cut off my speech"), true);

    for (const badHost of ["127.0.0.1", "localhost", "169.254.169.254", "192.168.1.10", "10.0.0.5"]) {
      assert.throws(
        () => suite.saveEmailConfig({ owner_id: "u1", host: badHost, user: "a@example.org", pass: "secretpass" }),
        /disallowed|private|local/i
      );
    }

    const crlfIcs = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      "SUMMARY:Board Check",
      "DTSTART;TZID=UTC:20270501T140000Z",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    const imported = suite.importIcsText("u1", crlfIcs);
    assert.equal(imported.imported, 1);

    for (const nonMusic of ["play chess", "play the role of engineer", "play it cool"]) {
      const res = await routeSuiteChatCommand({
        message: nonMusic,
        ownerId: "u1",
        isGuest: false,
        suite,
        fileManager,
        timerStore,
      });
      assert.equal(res.handled, false, `Expected "${nonMusic}" not to hijack music`);
    }
  } finally {
    cleanup();
  }
});

test("provider failover cascades when upstream returns empty content and no tool calls", async () => {
  const calls: string[] = [];
  const fakeGroqFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body || "{}"));
    calls.push(String(body.model));
    if (calls.length === 1) {
      return new Response(
        JSON.stringify({ choices: [{ message: { role: "assistant", content: "   ", tool_calls: [] } }] }),
        { status: 200 }
      );
    }
    return new Response(
      JSON.stringify({ choices: [{ message: { role: "assistant", content: "Ready.", tool_calls: [] } }] }),
      { status: 200 }
    );
  }) as typeof fetch;

  const synthKeyA = "gsk_" + "9f2a7b4c8d1e6f0a3b5c7d9e";
  const synthKeyB = "gsk_" + "4c1e8a2f7b6d0e3c9a5f1b8d";
  const synthKeyC = "ms_" + "7d2b9e4f1a8c6b3d0f5e2a9c";

  const provider = new GroqProvider({
    providerName: "UnitA",
    apiKey: synthKeyA,
    baseUrl: "https://example.invalid/v1",
    models: ["model-alpha", "model-beta"],
    fetchFn: fakeGroqFetch,
  });
  const res = await provider.generate([{ role: "user", content: "status" }], "sys", []);
  assert.deepEqual(calls, ["model-alpha", "model-beta"]);
  assert.equal(res.content, "Ready.");

  const emptyPrimary = new GroqProvider({
    providerName: "Primary",
    apiKey: synthKeyB,
    baseUrl: "https://example.invalid/v1",
    models: ["primary-only"],
    fetchFn: (async () =>
      new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "", tool_calls: [] } }] }), {
        status: 200,
      })) as typeof fetch,
  });
  const healthySecondary = new GroqProvider({
    providerName: "Secondary",
    apiKey: synthKeyC,
    baseUrl: "https://example.invalid/v1",
    models: ["secondary-ok"],
    fetchFn: (async () =>
      new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "Fallback OK", tool_calls: [] } }] }), {
        status: 200,
      })) as typeof fetch,
  });
  const router = new RouterModelProvider({
    groq: emptyPrimary,
    mistral: healthySecondary as never,
    cerebras: new GroqProvider({ providerName: "Cerebras", apiKey: "", models: ["x"] }) as never,
    openrouter: new GroqProvider({ providerName: "OpenRouter", apiKey: "", models: ["openrouter/free"] }) as never,
    openrouterVision: new GroqProvider({ providerName: "OpenRouter Vision", apiKey: "", models: ["openrouter/free"] }) as never,
    gemini: { isConfigured: () => false } as never,
    nebius: { isConfigured: () => false } as never,
  });
  const routed = await router.generate([{ role: "user", content: "ping" }], "sys", []);
  assert.equal(routed.content, "Fallback OK");
});

test("monotonic IDs never reuse after delete and reload across stores and SQLite tables", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-seq-test-"));
  try {
    const tPath = path.join(dir, "tasks.json");
    const ts1 = new TaskStore(tPath);
    const t1 = ts1.createTask("item one");
    const t2 = ts1.createTask("item two");
    assert.ok(t2 > t1);
    ts1.deleteTask(t2);
    const ts2 = new TaskStore(tPath);
    const t3 = ts2.createTask("item three");
    assert.ok(t3 > t2, `Expected task id > ${t2}, got ${t3}`);

    const mPath = path.join(dir, "memory.json");
    const ms1 = new MemoryStore(mPath);
    assert.equal(ms1.saveMemory("alpha_key", "1"), true);
    assert.equal(ms1.saveMemory("beta_key", "2"), true);
    const m1 = ms1.getMemory("alpha_key");
    const m2 = ms1.getMemory("beta_key");
    assert.ok(m1 && m2 && m2.id > m1.id);
    ms1.deleteMemory("beta_key");
    const ms2 = new MemoryStore(mPath);
    assert.equal(ms2.saveMemory("gamma_key", "3"), true);
    const m3 = ms2.getMemory("gamma_key");
    assert.ok(m3 && m2 && m3.id > m2.id, `Expected memory id > ${m2?.id}, got ${m3?.id}`);

    const tmPath = path.join(dir, "timers.json");
    const tms1 = new TimerStore(tmPath);
    const tm1 = tms1.setTimer(60, "first");
    const tm2 = tms1.setTimer(120, "second");
    tms1.cancelTimer(tm2.id);
    const tms2 = new TimerStore(tmPath);
    const tm3 = tms2.setTimer(90, "third");
    assert.ok(tm3.id > tm2.id, `Expected timer id > ${tm2.id}, got ${tm3.id}`);

    const suite1 = new LocalAssistantSuite({
      stateDir: dir,
      taskStore: ts2,
      reminderStore: new ReminderStore(path.join(dir, "reminders.json")),
      enableScheduler: false,
    });
    const n1 = suite1.saveNote("u1", "alpha");
    const n2 = suite1.saveNote("u1", "beta");
    suite1.deleteNote("u1", n2.id);
    suite1.close();

    const suite2 = new LocalAssistantSuite({
      stateDir: dir,
      taskStore: ts2,
      reminderStore: new ReminderStore(path.join(dir, "reminders.json")),
      enableScheduler: false,
    });
    const n3 = suite2.saveNote("u1", "gamma");
    assert.ok(n3.id > n2.id, `Expected note id > ${n2.id}, got ${n3.id}`);
    suite2.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("music falls back to playable generic streams and handles diverse play phrasings", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-music-fb-"));
  const fallbackFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes("/tracks/search")) {
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    }
    if (url.includes("/tracks/trending")) {
      return new Response(
        JSON.stringify({ data: [{ id: "tr99", title: "Generic Stream", duration: 210, user: { name: "Station" } }] }),
        { status: 200 }
      );
    }
    return new Response("not found", { status: 404 });
  };
  const suite = new LocalAssistantSuite({
    stateDir: dir,
    taskStore: new TaskStore(path.join(dir, "tasks.json")),
    reminderStore: new ReminderStore(path.join(dir, "reminders.json")),
    enableScheduler: false,
    fetchImpl: fallbackFetch,
  });
  const fm = new FileManager(path.join(dir, "ws"));
  const ts = new TimerStore(path.join(dir, "timers.json"));
  try {
    const phrasings = ["put on some audio", "spin a tune for me", "start playing obscurexyz123 tracks"];
    for (const msg of phrasings) {
      const out = await routeSuiteChatCommand({
        message: msg,
        ownerId: "u1",
        isGuest: false,
        suite,
        fileManager: fm,
        timerStore: ts,
      });
      assert.equal(out.handled, true, `Expected music intent for "${msg}"`);
      assert.equal(out.feature, "music_control");
      assert.equal(out.suite_action?.type, "music_play");
    }
  } finally {
    suite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("weather uses fuzzy geocoding, secondary provider fallback, and recalls prior place context", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-wx-fb-"));
  let openMeteoCalls = 0;
  const wxFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes("geocoding-api.open-meteo.com")) {
      return new Response(
        JSON.stringify({
          results: [{ name: "Northport", country: "GB", latitude: 51.5, longitude: -0.1, timezone: "Europe/London" }],
        }),
        { status: 200 }
      );
    }
    if (url.includes("api.open-meteo.com")) {
      openMeteoCalls += 1;
      return new Response("upstream down", { status: 503 });
    }
    if (url.includes("api.met.no")) {
      return new Response(
        JSON.stringify({
          properties: {
            timeseries: [
              {
                time: "2026-01-01T12:00:00Z",
                data: {
                  instant: { details: { air_temperature: 14, relative_humidity: 60, wind_speed: 5 } },
                  next_1_hours: { summary: { symbol_code: "partlycloudy_day" } },
                },
              },
              {
                time: "2026-01-02T12:00:00Z",
                data: {
                  instant: { details: { air_temperature: 11 } },
                  next_6_hours: { summary: { symbol_code: "lightrain" } },
                },
              },
            ],
          },
        }),
        { status: 200 }
      );
    }
    return new Response("not found", { status: 404 });
  };
  const suite = new LocalAssistantSuite({
    stateDir: dir,
    taskStore: new TaskStore(path.join(dir, "tasks.json")),
    reminderStore: new ReminderStore(path.join(dir, "reminders.json")),
    enableScheduler: false,
    fetchImpl: wxFetch,
  });
  const fm = new FileManager(path.join(dir, "ws"));
  const ts = new TimerStore(path.join(dir, "timers.json"));
  try {
    const turn1 = await routeSuiteChatCommand({
      message: "what is the forecast outside in Northport",
      ownerId: "u1",
      isGuest: false,
      suite,
      fileManager: fm,
      timerStore: ts,
    });
    assert.equal(turn1.handled, true);
    assert.equal(turn1.feature, "weather_briefing");
    assert.match(turn1.response || "", /Northport/i);
    assert.match(turn1.response || "", /14/);
    assert.ok(openMeteoCalls >= 2, "Expected automatic single retry on Open-Meteo");

    const turn2 = await routeSuiteChatCommand({
      message: "will it rain tomorrow?",
      ownerId: "u1",
      isGuest: false,
      suite,
      fileManager: fm,
      timerStore: ts,
    });
    assert.equal(turn2.handled, true);
    assert.equal(turn2.feature, "weather_briefing");
    assert.match(turn2.response || "", /Northport/i);
  } finally {
    suite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("timer intent supports digits, written number words, and varied phrasing", async () => {
  const { suite, fileManager, timerStore, cleanup } = makeTempSuite();
  try {
    const cases: Array<{ msg: string; sec: number }> = [
      { msg: "set a timer for five minutes", sec: 300 },
      { msg: "90 seconds timer please", sec: 90 },
      { msg: "count down half an hour", sec: 1800 },
      { msg: "remind me in two hours with a timer", sec: 7200 },
    ];
    for (const c of cases) {
      const out = await routeSuiteChatCommand({
        message: c.msg,
        ownerId: "u1",
        isGuest: false,
        suite,
        fileManager,
        timerStore,
      });
      assert.equal(out.handled, true, `Expected timer intent for "${c.msg}"`);
      assert.equal(out.feature, "timer");
      const timerPayload = out.suite_action?.payload?.timer as { duration_seconds?: number } | undefined;
      assert.equal(timerPayload?.duration_seconds, c.sec, `Expected ${c.sec}s for "${c.msg}"`);
    }
  } finally {
    cleanup();
  }
});

test("notes route directly to Suite across varied verbs without confirmation or truncation", async () => {
  const { suite, fileManager, timerStore, cleanup } = makeTempSuite();
  try {
    const prompts = [
      "write a note alpha entry",
      "can you record an idea beta entry",
      "keep a memo gamma entry",
      "note down: delta entry",
    ];
    const savedIds: number[] = [];
    for (const p of prompts) {
      const res = await routeSuiteChatCommand({
        message: p,
        ownerId: "u1",
        isGuest: false,
        suite,
        fileManager,
        timerStore,
      });
      assert.equal(res.handled, true, `Expected Suite notes hit for "${p}"`);
      assert.equal(res.feature, "notes");
      assert.doesNotMatch(res.response || "", /confirm|are you sure/i);
      const idMatch = (res.response || "").match(/#(\d+)/);
      assert.ok(idMatch, `Expected numeric note ID in "${res.response}"`);
      savedIds.push(Number(idMatch[1]));
    }
    assert.deepEqual(savedIds, [1, 2, 3, 4]);

    // Delete latest and verify next ID is strictly monotonic (5, never 4)
    const delRes = await routeSuiteChatCommand({
      message: "delete note 4",
      ownerId: "u1",
      isGuest: false,
      suite,
      fileManager,
      timerStore,
    });
    assert.equal(delRes.handled, true);
    assert.equal(delRes.feature, "notes");

    const nextSave = await routeSuiteChatCommand({
      message: "save a note epsilon entry",
      ownerId: "u1",
      isGuest: false,
      suite,
      fileManager,
      timerStore,
    });
    assert.match(nextSave.response || "", /#5/);

    const listRes = await routeSuiteChatCommand({
      message: "what are all my notes",
      ownerId: "u1",
      isGuest: false,
      suite,
      fileManager,
      timerStore,
    });
    assert.equal(listRes.handled, true);
    assert.equal(listRes.feature, "notes");
    for (const token of ["alpha entry", "beta entry", "gamma entry", "epsilon entry"]) {
      assert.ok((listRes.response || "").includes(token), `Missing note "${token}" in list output`);
    }
  } finally {
    cleanup();
  }
});

test("video play and control route to Suite first with Archive playable fallback", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "suite-video-"));
  const ts = new TaskStore();
  const rs = new ReminderStore();
  const fm = new FileManager(path.join(dir, "ws"));
  const tm = new TimerStore();
  let calls = 0;
  const mockFetch = (async (url: string | URL) => {
    const s = String(url);
    calls++;
    if (s.includes("advancedsearch.php")) {
      const isSpecific = s.includes("zz-no-match");
      return new Response(
        JSON.stringify({
          response: {
            docs: isSpecific ? [] : [{ identifier: "sample_item_1", title: "Sample Clip", creator: "Creator A" }],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (s.includes("metadata/sample_item_1")) {
      return new Response(
        JSON.stringify({ files: [{ name: "clip.mp4", format: "MPEG4", length: "42" }] }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;

  const suite = new LocalAssistantSuite({
    stateDir: dir,
    taskStore: ts,
    reminderStore: rs,
    enableScheduler: false,
    fetchImpl: mockFetch,
  });

  try {
    const playRes = await routeSuiteChatCommand({
      message: "can you play a video about zz-no-match",
      ownerId: "u1",
      isGuest: false,
      suite,
      fileManager: fm,
      timerStore: tm,
    });
    assert.equal(playRes.handled, true);
    assert.equal(playRes.feature, "video_player");
    assert.equal(playRes.suite_action?.type, "video_play");
    const vids = playRes.suite_action?.payload?.videos as Array<{ stream_url?: string }> | undefined;
    assert.ok(vids && vids.length > 0 && /^https:\/\/archive\.org\/download\//.test(String(vids[0].stream_url)));
    assert.ok(calls >= 3, "Expected specific search -> fallback search -> metadata");

    const ctrlRes = await routeSuiteChatCommand({
      message: "pause the video",
      ownerId: "u1",
      isGuest: false,
      suite,
      fileManager: fm,
      timerStore: tm,
    });
    assert.equal(ctrlRes.handled, true);
    assert.equal(ctrlRes.suite_action?.type, "video_control");
    assert.equal(ctrlRes.suite_action?.payload?.command, "pause");
  } finally {
    suite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("backup snapshot restore and MongoDB mirror rehydration preserve exact IDs and sequences", async () => {
  const dir1 = fs.mkdtempSync(path.join(os.tmpdir(), "suite-bk1-"));
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), "suite-bk2-"));
  const memCols = new Map<string, Map<string, Record<string, unknown>>>();
  const memCounters = new Map<string, number>();

  const makeAdapter = () => ({
    isConnected: () => true,
    upsertSuiteDoc: async (col: string, key: string, doc: Record<string, unknown>) => {
      if (!memCols.has(col)) memCols.set(col, new Map());
      memCols.get(col)!.set(key, { ...doc });
      return true;
    },
    deleteSuiteDoc: async (col: string, key: string) => {
      memCols.get(col)?.delete(key);
      return true;
    },
    readSuiteCollection: async (col: string) => Array.from(memCols.get(col)?.values() || []),
    setMongoSequenceFloor: async (name: string, floor: number) => {
      memCounters.set(name, Math.max(memCounters.get(name) || 0, floor));
    },
    readAllMongoCounters: async () => Object.fromEntries(memCounters.entries()),
  });

  const s1 = new LocalAssistantSuite({ stateDir: dir1, taskStore: new TaskStore(), reminderStore: new ReminderStore(), enableScheduler: false });
  const s2 = new LocalAssistantSuite({ stateDir: dir2, taskStore: new TaskStore(), reminderStore: new ReminderStore(), enableScheduler: false });

  try {
    s1.attachMongoMirror(makeAdapter());
    const n1 = s1.saveNote("u1", "first item");
    const n2 = s1.saveNote("u1", "second item");
    assert.equal(n1.id, 1);
    assert.equal(n2.id, 2);
    s1.deleteNote("u1", 2);
    await new Promise((r) => setTimeout(r, 20));

    // Rehydrate a completely empty instance from the Mongo mirror
    s2.attachMongoMirror(makeAdapter());
    const rehyd = await s2.rehydrateFromMongo();
    assert.equal(rehyd.connected, true);
    const notesAfter = s2.listNotes("u1");
    assert.equal(notesAfter.length, 1);
    assert.equal(notesAfter[0].id, 1);
    const n3 = s2.saveNote("u1", "third item");
    assert.equal(n3.id, 3, "Expected monotonic ID 3 after rehydrating deleted #2");

    // Verify JSON export/import round-trip preserves exact IDs and floor
    const snap = s2.exportSnapshot();
    assert.ok(snap.sequences.notes >= 3);
    const dir3 = fs.mkdtempSync(path.join(os.tmpdir(), "suite-bk3-"));
    const s3 = new LocalAssistantSuite({ stateDir: dir3, taskStore: new TaskStore(), reminderStore: new ReminderStore(), enableScheduler: false });
    try {
      s3.importSnapshot(snap, { replace: true });
      assert.deepEqual(
        s3.listNotes("u1").map((n) => n.id),
        [1, 3]
      );
      const n4 = s3.saveNote("u1", "fourth item");
      assert.equal(n4.id, 4);
    } finally {
      s3.close();
      fs.rmSync(dir3, { recursive: true, force: true });
    }
  } finally {
    s1.close();
    s2.close();
    fs.rmSync(dir1, { recursive: true, force: true });
    fs.rmSync(dir2, { recursive: true, force: true });
  }
});

test("core system prompt enforces anti-sycophancy fact correction without auto-saving", async () => {
  const { buildV7SystemPromptWithProfile } = await import("../server/core/UnrestrictedV7Prompt.js");
  const prompt = buildV7SystemPromptWithProfile({
    codename: "V.I.S.I.O.N.",
    title: "Core",
    activeTier: "plainspoken",
    mcuEngine: "Core",
    personaPrompt: "Concise.",
  });
  assert.match(prompt, /Anti-Sycophancy & Fact Correction Law/i);
  assert.match(prompt, /verifiable wrong fact/i);
  assert.match(prompt, /Never save a correction/i);
});

test("signal classifier separates notes, reminders, tasks, music, and video without cross-routing", async () => {
  const noteSig = classifyCoreIntent("save a note about project draft");
  assert.equal(noteSig.hasNoteSignal, true);
  assert.equal(noteSig.hasReminderSignal, false);
  assert.equal(noteSig.hasTaskSignal, false);

  const remSig = classifyCoreIntent("remind me in 15 minutes to check status");
  assert.equal(remSig.hasReminderSignal, true);
  assert.equal(remSig.hasTimeSignal, true);

  const taskSig = classifyCoreIntent("add a task to review pull request");
  assert.equal(taskSig.hasTaskSignal, true);

  const musicSig = classifyCoreIntent("play some acoustic audio stream");
  assert.equal(musicSig.hasMusicSignal, true);
  assert.equal(musicSig.hasVideoSignal, false);

  const videoSig = classifyCoreIntent("play a documentary episode");
  assert.equal(videoSig.hasVideoSignal, true);

  const { suite, fileManager, timerStore, cleanup } = makeTempSuite();
  try {
    const blockedReminder = await routeSuiteChatCommand({
      message: "remind me in 10 minutes to jot down a note",
      ownerId: "u1",
      isGuest: false,
      suite,
      fileManager,
      timerStore,
    });
    assert.notEqual(blockedReminder.feature, "notes");

    const altOrderNote = await routeSuiteChatCommand({
      message: "add to my notes draft outline",
      ownerId: "u1",
      isGuest: false,
      suite,
      fileManager,
      timerStore,
    });
    assert.equal(altOrderNote.handled, true);
    assert.equal(altOrderNote.feature, "notes");
  } finally {
    cleanup();
  }
});

test("music search strips YouTube URLs and never returns YouTube links or embeds", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "suite-music-noyt-"));
  const mockFetch = (async (url: string | URL) => {
    const s = String(url);
    if (s.includes("audius") && s.includes("tracks/search")) {
      return new Response(
        JSON.stringify({
          data: s.includes("query=ambient")
            ? [{ id: "aud-1", title: "Ambient Flow", user: { name: "Artist A" }, duration: 180, streamable: true }]
            : [],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (s.includes("tracks/trending")) {
      return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;

  const suite = new LocalAssistantSuite({
    stateDir: dir,
    taskStore: new TaskStore(),
    reminderStore: new ReminderStore(),
    enableScheduler: false,
    fetchImpl: mockFetch,
  });

  try {
    const res = await suite.searchPlayableMusic("ambient youtube https://www.youtube.com/watch?v=abc123");
    assert.equal(res.status, "success");
    assert.ok(res.tracks.length > 0);
    for (const track of res.tracks) {
      assert.doesNotMatch(String(track.provider || ""), /youtube/i);
      assert.doesNotMatch(String(track.stream_url || ""), /youtube|youtu\.be/i);
      assert.doesNotMatch(String(track.embed_url || ""), /youtube|youtu\.be/i);
    }
  } finally {
    suite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("video search ranks title matches above unrelated items and flags low relevance", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "suite-video-rank-"));
  const mockFetch = (async (url: string | URL) => {
    const s = String(url);
    if (s.includes("advancedsearch.php")) {
      if (s.includes("obscuretoken")) {
        return new Response(
          JSON.stringify({
            response: {
              docs: [{ identifier: "misc_clip_1", title: "Unrelated Archive Clip", creator: "Anon", downloads: 99999 }],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(
        JSON.stringify({
          response: {
            docs: [
              { identifier: "popular_wrong", title: "Popular Unrelated Item", creator: "Anon", downloads: 999999 },
              { identifier: "exact_target", title: "Orbital Telemetry Overview", creator: "Lab", downloads: 12 },
            ],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (s.includes("/metadata/")) {
      return new Response(
        JSON.stringify({ files: [{ name: "movie.mp4", format: "MPEG4", length: "60" }] }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;

  const suite = new LocalAssistantSuite({
    stateDir: dir,
    taskStore: new TaskStore(),
    reminderStore: new ReminderStore(),
    enableScheduler: false,
    fetchImpl: mockFetch,
  });

  try {
    const ranked = await suite.searchPlayableVideo("orbital telemetry");
    assert.equal(ranked.status, "success");
    assert.equal(ranked.videos[0]?.id, "ia_exact_target");
    assert.equal(ranked.low_relevance, false);

    const lowRel = await suite.searchPlayableVideo("obscuretoken");
    assert.equal(lowRel.status, "success");
    assert.equal(lowRel.low_relevance, true);
  } finally {
    suite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("legacy note migration deduplicates and preserves monotonic IDs", () => {
  const { suite, cleanup } = makeTempSuite();
  try {
    suite.saveNote("u1", "existing record");
    const migrated = suite.migrateLegacyNotes("u1", ["existing record", "  EXISTING   RECORD ", "second record", "second record"]);
    assert.equal(migrated.migrated, 1);
    assert.equal(migrated.skipped_duplicates, 3);
    assert.deepEqual(
      suite.listNotes("u1").map((n) => [n.id, n.content]),
      [
        [1, "existing record"],
        [2, "second record"],
      ]
    );
  } finally {
    cleanup();
  }
});

test("ReminderStore and TimerStore preserve monotonic IDs across delete, reload, and floor bump", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "store-seq-"));
  const remPath = path.join(dir, "reminders.json");
  const timerPath = path.join(dir, "timers.json");
  try {
    const rs1 = new ReminderStore(remPath);
    const r1 = rs1.createReminder("alpha check", null, "normal");
    const r2 = rs1.createReminder("beta check", null, "normal");
    assert.equal(r1.id, 1);
    assert.equal(r2.id, 2);
    rs1.deleteReminder(2);
    rs1.bumpSequenceFloor(7);

    const rs2 = new ReminderStore(remPath);
    assert.ok(rs2.getSequenceFloor() >= 7);
    const r3 = rs2.createReminder("gamma check", null, "normal");
    assert.equal(r3.id, 8);

    const ts1 = new TimerStore(timerPath);
    const t1 = ts1.setTimer(30, "first");
    const t2 = ts1.setTimer(60, "second");
    assert.equal(t1.id, 1);
    assert.equal(t2.id, 2);
    ts1.cancelTimer(2);
    ts1.bumpSequenceFloor(5);

    const ts2 = new TimerStore(timerPath);
    assert.ok(ts2.getSequenceFloor() >= 5);
    const t3 = ts2.setTimer(90, "third");
    assert.equal(t3.id, 6);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("dynamic Suite capability catalog and HUD suppress TOOL ERROR badge and read /api/suite/notes", () => {
  assert.ok(SUITE_ROUTE_CATALOG.length >= 18);
  assert.ok(SUITE_ROUTE_CATALOG.some((e) => e.endpoint === "/api/suite/notes"));
  assert.ok(SUITE_ROUTE_CATALOG.some((e) => e.endpoint === "/api/suite/music/search"));
  assert.ok(SUITE_ROUTE_CATALOG.some((e) => e.endpoint === "/api/suite/video/search"));

  const html = fs.readFileSync(path.join(process.cwd(), "public/index.html"), "utf8");
  assert.equal(/hud-badge[^>]*>TOOL ERROR</i.test(html), false, "HUD must not render raw TOOL ERROR badge");
  assert.match(html, /fetch\('\/api\/suite\/notes'/);
});

