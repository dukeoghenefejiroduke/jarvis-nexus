import { isReminderCreationCommand, isTaskCreationCommand, isVoiceCorrectionDirective } from "./invariants.js";
import type { FileManager } from "./fileManager.js";
import type { LocalAssistantSuite } from "./localAssistantSuite.js";
import type { TimerStore } from "./stores.js";

export interface SuiteChatAction {
  type:
    | "music_play"
    | "music_control"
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
    response: `${featureLabel} requires a signed-in account. Guest Mode stays isolated and does not save personal data.`,
    suite_action: null,
  };
}

export async function routeSuiteChatCommand(ctx: SuiteChatContext): Promise<SuiteChatResult> {
  const raw = String(ctx.message || "").trim();
  if (!raw) return { handled: false };
  const lower = raw.toLowerCase();

  // Never hijack existing core gates, profile saves, tasks, reminders, or hardware commands
  if (isVoiceCorrectionDirective(raw)) return { handled: false };
  if (isTaskCreationCommand(raw) || isReminderCreationCommand(raw)) return { handled: false };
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

  // 10. Notes / Ideas (strictly separate from profile!)
  const saveNoteMatch = raw.match(/^(?:save|add|take|create|jot)\s+(?:a\s+)?(?:note|idea)\s*[:,-]?\s+(.+)$/i);
  if (saveNoteMatch) {
    if (ctx.isGuest) return guestBlocked("Notes");
    const note = ctx.suite.saveNote(ctx.ownerId, saveNoteMatch[1].trim());
    return {
      handled: true,
      feature: "notes",
      response: `Saved note **#${note.id}** (stored separately from your profile): "${note.content}"`,
    };
  }
  if (/^(?:list|show|read|view)\s+(?:my\s+)?(?:notes|ideas)[.!?]*$/i.test(raw)) {
    if (ctx.isGuest) return guestBlocked("Notes");
    const list = ctx.suite.listNotes(ctx.ownerId);
    return {
      handled: true,
      feature: "notes",
      response:
        list.length === 0
          ? "You have no saved notes yet."
          : list.slice(0, 15).map((n) => `- **#${n.id}** ${n.content}`).join("\n"),
      suite_action: { type: "open_suite_tab", payload: { tab: "notes" } },
    };
  }
  const delNoteMatch = raw.match(/^(?:delete|remove)\s+note\s+#?(\d+)$/i);
  if (delNoteMatch) {
    if (ctx.isGuest) return guestBlocked("Notes");
    const ok = ctx.suite.deleteNote(ctx.ownerId, Number(delNoteMatch[1]));
    return { handled: true, feature: "notes", response: ok ? `Deleted note #${delNoteMatch[1]}.` : `Note #${delNoteMatch[1]} not found.` };
  }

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

  // 6. Weather Briefing (Open-Meteo, today + tomorrow, no API key)
  if (/\b(?:what(?:'s|\s+is)\s+(?:the\s+)?weather(?:\s+today|\s+tomorrow)?|weather\s+briefing|weather\s+today|weather\s+tomorrow)\b/i.test(lower)) {
    const cityMatch = raw.match(/\bweather(?:\s+today|\s+tomorrow|\s+briefing)?\s+(?:in|for|at)\s+([a-zA-Z0-9 ,.-]{2,60})/i);
    const city = cityMatch ? cityMatch[1].replace(/[?.!]+$/, "").trim() : ctx.savedCity || "";
    const fc = await ctx.suite.getWeatherBriefing(
      city,
      !cityMatch && ctx.location ? { lat: ctx.location.lat, lon: ctx.location.lon, timezone: ctx.timezone } : undefined
    );
    return { handled: true, feature: "weather_briefing", response: fc.summary };
  }

  // 7. Music Control (Audius + Radio Browser + YouTube embed)
  const musicCtrlMatch = raw.match(/^(?:pause|stop|resume|next|skip|previous|prev)\s+(?:the\s+)?(?:music|song|track|radio|player)$|^music\s+(pause|play|next|prev|stop)$/i);
  if (musicCtrlMatch || /^(?:next\s+track|next\s+song|pause\s+music|stop\s+music|resume\s+music)$/i.test(raw)) {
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
  const musicVolMatch = raw.match(/^(?:set\s+)?(?:music|player|radio)\s+volume\s+(?:to\s+)?(\d{1,3})%?$/i);
  if (musicVolMatch) {
    const vol = Math.max(0, Math.min(100, Number(musicVolMatch[1])));
    return {
      handled: true,
      feature: "music_control",
      response: `Music volume set to **${vol}%**.`,
      suite_action: { type: "music_control", payload: { command: "volume", value: vol / 100 } },
    };
  }
  const playMusicMatch = raw.match(/^play\s+(?:some\s+)?(?:music|radio|song|track|audio)?\s*(.*)$/i);
  if (
    playMusicMatch &&
    /^play\b/i.test(raw) &&
    !/\bplay\s+(?:a\s+game|games|chess|checkers|tic|soccer|football|basketball|tennis|cricket|golf|cards|poker|with\b|role\b|the\s+role\b|devil'?s\s+advocate|along\b|fair\b|safe\b|dumb\b|it\s+cool|by\s+ear|video\s+games?)\b/i.test(lower)
  ) {
    const q = (playMusicMatch[1] || "").trim();
    const res = await ctx.suite.searchPlayableMusic(q);
    if (res.status === "error" || res.tracks.length === 0) {
      return { handled: true, feature: "music_control", response: res.error || "Could not find a playable audio stream right now." };
    }
    const first = res.tracks[0];
    return {
      handled: true,
      feature: "music_control",
      response: `Now playing **${first.title}** by ${first.artist} (${first.source}). Use the player bar to pause, skip, or adjust volume.`,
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
  const convMatch = raw.match(/^(?:convert\s+)?(-?\d+(?:\.\d+)?)\s*([a-zA-Z/°]{1,12})\s+(?:to|in|into)\s+([a-zA-Z/°]{1,12})[?.!]*$/i);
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
  const timerMatch = raw.match(/^(?:set|start)\s+(?:a\s+)?timer\s+(?:for\s+)?(\d+(?:\.\d+)?)\s*(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h)(?:\s+(?:for|labeled|called)\s+(.+))?$/i);
  if (timerMatch) {
    const num = Number(timerMatch[1]);
    const unit = timerMatch[2].toLowerCase();
    const secs = unit.startsWith("h") ? num * 3600 : unit.startsWith("m") ? num * 60 : num;
    const label = timerMatch[3]?.trim() || "Timer";
    const timer = ctx.timerStore.setTimer(secs, label);
    return {
      handled: true,
      feature: "timer",
      response: `Timer **#${timer.id}** started for **${timerMatch[1]} ${timerMatch[2]}** (${timer.label}).`,
      suite_action: { type: "timer_set", payload: { timer } },
    };
  }
  const swMatch = raw.match(/^(start|stop|pause|reset)\s+stopwatch[.!?]*$/i);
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
