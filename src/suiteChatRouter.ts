import { isReminderCreationCommand, isTaskCreationCommand, isVoiceCorrectionDirective } from "./invariants.js";
import type { FileManager } from "./fileManager.js";
import type { LocalAssistantSuite } from "./localAssistantSuite.js";
import type { TimerStore } from "./stores.js";

export interface SuiteChatAction {
  type:
    | "music_play"
    | "music_control"
    | "video_play"
    | "video_control"
    | "speak_translation"
    | "start_focus"
    | "stop_focus"
    | "alarm_set"
    | "timer_set"
    | "take_photo"
    | "describe_screen"
    | "navigation_route"
    | "open_suite_tab"
    | "stopwatch_control"
    | "sos_sent"
    | "sos_confirm";
  payload: Record<string, unknown>;
}

export interface SuiteChatResult {
  handled: boolean;
  response?: string;
  suite_action?: SuiteChatAction | null;
  feature?: string;
  expanded_actions?: string[];
}

export interface SuiteChatContext {
  message: string;
  ownerId: string;
  isGuest: boolean;
  suite: LocalAssistantSuite;
  fileManager: FileManager;
  timerStore: TimerStore;
  location?: { lat: number; lon: number } | null;
  savedCity?: string | null;
  timezone?: string;
  shortcutDepth?: number;
}

const PROTECTED_CORE_RE =
  /\b(?:my\s+(?:profile|name|email|phone|number|city|location|school|goal|course|favorite)|remember\s+that|save\s+my\s+|torch|flashlight|brightness|airplane\s+mode|front\s+gate|back\s+gate|open\s+gate|close\s+gate|unlock\s+door|lock\s+door|vibrate|vibration)\b/i;

function isHardwareVolumeOnly(msg: string): boolean {
  const lower = msg.toLowerCase();
  if (/\b(?:music|player|track|song|radio|audio\s+player)\s+volume\b/.test(lower)) return false;
  return /\b(?:device|phone|system|ringer|media)?\s*volume\b/.test(lower) && !/\b(?:music|song|track|radio)\b/.test(lower);
}

function guestBlocked(featureLabel: string): SuiteChatResult {
  return {
    handled: true,
    feature: featureLabel,
    response: `${featureLabel} requires a signed-in account. This is a signed-out guest session, so it stays isolated and does not save or read personal data.`,
    suite_action: null,
  };
}

const NUMBER_WORDS: Record<string, number> = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  couple: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  ninety: 90,
};

function parseWordOrDigitNumber(token: string): number | null {
  const clean = token.trim().toLowerCase();
  if (/^\d+(?:\.\d+)?$/.test(clean)) return Number(clean);
  if (clean in NUMBER_WORDS) return NUMBER_WORDS[clean];
  const parts = clean.split(/[\s-]+/).filter(Boolean);
  if (parts.length === 2 && parts[0] in NUMBER_WORDS && parts[1] in NUMBER_WORDS) {
    return NUMBER_WORDS[parts[0]] + NUMBER_WORDS[parts[1]];
  }
  return null;
}

function parseTimerIntent(raw: string): { seconds: number; display: string; label: string } | null {
  const cleaned = raw.replace(/[?!.]+$/g, "").trim();
  const lower = cleaned.toLowerCase();

  // Require clear timer / countdown / clock intent
  const hasTimerWord = /\b(?:timer|countdown|count\s+down|stopwatch|time\s+me|on\s+the\s+clock|set\s+(?:a\s+)?clock|alarm\s+in)\b/i.test(lower);
  if (!hasTimerWord) return null;
  if (/\bstopwatch\b/i.test(lower)) return null;

  // Special fractional phrases
  if (/\bhalf\s+(?:an?\s+)?hour\b/i.test(lower)) {
    return { seconds: 1800, display: "30 minutes", label: "Timer" };
  }
  if (/\b(?:a\s+)?quarter\s+(?:of\s+an?\s+)?hour\b/i.test(lower)) {
    return { seconds: 900, display: "15 minutes", label: "Timer" };
  }

  // Match compound or single duration anywhere in the utterance
  const numPattern =
    "(?:\\d+(?:\\.\\d+)?|(?:twenty|thirty|forty|fifty|sixty|ninety)[\\s-]+(?:one|two|three|four|five|six|seven|eight|nine)|a|an|one|two|couple(?:\\s+of)?|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|twenty|thirty|forty|fifty|sixty|ninety)";
  const unitPattern = "(seconds?|secs?|sec|s|minutes?|mins?|min|m|hours?|hrs?|hr|h)";
  const durRe = new RegExp(`\\b(${numPattern})\\s*[-]?\\s*${unitPattern}\\b`, "gi");
  let totalSec = 0;
  const matchedLabels: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = durRe.exec(cleaned)) !== null) {
    const rawNum = m[1].replace(/\s+of$/i, "").trim();
    const val = parseWordOrDigitNumber(rawNum);
    if (val === null || !Number.isFinite(val) || val <= 0) continue;
    const unit = m[2].toLowerCase();
    if (unit.startsWith("h")) {
      totalSec += val * 3600;
      matchedLabels.push(`${val} ${val === 1 ? "hour" : "hours"}`);
    } else if (unit.startsWith("m")) {
      totalSec += val * 60;
      matchedLabels.push(`${val} ${val === 1 ? "minute" : "minutes"}`);
    } else {
      totalSec += val;
      matchedLabels.push(`${val} ${val === 1 ? "second" : "seconds"}`);
    }
  }
  if (totalSec <= 0) return null;

  const labelMatch = cleaned.match(/\b(?:called|labeled|named)\s+(.+)$/i);
  const label = labelMatch ? labelMatch[1].trim().slice(0, 80) : "Timer";
  return {
    seconds: Math.max(1, Math.min(86400, Math.round(totalSec))),
    display: matchedLabels.join(" "),
    label: label || "Timer",
  };
}

function isWeatherIntent(raw: string): boolean {
  const lower = raw.toLowerCase();
  // Defer compound time+weather requests to the core orchestrator so both are answered together
  if (/\btime\b/i.test(lower) && /\b(?:weather|forecast|temperature|temp\b)\b/i.test(lower)) {
    return false;
  }
  // Never hijack creative/media generation requests that merely mention weather words as a topic
  if (
    /\b(?:generate|create|compose|write|draw|paint|render|synthesize|produce|make\s+(?:a|an|me))\b/i.test(lower) &&
    /\b(?:image|picture|photo|portrait|artwork|wallpaper|video|clip|mp4|mp3|wav|song|music|audio|track|beat|melody|poem|story|novel|essay|script|lyrics|film|movie)\b/i.test(lower)
  ) {
    return false;
  }
  if (/\b(?:about|of|featuring|depicting|titled|called|named)\s+(?:the\s+|a\s+|an\s+)?(?:rain|storm|thunderstorm|snow|wind|clouds?|sun|fog|drizzle|weather)\b/i.test(lower) && !/\b(?:weather|forecast|temperature|temp\b|degrees?|celsius|fahrenheit|humidity|chance\s+of\s+rain|will\s+it\s+rain)\b/i.test(lower)) {
    return false;
  }
  if (/\b(?:weather|forecast|temperature|temp\b|rainfall|rain(?:ing|y)?|precipitation|humidity|wind(?:y|\s+speed)?|drizzle|thunderstorm|storm(?:y)?|snow(?:ing|y)?|sunny|cloudy|overcast|foggy|heat\s*index|feels\s+like)\b/i.test(lower)) {
    return true;
  }
  if (/\b(?:how|is\s+it|will\s+it)\b.*\b(?:hot|cold|warm|cool|chilly|freezing|humid|dry|wet)\b/i.test(lower)) {
    return true;
  }
  return false;
}

const NON_PLACE_TOKENS_RE =
  /^(?:the|my|this|that|current|local|live|today'?s?|tomorrow'?s?|tonight'?s?|outside|here|now|right|time|date|clock|day|week|month|year|morning|afternoon|evening|night|area|future|general|short|advance|case|order|degrees?|celsius|fahrenheit|percent|weather|forecast|temperature|temp|conditions|report|briefing|update|summary|news|and|or|is|are|was|will|be|like|please|what|whats|how|hows|tell|me|for|in|at|of|about|around|near)$/i;

function isPlausiblePlaceCandidate(cand: string): boolean {
  const trimmed = cand.replace(/^[,;:\s]+|[,;:\s]+$/g, "").trim();
  if (trimmed.length < 2) return false;
  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.length > 6) return false;
  // Reject candidates composed only of filler/temporal/weather words or trailing conjunctions
  if (/^(?:and|or|with|without|the|a|an)$/i.test(words[words.length - 1])) return false;
  if (/^(?:time|date|weather|forecast|temperature|news)\b/i.test(words[0])) return false;
  if (words.every((w) => NON_PLACE_TOKENS_RE.test(w))) return false;
  if (/^(?:the\s+)?my\s+area$/i.test(trimmed)) return false;
  return true;
}

function extractWeatherPlace(raw: string): string {
  const cleaned = raw.replace(/[?!.]+$/g, "").trim();
  const stripTail = (s: string) =>
    s
      .replace(
        /\s+(?:today|tomorrow|tonight|right\s+now|now|currently|this\s+(?:morning|afternoon|evening|week|weekend)|outside|at\s+the\s+moment|please|jarvis|friday|vision|buddy|sir|boss)\s*$/i,
        ""
      )
      .replace(/^(?:the|my)\s+/i, "")
      .replace(/[,;:]+$/g, "")
      .trim();

  // Pattern 1: explicit preposition anywhere followed by place name
  const prepRe = /\b(?:in|at|for|around|near|of)\s+([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ\s,'-]{1,60})/gi;
  let lastPlace = "";
  let m: RegExpExecArray | null;
  while ((m = prepRe.exec(cleaned)) !== null) {
    let cand = m[1].trim();
    for (let i = 0; i < 4; i++) {
      const next = stripTail(cand);
      if (next === cand) break;
      cand = next;
    }
    if (isPlausiblePlaceCandidate(cand)) {
      lastPlace = cand;
    }
  }
  if (lastPlace) return lastPlace;

  // Pattern 2: "<place> weather/forecast/temperature"
  const leadMatch = cleaned.match(/^(?:(?:check|show|get|give\s+me)\s+)?([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ\s,'-]{1,50}?)\s+(?:weather|forecast|temperature|temp|conditions)\b/i);
  if (leadMatch) {
    let cand = leadMatch[1].trim();
    for (let i = 0; i < 6; i++) {
      const next = stripTail(
        cand.replace(/^(?:what(?:'s|\s+is)|how(?:'s|\s+is)|tell\s+me|check|show|get|the|a|an|current|local|live|today'?s?|tomorrow'?s?|right\s+now)\s+/i, "")
      );
      if (next === cand) break;
      cand = next;
    }
    if (isPlausiblePlaceCandidate(cand)) {
      return cand;
    }
  }

  // Pattern 3: "weather/forecast <place>" without preposition
  const tailMatch = cleaned.match(/\b(?:weather|forecast|temperature)\s+([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ\s,'-]{1,50})$/i);
  if (tailMatch) {
    let cand = tailMatch[1].trim();
    for (let i = 0; i < 4; i++) {
      const next = stripTail(cand);
      if (next === cand) break;
      cand = next;
    }
    if (isPlausiblePlaceCandidate(cand)) {
      return cand;
    }
  }
  return "";
}

export function classifyCoreIntent(raw: string): {
  hasTimeSignal: boolean;
  hasReminderSignal: boolean;
  hasTaskSignal: boolean;
  hasNoteSignal: boolean;
  hasVideoSignal: boolean;
  hasMusicSignal: boolean;
} {
  const lower = raw.toLowerCase();
  const hasTimeSignal =
    /\b(?:at\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?|in\s+(?:\d+|a|an|one|two|three|five|ten|fifteen|twenty|thirty|half)\s*(?:seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?)|tomorrow|tonight|later|next\s+(?:week|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|by\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?|on\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|this\s+(?:morning|afternoon|evening|night)|due\b)\b/i.test(
      lower
    );
  const hasReminderSignal =
    /\b(?:remind\s+me|don'?t\s+let\s+me\s+forget|alert\s+me|notify\s+me|ping\s+me|wake\s+me|set\s+(?:a\s+)?reminder)\b/i.test(
      lower
    ) || (hasTimeSignal && /\b(?:need\s+to|have\s+to|must|gotta|remember\s+to)\b/i.test(lower));
  const hasTaskSignal =
    /\b(?:(?:add|create|new|log|make|put)\s+(?:a\s+|an\s+|my\s+)?(?:task|to[\s-]?do|work\s+item|action\s+item)|(?:to|in)\s+my\s+(?:tasks?|to[\s-]?do(?:\s+list)?))\b/i.test(
      lower
    );
  const hasNoteSignal =
    /\b(?:note|notes|memo|memos|idea|ideas|jot(?:\s+down)?|write\s+down|put\s+down|record\s+this|in\s+my\s+notes|to\s+my\s+notes)\b/i.test(
      lower
    );
  const video = detectVideoPlayIntent(raw);
  const music = detectMusicPlayIntent(raw);
  return {
    hasTimeSignal,
    hasReminderSignal,
    hasTaskSignal,
    hasNoteSignal,
    hasVideoSignal: video.isPlay,
    hasMusicSignal: music.isPlay,
  };
}

function detectVideoPlayIntent(raw: string): { isPlay: boolean; query: string } {
  const cleaned = raw.replace(/[?!.]+$/g, "").trim();
  const lower = cleaned.toLowerCase();

  // Exclude video generation/editing requests, game discussions, and system/personal/3D commands
  if (/\b(?:generate|create|make\s+me\s+a\s+new|render|export|edit|compress|convert)\s+(?:a\s+)?(?:video|clip|movie|film)\b/i.test(lower)) {
    return { isPlay: false, query: "" };
  }
  if (/\bvideo\s+games?\b/i.test(lower)) return { isPlay: false, query: "" };
  if (
    /\b(?:3d\s+(?:model|bracket|gizmo|cad|mesh|script|drone)|build\s+a\s+3d|show\s+(?:me\s+)?(?:my\s+|the\s+|all\s+)?(?:battery|telemetry|stored|details?|profile|info|data|notes?|tasks?|reminders?|calendar|events?|emails?|settings?|status|files?|code|script|capabilities|routines?|shortcuts?))\b/i.test(
      lower
    )
  ) {
    return { isPlay: false, query: "" };
  }

  const videoNounRe =
    /\b(?:videos?|clips?|movies?|films?|footage|documentar(?:y|ies)|reels?|trailers?|tv\s+shows?|web\s+series|episodes?|series|watch\s+party)\b|\b(?:tv|comedy|drama|live|new|favorite|popular|full)\s+shows\b/i;
  const watchVerbRe = /\b(?:play|watch|stream|show|put\s+on|open|load|queue|start|cue|launch|pull\s+up|find\s+and\s+play|let(?:'s|\s+us)\s+watch|want\s+to\s+watch|wanna\s+watch|recommend\s+and\s+play|give\s+me)\b/i;
  const ytUrlMatch = cleaned.match(/(?:https?:\/\/)?(?:www\.)?(?:youtube\.com\/(?:watch\?v=|shorts\/)|youtu\.be\/)[a-zA-Z0-9_-]{11}/i);

  const isPlay =
    (Boolean(ytUrlMatch) && /\b(?:watch|video|clip|movie|film|tv\s+show)\b/i.test(lower)) ||
    (watchVerbRe.test(lower) && videoNounRe.test(lower)) ||
    /^watch\s+/i.test(lower);

  if (!isPlay) return { isPlay: false, query: "" };
  if (ytUrlMatch) return { isPlay: true, query: ytUrlMatch[0] };

  const query = cleaned
    .replace(/^(?:please\s+|can\s+you\s+|could\s+you\s+|would\s+you\s+|hey\s+|yo\s+|jarvis\s+|friday\s+|vision\s+)*/gi, "")
    .replace(/^(?:play|watch|stream|show\s+me|show|put\s+on|open|load|queue|start|cue|launch|pull\s+up|find\s+and\s+play|give\s+me|let(?:'s|\s+us)\s+watch|i\s+(?:want|wanna|would\s+like|'d\s+like)\s+to\s+watch)\s+/i, "")
    .replace(/\b(?:for\s+me|right\s+now|please|now|in\s+app|in-app|on\s+screen|full\s*screen|some|any|a|an|the|videos?|clips?|movies?|films?|footage|about|of)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();

  return { isPlay: true, query };
}

function detectMusicPlayIntent(raw: string): { isPlay: boolean; query: string } {
  const cleaned = raw.replace(/[?!.]+$/g, "").trim();
  const lower = cleaned.toLowerCase();

  // Exclude games, sports, acting roles, instruments, creative writing, file lookups, and educational "how to" queries
  if (/\b(?:chess|checkers|tic[\s-]?tac|soccer|football|basketball|tennis|cricket|golf|cards|poker|video\s+games?|board\s+games?|a\s+game|games|the\s+role|role\s+of|devil'?s\s+advocate|along\b|fair\b|safe\b|dumb\b|it\s+cool|by\s+ear|pretend|how\s+to\s+play|learn\s+to\s+play|write\s+(?:a\s+)?(?:song|melody|beat|lyrics)|compose\s+(?:a\s+)?(?:song|melody|beat|music)|generate\s+(?:a\s+)?(?:song|music|beat|audio)|lyrics\s+(?:for|to|of)|find\s+(?:my\s+)?(?:music|audio)\s+file)\b/i.test(lower)) {
    return { isPlay: false, query: "" };
  }
  if (/^play\s+with\b/i.test(lower)) return { isPlay: false, query: "" };
  if (detectVideoPlayIntent(raw).isPlay) return { isPlay: false, query: "" };

  const strippedLead = cleaned
    .replace(/^(?:please\s+|can\s+you\s+|could\s+you\s+|would\s+you\s+|hey\s+|yo\s+|jarvis\s+|friday\s+|vision\s+|buddy\s+|sir\s+|boss\s+)*/gi, "")
    .trim();
  const strippedLower = strippedLead.toLowerCase();

  const audioNounRe = /\b(?:music|song|songs|track|tracks|tune|tunes|audio|radio|station|fm|beat|beats|soundtrack|playlist|melody|melodies|jams?|vibes?|album|artist|podcast|singing)\b/i;
  const playVerbRe = /\b(?:play|put\s+on|spin|queue|stream|start|drop|blast|turn\s+on|cue|launch|load|hit\s+me\s+with|throw\s+on|find(?:\s+me)?|let(?:'s|\s+us)\s+(?:hear|listen)|want\s+to\s+(?:hear|listen)|wanna\s+(?:hear|listen)|give\s+me|need|hear|listen)\b/i;

  const isPlay =
    (playVerbRe.test(lower) && audioNounRe.test(lower)) ||
    /^play\s+/i.test(strippedLower) ||
    /^spin\s+(?!up\b|off\b|around\b|out\b)/i.test(strippedLower) ||
    /^put\s+(?:on\s+)?(?:some(?:thing)?|anything)\b/i.test(strippedLower) ||
    /^throw\s+on\s+/i.test(strippedLower) ||
    /^(?:listen|listening)\s+to\s+/i.test(strippedLower);

  if (!isPlay) return { isPlay: false, query: "" };

  // Strip raw YouTube links so music ALWAYS goes through in-app audio streams
  const query = strippedLead
    .replace(/https?:\/\/(?:www\.)?(?:youtube\.com|youtu\.be)\/\S+/gi, " ")
    .replace(/^(?:play|put\s+on|throw\s+on|hit\s+me\s+with|spin|queue|stream|start|drop|blast|turn\s+on|cue|launch|load|find(?:\s+me)?|give\s+me|let(?:'s|\s+us)\s+(?:hear|listen\s+to)|i\s+(?:want|wanna|would\s+like|'d\s+like)\s+to\s+(?:hear|listen\s+to)|listen\s+to)\s+/i, "")
    .replace(/\b(?:for\s+me|right\s+now|please|now|some|any|a|an|the|music|songs?|tracks?|tunes?|audio|on\s+youtube|youtube|yt|me)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();

  return { isPlay: true, query };
}

export async function routeSuiteChatCommand(ctx: SuiteChatContext): Promise<SuiteChatResult> {
  const raw = String(ctx.message || "").trim();
  if (!raw) return { handled: false };
  const lower = raw.toLowerCase();

  // Never hijack existing core gates, profile saves, tasks, reminders, or hardware commands
  if (isVoiceCorrectionDirective(raw)) return { handled: false };
  if (isTaskCreationCommand(raw)) return { handled: false };
  if (isReminderCreationCommand(raw) && !parseTimerIntent(raw)) return { handled: false };
  if (isHardwareVolumeOnly(raw)) return { handled: false };

  // 18. Emergency SOS confirmation follow-up
  if (!ctx.isGuest && ctx.suite.hasPendingSos(ctx.ownerId)) {
    if (/^(?:confirm\s+sos|send\s+sos(?:\s+now)?|confirm\s+emergency|yes\s+send\s+sos)$/i.test(raw)) {
      const sent = await ctx.suite.sendSosAlert({
        owner_id: ctx.ownerId,
        location: ctx.location || null,
        fromPendingConfirmation: true,
      });
      return {
        handled: true,
        feature: "emergency_sos",
        response: sent.message,
        suite_action: sent.ok ? { type: "sos_sent", payload: { contact_label: sent.contact_label } } : null,
      };
    }
    if (/^(?:cancel|cancel\s+sos|stop|nevermind|no)$/i.test(raw)) {
      ctx.suite.cancelPendingSos(ctx.ownerId);
      return { handled: true, feature: "emergency_sos", response: "SOS request cancelled. No alert was sent.", suite_action: null };
    }
  }

  // 18. Emergency / SOS trigger (confirm first unless user says "emergency now" / "sos now")
  if (/\b(?:call\s+for\s+help|send\s+(?:an?\s+)?sos|trigger\s+sos|sos\s+now|emergency\s+now)\b/i.test(lower) || /^sos[.!]*$/i.test(raw)) {
    if (ctx.isGuest) return guestBlocked("Emergency SOS alerts");
    const immediate = /\b(?:emergency\s+now|sos\s+now|send\s+sos\s+now)\b/i.test(lower);
    if (immediate) {
      const sent = await ctx.suite.sendSosAlert({
        owner_id: ctx.ownerId,
        message: "Immediate SOS alert triggered by owner.",
        location: ctx.location || null,
      });
      return {
        handled: true,
        feature: "emergency_sos",
        response: sent.message,
        suite_action: sent.ok ? { type: "sos_sent", payload: { contact_label: sent.contact_label } } : null,
      };
    }
    const conf = ctx.suite.requestSosConfirmation(
      ctx.ownerId,
      "Owner requested an SOS alert.",
      ctx.location || null
    );
    return {
      handled: true,
      feature: "emergency_sos",
      response: conf.message,
      suite_action: { type: "sos_confirm", payload: { configured: conf.configured, contact_label: conf.contact_label } },
    };
  }

  // 17. Voice Shortcuts — match before other commands (with loop depth guard)
  if (!ctx.isGuest && (ctx.shortcutDepth || 0) === 0) {
    const createSc = raw.match(/^(?:when\s+i\s+say|voice\s+shortcut)\s+["']?([^"',]+?)["']?\s*(?:,|then|:|->)\s*(?:do\s+|run\s+)?(.+)$/i);
    if (createSc && !/\bevery\s+(?:morning|day|evening|night|afternoon)\b/i.test(lower)) {
      const trigger = createSc[1].trim();
      const actionList = createSc[2]
        .split(/\s+and\s+then\s+|\s*;\s*/i)
        .map((s) => s.trim())
        .filter(Boolean);
      const saved = ctx.suite.saveVoiceShortcut(ctx.ownerId, trigger, actionList);
      return {
        handled: true,
        feature: "voice_shortcuts",
        response: `Saved voice shortcut: when you say **"${saved.trigger_phrase}"**, I'll run: ${saved.actions.join("; ")}.`,
        suite_action: null,
      };
    }
    if (/^(?:list|show|view)\s+(?:my\s+)?(?:voice\s+)?shortcuts[.!?]*$/i.test(raw)) {
      const list = ctx.suite.listVoiceShortcuts(ctx.ownerId);
      return {
        handled: true,
        feature: "voice_shortcuts",
        response:
          list.length === 0
            ? "No voice shortcuts saved yet."
            : list.map((s) => `- **#${s.id}** "${s.trigger_phrase}" → ${s.actions.join("; ")}`).join("\n"),
        suite_action: { type: "open_suite_tab", payload: { tab: "shortcuts" } },
      };
    }
    const delSc = raw.match(/^(?:delete|remove)\s+(?:voice\s+)?shortcut\s+#?(\d+)$/i);
    if (delSc) {
      const ok = ctx.suite.deleteVoiceShortcut(ctx.ownerId, Number(delSc[1]));
      return {
        handled: true,
        feature: "voice_shortcuts",
        response: ok ? `Deleted voice shortcut #${delSc[1]}.` : `Voice shortcut #${delSc[1]} not found.`,
      };
    }

    const matchedShortcut = ctx.suite.matchVoiceShortcut(ctx.ownerId, raw);
    if (matchedShortcut) {
      const lines: string[] = [`Running shortcut **"${matchedShortcut.trigger_phrase}"**:`];
      let firstAction: SuiteChatAction | null = null;
      for (const act of matchedShortcut.actions) {
        const sub = await routeSuiteChatCommand({ ...ctx, message: act, shortcutDepth: 1 });
        if (sub.handled && sub.response) {
          lines.push(`- ${sub.response}`);
          if (!firstAction && sub.suite_action) firstAction = sub.suite_action;
        } else {
          lines.push(`- Queued: ${act}`);
        }
      }
      return {
        handled: true,
        feature: "voice_shortcuts",
        response: lines.join("\n"),
        suite_action: firstAction,
        expanded_actions: matchedShortcut.actions,
      };
    }
  }

  // 10. Notes / Ideas — Single source of truth (Suite notes table ONLY).
  // Signal-gated: reminders (action + time/later) and tasks (work item) stay strictly in their own stores.
  const signals = classifyCoreIntent(raw);
  const strippedNoteLead = raw
    .replace(/^(?:please\s+|can\s+you\s+|could\s+you\s+|would\s+you\s+|hey\s+|yo\s+|jarvis\s+|friday\s+|vision\s+)*/gi, "")
    .trim();
  const saveNoteMatch =
    strippedNoteLead.match(/^(?:save|add|take|create|jot(?:\s+down)?|write(?:\s+down)?|record|keep|log|put(?:\s+down)?|store|capture|make)\s+(?:a\s+|an\s+|this\s+|new\s+|my\s+)?(?:note|idea|memo)(?:\s+(?:saying|that|reading|titled|called|about))?\s*[:,-]?\s+(.+)$/i) ||
    strippedNoteLead.match(/^(?:add|put|save|log|append)\s+(?:this\s+|that\s+)?(.+?)\s+(?:to|in|into)\s+(?:my\s+)?(?:notes|ideas|memos)[.!?]*$/i) ||
    strippedNoteLead.match(/^(?:add|put|save|log|append|store|record)\s+(?:to|in|into)\s+(?:my\s+)?(?:notes|ideas|memos)(?:\s+(?:that|saying|reading))?\s*[:,-]?\s+(.+)$/i) ||
    strippedNoteLead.match(/^(?:jot|write|put)\s+down\s*[:,-]?\s+(.+)$/i) ||
    strippedNoteLead.match(/^(?:note|memo)(?:\s+down|\s+this|\s+that)?\s*[:,-]\s+(.+)$/i) ||
    strippedNoteLead.match(/^(?:note|memo)\s+(?:down|this|that)\s+(.+)$/i);
  if (
    saveNoteMatch &&
    saveNoteMatch[1].trim() &&
    !signals.hasReminderSignal &&
    !signals.hasTaskSignal
  ) {
    if (ctx.isGuest) return guestBlocked("Notes");
    const note = ctx.suite.saveNote(ctx.ownerId, saveNoteMatch[1].trim());
    return {
      handled: true,
      feature: "notes",
      response: `Saved note **#${note.id}**: "${note.content}"`,
    };
  }
  const searchNoteMatch = strippedNoteLead.match(
    /^(?:search|find|lookup|look\s+up)\s+(?:in\s+)?(?:my\s+)?(?:saved\s+)?(?:notes|ideas|memos)\s+(?:for\s+)?(.+?)[.!?]*$/i
  );
  if (searchNoteMatch && searchNoteMatch[1].trim()) {
    if (ctx.isGuest) return guestBlocked("Notes");
    const needle = searchNoteMatch[1].trim().toLowerCase();
    const list = ctx.suite.listNotes(ctx.ownerId).filter((n) => n.content.toLowerCase().includes(needle));
    return {
      handled: true,
      feature: "notes",
      response:
        list.length === 0
          ? `No saved notes matched "${searchNoteMatch[1].trim()}".`
          : `**Matching Notes (${list.length}):**\n` + list.map((n) => `- **#${n.id}** ${n.content}`).join("\n"),
      suite_action: { type: "open_suite_tab", payload: { tab: "notes" } },
    };
  }
  if (
    /^(?:list|show|read|view|get|open|display|pull\s+up|fetch|give\s+me)\s+(?:all\s+(?:of\s+)?)?(?:my\s+|every\s+)?(?:saved\s+)?(?:notes|ideas|memos)(?:\s+please)?[.!?]*$/i.test(
      strippedNoteLead
    ) ||
    /^(?:what(?:'s|\s+are|\s+is\s+in|\s+do\s+i\s+have\s+in)|read\s+back|check)\s+(?:all\s+(?:of\s+)?)?(?:my\s+|every\s+)?(?:saved\s+)?(?:notes|ideas|memos)(?:\s+do\s+i\s+have)?[.!?]*$/i.test(
      strippedNoteLead
    ) ||
    /^what\s+(?:notes|ideas|memos)\s+do\s+i\s+have[.!?]*$/i.test(strippedNoteLead)
  ) {
    if (ctx.isGuest) return guestBlocked("Notes");
    const list = ctx.suite.listNotes(ctx.ownerId);
    return {
      handled: true,
      feature: "notes",
      response:
        list.length === 0
          ? "You have no saved notes yet."
          : `**Your Notes (${list.length}):**\n` + list.map((n) => `- **#${n.id}** ${n.content}`).join("\n"),
      suite_action: { type: "open_suite_tab", payload: { tab: "notes" } },
    };
  }
  const delNoteMatch = strippedNoteLead.match(/^(?:delete|remove|erase|clear)\s+(?:my\s+)?(?:note|idea|memo)\s+#?(\d+)[.!?]*$/i);
  if (delNoteMatch) {
    if (ctx.isGuest) return guestBlocked("Notes");
    const ok = ctx.suite.deleteNote(ctx.ownerId, Number(delNoteMatch[1]));
    return { handled: true, feature: "notes", response: ok ? `Deleted note #${delNoteMatch[1]}.` : `Note #${delNoteMatch[1]} not found.` };
  }

  // Bail out before touching any profile / hardware / gate wording
  if (PROTECTED_CORE_RE.test(lower)) return { handled: false };

  // 1. Routines / Automations
  const routineMatch = raw.match(
    /^every\s+(morning|day|evening|night|afternoon)\s+at\s+(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)\s+(?:do\s+|run\s+|to\s+)?(.+)$/i
  );
  if (routineMatch) {
    if (ctx.isGuest) return guestBlocked("Routines");
    const period = routineMatch[1].toLowerCase();
    let timeStr = routineMatch[2].trim();
    if (!/am|pm|:/i.test(timeStr)) {
      const n = Number(timeStr);
      if (period === "morning" && n >= 1 && n <= 11) timeStr = `${n}am`;
      else if ((period === "evening" || period === "night" || period === "afternoon") && n >= 1 && n <= 11) timeStr = `${n}pm`;
    }
    const actions = routineMatch[3]
      .split(/\s+and\s+then\s+|\s*;\s*/i)
      .map((s) => s.trim())
      .filter(Boolean);
    const created = ctx.suite.createRoutine({
      owner_id: ctx.ownerId,
      name: `Daily ${period} (${timeStr})`,
      trigger_time: timeStr,
      actions,
      timezone: ctx.timezone || "Africa/Lagos",
    });
    return {
      handled: true,
      feature: "routines",
      response: `Routine **#${created.id}** saved: runs daily at **${created.trigger_time}** (${created.timezone}) → ${created.actions.join("; ")}.`,
    };
  }
  if (/^(?:list|show|view)\s+(?:my\s+)?routines[.!?]*$/i.test(raw)) {
    if (ctx.isGuest) return guestBlocked("Routines");
    const list = ctx.suite.listRoutines(ctx.ownerId);
    return {
      handled: true,
      feature: "routines",
      response:
        list.length === 0
          ? "No routines saved yet."
          : list
              .map(
                (r) =>
                  `- **#${r.id}** ${r.name} — daily ${r.trigger_time} [${r.enabled ? "ACTIVE" : "PAUSED"}] → ${r.actions.join("; ")}`
              )
              .join("\n"),
      suite_action: { type: "open_suite_tab", payload: { tab: "routines" } },
    };
  }
  const toggleRoutine = raw.match(/^(pause|resume|enable|disable|delete|remove)\s+routine\s+#?(\d+)$/i);
  if (toggleRoutine) {
    if (ctx.isGuest) return guestBlocked("Routines");
    const verb = toggleRoutine[1].toLowerCase();
    const id = Number(toggleRoutine[2]);
    if (verb === "delete" || verb === "remove") {
      const ok = ctx.suite.deleteRoutine(ctx.ownerId, id);
      return { handled: true, feature: "routines", response: ok ? `Deleted routine #${id}.` : `Routine #${id} not found.` };
    }
    const enable = verb === "resume" || verb === "enable";
    const updated = ctx.suite.setRoutineEnabled(ctx.ownerId, id, enable);
    return {
      handled: true,
      feature: "routines",
      response: updated ? `Routine #${id} is now **${enable ? "ACTIVE" : "PAUSED"}**.` : `Routine #${id} not found.`,
    };
  }

  // 2. Proactive check-in toggle
  const checkInToggle = raw.match(/^(turn\s+off|disable|turn\s+on|enable)\s+(?:daily\s+)?(?:proactive\s+)?check[\s-]?in$/i);
  if (checkInToggle) {
    if (ctx.isGuest) return guestBlocked("Proactive check-in");
    const enable = /^turn\s+on|enable/i.test(checkInToggle[1]);
    const cfg = ctx.suite.setCheckInConfig(ctx.ownerId, { enabled: enable });
    return {
      handled: true,
      feature: "proactive_checkin",
      response: `Daily proactive check-in is now **${cfg.enabled ? `ON (${cfg.time})` : "OFF"}**.`,
    };
  }
  if (/^(?:daily\s+)?check[\s-]?in(?:\s+now)?[.!?]*$/i.test(raw)) {
    if (ctx.isGuest) return guestBlocked("Proactive check-in");
    const msg = ctx.suite.buildCheckInMessage(ctx.ownerId);
    return { handled: true, feature: "proactive_checkin", response: msg.message };
  }

  // (Notes / Ideas handled above PROTECTED_CORE_RE so they never bypass into profile memories.)

  // 3. Calendar
  const addCalMatch = raw.match(
    /^(?:add|create|schedule)\s+(?:a\s+)?(?:calendar\s+)?(?:event|meeting|appointment)\s+(.+?)\s+(?:on\s+|at\s+|for\s+)?((?:today|tomorrow|day\s+after\s+tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday|\d{4}-\d{2}-\d{2}).*|\d{1,2}(?::\d{2})?\s*(?:am|pm))$/i
  );
  if (addCalMatch) {
    if (ctx.isGuest) return guestBlocked("Calendar");
    try {
      const title = addCalMatch[1].replace(/\b(?:called|titled)\b/gi, "").trim();
      const ev = ctx.suite.createCalendarEvent({
        owner_id: ctx.ownerId,
        title: title || "Event",
        start_at: addCalMatch[2].trim(),
      });
      return {
        handled: true,
        feature: "calendar",
        response: `Calendar event **#${ev.id}** added: **${ev.title}** at ${new Date(ev.start_at).toLocaleString()} (10-minute alert enabled).`,
      };
    } catch (err) {
      return { handled: true, feature: "calendar", response: err instanceof Error ? err.message : "Could not add event." };
    }
  }
  if (/^(?:list|show|check|view)\s+(?:my\s+)?(?:calendar|events|upcoming\s+events)[.!?]*$/i.test(raw)) {
    if (ctx.isGuest) return guestBlocked("Calendar");
    const list = ctx.suite.listCalendarEvents(ctx.ownerId, true);
    return {
      handled: true,
      feature: "calendar",
      response:
        list.length === 0
          ? "No upcoming calendar events."
          : list.slice(0, 12).map((e) => `- **#${e.id}** ${e.title} — ${new Date(e.start_at).toLocaleString()}`).join("\n"),
      suite_action: { type: "open_suite_tab", payload: { tab: "calendar" } },
    };
  }
  const delCalMatch = raw.match(/^(?:delete|remove|cancel)\s+(?:calendar\s+)?event\s+#?(\d+)$/i);
  if (delCalMatch) {
    if (ctx.isGuest) return guestBlocked("Calendar");
    const ok = ctx.suite.deleteCalendarEvent(ctx.ownerId, Number(delCalMatch[1]));
    return { handled: true, feature: "calendar", response: ok ? `Deleted event #${delCalMatch[1]}.` : `Event #${delCalMatch[1]} not found.` };
  }

  // 4. Email Reader (IMAP, never send without confirmation)
  if (/\b(?:list|check|read|show)\s+(?:my\s+)?(?:unread\s+)?emails?\b|\bunread\s+inbox\b/i.test(lower) && !/\bemail\s+is\b|\bmy\s+email\b/i.test(lower)) {
    if (ctx.isGuest) return guestBlocked("Email Reader");
    const inbox = await ctx.suite.listUnreadEmails(ctx.ownerId, 10);
    if (!inbox.configured) {
      return { handled: true, feature: "email_reader", response: inbox.error || "IMAP inbox not configured yet.", suite_action: { type: "open_suite_tab", payload: { tab: "email" } } };
    }
    if (inbox.error) {
      return { handled: true, feature: "email_reader", response: `Could not read inbox: ${inbox.error}` };
    }
    return {
      handled: true,
      feature: "email_reader",
      response:
        inbox.emails.length === 0
          ? "Your inbox has no unread emails."
          : inbox.emails.map((m) => `- **[UID ${m.uid}]** ${m.subject} — ${m.from}`).join("\n"),
    };
  }
  const readEmailMatch = raw.match(/^(?:read|summarize)\s+email\s+(?:uid\s+)?#?(\d+)$/i);
  if (readEmailMatch) {
    if (ctx.isGuest) return guestBlocked("Email Reader");
    const res = await ctx.suite.readEmailByUid(ctx.ownerId, Number(readEmailMatch[1]));
    if (!res.ok) return { handled: true, feature: "email_reader", response: res.error || "Failed to read email." };
    const wantSummary = /^summarize/i.test(raw);
    return {
      handled: true,
      feature: "email_reader",
      response: wantSummary
        ? `**${res.subject}** (${res.from})\nSummary: ${res.summary}`
        : `**${res.subject}** from ${res.from}\n\n${res.body || ""}`,
    };
  }

  // 5. News Briefing (RSS, no API key)
  if (/\b(?:give\s+me\s+(?:the\s+)?news|news\s+briefing|top\s+headlines|latest\s+news)\b/i.test(lower)) {
    const topicMatch = lower.match(/\b(world|tech|science|business|nigeria|sports)\b/);
    const briefing = await ctx.suite.getNewsBriefing(ctx.ownerId, topicMatch ? [topicMatch[1]] : undefined, 5);
    if (briefing.status === "error") {
      return { handled: true, feature: "news_briefing", response: briefing.error || "News feeds unreachable right now." };
    }
    return {
      handled: true,
      feature: "news_briefing",
      response:
        `**Top Headlines (${briefing.topics.join(", ")}):**\n` +
        briefing.headlines.map((h, i) => `${i + 1}. **${h.title}** — _${h.source}_`).join("\n"),
    };
  }

  // 6. Weather Briefing (General intent + fuzzy geocoding + retry + place context memory)
  if (isWeatherIntent(raw)) {
    const explicitPlace = extractWeatherPlace(raw);
    const recalledPlace = explicitPlace || ctx.suite.getLastWeatherCity(ctx.ownerId) || ctx.savedCity || "";
    const fc = await ctx.suite.getWeatherBriefing(
      recalledPlace,
      !explicitPlace && ctx.location ? { lat: ctx.location.lat, lon: ctx.location.lon, timezone: ctx.timezone } : undefined,
      ctx.ownerId
    );
    return { handled: true, feature: "weather_briefing", response: fc.summary };
  }

  // 7b. In-App Video Control & Playback (Suite-first, pauses music when video plays)
  const videoCtrlMatch = raw.match(/^(?:pause|stop|resume|play|close|mute|fullscreen)\s+(?:the\s+)?(?:video|movie|film|clip|player)$|^video\s+(pause|play|resume|stop|mute|fullscreen|close)$/i);
  if (videoCtrlMatch) {
    const cmd = /pause/i.test(lower)
      ? "pause"
      : /stop|close/i.test(lower)
        ? "close"
        : /mute/i.test(lower)
          ? "mute"
          : /fullscreen/i.test(lower)
            ? "fullscreen"
            : "play";
    return {
      handled: true,
      feature: "video_player",
      response: `Video player: **${cmd}**.`,
      suite_action: { type: "video_control", payload: { command: cmd } },
    };
  }
  const videoIntent = detectVideoPlayIntent(raw);
  if (videoIntent.isPlay) {
    const res = await ctx.suite.searchPlayableVideo(videoIntent.query);
    if (res.status === "error" || res.videos.length === 0) {
      return {
        handled: true,
        feature: "video_player",
        response: res.error || "Unable to reach playable video streams right now.",
      };
    }
    const first = res.videos[0];
    const matchNote = res.fallback_used
      ? " No title match found (low relevance), so I loaded the closest playable video."
      : res.low_relevance
        ? " Low title relevance match — playing the closest playable video."
        : "";
    return {
      handled: true,
      feature: "video_player",
      response: `Playing **${first.title}** by ${first.creator} (${first.source}) in the in-app video player.${matchNote}`,
      suite_action: { type: "video_play", payload: { videos: res.videos, index: 0, low_relevance: Boolean(res.low_relevance) } },
    };
  }

  // 7. Music Control (General intent + guaranteed playable fallback, pauses video when music plays)
  const musicCtrlMatch = raw.match(/^(?:pause|stop|resume|next|skip|previous|prev)\s+(?:the\s+)?(?:music|song|track|radio|player|audio|tune)$|^music\s+(pause|play|next|prev|stop)$/i);
  if (musicCtrlMatch || /^(?:next\s+(?:track|song|tune)|skip\s+(?:track|song|this)|pause\s+(?:music|audio|song|track)|stop\s+(?:music|audio|song|track)|resume\s+(?:music|audio|song|track))$/i.test(raw)) {
    const cmd =
      /next|skip/i.test(lower)
        ? "next"
        : /prev/i.test(lower)
          ? "prev"
          : /pause/i.test(lower)
            ? "pause"
            : /stop/i.test(lower)
              ? "stop"
              : "play";
    return {
      handled: true,
      feature: "music_control",
      response: `Music player: **${cmd}**.`,
      suite_action: { type: "music_control", payload: { command: cmd } },
    };
  }
  const musicVolMatch = raw.match(/^(?:set\s+)?(?:music|player|radio|audio)\s+volume\s+(?:to\s+)?(\d{1,3})%?$/i);
  if (musicVolMatch) {
    const vol = Math.max(0, Math.min(100, Number(musicVolMatch[1])));
    return {
      handled: true,
      feature: "music_control",
      response: `Music volume set to **${vol}%**.`,
      suite_action: { type: "music_control", payload: { command: "volume", value: vol / 100 } },
    };
  }
  const musicIntent = detectMusicPlayIntent(raw);
  if (musicIntent.isPlay) {
    let res = await ctx.suite.searchPlayableMusic(musicIntent.query);
    if (res.status === "error" || res.tracks.length === 0) {
      const retryKw = musicIntent.query
        .replace(/[^a-zA-Z0-9\s]/g, " ")
        .trim()
        .split(/\s+/)
        .filter((w) => w.length >= 2)[0] || "";
      res = await ctx.suite.searchPlayableMusic(retryKw);
    }
    if (res.status === "error" || res.tracks.length === 0) {
      return { handled: true, feature: "music_control", response: "Could not reach playable audio streams right now." };
    }
    const first = res.tracks[0];
    const fallbackNote = res.fallback_used ? " Playing the closest available stream." : "";
    return {
      handled: true,
      feature: "music_control",
      response: `Now playing **${first.title}** by ${first.artist} (${first.source}) in the in-app audio player.${fallbackNote}`,
      suite_action: { type: "music_play", payload: { tracks: res.tracks, index: 0 } },
    };
  }

  // 8. Translate
  const transMatch = raw.match(/^translate\s+["']?(.+?)["']?\s+(?:to|into)\s+([a-zA-Z]{2,20})[.!?]*$/i);
  if (transMatch) {
    const res = await ctx.suite.translateText(transMatch[1].trim(), transMatch[2].trim());
    if (res.status === "error") return { handled: true, feature: "translate", response: res.error || "Translation failed." };
    return {
      handled: true,
      feature: "translate",
      response: `**${res.target_language}:** ${res.translated}`,
      suite_action: {
        type: "speak_translation",
        payload: { text: res.translated, lang: res.target_bcp47 || "en-US" },
      },
    };
  }

  // 9. Unit & Currency conversions (<1s local + cached no-key rates)
  const convMatch = raw.match(/^(?:(?:what(?:'s|\s+is)|how\s+much\s+is|convert)\s+)?(-?\d+(?:\.\d+)?)\s*([a-zA-Z/°]{1,12})\s+(?:to|in|into)\s+([a-zA-Z/°]{1,12})[?.!]*$/i);
  if (convMatch) {
    const val = Number(convMatch[1]);
    const from = convMatch[2].replace(/°/g, "");
    const to = convMatch[3].replace(/°/g, "");
    const unitRes = ctx.suite.convertUnits(val, from, to);
    if (unitRes.status === "success") {
      return { handled: true, feature: "unit_converter", response: unitRes.formatted! };
    }
    const curRes = await ctx.suite.convertCurrency(val, from, to);
    if (curRes.status === "success") {
      return { handled: true, feature: "currency_converter", response: curRes.formatted! };
    }
  }

  // 11. Alarm / Timer / Stopwatch
  const alarmMatch = raw.match(/^(?:set|create|add)\s+(?:an?\s+)?alarm\s+(?:for\s+|at\s+)?(.+?)(?:\s+(?:called|labeled|for)\s+(.+))?$/i);
  if (alarmMatch) {
    if (ctx.isGuest) return guestBlocked("Alarms");
    try {
      const alarm = ctx.suite.createAlarm(ctx.ownerId, alarmMatch[1].trim(), alarmMatch[2]?.trim() || "Alarm");
      return {
        handled: true,
        feature: "alarm",
        response: `Alarm **#${alarm.id}** set for **${new Date(alarm.fire_at).toLocaleString()}** (${alarm.label}). It will ring with sound, vibration, and voice when active.`,
        suite_action: { type: "alarm_set", payload: { alarm } },
      };
    } catch (err) {
      return { handled: true, feature: "alarm", response: err instanceof Error ? err.message : "Could not set alarm." };
    }
  }
  const timerIntent = parseTimerIntent(raw);
  if (timerIntent) {
    let timer;
    try {
      timer = ctx.timerStore.setTimer(timerIntent.seconds, timerIntent.label);
    } catch {
      // Automatic single retry on transient failure
      timer = ctx.timerStore.setTimer(timerIntent.seconds, timerIntent.label);
    }
    return {
      handled: true,
      feature: "timer",
      response: `Timer **#${timer.id}** started for **${timerIntent.display}** (${timer.label}).`,
      suite_action: { type: "timer_set", payload: { timer } },
    };
  }
  const swMatch = raw.match(/^(start|stop|pause|reset)\s+(?:the\s+|my\s+)?stopwatch[.!?]*$/i);
  if (swMatch) {
    return {
      handled: true,
      feature: "stopwatch",
      response: `Stopwatch: **${swMatch[1].toLowerCase()}**.`,
      suite_action: { type: "stopwatch_control", payload: { command: swMatch[1].toLowerCase() } },
    };
  }

  // 12. Screen / File Helper
  if (/\b(?:what(?:'s|\s+is)\s+on\s+my\s+screen|describe\s+my\s+screen|read\s+my\s+screen)\b/i.test(lower)) {
    if (ctx.isGuest) return guestBlocked("Screen helper");
    return {
      handled: true,
      feature: "screen_helper",
      response: "Requesting screen-share permission to capture and describe what is on your screen.",
      suite_action: { type: "describe_screen", payload: {} },
    };
  }
  const findFileMatch = raw.match(/^(?:find|locate|search\s+for)\s+(?:my\s+)?file\s+(.+)$/i);
  if (findFileMatch) {
    if (ctx.isGuest) return guestBlocked("File search");
    const q = findFileMatch[1].trim().replace(/[?.!]+$/, "");
    const files = ctx.fileManager.listFiles({ includeProject: false });
    const qLower = q.toLowerCase();
    const hits = files.filter((f) => f.name.toLowerCase().includes(qLower));
    if (hits.length === 0) {
      return { handled: true, feature: "file_helper", response: `No workspace files matched **"${q}"**.` };
    }
    return {
      handled: true,
      feature: "file_helper",
      response: `Found **${hits.length}** file${hits.length === 1 ? "" : "s"}:\n` + hits.slice(0, 15).map((f) => `- **${f.name}** (${f.size_bytes} bytes)`).join("\n"),
    };
  }

  // 13. Photo / Camera
  if (/^(?:take\s+a\s+photo|capture\s+photo|snap\s+a\s+photo|take\s+picture)[.!?]*$/i.test(raw)) {
    if (ctx.isGuest) return guestBlocked("Camera photo capture");
    return {
      handled: true,
      feature: "camera_photo",
      response: "Opening camera capture to take a photo, save it locally, and describe what is visible.",
      suite_action: { type: "take_photo", payload: {} },
    };
  }

  // 14. Navigation (OpenStreetMap Nominatim + OSRM, zero Google API)
  const navMatch = raw.match(/^(?:how\s+do\s+i\s+get\s+to|route\s+to|navigate\s+to)\s+(.+?)(?:\s+from\s+(.+?))?[?.!]*$/i);
  if (navMatch) {
    const dest = navMatch[1].trim();
    const explicitOrigin = navMatch[2]?.trim();
    const origin: string | { lat: number; lon: number } = explicitOrigin
      ? explicitOrigin
      : ctx.location
        ? ctx.location
        : ctx.savedCity || "";
    if (!origin) {
      return {
        handled: true,
        feature: "navigation",
        response: `Specify a starting point or allow location access to route to **${dest}** via OpenStreetMap.`,
      };
    }
    const route = await ctx.suite.getNavigationRoute(origin, dest);
    if (route.status === "error") {
      return {
        handled: true,
        feature: "navigation",
        response: `${route.error || "Route lookup failed."} OpenStreetMap link: ${route.osm_url}`,
      };
    }
    return {
      handled: true,
      feature: "navigation",
      response:
        `**Route to ${dest}** (OpenStreetMap / OSRM):\n` +
        `- Distance: **${route.distance_km} km**\n` +
        `- Estimated time: **${route.duration_minutes} min**\n` +
        (route.steps.slice(0, 5).map((s, i) => `${i + 1}. ${s}`).join("\n") + `\n[Open in OpenStreetMap](${route.osm_url})`),
      suite_action: { type: "navigation_route", payload: { route } },
    };
  }

  // 15. Focus Mode
  const focusStart = raw.match(/^(?:focus(?:\s+mode)?(?:\s+for)?\s+(\d+)\s*(?:minutes?|mins?|m)?|start\s+focus(?:\s+for\s+(\d+)\s*(?:minutes?|mins?|m)?)?)(?:\s+on\s+(.+))?$/i);
  if (focusStart) {
    if (ctx.isGuest) return guestBlocked("Focus Mode");
    const mins = Number(focusStart[1] || focusStart[2] || 25);
    const label = focusStart[3]?.trim() || "Focus session";
    const session = ctx.suite.startFocusSession(ctx.ownerId, mins, label);
    return {
      handled: true,
      feature: "focus_mode",
      response: `Focus Mode started for **${session.duration_minutes} minutes** (${session.label}). Non-urgent alerts and check-ins are muted until done.`,
      suite_action: { type: "start_focus", payload: { session } },
    };
  }
  if (/^(?:stop|end|cancel)\s+focus(?:\s+mode)?[.!?]*$/i.test(raw)) {
    if (ctx.isGuest) return guestBlocked("Focus Mode");
    const stopped = ctx.suite.stopFocusSession(ctx.ownerId);
    return {
      handled: true,
      feature: "focus_mode",
      response: stopped ? "Focus Mode stopped. Normal alerts restored." : "No active Focus Mode session.",
      suite_action: { type: "stop_focus", payload: {} },
    };
  }

  return { handled: false };
}
