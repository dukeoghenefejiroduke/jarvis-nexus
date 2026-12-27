import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { FileManager } from "../src/fileManager.js";
import { isVoiceCorrectionDirective } from "../src/invariants.js";
import { LocalAssistantSuite } from "../src/localAssistantSuite.js";
import { ReminderStore, TaskStore, TimerStore } from "../src/stores.js";
import { routeSuiteChatCommand } from "../src/suiteChatRouter.js";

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

