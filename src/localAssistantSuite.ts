import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { XMLParser } from "fast-xml-parser";
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import cron, { type ScheduledTask } from "node-cron";
import { safeMathEvaluate, validateSafePublicUrl } from "./webAndSelfHeal.js";
import type { ReminderStore, TaskStore } from "./stores.js";

export type SuiteBroadcastFn = (event: string, data: Record<string, unknown>) => void;

export interface RoutineRecord {
  id: number;
  owner_id: string;
  name: string;
  trigger_type: "daily" | "weekly" | "cron";
  trigger_time: string;
  cron_expr: string;
  timezone: string;
  actions: string[];
  enabled: boolean;
  last_run_at: string | null;
  last_status: string | null;
  created_at: string;
}

export interface CalendarEventRecord {
  id: number;
  owner_id: string;
  title: string;
  start_at: string;
  end_at: string | null;
  location: string | null;
  notes: string | null;
  source: "local" | "ics" | "caldav";
  external_uid: string | null;
  reminded_10m: boolean;
  created_at: string;
}

export interface NoteRecord {
  id: number;
  owner_id: string;
  title: string;
  content: string;
  tags: string[];
  created_at: string;
  updated_at: string;
}

export interface AlarmRecord {
  id: number;
  owner_id: string;
  label: string;
  fire_at: string;
  fire_at_ms: number;
  repeat_days: string[];
  status: "active" | "rang" | "snoozed" | "cancelled";
  created_at: string;
}

export interface FocusSessionRecord {
  id: number;
  owner_id: string;
  label: string;
  duration_minutes: number;
  started_at: string;
  ends_at: string;
  ends_at_ms: number;
  mute_non_urgent: boolean;
  status: "active" | "completed" | "cancelled";
}

export interface VoiceShortcutRecord {
  id: number;
  owner_id: string;
  trigger_phrase: string;
  normalized_trigger: string;
  actions: string[];
  enabled: boolean;
  created_at: string;
}

export interface SavedPhotoRecord {
  id: number;
  owner_id: string;
  filename: string;
  mime_type: string;
  description: string | null;
  size_bytes: number;
  created_at: string;
}

export interface HandoffMessageRecord {
  id: number;
  owner_id: string;
  role: "user" | "assistant";
  content: string;
  persona: string | null;
  device_id: string | null;
  created_at: string;
}

export interface EmergencyConfigRecord {
  owner_id: string;
  contact_label: string;
  ntfy_server: string;
  ntfy_topic: string;
  include_location: boolean;
  updated_at: string;
}

export interface EmailConfigSummary {
  configured: boolean;
  source: "database" | "env" | "none";
  host: string | null;
  port: number | null;
  user: string | null;
  tls: boolean;
  needs_reentry?: boolean;
}

export interface MusicTrack {
  id: string;
  title: string;
  artist: string;
  source: "audius" | "radio" | "youtube";
  stream_url: string | null;
  embed_url: string | null;
  duration_sec?: number;
  artwork_url?: string | null;
}

export interface VideoItem {
  id: string;
  title: string;
  creator: string;
  source: "archive" | "youtube";
  stream_url: string | null;
  embed_url: string | null;
  page_url?: string | null;
  duration_sec?: number;
  thumbnail_url?: string | null;
  relevance_score?: number;
}

export interface SuiteRouteEntry {
  id: string;
  label: string;
  endpoint: string;
  note: string;
}

export const SUITE_ROUTE_CATALOG: readonly SuiteRouteEntry[] = [
  { id: "routines", label: "Routines & automations", endpoint: "/api/suite/routines", note: "scheduled triggers" },
  { id: "checkin", label: "Proactive check-in", endpoint: "/api/suite/checkin", note: "toggleable daily summary" },
  { id: "calendar", label: "Calendar", endpoint: "/api/suite/calendar", note: "ICS/CalDAV + 10m alert" },
  { id: "email", label: "Email reader", endpoint: "/api/suite/email/unread", note: "IMAP unread/read/summarize (requires IMAP config)" },
  { id: "news", label: "News briefing", endpoint: "/api/suite/news", note: "no-key RSS by topic" },
  { id: "weather", label: "Weather briefing", endpoint: "/api/suite/weather", note: "fuzzy geocoding + fallback + place context" },
  { id: "music", label: "In-app Music player", endpoint: "/api/suite/music/search", note: "Audius + Radio Browser 4-step audio stream fallback" },
  { id: "video", label: "In-app Video player", endpoint: "/api/suite/video/search", note: "title-ranked playable streams, fullscreen & mutual pause" },
  { id: "translate", label: "Translate", endpoint: "/api/suite/translate", note: "spoken output" },
  { id: "convert", label: "Unit & currency conversion", endpoint: "/api/suite/convert", note: "local units + cached rates" },
  { id: "notes", label: "Notes", endpoint: "/api/suite/notes", note: "single source of truth, monotonic IDs" },
  { id: "alarms", label: "Alarms", endpoint: "/api/suite/alarms", note: "snooze + ring" },
  { id: "photos", label: "Camera photos", endpoint: "/api/suite/photos", note: "local capture & storage" },
  { id: "navigate", label: "Navigation", endpoint: "/api/suite/navigate", note: "OpenStreetMap / OSRM routing" },
  { id: "focus", label: "Focus mode", endpoint: "/api/suite/focus", note: "timed alert muting" },
  { id: "handoff", label: "Multi-device handoff", endpoint: "/api/suite/handoff", note: "shared owner history" },
  { id: "shortcuts", label: "Voice shortcuts", endpoint: "/api/suite/shortcuts", note: "custom trigger chains" },
  { id: "emergency", label: "Emergency SOS", endpoint: "/api/suite/emergency/sos", note: "ntfy alert, confirmation gated" },
] as const;

export interface SuiteMongoMirrorAdapter {
  isConnected(): boolean;
  upsertSuiteDoc(collectionName: string, key: string, doc: Record<string, unknown>): Promise<boolean>;
  deleteSuiteDoc(collectionName: string, key: string): Promise<boolean>;
  readSuiteCollection(collectionName: string): Promise<Array<Record<string, unknown>>>;
  setMongoSequenceFloor(counterName: string, floor: number): Promise<void>;
  readAllMongoCounters(): Promise<Record<string, number>>;
}

export interface SuiteBackupSnapshot {
  version: 1;
  exported_at: string;
  sequences: Record<string, number>;
  tables: Record<string, Array<Record<string, unknown>>>;
}

export interface NewsHeadline {
  title: string;
  link: string;
  source: string;
  topic: string;
  published_at: string | null;
  summary: string;
}

export interface WeatherForecastResult {
  status: "success" | "error";
  city: string;
  timezone: string;
  provider: string;
  current: {
    temperature_c: number;
    apparent_temperature_c?: number;
    humidity_pct?: number;
    wind_kmh?: number;
    condition: string;
    observed_at: string;
  } | null;
  today: {
    date: string;
    min_c: number;
    max_c: number;
    rain_prob_pct?: number;
    condition: string;
  } | null;
  tomorrow: {
    date: string;
    min_c: number;
    max_c: number;
    rain_prob_pct?: number;
    condition: string;
  } | null;
  summary: string;
  error?: string;
}

export interface NavigationRouteResult {
  status: "success" | "error";
  origin_label: string;
  destination_label: string;
  distance_km: number;
  duration_minutes: number;
  profile: "driving" | "walking" | "cycling";
  steps: string[];
  osm_url: string;
  origin_coords?: { lat: number; lon: number };
  destination_coords?: { lat: number; lon: number };
  error?: string;
}

export interface LocalAssistantSuiteOptions {
  stateDir: string;
  dbPath?: string;
  taskStore: TaskStore;
  reminderStore: ReminderStore;
  broadcastSse?: SuiteBroadcastFn;
  onRoutineTrigger?: (routine: RoutineRecord, action: string) => Promise<void>;
  enableScheduler?: boolean;
  defaultTimezone?: string;
  fetchImpl?: typeof fetch;
}

const WMO_CODES: Record<number, string> = {
  0: "Clear sky",
  1: "Mainly clear",
  2: "Partly cloudy",
  3: "Overcast",
  45: "Fog",
  48: "Rime fog",
  51: "Light drizzle",
  53: "Moderate drizzle",
  55: "Dense drizzle",
  61: "Light rain",
  63: "Moderate rain",
  65: "Heavy rain",
  71: "Light snow",
  73: "Moderate snow",
  75: "Heavy snow",
  80: "Light rain showers",
  81: "Moderate rain showers",
  82: "Violent rain showers",
  95: "Thunderstorm",
  96: "Thunderstorm with hail",
  99: "Severe thunderstorm with hail",
};

const RSS_TOPIC_FEEDS: Record<string, Array<{ name: string; url: string }>> = {
  world: [
    { name: "BBC World", url: "https://feeds.bbci.co.uk/news/world/rss.xml" },
    { name: "NPR World", url: "https://feeds.npr.org/1004/rss.xml" },
  ],
  tech: [
    { name: "BBC Technology", url: "https://feeds.bbci.co.uk/news/technology/rss.xml" },
    { name: "Ars Technica", url: "https://feeds.arstechnica.com/arstechnica/index" },
  ],
  science: [
    { name: "BBC Science", url: "https://feeds.bbci.co.uk/news/science_and_environment/rss.xml" },
  ],
  business: [
    { name: "BBC Business", url: "https://feeds.bbci.co.uk/news/business/rss.xml" },
  ],
  nigeria: [
    { name: "BBC Africa", url: "https://feeds.bbci.co.uk/news/world/africa/rss.xml" },
  ],
  sports: [
    { name: "BBC Sport", url: "https://feeds.bbci.co.uk/sport/rss.xml" },
  ],
};

const LANG_NAME_TO_CODE: Record<string, { code: string; bcp47: string; label: string }> = {
  english: { code: "en", bcp47: "en-US", label: "English" },
  en: { code: "en", bcp47: "en-US", label: "English" },
  spanish: { code: "es", bcp47: "es-ES", label: "Spanish" },
  es: { code: "es", bcp47: "es-ES", label: "Spanish" },
  french: { code: "fr", bcp47: "fr-FR", label: "French" },
  fr: { code: "fr", bcp47: "fr-FR", label: "French" },
  german: { code: "de", bcp47: "de-DE", label: "German" },
  de: { code: "de", bcp47: "de-DE", label: "German" },
  portuguese: { code: "pt", bcp47: "pt-PT", label: "Portuguese" },
  pt: { code: "pt", bcp47: "pt-PT", label: "Portuguese" },
  italian: { code: "it", bcp47: "it-IT", label: "Italian" },
  it: { code: "it", bcp47: "it-IT", label: "Italian" },
  arabic: { code: "ar", bcp47: "ar-SA", label: "Arabic" },
  ar: { code: "ar", bcp47: "ar-SA", label: "Arabic" },
  chinese: { code: "zh", bcp47: "zh-CN", label: "Chinese" },
  mandarin: { code: "zh", bcp47: "zh-CN", label: "Chinese" },
  zh: { code: "zh", bcp47: "zh-CN", label: "Chinese" },
  japanese: { code: "ja", bcp47: "ja-JP", label: "Japanese" },
  ja: { code: "ja", bcp47: "ja-JP", label: "Japanese" },
  korean: { code: "ko", bcp47: "ko-KR", label: "Korean" },
  ko: { code: "ko", bcp47: "ko-KR", label: "Korean" },
  hindi: { code: "hi", bcp47: "hi-IN", label: "Hindi" },
  hi: { code: "hi", bcp47: "hi-IN", label: "Hindi" },
  russian: { code: "ru", bcp47: "ru-RU", label: "Russian" },
  ru: { code: "ru", bcp47: "ru-RU", label: "Russian" },
  dutch: { code: "nl", bcp47: "nl-NL", label: "Dutch" },
  nl: { code: "nl", bcp47: "nl-NL", label: "Dutch" },
  turkish: { code: "tr", bcp47: "tr-TR", label: "Turkish" },
  tr: { code: "tr", bcp47: "tr-TR", label: "Turkish" },
  swahili: { code: "sw", bcp47: "sw-KE", label: "Swahili" },
  sw: { code: "sw", bcp47: "sw-KE", label: "Swahili" },
  yoruba: { code: "yo", bcp47: "yo-NG", label: "Yoruba" },
  yo: { code: "yo", bcp47: "yo-NG", label: "Yoruba" },
  igbo: { code: "ig", bcp47: "ig-NG", label: "Igbo" },
  ig: { code: "ig", bcp47: "ig-NG", label: "Igbo" },
  hausa: { code: "ha", bcp47: "ha-NG", label: "Hausa" },
  ha: { code: "ha", bcp47: "ha-NG", label: "Hausa" },
};

const UNIT_DEFS: Record<string, { category: string; toBase: number; label: string }> = {
  mm: { category: "length", toBase: 0.001, label: "mm" },
  millimeter: { category: "length", toBase: 0.001, label: "mm" },
  millimeters: { category: "length", toBase: 0.001, label: "mm" },
  cm: { category: "length", toBase: 0.01, label: "cm" },
  centimeter: { category: "length", toBase: 0.01, label: "cm" },
  centimeters: { category: "length", toBase: 0.01, label: "cm" },
  m: { category: "length", toBase: 1, label: "m" },
  meter: { category: "length", toBase: 1, label: "m" },
  meters: { category: "length", toBase: 1, label: "m" },
  metre: { category: "length", toBase: 1, label: "m" },
  metres: { category: "length", toBase: 1, label: "m" },
  km: { category: "length", toBase: 1000, label: "km" },
  kilometer: { category: "length", toBase: 1000, label: "km" },
  kilometers: { category: "length", toBase: 1000, label: "km" },
  kilometre: { category: "length", toBase: 1000, label: "km" },
  kilometres: { category: "length", toBase: 1000, label: "km" },
  in: { category: "length", toBase: 0.0254, label: "in" },
  inch: { category: "length", toBase: 0.0254, label: "in" },
  inches: { category: "length", toBase: 0.0254, label: "in" },
  ft: { category: "length", toBase: 0.3048, label: "ft" },
  foot: { category: "length", toBase: 0.3048, label: "ft" },
  feet: { category: "length", toBase: 0.3048, label: "ft" },
  yd: { category: "length", toBase: 0.9144, label: "yd" },
  yard: { category: "length", toBase: 0.9144, label: "yd" },
  yards: { category: "length", toBase: 0.9144, label: "yd" },
  mi: { category: "length", toBase: 1609.344, label: "mi" },
  mile: { category: "length", toBase: 1609.344, label: "mi" },
  miles: { category: "length", toBase: 1609.344, label: "mi" },

  mg: { category: "mass", toBase: 0.000001, label: "mg" },
  g: { category: "mass", toBase: 0.001, label: "g" },
  gram: { category: "mass", toBase: 0.001, label: "g" },
  grams: { category: "mass", toBase: 0.001, label: "g" },
  kg: { category: "mass", toBase: 1, label: "kg" },
  kilogram: { category: "mass", toBase: 1, label: "kg" },
  kilograms: { category: "mass", toBase: 1, label: "kg" },
  oz: { category: "mass", toBase: 0.028349523125, label: "oz" },
  ounce: { category: "mass", toBase: 0.028349523125, label: "oz" },
  ounces: { category: "mass", toBase: 0.028349523125, label: "oz" },
  lb: { category: "mass", toBase: 0.45359237, label: "lb" },
  lbs: { category: "mass", toBase: 0.45359237, label: "lb" },
  pound: { category: "mass", toBase: 0.45359237, label: "lb" },
  pounds: { category: "mass", toBase: 0.45359237, label: "lb" },
  tonne: { category: "mass", toBase: 1000, label: "t" },
  tonnes: { category: "mass", toBase: 1000, label: "t" },

  ml: { category: "volume", toBase: 0.001, label: "mL" },
  l: { category: "volume", toBase: 1, label: "L" },
  liter: { category: "volume", toBase: 1, label: "L" },
  liters: { category: "volume", toBase: 1, label: "L" },
  litre: { category: "volume", toBase: 1, label: "L" },
  litres: { category: "volume", toBase: 1, label: "L" },
  cup: { category: "volume", toBase: 0.2365882365, label: "cup" },
  cups: { category: "volume", toBase: 0.2365882365, label: "cup" },
  gal: { category: "volume", toBase: 3.785411784, label: "gal" },
  gallon: { category: "volume", toBase: 3.785411784, label: "gal" },
  gallons: { category: "volume", toBase: 3.785411784, label: "gal" },

  b: { category: "data", toBase: 1, label: "B" },
  byte: { category: "data", toBase: 1, label: "B" },
  bytes: { category: "data", toBase: 1, label: "B" },
  kb: { category: "data", toBase: 1024, label: "KB" },
  mb: { category: "data", toBase: 1024 ** 2, label: "MB" },
  gb: { category: "data", toBase: 1024 ** 3, label: "GB" },
  tb: { category: "data", toBase: 1024 ** 4, label: "TB" },

  "m/s": { category: "speed", toBase: 1, label: "m/s" },
  "km/h": { category: "speed", toBase: 1 / 3.6, label: "km/h" },
  kph: { category: "speed", toBase: 1 / 3.6, label: "km/h" },
  kmh: { category: "speed", toBase: 1 / 3.6, label: "km/h" },
  mph: { category: "speed", toBase: 0.44704, label: "mph" },
  knot: { category: "speed", toBase: 0.514444, label: "knots" },
  knots: { category: "speed", toBase: 0.514444, label: "knots" },

  s: { category: "time", toBase: 1, label: "s" },
  sec: { category: "time", toBase: 1, label: "s" },
  second: { category: "time", toBase: 1, label: "s" },
  seconds: { category: "time", toBase: 1, label: "s" },
  min: { category: "time", toBase: 60, label: "min" },
  minute: { category: "time", toBase: 60, label: "min" },
  minutes: { category: "time", toBase: 60, label: "min" },
  hr: { category: "time", toBase: 3600, label: "h" },
  hrs: { category: "time", toBase: 3600, label: "h" },
  hour: { category: "time", toBase: 3600, label: "h" },
  hours: { category: "time", toBase: 3600, label: "h" },
  day: { category: "time", toBase: 86400, label: "d" },
  days: { category: "time", toBase: 86400, label: "d" },

  sqm: { category: "area", toBase: 1, label: "m²" },
  sqft: { category: "area", toBase: 0.09290304, label: "ft²" },
  acre: { category: "area", toBase: 4046.8564224, label: "acres" },
  acres: { category: "area", toBase: 4046.8564224, label: "acres" },
  hectare: { category: "area", toBase: 10000, label: "ha" },
  hectares: { category: "area", toBase: 10000, label: "ha" },
};

const TEMP_ALIAS: Record<string, "C" | "F" | "K"> = {
  c: "C",
  celsius: "C",
  centigrade: "C",
  f: "F",
  fahrenheit: "F",
  k: "K",
  kelvin: "K",
};

const CURRENCY_CODES = new Set([
  "USD", "EUR", "GBP", "NGN", "JPY", "CNY", "CAD", "AUD", "CHF", "INR",
  "ZAR", "GHS", "KES", "EGP", "SAR", "AED", "BRL", "MXN", "KRW", "SEK",
  "NOK", "DKK", "PLN", "TRY", "SGD", "HKD", "NZD", "THB", "IDR", "PHP",
  "XOF", "XAF",
]);

function normalizeOwner(ownerId?: string): string {
  const clean = String(ownerId || "").trim().slice(0, 80);
  return clean || "primary";
}

function getLocalParts(date: Date, timeZone: string): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: string;
  dateStr: string;
  timeStr: string;
} {
  let safeTz = timeZone || "Africa/Lagos";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: safeTz });
  } catch {
    safeTz = "UTC";
  }
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: safeTz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
    hour12: false,
  }).formatToParts(date);
  const pick = (t: string) => parts.find((p) => p.type === t)?.value || "0";
  const hourRaw = Number(pick("hour"));
  const hour = hourRaw === 24 ? 0 : hourRaw;
  const minute = Number(pick("minute"));
  const year = Number(pick("year"));
  const month = Number(pick("month"));
  const day = Number(pick("day"));
  const dateStr = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  const timeStr = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
  return { year, month, day, hour, minute, weekday: pick("weekday").toLowerCase().slice(0, 3), dateStr, timeStr };
}

function parseClockTime(raw: string): { hour: number; minute: number } | null {
  const s = String(raw || "").trim().toLowerCase();
  const m = s.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/);
  if (!m) return null;
  let hour = Number(m[1]);
  const minute = m[2] ? Number(m[2]) : 0;
  const mer = m[3];
  if (minute < 0 || minute > 59) return null;
  if (mer === "am") {
    if (hour < 1 || hour > 12) return null;
    if (hour === 12) hour = 0;
  } else if (mer === "pm") {
    if (hour < 1 || hour > 12) return null;
    if (hour !== 12) hour += 12;
  } else if (hour < 0 || hour > 23) {
    return null;
  }
  return { hour, minute };
}

function parseDateTimeNatural(raw: string, now = new Date()): Date | null {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return null;
  const direct = Date.parse(trimmed);
  if (Number.isFinite(direct) && /\d{4}-\d{2}-\d{2}/.test(trimmed)) {
    return new Date(direct);
  }
  const lower = trimmed.toLowerCase();
  const base = new Date(now.getTime());
  let dayOffset = 0;
  if (/\bday\s+after\s+tomorrow\b/.test(lower)) dayOffset = 2;
  else if (/\btomorrow\b/.test(lower)) dayOffset = 1;
  else if (/\btoday\b/.test(lower)) dayOffset = 0;
  else {
    const weekdayNames = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
    for (let i = 0; i < weekdayNames.length; i++) {
      if (new RegExp(`\\b${weekdayNames[i]}\\b`).test(lower)) {
        const diff = (i - base.getDay() + 7) % 7;
        dayOffset = diff === 0 ? 7 : diff;
        break;
      }
    }
  }
  const isoDayMatch = lower.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (isoDayMatch) {
    base.setFullYear(Number(isoDayMatch[1]), Number(isoDayMatch[2]) - 1, Number(isoDayMatch[3]));
    dayOffset = 0;
  } else if (dayOffset > 0) {
    base.setDate(base.getDate() + dayOffset);
  }

  const timeMatch = lower.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b|\b(\d{1,2}):(\d{2})\b/);
  if (timeMatch) {
    let hour = Number(timeMatch[1] ?? timeMatch[4]);
    const minute = Number(timeMatch[2] ?? timeMatch[5] ?? 0);
    const mer = timeMatch[3];
    if (mer === "am" && hour === 12) hour = 0;
    if (mer === "pm" && hour < 12) hour += 12;
    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
      base.setHours(hour, minute, 0, 0);
      if (dayOffset === 0 && !isoDayMatch && !/\btoday\b/.test(lower) && base.getTime() <= now.getTime()) {
        base.setDate(base.getDate() + 1);
      }
      return base;
    }
  }
  if (dayOffset > 0 || isoDayMatch) {
    base.setHours(9, 0, 0, 0);
    return base;
  }
  return null;
}

function unescapeIcsText(val: string): string {
  return val.replace(/\\n/g, "\n").replace(/\\,/g, ",").replace(/\\;/g, ";").replace(/\\\\/g, "\\").trim();
}

function parseIcsDate(val: string): string | null {
  const clean = String(val || "").replace(/\r/g, "").trim();
  const m = clean.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/);
  if (!m) return null;
  const [, y, mo, d, h = "09", mi = "00", s = "00", z] = m;
  if (z === "Z") return `${y}-${mo}-${d}T${h}:${mi}:${s}.000Z`;
  return new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s)).toISOString();
}

function isDisallowedImapHost(host: string): boolean {
  const h = String(host || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!h || h === "localhost" || h.endsWith(".local") || h.endsWith(".internal")) return true;
  if (h === "::1" || h === "0.0.0.0" || h.startsWith("127.") || h.startsWith("10.") || h.startsWith("169.254.") || h.startsWith("192.168.")) return true;
  const m172 = h.match(/^172\.(\d{1,3})\./);
  if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return true;
  return false;
}

function toIcsUtc(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return new Date().toISOString().replace(/[-:]/g, "").slice(0, 15) + "Z";
  return d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

function escapeIcsText(val: string): string {
  return String(val || "").replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
}

function stripHtmlTags(raw: string): string {
  return String(raw || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractiveSummarize(text: string, maxSentences = 3): string {
  const clean = stripHtmlTags(text);
  if (!clean) return "No readable body content.";
  const sentences = clean
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 15);
  if (sentences.length === 0) return clean.slice(0, 320);
  if (sentences.length <= maxSentences) return sentences.join(" ");
  return sentences.slice(0, maxSentences).join(" ");
}

function normalizeTriggerPhrase(phrase: string): string {
  return String(phrase || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export class LocalAssistantSuite {
  private readonly db: Database.Database;
  private readonly taskStore: TaskStore;
  private readonly reminderStore: ReminderStore;
  private readonly broadcastSse: SuiteBroadcastFn;
  private readonly onRoutineTrigger?: (routine: RoutineRecord, action: string) => Promise<void>;
  private readonly defaultTimezone: string;
  private readonly fetchImpl: typeof fetch;
  private readonly photosDir: string;
  private readonly vaultKey: Buffer;
  private readonly pendingEmergencyTokens = new Map<
    string,
    { owner_id: string; message: string; location: { lat: number; lon: number } | null; expiresAt: number }
  >();
  private readonly pendingEmailSendTokens = new Map<
    string,
    { owner_id: string; to: string; subject: string; body: string; expiresAt: number }
  >();
  private tickTask: ScheduledTask | null = null;
  private tickInterval: NodeJS.Timeout | null = null;
  private closed = false;
  private mongoMirror: SuiteMongoMirrorAdapter | null = null;

  attachMongoMirror(adapter: SuiteMongoMirrorAdapter | null): void {
    this.mongoMirror = adapter;
  }

  private mirrorUpsert(table: string, key: string, row: Record<string, unknown> | undefined): void {
    if (!this.mongoMirror || !row) return;
    void this.mongoMirror.upsertSuiteDoc(`suite_${table}`, key, row).catch(() => {});
    if (typeof row.id === "number" && Number.isFinite(row.id) && row.id > 0) {
      void this.mongoMirror.setMongoSequenceFloor(`suite_${table}`, row.id).catch(() => {});
    }
  }

  private mirrorDelete(table: string, key: string): void {
    if (!this.mongoMirror) return;
    void this.mongoMirror.deleteSuiteDoc(`suite_${table}`, key).catch(() => {});
  }

  constructor(options: LocalAssistantSuiteOptions) {
    fs.mkdirSync(options.stateDir, { recursive: true });
    this.photosDir = path.join(options.stateDir, "photos");
    fs.mkdirSync(this.photosDir, { recursive: true });

    const resolvedPath = options.dbPath || path.join(options.stateDir, "assistant_suite.db");
    fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
    this.db = new Database(resolvedPath);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("foreign_keys = ON");

    this.taskStore = options.taskStore;
    this.reminderStore = options.reminderStore;
    this.broadcastSse = options.broadcastSse || (() => {});
    this.onRoutineTrigger = options.onRoutineTrigger;
    this.defaultTimezone = options.defaultTimezone || "Africa/Lagos";
    this.fetchImpl = options.fetchImpl || fetch;

    const secretSeed =
      process.env.MINDSCAPE_VAULT_KEY?.trim() ||
      process.env.VAULT_PASSPHRASE?.trim() ||
      crypto.randomBytes(32).toString("hex");
    this.vaultKey = crypto.createHash("sha256").update(secretSeed).digest();

    this.initSchema();

    if (options.enableScheduler) {
      this.startScheduler();
    }
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS assistant_settings (
        owner_id TEXT NOT NULL,
        key TEXT NOT NULL,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (owner_id, key)
      );
      CREATE TABLE IF NOT EXISTS routines (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        owner_id TEXT NOT NULL,
        name TEXT NOT NULL,
        trigger_type TEXT NOT NULL,
        trigger_time TEXT NOT NULL,
        cron_expr TEXT NOT NULL,
        timezone TEXT NOT NULL,
        actions_json TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        last_run_at TEXT,
        last_status TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS calendar_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        owner_id TEXT NOT NULL,
        title TEXT NOT NULL,
        start_at TEXT NOT NULL,
        end_at TEXT,
        location TEXT,
        notes TEXT,
        source TEXT NOT NULL DEFAULT 'local',
        external_uid TEXT,
        reminded_10m INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS notes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        owner_id TEXT NOT NULL,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        tags_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS alarms (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        owner_id TEXT NOT NULL,
        label TEXT NOT NULL,
        fire_at TEXT NOT NULL,
        fire_at_ms INTEGER NOT NULL,
        repeat_days_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'active',
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS focus_sessions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        owner_id TEXT NOT NULL,
        label TEXT NOT NULL,
        duration_minutes INTEGER NOT NULL,
        started_at TEXT NOT NULL,
        ends_at TEXT NOT NULL,
        ends_at_ms INTEGER NOT NULL,
        mute_non_urgent INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'active'
      );
      CREATE TABLE IF NOT EXISTS voice_shortcuts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        owner_id TEXT NOT NULL,
        trigger_phrase TEXT NOT NULL,
        normalized_trigger TEXT NOT NULL,
        actions_json TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        UNIQUE (owner_id, normalized_trigger)
      );
      CREATE TABLE IF NOT EXISTS photos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        owner_id TEXT NOT NULL,
        filename TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        description TEXT,
        size_bytes INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS conversation_handoff (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        owner_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        persona TEXT,
        device_id TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS emergency_config (
        owner_id TEXT PRIMARY KEY,
        contact_label TEXT NOT NULL,
        ntfy_server TEXT NOT NULL,
        ntfy_topic TEXT NOT NULL,
        include_location INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS email_config (
        owner_id TEXT PRIMARY KEY,
        host TEXT NOT NULL,
        port INTEGER NOT NULL,
        user_email TEXT NOT NULL,
        pass_enc TEXT NOT NULL,
        tls INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS currency_rates (
        base_code TEXT PRIMARY KEY,
        rates_json TEXT NOT NULL,
        source TEXT NOT NULL,
        fetched_at TEXT NOT NULL,
        fetched_at_ms INTEGER NOT NULL
      );
    `);
    this.enforceMonotonicSequences();
  }

  private enforceMonotonicSequences(): void {
    const seqTables = [
      "routines",
      "calendar_events",
      "notes",
      "alarms",
      "focus_sessions",
      "voice_shortcuts",
      "photos",
      "conversation_handoff",
    ];
    for (const tbl of seqTables) {
      try {
        const maxRow = this.db.prepare(`SELECT COALESCE(MAX(id), 0) AS max_id FROM ${tbl}`).get() as { max_id: number } | undefined;
        const maxId = Number(maxRow?.max_id || 0);
        if (maxId <= 0) continue;
        const seqRow = this.db.prepare("SELECT seq FROM sqlite_sequence WHERE name = ?").get(tbl) as { seq: number } | undefined;
        if (!seqRow) {
          this.db.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)").run(tbl, maxId);
        } else if (Number(seqRow.seq) < maxId) {
          this.db.prepare("UPDATE sqlite_sequence SET seq = ? WHERE name = ?").run(maxId, tbl);
        }
      } catch {
        // ignore if sqlite_sequence is unavailable
      }
    }
  }

  private encryptSecret(plain: string): string {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", this.vaultKey, iv);
    const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${iv.toString("base64")}:${tag.toString("base64")}:${enc.toString("base64")}`;
  }

  private decryptSecret(blob: string): string | null {
    try {
      const [ivB64, tagB64, encB64] = String(blob || "").split(":");
      if (!ivB64 || !tagB64 || !encB64) return null;
      const decipher = crypto.createDecipheriv("aes-256-gcm", this.vaultKey, Buffer.from(ivB64, "base64"));
      decipher.setAuthTag(Buffer.from(tagB64, "base64"));
      const dec = Buffer.concat([decipher.update(Buffer.from(encB64, "base64")), decipher.final()]);
      return dec.toString("utf8");
    } catch {
      return null;
    }
  }

  private getSetting<T>(ownerId: string, key: string, fallback: T): T {
    const row = this.db
      .prepare("SELECT value_json FROM assistant_settings WHERE owner_id = ? AND key = ?")
      .get(normalizeOwner(ownerId), key) as { value_json: string } | undefined;
    if (!row) return fallback;
    try {
      return JSON.parse(row.value_json) as T;
    } catch {
      return fallback;
    }
  }

  private setSetting(ownerId: string, key: string, value: unknown): void {
    const owner = normalizeOwner(ownerId);
    const valueJson = JSON.stringify(value);
    const updatedAt = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO assistant_settings (owner_id, key, value_json, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(owner_id, key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
      )
      .run(owner, key, valueJson, updatedAt);
    this.mirrorUpsert("assistant_settings", `${owner}::${key}`, { owner_id: owner, key, value_json: valueJson, updated_at: updatedAt });
  }

  getLastWeatherCity(ownerId?: string): string | null {
    const val = this.getSetting<string>(normalizeOwner(ownerId), "last_weather_city", "");
    return typeof val === "string" && val.trim() ? val.trim() : null;
  }

  setLastWeatherCity(ownerId: string | undefined, city: string): void {
    const clean = String(city || "").trim();
    if (!clean) return;
    this.setSetting(normalizeOwner(ownerId), "last_weather_city", clean.slice(0, 120));
  }

  startScheduler(): void {
    if (this.tickTask || this.closed) return;
    this.tickTask = cron.schedule("* * * * *", () => {
      void this.runTick(new Date());
    });
    this.tickInterval = setInterval(() => {
      void this.runFastTick(new Date());
    }, 5_000);
    this.tickInterval.unref?.();
    // Run an immediate catch-up tick shortly after startup for missed routines/alarms
    void this.runTick(new Date());
  }

  stopScheduler(): void {
    this.closed = true;
    if (this.tickTask) {
      this.tickTask.stop();
      this.tickTask = null;
    }
    if (this.tickInterval) {
      clearInterval(this.tickInterval);
      this.tickInterval = null;
    }
  }

  close(): void {
    this.stopScheduler();
    try {
      this.db.close();
    } catch {
      // ignore
    }
  }

  async runFastTick(now = new Date()): Promise<void> {
    if (this.closed) return;
    const nowMs = now.getTime();
    const activeAlarms = this.db
      .prepare("SELECT * FROM alarms WHERE status IN ('active', 'snoozed') AND fire_at_ms <= ?")
      .all(nowMs) as Array<Record<string, unknown>>;
    for (const row of activeAlarms) {
      const id = Number(row.id);
      const ownerId = String(row.owner_id);
      const label = String(row.label);
      const repeatDays = this.safeJsonArray(String(row.repeat_days_json || "[]"));
      if (repeatDays.length > 0) {
        const nextMs = nowMs + 24 * 60 * 60 * 1000;
        this.db
          .prepare("UPDATE alarms SET fire_at = ?, fire_at_ms = ?, status = 'active' WHERE id = ?")
          .run(new Date(nextMs).toISOString(), nextMs, id);
      } else {
        this.db.prepare("UPDATE alarms SET status = 'rang' WHERE id = ?").run(id);
      }
      this.broadcastSse("alarm_ring", {
        alarm_id: id,
        owner_id: ownerId,
        label,
        fired_at: now.toISOString(),
        sound: true,
        vibrate: true,
        speak: `Alarm: ${label}`,
      });
    }

    const doneFocus = this.db
      .prepare("SELECT * FROM focus_sessions WHERE status = 'active' AND ends_at_ms <= ?")
      .all(nowMs) as Array<Record<string, unknown>>;
    for (const row of doneFocus) {
      const id = Number(row.id);
      const ownerId = String(row.owner_id);
      const label = String(row.label);
      this.db.prepare("UPDATE focus_sessions SET status = 'completed' WHERE id = ?").run(id);
      this.broadcastSse("focus_complete", {
        session_id: id,
        owner_id: ownerId,
        label,
        completed_at: now.toISOString(),
        speak: `Focus session complete: ${label}. Nice work.`,
      });
    }
  }

  async runTick(now = new Date()): Promise<void> {
    if (this.closed) return;
    await this.runFastTick(now);

    // 1. Evaluate due routines (including missed catch-up within the same day)
    const routines = this.db
      .prepare("SELECT * FROM routines WHERE enabled = 1")
      .all() as Array<Record<string, unknown>>;
    for (const row of routines) {
      const rec = this.mapRoutine(row);
      const local = getLocalParts(now, rec.timezone);
      const clock = parseClockTime(rec.trigger_time);
      if (!clock) continue;
      const lastDate = rec.last_run_at ? getLocalParts(new Date(rec.last_run_at), rec.timezone).dateStr : null;
      if (lastDate === local.dateStr) continue;
      const currentMinutes = local.hour * 60 + local.minute;
      const targetMinutes = clock.hour * 60 + clock.minute;
      if (currentMinutes >= targetMinutes && currentMinutes - targetMinutes <= 180) {
        const isMuted = this.isFocusMutingActive(rec.owner_id, now);
        if (isMuted) continue;
        this.db
          .prepare("UPDATE routines SET last_run_at = ?, last_status = ? WHERE id = ?")
          .run(now.toISOString(), "triggered", rec.id);
        this.broadcastSse("routine_trigger", {
          routine_id: rec.id,
          owner_id: rec.owner_id,
          name: rec.name,
          actions: rec.actions,
          triggered_at: now.toISOString(),
        });
        if (this.onRoutineTrigger) {
          for (const act of rec.actions) {
            try {
              await this.onRoutineTrigger(rec, act);
            } catch {
              this.db
                .prepare("UPDATE routines SET last_status = ? WHERE id = ?")
                .run("action_error", rec.id);
            }
          }
        }
      }
    }

    // 2. 10-minute-before calendar reminders
    const soonWindow = new Date(now.getTime() + 10 * 60 * 1000).toISOString();
    const upcomingEvents = this.db
      .prepare(
        "SELECT * FROM calendar_events WHERE reminded_10m = 0 AND start_at > ? AND start_at <= ?"
      )
      .all(now.toISOString(), soonWindow) as Array<Record<string, unknown>>;
    for (const row of upcomingEvents) {
      const ev = this.mapCalendarEvent(row);
      this.db.prepare("UPDATE calendar_events SET reminded_10m = 1 WHERE id = ?").run(ev.id);
      this.broadcastSse("calendar_reminder", {
        event_id: ev.id,
        owner_id: ev.owner_id,
        title: ev.title,
        start_at: ev.start_at,
        location: ev.location,
        speak: `Upcoming event in 10 minutes: ${ev.title}.`,
      });
    }

    // 3. Proactive once-a-day check-in (suppressed during focus mode)
    const settingOwners = this.db
      .prepare("SELECT DISTINCT owner_id FROM assistant_settings")
      .all() as Array<{ owner_id: string }>;
    const owners = new Set<string>(["primary", ...settingOwners.map((r) => r.owner_id)]);
    for (const ownerId of owners) {
      const cfg = this.getCheckInConfig(ownerId);
      if (!cfg.enabled) continue;
      if (this.isFocusMutingActive(ownerId, now)) continue;
      const local = getLocalParts(now, cfg.timezone);
      if (cfg.last_checkin_date === local.dateStr) continue;
      const clock = parseClockTime(cfg.time);
      if (!clock) continue;
      if (local.hour * 60 + local.minute >= clock.hour * 60 + clock.minute) {
        this.emitProactiveCheckIn(ownerId, now, local.dateStr);
      }
    }
  }

  private safeJsonArray(raw: string): string[] {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.map((x) => String(x)) : [];
    } catch {
      return [];
    }
  }

  private mapRoutine(row: Record<string, unknown>): RoutineRecord {
    return {
      id: Number(row.id),
      owner_id: String(row.owner_id),
      name: String(row.name),
      trigger_type: (row.trigger_type as "daily" | "weekly" | "cron") || "daily",
      trigger_time: String(row.trigger_time),
      cron_expr: String(row.cron_expr),
      timezone: String(row.timezone || this.defaultTimezone),
      actions: this.safeJsonArray(String(row.actions_json || "[]")),
      enabled: Boolean(row.enabled),
      last_run_at: row.last_run_at ? String(row.last_run_at) : null,
      last_status: row.last_status ? String(row.last_status) : null,
      created_at: String(row.created_at),
    };
  }

  // ==================== 1. ROUTINES / AUTOMATIONS ====================
  createRoutine(input: {
    owner_id?: string;
    name: string;
    trigger_time: string;
    actions: string[];
    trigger_type?: "daily" | "weekly" | "cron";
    timezone?: string;
  }): RoutineRecord {
    const owner = normalizeOwner(input.owner_id);
    const clock = parseClockTime(input.trigger_time);
    if (!clock) throw new Error("Invalid trigger time. Use HH:MM or 12-hour format with am/pm.");
    const hh = String(clock.hour).padStart(2, "0");
    const mm = String(clock.minute).padStart(2, "0");
    const actions = input.actions.map((a) => String(a || "").trim()).filter(Boolean).slice(0, 10);
    if (actions.length === 0) throw new Error("At least one action is required for a routine.");
    const cleanName = String(input.name || "").trim().slice(0, 100) || `Routine ${hh}:${mm}`;
    const tz = String(input.timezone || this.defaultTimezone).trim() || this.defaultTimezone;
    const cronExpr = `${clock.minute} ${clock.hour} * * *`;
    const nowIso = new Date().toISOString();
    const res = this.db
      .prepare(
        `INSERT INTO routines (owner_id, name, trigger_type, trigger_time, cron_expr, timezone, actions_json, enabled, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`
      )
      .run(owner, cleanName, input.trigger_type || "daily", `${hh}:${mm}`, cronExpr, tz, JSON.stringify(actions), nowIso);
    const row = this.db.prepare("SELECT * FROM routines WHERE id = ?").get(res.lastInsertRowid) as Record<string, unknown>;
    this.mirrorUpsert("routines", String(row.id), row);
    return this.mapRoutine(row);
  }

  listRoutines(ownerId?: string): RoutineRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM routines WHERE owner_id = ? ORDER BY id ASC")
      .all(normalizeOwner(ownerId)) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapRoutine(r));
  }

  setRoutineEnabled(ownerId: string | undefined, id: number, enabled: boolean): RoutineRecord | null {
    const owner = normalizeOwner(ownerId);
    const info = this.db
      .prepare("UPDATE routines SET enabled = ? WHERE id = ? AND owner_id = ?")
      .run(enabled ? 1 : 0, id, owner);
    if (info.changes === 0) return null;
    const row = this.db.prepare("SELECT * FROM routines WHERE id = ?").get(id) as Record<string, unknown>;
    this.mirrorUpsert("routines", String(id), row);
    return this.mapRoutine(row);
  }

  deleteRoutine(ownerId: string | undefined, id: number): boolean {
    const info = this.db
      .prepare("DELETE FROM routines WHERE id = ? AND owner_id = ?")
      .run(id, normalizeOwner(ownerId));
    if (info.changes > 0) this.mirrorDelete("routines", String(id));
    return info.changes > 0;
  }

  // ==================== 2. PROACTIVE DAILY CHECK-IN ====================
  getCheckInConfig(ownerId?: string): {
    enabled: boolean;
    time: string;
    timezone: string;
    last_checkin_date: string | null;
  } {
    const owner = normalizeOwner(ownerId);
    return {
      enabled: this.getSetting<boolean>(owner, "checkin_enabled", true),
      time: this.getSetting<string>(owner, "checkin_time", "09:00"),
      timezone: this.getSetting<string>(owner, "checkin_timezone", this.defaultTimezone),
      last_checkin_date: this.getSetting<string | null>(owner, "checkin_last_date", null),
    };
  }

  setCheckInConfig(
    ownerId: string | undefined,
    patch: { enabled?: boolean; time?: string; timezone?: string }
  ): { enabled: boolean; time: string; timezone: string; last_checkin_date: string | null } {
    const owner = normalizeOwner(ownerId);
    if (typeof patch.enabled === "boolean") this.setSetting(owner, "checkin_enabled", patch.enabled);
    if (typeof patch.time === "string") {
      const clock = parseClockTime(patch.time);
      if (clock) {
        this.setSetting(owner, "checkin_time", `${String(clock.hour).padStart(2, "0")}:${String(clock.minute).padStart(2, "0")}`);
      }
    }
    if (typeof patch.timezone === "string" && patch.timezone.trim()) {
      this.setSetting(owner, "checkin_timezone", patch.timezone.trim());
    }
    return this.getCheckInConfig(owner);
  }

  buildCheckInMessage(ownerId?: string): {
    message: string;
    top_task: string | null;
    top_reminder: string | null;
  } {
    const pendingTasks = this.taskStore.listTasks("pending");
    const pendingReminders = this.reminderStore.listReminders("pending");
    const topTask = pendingTasks[0]?.title || null;
    const topReminder = pendingReminders[0]?.title || null;
    const parts = ["Daily check-in: what are you working on today?"];
    if (topTask) parts.push(`Top task: ${topTask}.`);
    if (topReminder) parts.push(`Top reminder: ${topReminder}.`);
    if (!topTask && !topReminder) parts.push("No pending tasks or reminders right now.");
    void ownerId;
    return { message: parts.join(" "), top_task: topTask, top_reminder: topReminder };
  }

  private emitProactiveCheckIn(ownerId: string, now: Date, localDateStr: string): void {
    this.setSetting(ownerId, "checkin_last_date", localDateStr);
    const payload = this.buildCheckInMessage(ownerId);
    this.broadcastSse("proactive_checkin", {
      owner_id: ownerId,
      date: localDateStr,
      triggered_at: now.toISOString(),
      ...payload,
    });
  }

  // ==================== 3. CALENDAR (LOCAL + ICS + CALDAV) ====================
  private mapCalendarEvent(row: Record<string, unknown>): CalendarEventRecord {
    return {
      id: Number(row.id),
      owner_id: String(row.owner_id),
      title: String(row.title),
      start_at: String(row.start_at),
      end_at: row.end_at ? String(row.end_at) : null,
      location: row.location ? String(row.location) : null,
      notes: row.notes ? String(row.notes) : null,
      source: (row.source as "local" | "ics" | "caldav") || "local",
      external_uid: row.external_uid ? String(row.external_uid) : null,
      reminded_10m: Boolean(row.reminded_10m),
      created_at: String(row.created_at),
    };
  }

  createCalendarEvent(input: {
    owner_id?: string;
    title: string;
    start_at: string;
    end_at?: string | null;
    location?: string | null;
    notes?: string | null;
    source?: "local" | "ics" | "caldav";
    external_uid?: string | null;
  }): CalendarEventRecord {
    const owner = normalizeOwner(input.owner_id);
    const title = String(input.title || "").trim().slice(0, 140);
    if (!title) throw new Error("Event title is required.");
    const parsedStart = parseDateTimeNatural(input.start_at);
    if (!parsedStart) throw new Error("Could not parse event start date/time.");
    const endIso = input.end_at ? parseDateTimeNatural(input.end_at)?.toISOString() || null : null;
    const nowIso = new Date().toISOString();
    const res = this.db
      .prepare(
        `INSERT INTO calendar_events (owner_id, title, start_at, end_at, location, notes, source, external_uid, reminded_10m, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
      )
      .run(
        owner,
        title,
        parsedStart.toISOString(),
        endIso,
        input.location ? String(input.location).trim().slice(0, 160) : null,
        input.notes ? String(input.notes).trim().slice(0, 1000) : null,
        input.source || "local",
        input.external_uid ? String(input.external_uid).slice(0, 160) : null,
        nowIso
      );
    const row = this.db.prepare("SELECT * FROM calendar_events WHERE id = ?").get(res.lastInsertRowid) as Record<string, unknown>;
    this.mirrorUpsert("calendar_events", String(row.id), row);
    return this.mapCalendarEvent(row);
  }

  listCalendarEvents(ownerId?: string, upcomingOnly = false): CalendarEventRecord[] {
    const owner = normalizeOwner(ownerId);
    const rows = upcomingOnly
      ? (this.db
          .prepare("SELECT * FROM calendar_events WHERE owner_id = ? AND start_at >= ? ORDER BY start_at ASC")
          .all(owner, new Date(Date.now() - 60 * 60 * 1000).toISOString()) as Array<Record<string, unknown>>)
      : (this.db
          .prepare("SELECT * FROM calendar_events WHERE owner_id = ? ORDER BY start_at ASC")
          .all(owner) as Array<Record<string, unknown>>);
    return rows.map((r) => this.mapCalendarEvent(r));
  }

  deleteCalendarEvent(ownerId: string | undefined, id: number): boolean {
    const info = this.db
      .prepare("DELETE FROM calendar_events WHERE id = ? AND owner_id = ?")
      .run(id, normalizeOwner(ownerId));
    if (info.changes > 0) this.mirrorDelete("calendar_events", String(id));
    return info.changes > 0;
  }

  importIcsText(ownerId: string | undefined, icsText: string, source: "ics" | "caldav" = "ics"): { imported: number; skipped: number } {
    const owner = normalizeOwner(ownerId);
    const unfolded = String(icsText || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\n[ \t]/g, "");
    const blocks = unfolded.split(/BEGIN:VEVENT/i).slice(1);
    let imported = 0;
    let skipped = 0;
    for (const block of blocks) {
      const body = block.split(/END:VEVENT/i)[0] || "";
      const field = (name: string): string | null => {
        const re = new RegExp(`^${name}(?:;[^:\n]*)?:(.*)$`, "im");
        const m = body.match(re);
        return m ? unescapeIcsText(m[1].replace(/\r/g, "")) : null;
      };
      const title = field("SUMMARY");
      const rawStart = field("DTSTART");
      const startIso = rawStart ? parseIcsDate(rawStart) : null;
      if (!title || !startIso) {
        skipped++;
        continue;
      }
      const uid = field("UID");
      if (uid) {
        const exists = this.db
          .prepare("SELECT id FROM calendar_events WHERE owner_id = ? AND external_uid = ?")
          .get(owner, uid);
        if (exists) {
          skipped++;
          continue;
        }
      }
      const rawEnd = field("DTEND");
      const endIso = rawEnd ? parseIcsDate(rawEnd) : null;
      this.createCalendarEvent({
        owner_id: owner,
        title,
        start_at: startIso,
        end_at: endIso,
        location: field("LOCATION"),
        notes: field("DESCRIPTION"),
        source,
        external_uid: uid,
      });
      imported++;
    }
    return { imported, skipped };
  }

  exportIcsText(ownerId?: string): string {
    const events = this.listCalendarEvents(ownerId, false);
    const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//VISION Mindscape//Local Calendar//EN"];
    for (const ev of events) {
      lines.push("BEGIN:VEVENT");
      lines.push(`UID:${ev.external_uid || `local-${ev.id}@vision-mindscape`}`);
      lines.push(`DTSTAMP:${toIcsUtc(ev.created_at)}`);
      lines.push(`DTSTART:${toIcsUtc(ev.start_at)}`);
      if (ev.end_at) lines.push(`DTEND:${toIcsUtc(ev.end_at)}`);
      lines.push(`SUMMARY:${escapeIcsText(ev.title)}`);
      if (ev.location) lines.push(`LOCATION:${escapeIcsText(ev.location)}`);
      if (ev.notes) lines.push(`DESCRIPTION:${escapeIcsText(ev.notes)}`);
      lines.push("END:VEVENT");
    }
    lines.push("END:VCALENDAR");
    return lines.join("\r\n");
  }

  async syncCalDavUrl(ownerId: string | undefined, caldavUrl: string): Promise<{ imported: number; skipped: number }> {
    let currentUrl = validateSafePublicUrl(caldavUrl).toString();
    let res: Response | null = null;
    for (let hops = 0; hops < 4; hops++) {
      res = await this.fetchImpl(currentUrl, {
        method: "GET",
        redirect: "manual",
        headers: { Accept: "text/calendar, application/xml;q=0.9, */*;q=0.8", "User-Agent": "VISION-Mindscape/1.0" },
        signal: AbortSignal.timeout(10_000),
      });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get("location");
        if (!loc) break;
        const resolvedNext = new URL(loc, currentUrl).toString();
        currentUrl = validateSafePublicUrl(resolvedNext).toString();
        continue;
      }
      break;
    }
    if (!res || !res.ok) throw new Error(`CalDAV/ICS fetch failed with HTTP ${res ? res.status : "error"}.`);
    const text = await res.text();
    return this.importIcsText(ownerId, text, "caldav");
  }

  // ==================== 4. EMAIL READER (IMAPFLOW + MAILPARSER) ====================
  saveEmailConfig(input: {
    owner_id?: string;
    host: string;
    port?: number;
    user: string;
    pass: string;
    tls?: boolean;
  }): EmailConfigSummary {
    const owner = normalizeOwner(input.owner_id);
    const host = String(input.host || "").trim();
    const user = String(input.user || "").trim();
    const pass = String(input.pass || "");
    const port = Math.max(1, Math.min(65535, Number(input.port || 993)));
    const tls = input.tls !== false;
    if (!host || !user || !pass) throw new Error("IMAP host, username, and password/app-password are required.");
    if (isDisallowedImapHost(host)) throw new Error("IMAP host must be a public mail server hostname (private/local hosts are blocked).");
    const updatedAt = new Date().toISOString();
    const passEnc = this.encryptSecret(pass);
    this.db
      .prepare(
        `INSERT INTO email_config (owner_id, host, port, user_email, pass_enc, tls, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(owner_id) DO UPDATE SET host=excluded.host, port=excluded.port, user_email=excluded.user_email, pass_enc=excluded.pass_enc, tls=excluded.tls, updated_at=excluded.updated_at`
      )
      .run(owner, host, port, user, passEnc, tls ? 1 : 0, updatedAt);
    this.mirrorUpsert("email_config", owner, { owner_id: owner, host, port, user_email: user, pass_enc: passEnc, tls: tls ? 1 : 0, updated_at: updatedAt });
    return this.getEmailConfigSummary(owner);
  }

  private resolveEmailCredentials(ownerId?: string): {
    source: "database" | "env";
    host: string;
    port: number;
    user: string;
    pass: string;
    tls: boolean;
  } | null {
    const owner = normalizeOwner(ownerId);
    const row = this.db.prepare("SELECT * FROM email_config WHERE owner_id = ?").get(owner) as Record<string, unknown> | undefined;
    if (row) {
      const pass = this.decryptSecret(String(row.pass_enc));
      const host = String(row.host);
      if (pass && !isDisallowedImapHost(host)) {
        return {
          source: "database",
          host,
          port: Number(row.port || 993),
          user: String(row.user_email),
          pass,
          tls: Boolean(row.tls),
        };
      }
    }
    const envHost = (process.env.IMAP_HOST || "").trim();
    const envUser = (process.env.IMAP_USER || "").trim();
    const envPass = process.env.IMAP_PASS || "";
    if (envHost && envUser && envPass && !isDisallowedImapHost(envHost)) {
      return {
        source: "env",
        host: envHost,
        port: Number(process.env.IMAP_PORT || 993),
        user: envUser,
        pass: envPass,
        tls: process.env.IMAP_TLS !== "false",
      };
    }
    return null;
  }

  getEmailConfigSummary(ownerId?: string): EmailConfigSummary {
    const owner = normalizeOwner(ownerId);
    const creds = this.resolveEmailCredentials(owner);
    if (!creds) {
      const row = this.db.prepare("SELECT host, port, user_email, tls FROM email_config WHERE owner_id = ?").get(owner) as Record<string, unknown> | undefined;
      if (row) {
        return {
          configured: false,
          source: "database",
          host: String(row.host),
          port: Number(row.port || 993),
          user: String(row.user_email),
          tls: Boolean(row.tls),
          needs_reentry: true,
        };
      }
      return { configured: false, source: "none", host: null, port: null, user: null, tls: true };
    }
    return {
      configured: true,
      source: creds.source,
      host: creds.host,
      port: creds.port,
      user: creds.user,
      tls: creds.tls,
    };
  }

  async listUnreadEmails(ownerId?: string, limit = 10): Promise<{
    configured: boolean;
    emails: Array<{ uid: number; from: string; subject: string; date: string | null }>;
    error?: string;
  }> {
    const creds = this.resolveEmailCredentials(ownerId);
    if (!creds) {
      const summary = this.getEmailConfigSummary(ownerId);
      return {
        configured: false,
        emails: [],
        error: summary.needs_reentry
          ? "Saved IMAP password could not be unlocked after restart (set MINDSCAPE_VAULT_KEY in Secrets to persist). Please re-enter your app password."
          : "IMAP inbox is not configured yet. Configure host, email, and app password in Assistant Suite.",
      };
    }
    const client = new ImapFlow({
      host: creds.host,
      port: creds.port,
      secure: creds.tls,
      auth: { user: creds.user, pass: creds.pass },
      logger: false,
    });
    try {
      await client.connect();
      const lock = await client.getMailboxLock("INBOX");
      try {
        const uids = await client.search({ seen: false }, { uid: true });
        const selected = (uids || []).slice(-Math.max(1, Math.min(25, limit))).reverse();
        if (selected.length === 0) return { configured: true, emails: [] };
        const emails: Array<{ uid: number; from: string; subject: string; date: string | null }> = [];
        for await (const msg of client.fetch(selected, { envelope: true, uid: true }, { uid: true })) {
          const fromEntry = msg.envelope?.from?.[0];
          emails.push({
            uid: Number(msg.uid),
            from: fromEntry ? fromEntry.name || fromEntry.address || "Unknown sender" : "Unknown sender",
            subject: msg.envelope?.subject || "(No subject)",
            date: msg.envelope?.date ? new Date(msg.envelope.date).toISOString() : null,
          });
        }
        return { configured: true, emails };
      } finally {
        lock.release();
      }
    } catch (err) {
      return { configured: true, emails: [], error: err instanceof Error ? err.message : "IMAP fetch failed." };
    } finally {
      await client.logout().catch(() => {});
    }
  }

  async readEmailByUid(ownerId: string | undefined, uid: number): Promise<{
    ok: boolean;
    uid: number;
    from?: string;
    subject?: string;
    date?: string | null;
    body?: string;
    summary?: string;
    error?: string;
  }> {
    if (!Number.isInteger(uid) || uid <= 0) {
      return { ok: false, uid, error: "Invalid email UID." };
    }
    const creds = this.resolveEmailCredentials(ownerId);
    if (!creds) {
      return { ok: false, uid, error: "IMAP inbox is not configured yet." };
    }
    const client = new ImapFlow({
      host: creds.host,
      port: creds.port,
      secure: creds.tls,
      auth: { user: creds.user, pass: creds.pass },
      logger: false,
    });
    try {
      await client.connect();
      const lock = await client.getMailboxLock("INBOX");
      try {
        const downloaded = await client.download(String(uid), undefined, { uid: true });
        if (!downloaded || !downloaded.content) return { ok: false, uid, error: `Email UID ${uid} not found.` };
        const parsed = await simpleParser(downloaded.content);
        const body = stripHtmlTags(parsed.text || (typeof parsed.html === "string" ? parsed.html : ""));
        return {
          ok: true,
          uid,
          from: parsed.from?.text || "Unknown sender",
          subject: parsed.subject || "(No subject)",
          date: parsed.date ? parsed.date.toISOString() : null,
          body: body.slice(0, 6000),
          summary: extractiveSummarize(body, 3),
        };
      } finally {
        lock.release();
      }
    } catch (err) {
      return { ok: false, uid, error: err instanceof Error ? err.message : "Failed to read email." };
    } finally {
      await client.logout().catch(() => {});
    }
  }

  prepareEmailSendConfirmation(ownerId: string | undefined, to: string, subject: string, body: string): {
    token: string;
    requires_confirmation: true;
    message: string;
  } {
    const owner = normalizeOwner(ownerId);
    const token = crypto.randomBytes(6).toString("hex");
    this.pendingEmailSendTokens.set(token, {
      owner_id: owner,
      to: String(to || "").trim(),
      subject: String(subject || "").trim(),
      body: String(body || "").trim(),
      expiresAt: Date.now() + 5 * 60 * 1000,
    });
    return {
      token,
      requires_confirmation: true,
      message: `Email sending requires explicit confirmation. Nothing has been sent yet. Reply to confirm sending to ${to} with subject "${subject}" (SMTP must be configured separately).`,
    };
  }

  // ==================== 5. NEWS BRIEFING (NO-KEY RSS) ====================
  getNewsTopics(ownerId?: string): string[] {
    const stored = this.getSetting<string[]>(normalizeOwner(ownerId), "news_topics", ["world", "tech"]);
    return Array.isArray(stored) && stored.length > 0 ? stored : ["world", "tech"];
  }

  setNewsTopics(ownerId: string | undefined, topics: string[]): string[] {
    const cleaned = topics
      .map((t) => String(t || "").trim().toLowerCase())
      .filter((t) => t in RSS_TOPIC_FEEDS);
    const finalTopics = cleaned.length > 0 ? Array.from(new Set(cleaned)) : ["world", "tech"];
    this.setSetting(normalizeOwner(ownerId), "news_topics", finalTopics);
    return finalTopics;
  }

  getAvailableNewsTopics(): string[] {
    return Object.keys(RSS_TOPIC_FEEDS);
  }

  async getNewsBriefing(ownerId?: string, requestedTopics?: string[], maxItems = 6): Promise<{
    status: "success" | "error";
    topics: string[];
    headlines: NewsHeadline[];
    error?: string;
  }> {
    const topics =
      requestedTopics && requestedTopics.length > 0
        ? requestedTopics.map((t) => t.toLowerCase()).filter((t) => t in RSS_TOPIC_FEEDS)
        : this.getNewsTopics(ownerId);
    const useTopics = topics.length > 0 ? topics : ["world"];
    const parser = new XMLParser({
      ignoreAttributes: false,
      processEntities: false,
      htmlEntities: true,
    });
    const headlines: NewsHeadline[] = [];
    for (const topic of useTopics) {
      const feeds = RSS_TOPIC_FEEDS[topic] || [];
      for (const feed of feeds.slice(0, 1)) {
        try {
          const safeUrl = validateSafePublicUrl(feed.url);
          const res = await this.fetchImpl(safeUrl.toString(), {
            headers: { "User-Agent": "VISION-Mindscape-RSS/1.0", Accept: "application/rss+xml, application/xml, text/xml" },
            signal: AbortSignal.timeout(7_000),
          });
          if (!res.ok) continue;
          const xml = await res.text();
          const parsed = parser.parse(xml) as Record<string, unknown>;
          const rssItems = ((parsed?.rss as Record<string, unknown> | undefined)?.channel as Record<string, unknown> | undefined)?.item;
          const atomItems = (parsed?.feed as Record<string, unknown> | undefined)?.entry;
          const rawList = Array.isArray(rssItems) ? rssItems : rssItems ? [rssItems] : Array.isArray(atomItems) ? atomItems : atomItems ? [atomItems] : [];
          for (const item of rawList.slice(0, 4)) {
            const rec = item as Record<string, unknown>;
            const title = stripHtmlTags(String(rec.title ?? ""));
            const linkVal =
              typeof rec.link === "string"
                ? rec.link
                : rec.link && typeof rec.link === "object"
                  ? String((rec.link as Record<string, unknown>)["@_href"] || "")
                  : "";
            if (!title) continue;
            headlines.push({
              title,
              link: /^https?:\/\//i.test(linkVal) ? linkVal : "",
              source: feed.name,
              topic,
              published_at: rec.pubDate ? String(rec.pubDate) : rec.updated ? String(rec.updated) : null,
              summary: stripHtmlTags(String(rec.description ?? rec.summary ?? "")).slice(0, 220),
            });
            if (headlines.length >= maxItems) break;
          }
        } catch {
          // continue to next feed
        }
        if (headlines.length >= maxItems) break;
      }
      if (headlines.length >= maxItems) break;
    }
    if (headlines.length === 0) {
      return { status: "error", topics: useTopics, headlines: [], error: "Unable to reach live RSS news feeds right now." };
    }
    return { status: "success", topics: useTopics, headlines };
  }

  // ==================== 6. WEATHER BRIEFING (OPEN-METEO + FUZZY GEO + RETRY + MET.NO FALLBACK) ====================
  private buildPlaceQueryVariants(rawPlace: string): string[] {
    const cleaned = String(rawPlace || "")
      .replace(/[?!.,;:()[\]{}"']/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!cleaned) return [];
    const variants: string[] = [];
    const push = (v: string) => {
      const t = v.trim();
      if (t.length >= 2 && !variants.some((x) => x.toLowerCase() === t.toLowerCase())) {
        variants.push(t);
      }
    };
    push(cleaned);
    const noLeadingPrep = cleaned.replace(/^(?:in|at|for|around|near|of|the)\s+/i, "").trim();
    push(noLeadingPrep);
    const commaParts = String(rawPlace || "").split(",").map((p) => p.trim()).filter(Boolean);
    if (commaParts.length > 1) push(commaParts[0]);
    const words = noLeadingPrep.split(/\s+/).filter((w) => w.length >= 2);
    if (words.length > 1) {
      push(words.slice(0, -1).join(" "));
      push(words[0]);
    }
    return variants;
  }

  private pickBestGeoMatch(
    query: string,
    results: Array<{ name: string; country?: string; latitude: number; longitude: number; timezone?: string; population?: number }>
  ) {
    if (!results.length) return null;
    const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
    const q = norm(query);
    const scored = results.map((r) => {
      const n = norm(String(r.name || ""));
      let score = 0;
      if (n === q) score += 100;
      else if (n.startsWith(q) || q.startsWith(n)) score += 60;
      else if (n.includes(q) || q.includes(n)) score += 35;
      score += Math.min(20, Math.log10(Math.max(10, Number(r.population || 10))));
      return { r, score };
    });
    scored.sort((a, b) => b.score - a.score);
    return scored[0]?.r ?? results[0];
  }

  private async geocodePlaceFuzzy(
    rawPlace: string
  ): Promise<{ lat: number; lon: number; name: string; timezone?: string } | null> {
    const variants = this.buildPlaceQueryVariants(rawPlace);
    for (const q of variants) {
      try {
        const geoUrl = validateSafePublicUrl(
          `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=5&language=en&format=json`
        );
        const geoRes = await this.fetchImpl(geoUrl.toString(), {
          headers: { "User-Agent": "VISION-Mindscape/1.0", Accept: "application/json" },
          signal: AbortSignal.timeout(6_000),
        });
        if (!geoRes.ok) continue;
        const geoJson = (await geoRes.json()) as {
          results?: Array<{
            name: string;
            country?: string;
            latitude: number;
            longitude: number;
            timezone?: string;
            population?: number;
          }>;
        };
        const hit = this.pickBestGeoMatch(q, geoJson.results || []);
        if (hit && typeof hit.latitude === "number" && typeof hit.longitude === "number") {
          return {
            lat: hit.latitude,
            lon: hit.longitude,
            name: hit.country ? `${hit.name}, ${hit.country}` : hit.name,
            timezone: hit.timezone,
          };
        }
      } catch {
        // try next variant
      }
    }
    // Secondary geocoder fallback (OpenStreetMap Nominatim)
    try {
      const nomUrl = validateSafePublicUrl(
        `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(rawPlace)}&format=json&limit=1`
      );
      const nomRes = await this.fetchImpl(nomUrl.toString(), {
        headers: { "User-Agent": "VISION-Mindscape/1.0", Accept: "application/json" },
        signal: AbortSignal.timeout(6_000),
      });
      if (nomRes.ok) {
        const arr = (await nomRes.json()) as Array<{ lat?: string; lon?: string; display_name?: string }>;
        const first = arr?.[0];
        if (first && Number.isFinite(Number(first.lat)) && Number.isFinite(Number(first.lon))) {
          const shortName = String(first.display_name || rawPlace).split(",").slice(0, 2).join(",").trim();
          return { lat: Number(first.lat), lon: Number(first.lon), name: shortName || rawPlace };
        }
      }
    } catch {
      // ignore
    }
    return null;
  }

  async getWeatherBriefing(
    cityQuery: string,
    coords?: { lat: number; lon: number; timezone?: string },
    ownerId?: string
  ): Promise<WeatherForecastResult> {
    const cleanCity = String(cityQuery || "").trim();
    let lat = coords?.lat;
    let lon = coords?.lon;
    let resolvedName = cleanCity || "Current Location";
    let timezone = coords?.timezone || this.defaultTimezone;
    try {
      if (typeof lat !== "number" || typeof lon !== "number") {
        if (!cleanCity) {
          return {
            status: "error",
            city: "",
            timezone,
            provider: "open_meteo",
            current: null,
            today: null,
            tomorrow: null,
            summary: "Tell me which location or allow location access to check the weather.",
            error: "missing_location",
          };
        }
        const hit = await this.geocodePlaceFuzzy(cleanCity);
        if (!hit) throw new Error(`Location "${cleanCity}" not found.`);
        lat = hit.lat;
        lon = hit.lon;
        resolvedName = hit.name;
        timezone = hit.timezone || timezone;
      }

      const fetchOpenMeteo = async (tzParam: string) => {
        const fcUrl = validateSafePublicUrl(
          `https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(String(lat))}&longitude=${encodeURIComponent(String(lon))}` +
            `&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m` +
            `&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max` +
            `&timezone=${encodeURIComponent(tzParam)}&forecast_days=2`
        );
        const fcRes = await this.fetchImpl(fcUrl.toString(), {
          headers: { "User-Agent": "VISION-Mindscape/1.0", Accept: "application/json" },
          signal: AbortSignal.timeout(7_000),
        });
        if (!fcRes.ok) throw new Error(`Open-Meteo HTTP ${fcRes.status}`);
        return (await fcRes.json()) as {
          timezone?: string;
          current?: {
            time?: string;
            temperature_2m?: number;
            apparent_temperature?: number;
            relative_humidity_2m?: number;
            wind_speed_10m?: number;
            weather_code?: number;
          };
          daily?: {
            time?: string[];
            weather_code?: number[];
            temperature_2m_max?: number[];
            temperature_2m_min?: number[];
            precipitation_probability_max?: number[];
          };
        };
      };

      let data: Awaited<ReturnType<typeof fetchOpenMeteo>> | null = null;
      try {
        data = await fetchOpenMeteo(timezone);
      } catch {
        // Automatic single retry with resolved coordinates and auto timezone
        data = await fetchOpenMeteo("auto").catch(() => null);
      }

      if (data) {
        const cur = data.current;
        const daily = data.daily;
        const current = cur && typeof cur.temperature_2m === "number"
          ? {
              temperature_c: cur.temperature_2m,
              apparent_temperature_c: cur.apparent_temperature,
              humidity_pct: cur.relative_humidity_2m,
              wind_kmh: cur.wind_speed_10m,
              condition: WMO_CODES[Number(cur.weather_code)] || "Clear",
              observed_at: String(cur.time || new Date().toISOString()),
            }
          : null;
        const today = daily?.time?.[0]
          ? {
              date: daily.time[0],
              min_c: Number(daily.temperature_2m_min?.[0] ?? 0),
              max_c: Number(daily.temperature_2m_max?.[0] ?? 0),
              rain_prob_pct: daily.precipitation_probability_max?.[0],
              condition: WMO_CODES[Number(daily.weather_code?.[0])] || "Clear",
            }
          : null;
        const tomorrow = daily?.time?.[1]
          ? {
              date: daily.time[1],
              min_c: Number(daily.temperature_2m_min?.[1] ?? 0),
              max_c: Number(daily.temperature_2m_max?.[1] ?? 0),
              rain_prob_pct: daily.precipitation_probability_max?.[1],
              condition: WMO_CODES[Number(daily.weather_code?.[1])] || "Clear",
            }
          : null;
        const parts: string[] = [];
        if (current) parts.push(`Right now in **${resolvedName}**: ${current.temperature_c}°C, ${current.condition}${typeof current.humidity_pct === "number" ? `, humidity ${current.humidity_pct}%` : ""}.`);
        if (today) parts.push(`Today: ${today.min_c}°C–${today.max_c}°C, ${today.condition}${typeof today.rain_prob_pct === "number" ? ` (${today.rain_prob_pct}% rain chance)` : ""}.`);
        if (tomorrow) parts.push(`Tomorrow: ${tomorrow.min_c}°C–${tomorrow.max_c}°C, ${tomorrow.condition}${typeof tomorrow.rain_prob_pct === "number" ? ` (${tomorrow.rain_prob_pct}% rain chance)` : ""}.`);
        if (ownerId && cleanCity) this.setLastWeatherCity(ownerId, resolvedName);
        return {
          status: "success",
          city: resolvedName,
          timezone: data.timezone || timezone,
          provider: "open_meteo",
          current,
          today,
          tomorrow,
          summary: parts.join(" "),
        };
      }

      // Secondary no-key forecast provider (MET Norway)
      const metUrl = validateSafePublicUrl(
        `https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=${encodeURIComponent(String(Number(lat).toFixed(4)))}&lon=${encodeURIComponent(String(Number(lon).toFixed(4)))}`
      );
      const metRes = await this.fetchImpl(metUrl.toString(), {
        headers: { "User-Agent": "VISION-Mindscape/1.0", Accept: "application/json" },
        signal: AbortSignal.timeout(7_000),
      });
      if (!metRes.ok) throw new Error(`Fallback weather HTTP ${metRes.status}`);
      const metJson = (await metRes.json()) as {
        properties?: {
          timeseries?: Array<{
            time?: string;
            data?: {
              instant?: { details?: { air_temperature?: number; relative_humidity?: number; wind_speed?: number } };
              next_6_hours?: { summary?: { symbol_code?: string } };
            };
          }>;
        };
      };
      const first = metJson.properties?.timeseries?.[0];
      const details = first?.data?.instant?.details;
      if (typeof details?.air_temperature !== "number") {
        throw new Error("Weather forecast payload unavailable.");
      }
      const cond = String(first?.data?.next_6_hours?.summary?.symbol_code || "current conditions").replace(/_/g, " ");
      if (ownerId && cleanCity) this.setLastWeatherCity(ownerId, resolvedName);
      return {
        status: "success",
        city: resolvedName,
        timezone,
        provider: "met_no",
        current: {
          temperature_c: details.air_temperature,
          humidity_pct: details.relative_humidity,
          wind_kmh: typeof details.wind_speed === "number" ? Math.round(details.wind_speed * 3.6) : undefined,
          condition: cond,
          observed_at: String(first?.time || new Date().toISOString()),
        },
        today: null,
        tomorrow: null,
        summary: `Right now in **${resolvedName}**: ${details.air_temperature}°C, ${cond}${typeof details.relative_humidity === "number" ? `, humidity ${details.relative_humidity}%` : ""}.`,
      };
    } catch (err) {
      return {
        status: "error",
        city: resolvedName,
        timezone,
        provider: "open_meteo",
        current: null,
        today: null,
        tomorrow: null,
        summary: `Couldn't fetch live weather for ${resolvedName} right now.`,
        error: err instanceof Error ? err.message : "weather_failed",
      };
    }
  }

  // ==================== 7. MUSIC CONTROL (AUDIUS + RADIO BROWSER + YT EMBED + GENERIC FALLBACK) ====================
  private async fetchAudiusTracks(endpoint: string): Promise<MusicTrack[]> {
    const out: MusicTrack[] = [];
    try {
      const url = validateSafePublicUrl(endpoint);
      const res = await this.fetchImpl(url.toString(), {
        headers: { Accept: "application/json", "User-Agent": "VISION-Mindscape/1.0" },
        signal: AbortSignal.timeout(7_000),
      });
      if (!res.ok) return out;
      const json = (await res.json()) as {
        data?: Array<{
          id: string;
          title?: string;
          duration?: number;
          user?: { name?: string };
          artwork?: { "150x150"?: string };
        }>;
      };
      for (const item of json.data || []) {
        if (!item?.id) continue;
        out.push({
          id: `audius_${item.id}`,
          title: String(item.title || "Untitled track"),
          artist: String(item.user?.name || "Audius Artist"),
          source: "audius",
          stream_url: `https://discoveryprovider.audius.co/v1/tracks/${encodeURIComponent(item.id)}/stream?app_name=vision_mindscape`,
          embed_url: null,
          duration_sec: typeof item.duration === "number" ? item.duration : undefined,
          artwork_url: item.artwork?.["150x150"] || null,
        });
      }
    } catch {
      // fall through
    }
    return out;
  }

  private async fetchRadioTracks(endpoint: string): Promise<MusicTrack[]> {
    const out: MusicTrack[] = [];
    try {
      const url = validateSafePublicUrl(endpoint);
      const res = await this.fetchImpl(url.toString(), {
        headers: { Accept: "application/json", "User-Agent": "VISION-Mindscape/1.0" },
        signal: AbortSignal.timeout(7_000),
      });
      if (!res.ok) return out;
      const list = (await res.json()) as Array<{
        stationuuid: string;
        name?: string;
        country?: string;
        url_resolved?: string;
        favicon?: string;
      }>;
      for (const st of list || []) {
        const stream = String(st.url_resolved || "").trim();
        if (!/^https:\/\//i.test(stream)) continue;
        out.push({
          id: `radio_${st.stationuuid}`,
          title: String(st.name || "Live Radio"),
          artist: st.country ? `Radio · ${st.country}` : "Live Radio",
          source: "radio",
          stream_url: stream,
          embed_url: null,
          artwork_url: /^https:\/\//i.test(String(st.favicon || "")) ? String(st.favicon) : null,
        });
      }
    } catch {
      // fall through
    }
    return out;
  }

  async searchPlayableMusic(query: string): Promise<{ status: "success" | "error"; tracks: MusicTrack[]; fallback_used?: boolean; error?: string }> {
    const clean = String(query || "")
      .replace(/https?:\/\/(?:www\.)?(?:youtube\.com|youtu\.be)\/\S+/gi, " ")
      .replace(/\s+/g, " ")
      .trim();

    const tracks: MusicTrack[] = [];
    const seenUrls = new Set<string>();
    const appendUnique = (items: MusicTrack[]) => {
      for (const t of items) {
        if (t.source === "youtube" && !t.stream_url) continue;
        const key = t.stream_url || t.embed_url || t.id;
        if (!key || seenUrls.has(key)) continue;
        seenUrls.add(key);
        tracks.push(t);
      }
    };

    const distilled = clean
      .replace(/\b(?:please|some|any|good|nice|music|songs?|tracks?|tunes?|audio|radio|station|fm|live|play|put|on|me|for|the|a|an|of|to|i|want|would|like|hear|listen|something|anything|in\s+app|in-app|youtube|yt)\b/gi, " ")
      .replace(/[^a-zA-Z0-9\s-]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const distilledWords = distilled.split(" ").filter((w) => w.length >= 2);
    const shortestDistilled = distilledWords.length > 1 ? distilledWords[0] : "";

    // 1. Specific Audius search
    if (clean) {
      appendUnique(
        await this.fetchAudiusTracks(
          `https://discoveryprovider.audius.co/v1/tracks/search?query=${encodeURIComponent(clean)}&app_name=vision_mindscape&limit=8`
        )
      );
    }
    // 2. Broader distilled keyword search on Audius (retries with primary keyword if multi-word yields 0)
    if (tracks.length === 0 && distilled && distilled.toLowerCase() !== clean.toLowerCase()) {
      appendUnique(
        await this.fetchAudiusTracks(
          `https://discoveryprovider.audius.co/v1/tracks/search?query=${encodeURIComponent(distilled)}&app_name=vision_mindscape&limit=8`
        )
      );
    }
    if (tracks.length === 0 && shortestDistilled) {
      appendUnique(
        await this.fetchAudiusTracks(
          `https://discoveryprovider.audius.co/v1/tracks/search?query=${encodeURIComponent(shortestDistilled)}&app_name=vision_mindscape&limit=8`
        )
      );
    }
    let fallbackUsed = false;
    // 3. Guaranteed generic playable fallback via Audius trending
    if (tracks.length === 0) {
      fallbackUsed = Boolean(distilled);
      appendUnique(
        await this.fetchAudiusTracks(
          `https://discoveryprovider.audius.co/v1/tracks/trending?app_name=vision_mindscape&limit=8`
        )
      );
    }

    // 4. Radio Browser specific search, then generic top-voted live stations
    if (tracks.length < 3 || /\bradio|station|fm\b/i.test(clean)) {
      if (distilled) {
        appendUnique(
          await this.fetchRadioTracks(
            `https://de1.api.radio-browser.info/json/stations/search?name=${encodeURIComponent(distilled)}&hidebroken=true&order=clickcount&reverse=true&limit=5`
          )
        );
      }
      if (tracks.length === 0) {
        fallbackUsed = Boolean(distilled);
        appendUnique(
          await this.fetchRadioTracks(`https://de1.api.radio-browser.info/json/stations/topvote/5`)
        );
      }
    }

    if (tracks.length === 0) {
      return { status: "error", tracks: [], error: "No playable audio streams reachable right now." };
    }
    return { status: "success", tracks, fallback_used: fallbackUsed };
  }

  // ==================== 8. TRANSLATE (SELF-HOSTED LIBRETRANSLATE / NO-KEY MYMEMORY) ====================
  resolveLanguage(raw: string): { code: string; bcp47: string; label: string } | null {
    const key = String(raw || "").trim().toLowerCase();
    return LANG_NAME_TO_CODE[key] || null;
  }

  async translateText(text: string, targetLangRaw: string, sourceLangRaw = "en"): Promise<{
    status: "success" | "error";
    original: string;
    translated?: string;
    target_language?: string;
    target_bcp47?: string;
    provider?: string;
    error?: string;
  }> {
    const cleanText = String(text || "").trim();
    if (!cleanText) return { status: "error", original: "", error: "Provide text to translate." };
    const target = this.resolveLanguage(targetLangRaw);
    if (!target) return { status: "error", original: cleanText, error: `Unsupported target language "${targetLangRaw}".` };
    const source = this.resolveLanguage(sourceLangRaw) || { code: "en", bcp47: "en-US", label: "English" };

    // Option 1: Self-hosted LibreTranslate (if owner set LIBRETRANSLATE_URL)
    const libreUrl = (process.env.LIBRETRANSLATE_URL || "").trim().replace(/\/+$/, "");
    if (libreUrl) {
      try {
        const res = await this.fetchImpl(`${libreUrl}/translate`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ q: cleanText, source: "auto", target: target.code, format: "text" }),
          signal: AbortSignal.timeout(8_000),
        });
        if (res.ok) {
          const json = (await res.json()) as { translatedText?: string };
          if (json.translatedText) {
            return {
              status: "success",
              original: cleanText,
              translated: json.translatedText,
              target_language: target.label,
              target_bcp47: target.bcp47,
              provider: "libretranslate_local",
            };
          }
        }
      } catch {
        // fall through
      }
    }

    // Option 2: MyMemory public no-key API
    try {
      const url = validateSafePublicUrl(
        `https://api.mymemory.translated.net/get?q=${encodeURIComponent(cleanText)}&langpair=${encodeURIComponent(`${source.code}|${target.code}`)}`
      );
      const res = await this.fetchImpl(url.toString(), {
        headers: { Accept: "application/json", "User-Agent": "VISION-Mindscape/1.0" },
        signal: AbortSignal.timeout(7_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as { responseData?: { translatedText?: string }; responseStatus?: number };
      const translated = String(json.responseData?.translatedText || "").trim();
      if (!translated) throw new Error("Empty translation response.");
      return {
        status: "success",
        original: cleanText,
        translated,
        target_language: target.label,
        target_bcp47: target.bcp47,
        provider: "mymemory",
      };
    } catch (err) {
      return {
        status: "error",
        original: cleanText,
        error: err instanceof Error ? err.message : "Translation unavailable right now.",
      };
    }
  }

  // ==================== 9. CALCULATOR / UNIT / CURRENCY (<1s LOCAL + CACHED RATES) ====================
  convertUnits(value: number, fromRaw: string, toRaw: string): {
    status: "success" | "error";
    formatted?: string;
    result?: number;
    error?: string;
  } {
    if (!Number.isFinite(value)) return { status: "error", error: "Invalid numeric value." };
    const fromKey = String(fromRaw || "").trim().toLowerCase();
    const toKey = String(toRaw || "").trim().toLowerCase();

    const tFrom = TEMP_ALIAS[fromKey];
    const tTo = TEMP_ALIAS[toKey];
    if (tFrom && tTo) {
      let c = value;
      if (tFrom === "F") c = ((value - 32) * 5) / 9;
      else if (tFrom === "K") c = value - 273.15;
      let out = c;
      if (tTo === "F") out = (c * 9) / 5 + 32;
      else if (tTo === "K") out = c + 273.15;
      const rounded = Number(out.toFixed(4));
      return { status: "success", result: rounded, formatted: `${value}°${tFrom} = **${rounded}°${tTo}**` };
    }

    const uFrom = UNIT_DEFS[fromKey];
    const uTo = UNIT_DEFS[toKey];
    if (!uFrom || !uTo || uFrom.category !== uTo.category) {
      return { status: "error", error: `Cannot convert from "${fromRaw}" to "${toRaw}".` };
    }
    const base = value * uFrom.toBase;
    const out = base / uTo.toBase;
    const rounded = Number(out.toPrecision(7));
    return { status: "success", result: rounded, formatted: `${value} ${uFrom.label} = **${rounded} ${uTo.label}**` };
  }

  async convertCurrency(amount: number, fromCode: string, toCode: string): Promise<{
    status: "success" | "error";
    result?: number;
    rate?: number;
    source?: string;
    as_of?: string;
    formatted?: string;
    error?: string;
  }> {
    if (!Number.isFinite(amount)) return { status: "error", error: "Invalid amount." };
    const from = String(fromCode || "").trim().toUpperCase();
    const to = String(toCode || "").trim().toUpperCase();
    if (!CURRENCY_CODES.has(from) || !CURRENCY_CODES.has(to)) {
      return { status: "error", error: `Unsupported currency code (${from} -> ${to}).` };
    }
    if (from === to) {
      return { status: "success", result: amount, rate: 1, source: "local", as_of: new Date().toISOString().slice(0, 10), formatted: `${amount} ${from} = **${amount} ${to}**` };
    }

    // Serve cached rates instantly (<5ms) if fresher than 6 hours
    const cacheRow = this.db
      .prepare("SELECT * FROM currency_rates WHERE base_code = ?")
      .get(from) as { rates_json: string; source: string; fetched_at: string; fetched_at_ms: number } | undefined;
    const maxAgeMs = 6 * 60 * 60 * 1000;
    if (cacheRow && Date.now() - cacheRow.fetched_at_ms < maxAgeMs) {
      const rates = JSON.parse(cacheRow.rates_json) as Record<string, number>;
      if (typeof rates[to] === "number") {
        const result = Number((amount * rates[to]).toFixed(2));
        return {
          status: "success",
          result,
          rate: rates[to],
          source: `${cacheRow.source} (cached)`,
          as_of: cacheRow.fetched_at.slice(0, 10),
          formatted: `${amount} ${from} = **${result.toLocaleString()} ${to}** (rate: 1 ${from} = ${rates[to]} ${to})`,
        };
      }
    }

    // Fetch fresh no-key rates (open.er-api.com covers 160+ currencies including NGN, Frankfurter covers ECB)
    const sources = [
      {
        name: "open.er-api.com",
        url: `https://open.er-api.com/v6/latest/${encodeURIComponent(from)}`,
        extract: (j: Record<string, unknown>) => (j.rates as Record<string, number> | undefined) || null,
      },
      {
        name: "frankfurter.app",
        url: `https://api.frankfurter.app/latest?from=${encodeURIComponent(from)}`,
        extract: (j: Record<string, unknown>) => (j.rates as Record<string, number> | undefined) || null,
      },
    ];
    for (const s of sources) {
      try {
        const url = validateSafePublicUrl(s.url);
        const res = await this.fetchImpl(url.toString(), {
          headers: { Accept: "application/json", "User-Agent": "VISION-Mindscape/1.0" },
          signal: AbortSignal.timeout(4_000),
        });
        if (!res.ok) continue;
        const json = (await res.json()) as Record<string, unknown>;
        const rates = s.extract(json);
        if (rates && typeof rates[to] === "number") {
          const nowIso = new Date().toISOString();
          this.db
            .prepare(
              `INSERT INTO currency_rates (base_code, rates_json, source, fetched_at, fetched_at_ms)
               VALUES (?, ?, ?, ?, ?)
               ON CONFLICT(base_code) DO UPDATE SET rates_json=excluded.rates_json, source=excluded.source, fetched_at=excluded.fetched_at, fetched_at_ms=excluded.fetched_at_ms`
            )
            .run(from, JSON.stringify(rates), s.name, nowIso, Date.now());
          const result = Number((amount * rates[to]).toFixed(2));
          return {
            status: "success",
            result,
            rate: rates[to],
            source: s.name,
            as_of: nowIso.slice(0, 10),
            formatted: `${amount} ${from} = **${result.toLocaleString()} ${to}** (rate: 1 ${from} = ${rates[to]} ${to})`,
          };
        }
      } catch {
        // try next source
      }
    }

    // Stale cache fallback if offline
    if (cacheRow) {
      const rates = JSON.parse(cacheRow.rates_json) as Record<string, number>;
      if (typeof rates[to] === "number") {
        const result = Number((amount * rates[to]).toFixed(2));
        return {
          status: "success",
          result,
          rate: rates[to],
          source: `${cacheRow.source} (cached)`,
          as_of: cacheRow.fetched_at.slice(0, 10),
          formatted: `${amount} ${from} = **${result.toLocaleString()} ${to}** (last cached rate from ${cacheRow.fetched_at.slice(0, 10)})`,
        };
      }
    }
    return { status: "error", error: `Unable to fetch live ${from}→${to} exchange rate right now.` };
  }

  evaluateFastMath(expr: string): { ok: boolean; formatted?: string; result?: number } {
    const out = safeMathEvaluate(expr);
    if (!out || out.status !== "success" || typeof out.result !== "number") return { ok: false };
    return { ok: true, result: out.result, formatted: `${out.expression} = **${out.formatted ?? out.result}**` };
  }

  // ==================== 10. NOTES / IDEAS (SEPARATE FROM PROFILE) ====================
  private mapNote(row: Record<string, unknown>): NoteRecord {
    return {
      id: Number(row.id),
      owner_id: String(row.owner_id),
      title: String(row.title),
      content: String(row.content),
      tags: this.safeJsonArray(String(row.tags_json || "[]")),
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
    };
  }

  saveNote(ownerId: string | undefined, content: string, title?: string, tags: string[] = []): NoteRecord {
    const owner = normalizeOwner(ownerId);
    const body = String(content || "").trim();
    if (!body) throw new Error("Note content is required.");
    const derivedTitle = String(title || "").trim() || body.split(/\s+/).slice(0, 6).join(" ");
    const nowIso = new Date().toISOString();
    const res = this.db
      .prepare(
        `INSERT INTO notes (owner_id, title, content, tags_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(owner, derivedTitle.slice(0, 120), body.slice(0, 8000), JSON.stringify(tags.slice(0, 10)), nowIso, nowIso);
    const row = this.db.prepare("SELECT * FROM notes WHERE id = ?").get(res.lastInsertRowid) as Record<string, unknown>;
    this.mirrorUpsert("notes", String(row.id), row);
    return this.mapNote(row);
  }

  listNotes(ownerId?: string, query?: string): NoteRecord[] {
    const owner = normalizeOwner(ownerId);
    const q = String(query || "").trim();
    const rows = q
      ? (this.db
          .prepare("SELECT * FROM notes WHERE owner_id = ? AND (title LIKE ? OR content LIKE ?) ORDER BY id ASC LIMIT 500")
          .all(owner, `%${q}%`, `%${q}%`) as Array<Record<string, unknown>>)
      : (this.db
          .prepare("SELECT * FROM notes WHERE owner_id = ? ORDER BY id ASC LIMIT 500")
          .all(owner) as Array<Record<string, unknown>>);
    return rows.map((r) => this.mapNote(r));
  }

  deleteNote(ownerId: string | undefined, id: number): boolean {
    const info = this.db.prepare("DELETE FROM notes WHERE id = ? AND owner_id = ?").run(id, normalizeOwner(ownerId));
    if (info.changes > 0) {
      this.mirrorDelete("notes", String(id));
    }
    return info.changes > 0;
  }

  // ==================== 11. ALARMS (PERSISTENT, COMPLEMENTS TIMERSTORE) ====================
  private mapAlarm(row: Record<string, unknown>): AlarmRecord {
    return {
      id: Number(row.id),
      owner_id: String(row.owner_id),
      label: String(row.label),
      fire_at: String(row.fire_at),
      fire_at_ms: Number(row.fire_at_ms),
      repeat_days: this.safeJsonArray(String(row.repeat_days_json || "[]")),
      status: (row.status as AlarmRecord["status"]) || "active",
      created_at: String(row.created_at),
    };
  }

  createAlarm(ownerId: string | undefined, timeRaw: string, label = "Alarm", repeatDays: string[] = []): AlarmRecord {
    const owner = normalizeOwner(ownerId);
    const target = parseDateTimeNatural(timeRaw);
    if (!target) throw new Error("Could not parse alarm time.");
    const nowIso = new Date().toISOString();
    const res = this.db
      .prepare(
        `INSERT INTO alarms (owner_id, label, fire_at, fire_at_ms, repeat_days_json, status, created_at)
         VALUES (?, ?, ?, ?, ?, 'active', ?)`
      )
      .run(owner, String(label || "Alarm").trim().slice(0, 100), target.toISOString(), target.getTime(), JSON.stringify(repeatDays), nowIso);
    const row = this.db.prepare("SELECT * FROM alarms WHERE id = ?").get(res.lastInsertRowid) as Record<string, unknown>;
    this.mirrorUpsert("alarms", String(row.id), row);
    return this.mapAlarm(row);
  }

  listAlarms(ownerId?: string): AlarmRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM alarms WHERE owner_id = ? ORDER BY fire_at_ms ASC")
      .all(normalizeOwner(ownerId)) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapAlarm(r));
  }

  cancelAlarm(ownerId: string | undefined, id: number): boolean {
    const info = this.db
      .prepare("UPDATE alarms SET status = 'cancelled' WHERE id = ? AND owner_id = ?")
      .run(id, normalizeOwner(ownerId));
    if (info.changes > 0) {
      const row = this.db.prepare("SELECT * FROM alarms WHERE id = ?").get(id) as Record<string, unknown> | undefined;
      this.mirrorUpsert("alarms", String(id), row);
    }
    return info.changes > 0;
  }

  snoozeAlarm(ownerId: string | undefined, id: number, minutes = 5): AlarmRecord | null {
    const mins = Math.max(1, Math.min(60, Math.round(minutes)));
    const nextMs = Date.now() + mins * 60 * 1000;
    const info = this.db
      .prepare("UPDATE alarms SET fire_at = ?, fire_at_ms = ?, status = 'snoozed' WHERE id = ? AND owner_id = ?")
      .run(new Date(nextMs).toISOString(), nextMs, id, normalizeOwner(ownerId));
    if (info.changes === 0) return null;
    const row = this.db.prepare("SELECT * FROM alarms WHERE id = ?").get(id) as Record<string, unknown>;
    this.mirrorUpsert("alarms", String(id), row);
    return this.mapAlarm(row);
  }

  // ==================== 13. LOCAL PHOTO GALLERY ====================
  savePhotoDataUrl(ownerId: string | undefined, dataUrl: string, description?: string): SavedPhotoRecord {
    const owner = normalizeOwner(ownerId);
    const m = String(dataUrl || "").match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
    if (!m) throw new Error("Invalid image data URL.");
    const mime = m[1] === "image/jpg" ? "image/jpeg" : m[1];
    const ext = mime.split("/")[1];
    const buffer = Buffer.from(m[2], "base64");
    if (buffer.length === 0 || buffer.length > 8 * 1024 * 1024) {
      throw new Error("Photo must be between 1 byte and 8 MB.");
    }
    const safeName = `photo_${Date.now()}_${crypto.randomBytes(4).toString("hex")}.${ext}`;
    const resolved = path.resolve(this.photosDir, safeName);
    if (!resolved.startsWith(path.resolve(this.photosDir) + path.sep)) {
      throw new Error("Invalid photo path.");
    }
    fs.writeFileSync(resolved, buffer);
    const nowIso = new Date().toISOString();
    const res = this.db
      .prepare(
        `INSERT INTO photos (owner_id, filename, mime_type, description, size_bytes, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(owner, safeName, mime, description ? description.slice(0, 1200) : null, buffer.length, nowIso);
    const row = this.db.prepare("SELECT * FROM photos WHERE id = ?").get(res.lastInsertRowid) as Record<string, unknown>;
    this.mirrorUpsert("photos", String(row.id), row);
    return {
      id: Number(row.id),
      owner_id: String(row.owner_id),
      filename: String(row.filename),
      mime_type: String(row.mime_type),
      description: row.description ? String(row.description) : null,
      size_bytes: Number(row.size_bytes),
      created_at: String(row.created_at),
    };
  }

  listPhotos(ownerId?: string): SavedPhotoRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM photos WHERE owner_id = ? ORDER BY id DESC LIMIT 50")
      .all(normalizeOwner(ownerId)) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: Number(row.id),
      owner_id: String(row.owner_id),
      filename: String(row.filename),
      mime_type: String(row.mime_type),
      description: row.description ? String(row.description) : null,
      size_bytes: Number(row.size_bytes),
      created_at: String(row.created_at),
    }));
  }

  getPhotoFilePath(ownerId: string | undefined, id: number): { fullPath: string; mimeType: string } | null {
    const row = this.db
      .prepare("SELECT filename, mime_type FROM photos WHERE id = ? AND owner_id = ?")
      .get(id, normalizeOwner(ownerId)) as { filename: string; mime_type: string } | undefined;
    if (!row) return null;
    const base = path.resolve(this.photosDir);
    const fullPath = path.resolve(base, path.basename(row.filename));
    if (!fullPath.startsWith(base + path.sep) || !fs.existsSync(fullPath)) return null;
    return { fullPath, mimeType: row.mime_type };
  }

  deletePhoto(ownerId: string | undefined, id: number): boolean {
    const owner = normalizeOwner(ownerId);
    const file = this.getPhotoFilePath(owner, id);
    const info = this.db.prepare("DELETE FROM photos WHERE id = ? AND owner_id = ?").run(id, owner);
    if (info.changes > 0) {
      this.mirrorDelete("photos", String(id));
      if (file) {
        try {
          fs.unlinkSync(file.fullPath);
        } catch {
          // ignore
        }
      }
    }
    return info.changes > 0;
  }

  // ==================== 14. NAVIGATION (OPENSTREETMAP NOMINATIM + OSRM, NO GOOGLE API) ====================
  async getNavigationRoute(
    originInput: string | { lat: number; lon: number },
    destinationQuery: string,
    profile: "driving" | "walking" | "cycling" = "driving"
  ): Promise<NavigationRouteResult> {
    const destClean = String(destinationQuery || "").trim();
    if (!destClean) {
      return {
        status: "error",
        origin_label: "",
        destination_label: "",
        distance_km: 0,
        duration_minutes: 0,
        profile,
        steps: [],
        osm_url: "https://www.openstreetmap.org/",
        error: "Destination is required.",
      };
    }
    const geocode = async (query: string): Promise<{ lat: number; lon: number; label: string }> => {
      const url = validateSafePublicUrl(
        `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(query)}`
      );
      const res = await this.fetchImpl(url.toString(), {
        headers: { "User-Agent": "VISION-Mindscape-Navigation/1.0", Accept: "application/json" },
        signal: AbortSignal.timeout(7_000),
      });
      if (!res.ok) throw new Error(`Nominatim HTTP ${res.status}`);
      const list = (await res.json()) as Array<{ lat: string; lon: string; display_name: string }>;
      if (!list[0]) throw new Error(`Place "${query}" not found on OpenStreetMap.`);
      return { lat: Number(list[0].lat), lon: Number(list[0].lon), label: list[0].display_name };
    };
    try {
      const origin =
        typeof originInput === "string"
          ? await geocode(originInput)
          : { lat: originInput.lat, lon: originInput.lon, label: "Current location" };
      const dest = await geocode(destClean);
      const osrmProfile = profile === "walking" ? "foot" : profile === "cycling" ? "bike" : "driving";
      const routeUrl = validateSafePublicUrl(
        `https://router.project-osrm.org/route/v1/${osrmProfile}/${origin.lon},${origin.lat};${dest.lon},${dest.lat}?overview=false&steps=true`
      );
      const rRes = await this.fetchImpl(routeUrl.toString(), {
        headers: { "User-Agent": "VISION-Mindscape-Navigation/1.0", Accept: "application/json" },
        signal: AbortSignal.timeout(8_000),
      });
      if (!rRes.ok) throw new Error(`OSRM routing HTTP ${rRes.status}`);
      const rJson = (await rRes.json()) as {
        code?: string;
        routes?: Array<{
          distance: number;
          duration: number;
          legs?: Array<{
            steps?: Array<{
              distance: number;
              name?: string;
              maneuver?: { type?: string; modifier?: string };
            }>;
          }>;
        }>;
      };
      const route = rJson.routes?.[0];
      if (!route) throw new Error("No route found between those points.");
      const steps = (route.legs?.[0]?.steps || [])
        .slice(0, 12)
        .map((st) => {
          const type = String(st.maneuver?.type || "continue").replace(/_/g, " ");
          const mod = st.maneuver?.modifier ? ` ${st.maneuver.modifier}` : "";
          const name = st.name ? ` onto ${st.name}` : "";
          const dist = st.distance >= 1000 ? `${(st.distance / 1000).toFixed(1)} km` : `${Math.round(st.distance)} m`;
          return `${type}${mod}${name} (${dist})`;
        });
      const osmUrl = `https://www.openstreetmap.org/directions?engine=fossgis_osrm_car&route=${origin.lat}%2C${origin.lon}%3B${dest.lat}%2C${dest.lon}`;
      return {
        status: "success",
        origin_label: origin.label,
        destination_label: dest.label,
        distance_km: Number((route.distance / 1000).toFixed(2)),
        duration_minutes: Math.max(1, Math.round(route.duration / 60)),
        profile,
        steps,
        osm_url: osmUrl,
        origin_coords: { lat: origin.lat, lon: origin.lon },
        destination_coords: { lat: dest.lat, lon: dest.lon },
      };
    } catch (err) {
      return {
        status: "error",
        origin_label: typeof originInput === "string" ? originInput : "Current location",
        destination_label: destClean,
        distance_km: 0,
        duration_minutes: 0,
        profile,
        steps: [],
        osm_url: `https://www.openstreetmap.org/search?query=${encodeURIComponent(destClean)}`,
        error: err instanceof Error ? err.message : "Navigation lookup failed.",
      };
    }
  }

  // ==================== 15. FOCUS MODE ====================
  private mapFocus(row: Record<string, unknown>): FocusSessionRecord {
    return {
      id: Number(row.id),
      owner_id: String(row.owner_id),
      label: String(row.label),
      duration_minutes: Number(row.duration_minutes),
      started_at: String(row.started_at),
      ends_at: String(row.ends_at),
      ends_at_ms: Number(row.ends_at_ms),
      mute_non_urgent: Boolean(row.mute_non_urgent),
      status: (row.status as FocusSessionRecord["status"]) || "active",
    };
  }

  startFocusSession(ownerId: string | undefined, minutes = 25, label = "Focus session"): FocusSessionRecord {
    const owner = normalizeOwner(ownerId);
    const dur = Math.max(1, Math.min(240, Math.round(Number(minutes) || 25)));
    this.db.prepare("UPDATE focus_sessions SET status = 'cancelled' WHERE owner_id = ? AND status = 'active'").run(owner);
    const nowMs = Date.now();
    const endsMs = nowMs + dur * 60 * 1000;
    const res = this.db
      .prepare(
        `INSERT INTO focus_sessions (owner_id, label, duration_minutes, started_at, ends_at, ends_at_ms, mute_non_urgent, status)
         VALUES (?, ?, ?, ?, ?, ?, 1, 'active')`
      )
      .run(owner, String(label || "Focus session").trim().slice(0, 100), dur, new Date(nowMs).toISOString(), new Date(endsMs).toISOString(), endsMs);
    const row = this.db.prepare("SELECT * FROM focus_sessions WHERE id = ?").get(res.lastInsertRowid) as Record<string, unknown>;
    this.mirrorUpsert("focus_sessions", String(row.id), row);
    return this.mapFocus(row);
  }

  getActiveFocusSession(ownerId?: string): (FocusSessionRecord & { remaining_seconds: number }) | null {
    const owner = normalizeOwner(ownerId);
    const nowMs = Date.now();
    const row = this.db
      .prepare("SELECT * FROM focus_sessions WHERE owner_id = ? AND status = 'active' ORDER BY id DESC LIMIT 1")
      .get(owner) as Record<string, unknown> | undefined;
    if (!row) return null;
    const rec = this.mapFocus(row);
    if (rec.ends_at_ms <= nowMs) {
      this.db.prepare("UPDATE focus_sessions SET status = 'completed' WHERE id = ?").run(rec.id);
      return null;
    }
    return { ...rec, remaining_seconds: Math.max(0, Math.ceil((rec.ends_at_ms - nowMs) / 1000)) };
  }

  stopFocusSession(ownerId?: string): boolean {
    const info = this.db
      .prepare("UPDATE focus_sessions SET status = 'cancelled' WHERE owner_id = ? AND status = 'active'")
      .run(normalizeOwner(ownerId));
    return info.changes > 0;
  }

  isFocusMutingActive(ownerId?: string, now = new Date()): boolean {
    const row = this.db
      .prepare("SELECT ends_at_ms, mute_non_urgent FROM focus_sessions WHERE owner_id = ? AND status = 'active' ORDER BY id DESC LIMIT 1")
      .get(normalizeOwner(ownerId)) as { ends_at_ms: number; mute_non_urgent: number } | undefined;
    return Boolean(row && row.mute_non_urgent && row.ends_at_ms > now.getTime());
  }

  // ==================== 16. MULTI-DEVICE HANDOFF ====================
  appendHandoffMessage(input: {
    owner_id?: string;
    role: "user" | "assistant";
    content: string;
    persona?: string | null;
    device_id?: string | null;
  }): HandoffMessageRecord {
    const owner = normalizeOwner(input.owner_id);
    const nowIso = new Date().toISOString();
    const res = this.db
      .prepare(
        `INSERT INTO conversation_handoff (owner_id, role, content, persona, device_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        owner,
        input.role,
        String(input.content || "").slice(0, 12000),
        input.persona ? String(input.persona).slice(0, 60) : null,
        input.device_id ? String(input.device_id).slice(0, 80) : null,
        nowIso
      );
    // Keep last 200 messages per owner
    this.db
      .prepare(
        `DELETE FROM conversation_handoff WHERE owner_id = ? AND id NOT IN (
           SELECT id FROM conversation_handoff WHERE owner_id = ? ORDER BY id DESC LIMIT 200
         )`
      )
      .run(owner, owner);
    const record: HandoffMessageRecord = {
      id: Number(res.lastInsertRowid),
      owner_id: owner,
      role: input.role,
      content: String(input.content || "").slice(0, 12000),
      persona: input.persona || null,
      device_id: input.device_id || null,
      created_at: nowIso,
    };
    this.mirrorUpsert("conversation_handoff", String(record.id), { ...record });
    this.broadcastSse("handoff_update", {
      owner_id: owner,
      message_id: record.id,
      role: record.role,
      device_id: record.device_id,
      created_at: record.created_at,
    });
    return record;
  }

  getHandoffHistory(ownerId?: string, limit = 40): HandoffMessageRecord[] {
    const capped = Math.max(1, Math.min(200, limit));
    const rows = this.db
      .prepare("SELECT * FROM (SELECT * FROM conversation_handoff WHERE owner_id = ? ORDER BY id DESC LIMIT ?) ORDER BY id ASC")
      .all(normalizeOwner(ownerId), capped) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: Number(r.id),
      owner_id: String(r.owner_id),
      role: r.role as "user" | "assistant",
      content: String(r.content),
      persona: r.persona ? String(r.persona) : null,
      device_id: r.device_id ? String(r.device_id) : null,
      created_at: String(r.created_at),
    }));
  }

  // ==================== 17. VOICE SHORTCUTS ====================
  private mapShortcut(row: Record<string, unknown>): VoiceShortcutRecord {
    return {
      id: Number(row.id),
      owner_id: String(row.owner_id),
      trigger_phrase: String(row.trigger_phrase),
      normalized_trigger: String(row.normalized_trigger),
      actions: this.safeJsonArray(String(row.actions_json || "[]")),
      enabled: Boolean(row.enabled),
      created_at: String(row.created_at),
    };
  }

  saveVoiceShortcut(ownerId: string | undefined, triggerPhrase: string, actions: string[]): VoiceShortcutRecord {
    const owner = normalizeOwner(ownerId);
    const cleanTrigger = String(triggerPhrase || "").trim().slice(0, 120);
    const norm = normalizeTriggerPhrase(cleanTrigger);
    if (!norm) throw new Error("Shortcut trigger phrase is required.");
    const cleanActions = actions.map((a) => String(a || "").trim()).filter(Boolean).slice(0, 8);
    if (cleanActions.length === 0) throw new Error("At least one action is required.");
    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO voice_shortcuts (owner_id, trigger_phrase, normalized_trigger, actions_json, enabled, created_at)
         VALUES (?, ?, ?, ?, 1, ?)
         ON CONFLICT(owner_id, normalized_trigger) DO UPDATE SET trigger_phrase=excluded.trigger_phrase, actions_json=excluded.actions_json, enabled=1`
      )
      .run(owner, cleanTrigger, norm, JSON.stringify(cleanActions), nowIso);
    const row = this.db
      .prepare("SELECT * FROM voice_shortcuts WHERE owner_id = ? AND normalized_trigger = ?")
      .get(owner, norm) as Record<string, unknown>;
    this.mirrorUpsert("voice_shortcuts", String(row.id), row);
    return this.mapShortcut(row);
  }

  listVoiceShortcuts(ownerId?: string): VoiceShortcutRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM voice_shortcuts WHERE owner_id = ? ORDER BY id ASC")
      .all(normalizeOwner(ownerId)) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapShortcut(r));
  }

  deleteVoiceShortcut(ownerId: string | undefined, id: number): boolean {
    const info = this.db
      .prepare("DELETE FROM voice_shortcuts WHERE id = ? AND owner_id = ?")
      .run(id, normalizeOwner(ownerId));
    if (info.changes > 0) this.mirrorDelete("voice_shortcuts", String(id));
    return info.changes > 0;
  }

  matchVoiceShortcut(ownerId: string | undefined, spokenText: string): VoiceShortcutRecord | null {
    const norm = normalizeTriggerPhrase(spokenText);
    if (!norm) return null;
    const row = this.db
      .prepare("SELECT * FROM voice_shortcuts WHERE owner_id = ? AND enabled = 1 AND normalized_trigger = ?")
      .get(normalizeOwner(ownerId), norm) as Record<string, unknown> | undefined;
    return row ? this.mapShortcut(row) : null;
  }

  // ==================== 18. EMERGENCY / SOS (NTFY, CONFIRMATION-GATED) ====================
  saveEmergencyConfig(input: {
    owner_id?: string;
    contact_label: string;
    ntfy_topic: string;
    ntfy_server?: string;
    include_location?: boolean;
  }): EmergencyConfigRecord {
    const owner = normalizeOwner(input.owner_id);
    const contact = String(input.contact_label || "").trim().slice(0, 100);
    const topic = String(input.ntfy_topic || "").trim().replace(/[^a-zA-Z0-9_-]+/g, "").slice(0, 64);
    if (!contact || !topic) throw new Error("Contact label and ntfy topic are required.");
    const serverRaw = String(input.ntfy_server || process.env.NTFY_SERVER_URL || "https://ntfy.sh").trim().replace(/\/+$/, "");
    validateSafePublicUrl(serverRaw);
    const includeLoc = input.include_location !== false;
    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO emergency_config (owner_id, contact_label, ntfy_server, ntfy_topic, include_location, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(owner_id) DO UPDATE SET contact_label=excluded.contact_label, ntfy_server=excluded.ntfy_server, ntfy_topic=excluded.ntfy_topic, include_location=excluded.include_location, updated_at=excluded.updated_at`
      )
      .run(owner, contact, serverRaw, topic, includeLoc ? 1 : 0, nowIso);
    this.mirrorUpsert("emergency_config", owner, {
      owner_id: owner,
      contact_label: contact,
      ntfy_server: serverRaw,
      ntfy_topic: topic,
      include_location: includeLoc ? 1 : 0,
      updated_at: nowIso,
    });
    return this.getEmergencyConfig(owner)!;
  }

  getEmergencyConfig(ownerId?: string): EmergencyConfigRecord | null {
    const row = this.db
      .prepare("SELECT * FROM emergency_config WHERE owner_id = ?")
      .get(normalizeOwner(ownerId)) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      owner_id: String(row.owner_id),
      contact_label: String(row.contact_label),
      ntfy_server: String(row.ntfy_server),
      ntfy_topic: String(row.ntfy_topic),
      include_location: Boolean(row.include_location),
      updated_at: String(row.updated_at),
    };
  }

  requestSosConfirmation(
    ownerId: string | undefined,
    message: string,
    location?: { lat: number; lon: number } | null
  ): { token: string; requires_confirmation: true; configured: boolean; contact_label: string | null; message: string } {
    const owner = normalizeOwner(ownerId);
    const cfg = this.getEmergencyConfig(owner);
    const token = crypto.randomBytes(4).toString("hex").toUpperCase();
    this.pendingEmergencyTokens.set(owner, {
      owner_id: owner,
      message: String(message || "SOS emergency alert requested.").trim().slice(0, 500),
      location: location || null,
      expiresAt: Date.now() + 2 * 60 * 1000,
    });
    if (!cfg) {
      return {
        token,
        requires_confirmation: true,
        configured: false,
        contact_label: null,
        message: "No ntfy emergency contact is configured yet. Set a contact label and ntfy topic in Assistant Suite. If you are in immediate danger, call **112** (or your local emergency number) right now.",
      };
    }
    return {
      token,
      requires_confirmation: true,
      configured: true,
      contact_label: cfg.contact_label,
      message: `Confirm before sending SOS alert to **${cfg.contact_label}** via ntfy? Reply **"confirm sos"** to send now, or say **"cancel"**. (ntfy sends a push alert — it does not dial 112; call 112 directly in immediate danger.)`,
    };
  }

  hasPendingSos(ownerId?: string): boolean {
    const pending = this.pendingEmergencyTokens.get(normalizeOwner(ownerId));
    if (!pending) return false;
    if (pending.expiresAt <= Date.now()) {
      this.pendingEmergencyTokens.delete(normalizeOwner(ownerId));
      return false;
    }
    return true;
  }

  cancelPendingSos(ownerId?: string): void {
    this.pendingEmergencyTokens.delete(normalizeOwner(ownerId));
  }

  async sendSosAlert(input: {
    owner_id?: string;
    message?: string;
    location?: { lat: number; lon: number } | null;
    fromPendingConfirmation?: boolean;
  }): Promise<{ ok: boolean; status: string; contact_label?: string; error?: string; message: string }> {
    const owner = normalizeOwner(input.owner_id);
    const pending = this.pendingEmergencyTokens.get(owner);
    if (input.fromPendingConfirmation) {
      if (!pending || pending.expiresAt <= Date.now()) {
        this.pendingEmergencyTokens.delete(owner);
        return { ok: false, status: "expired", message: "No active SOS confirmation pending. Say 'call for help' again to start a fresh request." };
      }
      this.pendingEmergencyTokens.delete(owner);
    } else {
      this.pendingEmergencyTokens.delete(owner);
    }

    const cfg = this.getEmergencyConfig(owner);
    if (!cfg) {
      return {
        ok: false,
        status: "not_configured",
        message: "No ntfy emergency contact configured yet. Set one in Assistant Suite first. If you are in immediate danger, call **112** (or your local emergency number) right now.",
      };
    }
    const loc = input.location ?? pending?.location ?? null;
    const baseMsg = input.message || pending?.message || "SOS emergency alert triggered.";
    const locLine =
      cfg.include_location && loc && Number.isFinite(loc.lat) && Number.isFinite(loc.lon)
        ? `\nLocation: https://www.openstreetmap.org/?mlat=${loc.lat}&mlon=${loc.lon}#map=16/${loc.lat}/${loc.lon}`
        : "";
    const body = `${baseMsg}${locLine}`;
    try {
      const targetUrl = validateSafePublicUrl(`${cfg.ntfy_server}/${encodeURIComponent(cfg.ntfy_topic)}`);
      const res = await this.fetchImpl(targetUrl.toString(), {
        method: "POST",
        headers: {
          Title: "VISION SOS ALERT",
          Priority: "urgent",
          Tags: "rotating_light,sos",
          "Content-Type": "text/plain; charset=utf-8",
        },
        body,
        signal: AbortSignal.timeout(8_000),
      });
      if (!res.ok) throw new Error(`ntfy returned HTTP ${res.status}`);
      this.broadcastSse("sos_sent", {
        owner_id: owner,
        contact_label: cfg.contact_label,
        sent_at: new Date().toISOString(),
        location_included: Boolean(locLine),
      });
      return {
        ok: true,
        status: "sent",
        contact_label: cfg.contact_label,
        message: `SOS push alert sent to **${cfg.contact_label}** via ntfy${locLine ? " with your location link" : ""}. Note: ntfy is a push alert and does not call emergency services — dial **112** (or your local emergency number) if you need immediate responders.`,
      };
    } catch (err) {
      return {
        ok: false,
        status: "failed",
        contact_label: cfg.contact_label,
        error: err instanceof Error ? err.message : "ntfy_failed",
        message: `Failed to send ntfy SOS alert (${err instanceof Error ? err.message : "network error"}). Please dial **112** (or your local emergency number) directly.`,
      };
    }
  }

  // ==================== 19. NO-KEY PLAYABLE VIDEO SEARCH (INTERNET ARCHIVE + YOUTUBE EMBED) ====================
  private scoreVideoRelevance(query: string, title: string, creator: string, identifier: string): number {
    const norm = (s: string) =>
      String(s || "")
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    const qNorm = norm(query);
    if (!qNorm) return 0.5;
    const stop = new Set(["the", "a", "an", "of", "for", "on", "in", "to", "by", "and", "or", "with", "about", "video", "clip", "movie", "film", "watch", "play", "show", "me"]);
    const tokens = qNorm.split(" ").filter((t) => t.length >= 2 && !stop.has(t));
    if (tokens.length === 0) return 0.5;
    const tNorm = norm(title);
    const cNorm = norm(creator);
    const idNorm = norm(identifier.replace(/[_-]+/g, " "));
    const tWords = new Set(tNorm.split(" ").filter(Boolean));
    let raw = 0;
    const maxRaw = tokens.length * 3 + 2;
    for (const tok of tokens) {
      if (tWords.has(tok)) raw += 3;
      else if (tNorm.includes(tok)) raw += 2;
      else if (idNorm.includes(tok)) raw += 1;
      else if (cNorm.includes(tok)) raw += 1;
    }
    if (tNorm.includes(qNorm)) raw += 2;
    return Math.min(1, Math.round((raw / maxRaw) * 100) / 100);
  }

  private async fetchArchiveVideos(query: string, limit = 6): Promise<VideoItem[]> {
    const out: VideoItem[] = [];
    try {
      const adultFilter =
        "NOT collection:(adult OR erotica OR porn OR nsfw) AND NOT subject:(adult OR erotica OR pornography)";
      const cleanTerm = query.replace(/["'()]/g, " ").trim();
      const safeQ = cleanTerm
        ? `(title:(${cleanTerm}) OR (${cleanTerm})) AND mediatype:movies AND ${adultFilter}`
        : `mediatype:movies AND format:(MPEG4 OR h.264) AND ${adultFilter}`;
      const sortClause = cleanTerm ? "" : "&sort[]=downloads+desc";
      const searchUrl = validateSafePublicUrl(
        `https://archive.org/advancedsearch.php?q=${encodeURIComponent(safeQ)}&fl[]=identifier,title,creator,downloads${sortClause}&rows=${cleanTerm ? 20 : Math.min(12, Math.max(4, limit * 2))}&output=json`
      );
      const res = await this.fetchImpl(searchUrl.toString(), {
        headers: { "User-Agent": "VISION-Mindscape/1.0", Accept: "application/json" },
        signal: AbortSignal.timeout(7_000),
      });
      if (!res.ok) return out;
      const data = (await res.json()) as {
        response?: { docs?: Array<{ identifier?: string; title?: string; creator?: string | string[]; downloads?: number }> };
      };
      const rawDocs = Array.isArray(data?.response?.docs) ? data.response.docs : [];
      const rankedDocs = rawDocs
        .map((doc) => {
          const ident = String(doc?.identifier || "").trim();
          const title = String(doc?.title || ident);
          const creatorRaw = Array.isArray(doc?.creator) ? doc.creator.join(", ") : String(doc?.creator || "");
          const rel = cleanTerm ? this.scoreVideoRelevance(cleanTerm, title, creatorRaw, ident) : 0.5;
          const downloads = Number(doc?.downloads || 0);
          return { doc, ident, title, creatorRaw, rel, downloads };
        })
        .filter((r) => Boolean(r.ident) && /^[a-zA-Z0-9._-]+$/.test(r.ident))
        .sort((a, b) => (b.rel !== a.rel ? b.rel - a.rel : b.downloads - a.downloads));

      for (const entry of rankedDocs.slice(0, Math.min(10, limit * 2))) {
        try {
          const metaUrl = validateSafePublicUrl(`https://archive.org/metadata/${encodeURIComponent(entry.ident)}`);
          const metaRes = await this.fetchImpl(metaUrl.toString(), {
            headers: { "User-Agent": "VISION-Mindscape/1.0", Accept: "application/json" },
            signal: AbortSignal.timeout(5_000),
          });
          if (!metaRes.ok) continue;
          const meta = (await metaRes.json()) as {
            files?: Array<{ name?: string; format?: string; length?: string | number }>;
          };
          const files = Array.isArray(meta?.files) ? meta.files : [];
          const mp4 =
            files.find((f) => typeof f.name === "string" && /\.mp4$/i.test(f.name) && !/\.ia\.mp4$/i.test(f.name)) ||
            files.find((f) => typeof f.name === "string" && /\.mp4$/i.test(f.name)) ||
            files.find((f) => typeof f.name === "string" && /\.(?:webm|ogv)$/i.test(f.name));
          if (!mp4 || !mp4.name) continue;
          const streamUrl = `https://archive.org/download/${encodeURIComponent(entry.ident)}/${mp4.name.split("/").map(encodeURIComponent).join("/")}`;
          const dur = Number(mp4.length);
          out.push({
            id: `ia_${entry.ident}`,
            title: entry.title.slice(0, 140),
            creator: (entry.creatorRaw || "Internet Archive").slice(0, 100),
            source: "archive",
            stream_url: streamUrl,
            embed_url: null,
            page_url: `https://archive.org/details/${encodeURIComponent(entry.ident)}`,
            duration_sec: Number.isFinite(dur) && dur > 0 ? Math.round(dur) : undefined,
            thumbnail_url: `https://archive.org/services/img/${encodeURIComponent(entry.ident)}`,
            relevance_score: entry.rel,
          });
          if (out.length >= limit) break;
        } catch {
          // continue to next candidate
        }
      }
      out.sort((a, b) => (b.relevance_score ?? 0) - (a.relevance_score ?? 0));
    } catch {
      // fall through
    }
    return out;
  }

  async searchPlayableVideo(query: string): Promise<{
    status: "success" | "error";
    videos: VideoItem[];
    fallback_used?: boolean;
    low_relevance?: boolean;
    relevance_score?: number;
    error?: string;
  }> {
    const clean = String(query || "").trim();
    const ytMatch = clean.match(/(?:youtube\.com\/(?:watch\?v=|shorts\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
    if (ytMatch) {
      const id = ytMatch[1];
      return {
        status: "success",
        videos: [
          {
            id: `yt_${id}`,
            title: "Video",
            creator: "YouTube Embed",
            source: "youtube",
            stream_url: null,
            embed_url: `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&enablejsapi=1&rel=0`,
            page_url: `https://www.youtube.com/watch?v=${id}`,
            relevance_score: 1,
          },
        ],
        relevance_score: 1,
        low_relevance: false,
      };
    }

    const videos: VideoItem[] = [];
    const seen = new Set<string>();
    const pushUnique = (items: VideoItem[]) => {
      for (const v of items) {
        const k = v.stream_url || v.embed_url || v.id;
        if (!k || seen.has(k)) continue;
        seen.add(k);
        videos.push(v);
      }
    };

    if (clean) {
      pushUnique(await this.fetchArchiveVideos(clean, 5));
    }
    let fallbackUsed = false;
    if (videos.length === 0) {
      fallbackUsed = Boolean(clean);
      pushUnique(await this.fetchArchiveVideos("", 5));
    }
    if (videos.length === 0) {
      return {
        status: "error",
        videos: [],
        error: "Unable to reach playable video streams right now.",
      };
    }
    const topScore = videos[0]?.relevance_score ?? 0;
    const lowRelevance = Boolean(clean) && (fallbackUsed || topScore < 0.4);
    return {
      status: "success",
      videos,
      fallback_used: fallbackUsed,
      low_relevance: lowRelevance,
      relevance_score: topScore,
    };
  }

  migrateLegacyNotes(ownerId: string, legacyContents: string[]): { migrated: number; skipped_duplicates: number } {
    const existing = this.listNotes(ownerId);
    const seen = new Set(existing.map((n) => n.content.trim().toLowerCase().replace(/\s+/g, " ")));
    let migrated = 0;
    let skipped = 0;
    for (const raw of legacyContents) {
      const clean = String(raw || "").trim();
      if (!clean) continue;
      const norm = clean.toLowerCase().replace(/\s+/g, " ");
      if (seen.has(norm)) {
        skipped += 1;
        continue;
      }
      this.saveNote(ownerId, clean);
      seen.add(norm);
      migrated += 1;
    }
    return { migrated, skipped_duplicates: skipped };
  }

  // ==================== 20. FULL SUITE BACKUP / RESTORE & MONGODB REHYDRATION ====================
  private static readonly SUITE_TABLES = [
    "assistant_settings",
    "routines",
    "calendar_events",
    "notes",
    "alarms",
    "focus_sessions",
    "voice_shortcuts",
    "photos",
    "conversation_handoff",
    "emergency_config",
    "email_config",
    "currency_rates",
  ] as const;

  private static readonly SEQ_TABLES = [
    "routines",
    "calendar_events",
    "notes",
    "alarms",
    "focus_sessions",
    "voice_shortcuts",
    "photos",
    "conversation_handoff",
  ] as const;

  private suiteRowKey(table: string, row: Record<string, unknown>): string {
    if (table === "assistant_settings") return `${String(row.owner_id || "primary")}::${String(row.key || "")}`;
    if (table === "emergency_config" || table === "email_config") return String(row.owner_id || "primary");
    if (table === "currency_rates") return String(row.base_code || "USD");
    return String(row.id ?? "");
  }

  exportSnapshot(): SuiteBackupSnapshot {
    const tables: Record<string, Array<Record<string, unknown>>> = {};
    const sequences: Record<string, number> = {};
    for (const tbl of LocalAssistantSuite.SUITE_TABLES) {
      try {
        tables[tbl] = this.db.prepare(`SELECT * FROM ${tbl}`).all() as Array<Record<string, unknown>>;
      } catch {
        tables[tbl] = [];
      }
    }
    for (const tbl of LocalAssistantSuite.SEQ_TABLES) {
      try {
        const seqRow = this.db.prepare("SELECT seq FROM sqlite_sequence WHERE name = ?").get(tbl) as { seq: number } | undefined;
        const maxRow = this.db.prepare(`SELECT COALESCE(MAX(id), 0) AS max_id FROM ${tbl}`).get() as { max_id: number } | undefined;
        sequences[tbl] = Math.max(Number(seqRow?.seq || 0), Number(maxRow?.max_id || 0));
      } catch {
        sequences[tbl] = 0;
      }
    }
    return {
      version: 1,
      exported_at: new Date().toISOString(),
      sequences,
      tables,
    };
  }

  importSnapshot(snapshot: SuiteBackupSnapshot, opts?: { replace?: boolean }): { restored_rows: number; tables: Record<string, number>; sequences: Record<string, number> } {
    if (!snapshot || typeof snapshot !== "object" || !snapshot.tables) {
      throw new Error("Invalid suite backup snapshot.");
    }
    let restored = 0;
    const counts: Record<string, number> = {};
    const tx = this.db.transaction(() => {
      for (const tbl of LocalAssistantSuite.SUITE_TABLES) {
        const rows = Array.isArray(snapshot.tables[tbl]) ? snapshot.tables[tbl] : [];
        if (opts?.replace) {
          this.db.prepare(`DELETE FROM ${tbl}`).run();
        }
        let tableCount = 0;
        for (const row of rows) {
          if (!row || typeof row !== "object") continue;
          const cols = Object.keys(row).filter((c) => /^[a-zA-Z0-9_]+$/.test(c));
          if (!cols.length) continue;
          const placeholders = cols.map(() => "?").join(", ");
          const vals = cols.map((c) => {
            const v = row[c];
            return v === undefined ? null : v;
          });
          try {
            this.db
              .prepare(`INSERT OR REPLACE INTO ${tbl} (${cols.join(", ")}) VALUES (${placeholders})`)
              .run(...vals);
            tableCount++;
            restored++;
          } catch {
            // skip incompatible row
          }
        }
        counts[tbl] = tableCount;
      }
      for (const tbl of LocalAssistantSuite.SEQ_TABLES) {
        const snapSeq = Number(snapshot.sequences?.[tbl] || 0);
        const maxRow = this.db.prepare(`SELECT COALESCE(MAX(id), 0) AS max_id FROM ${tbl}`).get() as { max_id: number } | undefined;
        const targetFloor = Math.max(snapSeq, Number(maxRow?.max_id || 0));
        if (targetFloor > 0) {
          const cur = this.db.prepare("SELECT seq FROM sqlite_sequence WHERE name = ?").get(tbl) as { seq: number } | undefined;
          if (!cur) {
            this.db.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)").run(tbl, targetFloor);
          } else if (Number(cur.seq) < targetFloor) {
            this.db.prepare("UPDATE sqlite_sequence SET seq = ? WHERE name = ?").run(targetFloor, tbl);
          }
        }
      }
    });
    tx();
    this.enforceMonotonicSequences();
    if (this.mongoMirror && this.mongoMirror.isConnected()) {
      for (const tbl of LocalAssistantSuite.SUITE_TABLES) {
        const rows = Array.isArray(snapshot.tables[tbl]) ? snapshot.tables[tbl] : [];
        for (const row of rows) {
          const k = this.suiteRowKey(tbl, row);
          if (k) this.mirrorUpsert(tbl, k, row);
        }
      }
    }
    const seqOut: Record<string, number> = {};
    for (const tbl of LocalAssistantSuite.SEQ_TABLES) {
      const seqRow = this.db.prepare("SELECT seq FROM sqlite_sequence WHERE name = ?").get(tbl) as { seq: number } | undefined;
      seqOut[tbl] = Number(seqRow?.seq || 0);
    }
    return { restored_rows: restored, tables: counts, sequences: seqOut };
  }

  async syncAllToMongo(): Promise<{ synced: number; connected: boolean }> {
    if (!this.mongoMirror || !this.mongoMirror.isConnected()) {
      return { synced: 0, connected: false };
    }
    const snap = this.exportSnapshot();
    let synced = 0;
    for (const tbl of LocalAssistantSuite.SUITE_TABLES) {
      const rows = snap.tables[tbl] || [];
      for (const row of rows) {
        const k = this.suiteRowKey(tbl, row);
        if (!k) continue;
        const ok = await this.mongoMirror.upsertSuiteDoc(`suite_${tbl}`, k, row);
        if (ok) synced++;
      }
    }
    for (const tbl of LocalAssistantSuite.SEQ_TABLES) {
      const seq = Number(snap.sequences[tbl] || 0);
      if (seq > 0) await this.mongoMirror.setMongoSequenceFloor(`suite_${tbl}`, seq);
    }
    return { synced, connected: true };
  }

  async rehydrateFromMongo(): Promise<{ loaded: number; connected: boolean }> {
    if (!this.mongoMirror || !this.mongoMirror.isConnected()) {
      return { loaded: 0, connected: false };
    }
    const tables: Record<string, Array<Record<string, unknown>>> = {};
    const sequences: Record<string, number> = {};
    let totalDocs = 0;
    for (const tbl of LocalAssistantSuite.SUITE_TABLES) {
      const docs = await this.mongoMirror.readSuiteCollection(`suite_${tbl}`);
      tables[tbl] = docs;
      totalDocs += docs.length;
    }
    const mongoCounters = await this.mongoMirror.readAllMongoCounters();
    for (const tbl of LocalAssistantSuite.SEQ_TABLES) {
      sequences[tbl] = Number(mongoCounters[`suite_${tbl}`] || 0);
    }
    if (totalDocs === 0 && Object.values(sequences).every((v) => v === 0)) {
      // MongoDB is empty — seed it from local cache so nothing is lost
      await this.syncAllToMongo();
      return { loaded: 0, connected: true };
    }
    const imported = this.importSnapshot({
      version: 1,
      exported_at: new Date().toISOString(),
      sequences,
      tables,
    });
    return { loaded: imported.restored_rows, connected: true };
  }
}
