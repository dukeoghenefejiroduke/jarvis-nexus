import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { webSearchQuick } from "../src/webAndSelfHeal.js";

test("webSearchQuick uses Open-Meteo directly for weather in Ilorin and formats source+date", async () => {
  const seenHosts: string[] = [];
  const res = await webSearchQuick("weather in Ilorin", async (input) => {
    const url = new URL(String(input));
    seenHosts.push(url.hostname);
    return new Response(
      JSON.stringify({
        timezone: "Africa/Lagos",
        current: {
          time: "2026-12-22T21:00",
          temperature_2m: 26.4,
          apparent_temperature: 27.1,
          relative_humidity_2m: 52,
          wind_speed_10m: 7.2,
          precipitation: 0,
          weather_code: 2,
        },
        daily: {
          temperature_2m_min: [20.1],
          temperature_2m_max: [34.8],
          precipitation_probability_max: [0],
        },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  });

  assert.deepEqual(seenHosts, ["api.open-meteo.com"]);
  assert.equal(res.provider, "open_meteo");
  assert.equal(res.source, "open_meteo");
  assert.equal(res.date, "2026-12-22 21:00");
  assert.match(String(res.summary), /26\.4°C/);
  assert.match(String(res.summary), /Partly cloudy/);
  assert.match(String(res.summary), /Open-Meteo/);
  assert.match(String(res.summary), /2026-12-22 21:00/);
});

test("webSearchQuick Open-Meteo failure returns honest couldn't-fetch with diagnostic and no invented numbers", async () => {
  const warns: string[] = [];
  const origWarn = console.warn;
  console.warn = (...args: unknown[]) => warns.push(args.join(" "));
  try {
    const res = await webSearchQuick("weather in Ilorin", async () => {
      return new Response("Service Unavailable", { status: 503 });
    });
    assert.equal(res.fetch_failed, true);
    assert.equal(res.source, "offline_link_builder");
    assert.match(String(res.summary), /couldn't fetch live weather/i);
    assert.doesNotMatch(String(res.summary), /°C/);
    assert.ok(warns.some((w) => w.includes("api.open-meteo.com") && w.includes("503")));
  } finally {
    console.warn = origWarn;
  }
});

test("webSearchQuick falls back to public Nigeria RSS when DuckDuckGo returns empty/403 and includes source+date", async () => {
  const warns: string[] = [];
  const origWarn = console.warn;
  console.warn = (...args: unknown[]) => warns.push(args.join(" "));
  const prevBrave = process.env.BRAVE_SEARCH_API_KEY;
  const prevTavily = process.env.TAVILY_API_KEY;
  const prevSerp = process.env.SERPAPI_KEY;
  delete process.env.BRAVE_SEARCH_API_KEY;
  delete process.env.TAVILY_API_KEY;
  delete process.env.SERPAPI_KEY;
  try {
    const res = await webSearchQuick("search latest news Nigeria", async (input) => {
      const host = new URL(String(input)).hostname;
      if (host === "api.duckduckgo.com") {
        return new Response("Forbidden", { status: 403 });
      }
      if (host === "www.channelstv.com") {
        const xml = `<?xml version="1.0" encoding="UTF-8"?>
          <rss version="2.0"><channel><title>Channels Television</title>
          <item><title><![CDATA[Senate Passes 2027 Budget Framework]]></title>
          <link>https://www.channelstv.com/2026/12/22/budget/</link>
          <pubDate>Tue, 22 Dec 2026 10:30:00 +0100</pubDate>
          <description><![CDATA[Lawmakers approved the revised framework.]]></description></item>
          <item><title>CBN Holds Policy Rate Steady</title>
          <link>https://www.channelstv.com/2026/12/22/cbn/</link>
          <pubDate>Tue, 22 Dec 2026 09:00:00 +0100</pubDate></item>
          </channel></rss>`;
        return new Response(xml, { status: 200, headers: { "Content-Type": "application/rss+xml" } });
      }
      return new Response("Not Found", { status: 404 });
    });

    assert.equal(res.provider, "rss_public");
    assert.equal(res.source, "Channels TV");
    assert.equal(res.date, "2026-12-22");
    assert.match(String(res.summary), /Senate Passes 2027 Budget Framework/);
    assert.match(String(res.summary), /Channels TV/);
    assert.match(String(res.summary), /2026-12-22/);
    assert.ok(warns.some((w) => w.includes("api.duckduckgo.com") && w.includes("403")));
  } finally {
    console.warn = origWarn;
    if (prevBrave !== undefined) process.env.BRAVE_SEARCH_API_KEY = prevBrave;
    if (prevTavily !== undefined) process.env.TAVILY_API_KEY = prevTavily;
    if (prevSerp !== undefined) process.env.SERPAPI_KEY = prevSerp;
  }
});

test("webSearchQuick uses BRAVE_SEARCH_API_KEY when present without leaking secret in logs", async () => {
  const secretToken = "test-brave-secret-do-not-log";
  const prev = process.env.BRAVE_SEARCH_API_KEY;
  process.env.BRAVE_SEARCH_API_KEY = secretToken;
  const warns: string[] = [];
  const origWarn = console.warn;
  console.warn = (...args: unknown[]) => warns.push(args.join(" "));
  try {
    const res = await webSearchQuick("latest news Nigeria", async (input, init) => {
      const url = new URL(String(input));
      if (url.hostname === "api.search.brave.com") {
        assert.equal((init?.headers as Record<string, string>)["X-Subscription-Token"], secretToken);
        return new Response(
          JSON.stringify({
            web: {
              results: [
                {
                  title: "Nigeria Economic Update",
                  description: "Latest summary from Lagos.",
                  url: "https://businessday.ng/economy/update",
                  age: "2026-12-22",
                },
              ],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("Unexpected", { status: 500 });
    });
    assert.equal(res.provider, "brave_search");
    assert.match(String(res.summary), /Nigeria Economic Update/);
    assert.match(String(res.summary), /businessday\.ng/);
    assert.match(String(res.summary), /2026-12-22/);
    assert.ok(!warns.join(" ").includes(secretToken));
  } finally {
    console.warn = origWarn;
    if (prev === undefined) delete process.env.BRAVE_SEARCH_API_KEY;
    else process.env.BRAVE_SEARCH_API_KEY = prev;
  }
});

test("HUD retries chat fetch once after 2s with waking-server status before Offline Mode", () => {
  const html = fs.readFileSync(path.join(process.cwd(), "public/index.html"), "utf8");
  assert.match(html, /Waking server… retrying in 2s/);
  assert.match(html, /setTimeout\(r,\s*2000\)/);
  assert.match(html, /res\.fetch_failed\s*!==\s*true/);
  assert.doesNotMatch(html, /res\.summary\s*\?\s*`<div style="font-size:0\.78rem/);
});

test("Yenagoa skips geocoding, logs forecast step on retry, and succeeds on 2nd attempt", async () => {
  const seenHosts: string[] = [];
  const warns: string[] = [];
  const origWarn = console.warn;
  console.warn = (...args: unknown[]) => warns.push(args.join(" "));
  let callCount = 0;
  try {
    const res = await webSearchQuick("weather for Yenagoa", async (input) => {
      const url = new URL(String(input));
      seenHosts.push(url.hostname);
      callCount++;
      if (callCount === 1) {
        return new Response("Bad Gateway", { status: 502 });
      }
      return new Response(
        JSON.stringify({
          timezone: "Africa/Lagos",
          current: {
            time: "2026-12-22T22:00",
            temperature_2m: 28.5,
            apparent_temperature: 32.1,
            relative_humidity_2m: 81,
            wind_speed_10m: 9.4,
            precipitation: 0,
            weather_code: 2,
          },
          daily: {
            temperature_2m_min: [24.2],
            temperature_2m_max: [31.9],
            precipitation_probability_max: [40],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });
    assert.deepEqual(seenHosts, ["api.open-meteo.com", "api.open-meteo.com"]);
    assert.equal(res.provider, "open_meteo");
    assert.match(String(res.summary), /Weather in Yenagoa/);
    assert.match(String(res.summary), /28\.5°C/);
    assert.ok(
      warns.some(
        (w) =>
          w.includes('"step":"forecast"') &&
          w.includes('"attempt":1') &&
          w.includes('"host":"api.open-meteo.com"') &&
          w.includes('"status":502') &&
          w.includes('"timeout_ms":6000')
      )
    );
  } finally {
    console.warn = origWarn;
  }
});

test("Unknown city geocoding failure logs step=geocoding with 6s timeout", async () => {
  const warns: string[] = [];
  const origWarn = console.warn;
  console.warn = (...args: unknown[]) => warns.push(args.join(" "));
  try {
    const res = await webSearchQuick("weather in Xyznowhereville", async () => {
      return new Response("Timeout", { status: 504 });
    });
    assert.equal(res.fetch_failed, true);
    assert.ok(
      warns.some(
        (w) =>
          w.includes('"step":"geocoding"') &&
          w.includes('"host":"geocoding-api.open-meteo.com"') &&
          w.includes('"status":504') &&
          w.includes('"timeout_ms":6000')
      )
    );
  } finally {
    console.warn = origWarn;
  }
});

test("Open-Meteo 429 skips retry and falls back directly to MET Norway with proper User-Agent", async () => {
  const seenCalls: Array<{ host: string; ua: string }> = [];
  const warns: string[] = [];
  const origWarn = console.warn;
  console.warn = (...args: unknown[]) => warns.push(args.join(" "));
  try {
    const res = await webSearchQuick("weather in Ilorin", async (input, init) => {
      const url = new URL(String(input));
      const ua = String((init?.headers as Record<string, string>)?.["User-Agent"] || "");
      seenCalls.push({ host: url.hostname, ua });
      if (url.hostname === "api.open-meteo.com") {
        return new Response("Too Many Requests", { status: 429 });
      }
      if (url.hostname === "api.met.no") {
        return new Response(
          JSON.stringify({
            properties: {
              timeseries: [
                {
                  time: "2026-12-23T08:00:00Z",
                  data: {
                    instant: {
                      details: {
                        air_temperature: 25.4,
                        relative_humidity: 44.2,
                        wind_speed: 3.0,
                      },
                    },
                    next_1_hours: { summary: { symbol_code: "partlycloudy_day" } },
                  },
                },
              ],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("Unexpected", { status: 500 });
    });

    assert.deepEqual(
      seenCalls.map((c) => c.host),
      ["api.open-meteo.com", "api.met.no"]
    );
    assert.equal(seenCalls[1].ua, "VISION-Mindscape/1.0 (contact: operator)");
    assert.equal(res.provider, "met_norway");
    assert.equal(res.source, "met_norway");
    assert.match(String(res.summary), /Weather in Ilorin/);
    assert.match(String(res.summary), /25\.4°C/);
    assert.match(String(res.summary), /Partlycloudy/);
    assert.match(String(res.summary), /Humidity 44\.2%/);
    assert.match(String(res.summary), /Wind 10\.8 km\/h/);
    assert.match(String(res.summary), /Source: MET Norway \(2026-12-23 08:00 UTC\)/);
    assert.ok(warns.some((w) => w.includes('"status":429') && w.includes('"reason":"rate_limited"')));
  } finally {
    console.warn = origWarn;
  }
});

test("Weather falls back to wttr.in when Open-Meteo returns 429 and MET Norway fails", async () => {
  const seenHosts: string[] = [];
  const warns: string[] = [];
  const origWarn = console.warn;
  console.warn = (...args: unknown[]) => warns.push(args.join(" "));
  try {
    const res = await webSearchQuick("weather for Yenagoa", async (input) => {
      const url = new URL(String(input));
      seenHosts.push(url.hostname);
      if (url.hostname === "api.open-meteo.com") return new Response("Rate Limited", { status: 429 });
      if (url.hostname === "api.met.no") return new Response("Server Error", { status: 503 });
      if (url.hostname === "wttr.in") {
        return new Response(
          JSON.stringify({
            current_condition: [
              {
                temp_C: "28",
                FeelsLikeC: "31",
                humidity: "78",
                windspeedKmph: "11",
                localObsDateTime: "2026-12-23 09:00 AM",
                weatherDesc: [{ value: "Partly cloudy" }],
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("Unexpected", { status: 500 });
    });

    assert.deepEqual(seenHosts, ["api.open-meteo.com", "api.met.no", "wttr.in"]);
    assert.equal(res.provider, "wttr_in");
    assert.equal(res.source, "wttr_in");
    assert.match(String(res.summary), /Weather in Yenagoa/);
    assert.match(String(res.summary), /28°C/);
    assert.match(String(res.summary), /Source: wttr\.in \(2026-12-23 09:00 AM\)/);
  } finally {
    console.warn = origWarn;
  }
});


