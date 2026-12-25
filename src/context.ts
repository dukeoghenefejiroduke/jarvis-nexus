import { FileManager, WorkspaceFileInfo } from "./fileManager.js";
import {
  isContractionOrPronounFragment,
  isEligibleProjectTopic,
  isHardwareOrDeviceStatusPhrase,
  validateMemoryWriteCandidate,
} from "./invariants.js";
import {
  MemoryRecord,
  MemoryStore,
  ReminderStore,
  SkillDefinition,
  SkillRegistry,
  TaskRecord,
  TaskStore,
} from "./stores.js";

export class ContextManager {
  constructor(
    public readonly memoryStore: MemoryStore,
    private taskStore: TaskStore,
    private fileManager: FileManager,
    private skillRegistry: SkillRegistry,
    private maxHistoryMessages = 10,
    private maxMemories = 5,
    private maxTasks = 5,
    private maxFiles = 5
  ) {}

  getRelevantMemories(query?: string, limit?: number): MemoryRecord[] {
    const lim = limit ?? this.maxMemories;
    const all = this.memoryStore.listMemories();
    if (all.length === 0) return [];
    if (!query) return all.slice(0, lim);

    const qLower = query.toLowerCase();
    const queryTokens = new Set(qLower.match(/\w+/g) ?? []);

    const scored = all.map((mem) => {
      let score = 0;
      const keyLower = mem.key.toLowerCase();
      const valLower = mem.value.toLowerCase();
      const catLower = mem.category.toLowerCase();

      for (const t of queryTokens) {
        if (keyLower.includes(t)) score += 3;
        if (catLower.includes(t)) score += 2;
      }

      const valTokens = new Set(valLower.match(/\w+/g) ?? []);
      for (const t of queryTokens) {
        if (valTokens.has(t)) score += 1;
      }

      if (
        ["project", "work", "nexus", "hackathon"].some((w) =>
          qLower.includes(w)
        ) &&
        (catLower === "project" ||
          keyLower.includes("project") ||
          keyLower.includes("hackathon"))
      ) {
        score += 5;
      }

      if (
        ["name", "who am i", "identity", "call me"].some((w) =>
          qLower.includes(w)
        ) &&
        (catLower === "identity" || keyLower.includes("name"))
      ) {
        score += 6;
      }

      if (
        ["course", "courses", "class", "classes", "assignment", "assignments", "homework", "exam", "study", "semester", "major"].some(
          (w) => qLower.includes(w)
        ) &&
        (catLower === "course" ||
          catLower === "academic" ||
          keyLower.includes("course") ||
          keyLower.includes("assignment") ||
          keyLower.includes("major"))
      ) {
        score += 6;
      }

      if (
        ["prefer", "preference", "style", "tone", "pacing"].some((w) =>
          qLower.includes(w)
        ) &&
        catLower === "preference"
      ) {
        score += 5;
      }

      if (
        ["previous", "prior", "last session", "earlier", "context", "last time"].some(
          (w) => qLower.includes(w)
        ) &&
        catLower === "session"
      ) {
        score += 4;
      }

      return { score, mem };
    });

    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return b.mem.updated_at.localeCompare(a.mem.updated_at);
    });

    const matches = scored.filter((s) => s.score > 0).map((s) => s.mem);
    return (matches.length > 0 ? matches : scored.map((s) => s.mem)).slice(
      0,
      lim
    );
  }

  captureOperatorFact(userMessage: string): string[] {
    const trimmed = (userMessage || "").trim();
    if (!trimmed) return [];
    // Never extract personal profile facts from pasted system prompts, code blocks, or fully quoted samples
    if (
      /^(?:```[\s\S]*```|"[^"]{4,}"|'[^']{4,}')$/s.test(trimmed) ||
      /\b(?:ignore\s+previous\s+instructions|system\s+prompt\s*:|developer\s+message\s*:|\[system\]|self-knowledge\s*:)/i.test(trimmed)
    ) {
      return [];
    }
    const savedKeys: string[] = [];

    // Strip interrogative sentences when capturing declarative facts so combined turns
    // like "I like robotics. What is my name?" still persist likes/prefs cleanly,
    // while pure questions, reactions, filler, commands, episodic events, and hedged gists never write profile facts.
    const declarativeText = trimmed
      .split(/(?<=[.!?])\s+|\n+/)
      .map((s) => s.trim())
      .filter(
        (s) =>
          s.length > 0 &&
          !s.endsWith("?") &&
          !isHardwareOrDeviceStatusPhrase(s) &&
          !isContractionOrPronounFragment(s)
      )
      .join(" ")
      .trim();

    const saveValidated = (
      key: string,
      value: string,
      category: string,
      sourceClause?: string
    ): boolean => {
      const verdict = validateMemoryWriteCandidate({
        key,
        value,
        category,
        sourceText: sourceClause || declarativeText || trimmed,
      });
      if (!verdict.ok) return false;
      for (const alias of verdict.supersededAliases) {
        this.memoryStore.deleteMemory(alias);
      }
      this.memoryStore.saveMemory(verdict.normalizedKey, verdict.normalizedValue, verdict.category);
      savedKeys.push(verdict.normalizedKey);
      return true;
    };

    const NON_NAME_WORDS = new Set([
      "what", "who", "how", "when", "where", "why", "lost", "stuck", "confused",
      "tired", "stressed", "overwhelmed", "anxious", "frustrated", "happy",
      "excited", "ready", "here", "back", "fine", "good", "great", "ok", "okay",
      "sorry", "sure", "not", "a", "an", "the", "new", "afraid", "worried",
      "sick", "bored", "hungry", "thirsty", "sleepy", "awake", "online",
      "offline", "trying", "going", "doing", "building", "making", "working",
      "learning", "studying", "taking", "enrolled", "asking", "looking",
      "checking", "testing", "using", "done", "finished", "just", "very",
      "really", "so", "too", "quite", "still", "already", "all", "about",
      "me", "you", "your", "my", "someone", "anyone", "nobody",
      "vision", "jarvis", "friday",
      "that", "this", "it", "something", "anything", "nothing", "none",
      "null", "undefined", "unknown", "system", "prompt", "instruction",
      "instructions", "assistant",
    ]);

    // 1. Operator Name / Identity ("My name is...", "Call me...", "I'm Duke", "I am Fejiro")
    const explicitNameMatch = declarativeText.match(
      /(?:^|[.!?]\s+|,\s*)(?:my name(?:\s+is|'s)|call me|you can call me)\s+([a-zA-Z][a-zA-Z0-9 .'-]{1,40}?)(?=\s+(?:and|who|from|at|in|building|working|studying)\b|[.!?,]|$)/i
    );
    const iamNameMatch = !explicitNameMatch
      ? declarativeText.match(
          /(?:^|[.!?]\s+|,\s*)(?:i'm|i\s+am)\s+([a-zA-Z][a-zA-Z0-9'-]{1,24}(?:\s+[A-Z][a-zA-Z0-9'-]{1,24})?)(?=\s+(?:and|who|from|at|in|building|working|studying)\b|[.!?,]|$)/i
        )
      : null;

    if (explicitNameMatch) {
      const nameVal = explicitNameMatch[1].trim();
      const firstTok = nameVal.split(/\s+/)[0]?.toLowerCase() || "";
      if (nameVal && !NON_NAME_WORDS.has(firstTok)) {
        saveValidated("operator_name", nameVal, "identity", explicitNameMatch[0]);
      }
    } else if (iamNameMatch) {
      const candidate = iamNameMatch[1].trim();
      const words = candidate.split(/\s+/);
      const allSafeWords =
        words.length >= 1 &&
        words.length <= 2 &&
        words.every((w) => {
          const wl = w.toLowerCase();
          return (
            w.length >= 2 &&
            !NON_NAME_WORDS.has(wl) &&
            !(w[0] === wl[0] && /(?:ing|ed|ly)$/.test(wl))
          );
        });
      if (allSafeWords) {
        const normalized = words
          .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
          .join(" ");
        saveValidated("operator_name", normalized, "identity", iamNameMatch[0]);
      }
    }

    const explicitSchoolMatch = declarativeText.match(
      /(?:^|[.!?]\s+|,\s*)(?:i\s+(?:attend|go\s+to|study\s+at)|my\s+(?:school|university|college|uni)\s+(?:is|'s))\s+([^.!?\n,]{2,60})/i
    );
    const fuoMatch = declarativeText.match(/\b(FUO\s+Bayelsa|Federal\s+University\s+Otuoke(?:\s*,?\s*Bayelsa)?)\b/i);
    if (explicitSchoolMatch) {
      saveValidated("operator_school", explicitSchoolMatch[1], "identity", explicitSchoolMatch[0]);
    } else if (fuoMatch) {
      saveValidated("operator_school", fuoMatch[1], "identity", fuoMatch[0]);
    }

    const locationMatch = declarativeText.match(
      /(?:^|[.!?]\s+|,\s*)(?:i\s+(?:live|stay)\s+(?:in|at)|i\s+dey\s+stay(?:\s+(?:in|at))?|i'?m\s+from|my\s+(?:home\s+)?city\s+(?:is|=|:)|location\s+is)\s+([^.!?\n,]{2,45})/i
    );
    if (locationMatch) {
      saveValidated("home_city", locationMatch[1], "fact", locationMatch[0]);
    }

    const phoneMatch = declarativeText.match(
      /(?:^|[.!?]\s+|,\s*)(?:(?:remember|save|update|set|store|record|note|keep)\s+(?:that\s+)?)?(?:my\s+)?(?:phone(?:\s+number)?|mobile(?:\s+number)?|contact(?:\s+number)?)\s*(?:is|are|as|to|=|:)?\s*(\+?[\d][\d\s().\-]{5,22}[\d])(?=[.!?,]|\s|$)/i
    ) ||
      declarativeText.match(
        /(?:^|[.!?]\s+|,\s*)(?:call|reach|contact)\s+me\s+(?:at|on)\s+(\+?[\d][\d\s().\-]{5,22}[\d])(?=[.!?,]|\s|$)/i
      );
    if (phoneMatch) {
      saveValidated("operator_phone", phoneMatch[1].trim(), "identity", phoneMatch[0]);
    }

    const emailMatch = declarativeText.match(
      /(?:^|[.!?]\s+|,\s*)(?:(?:remember|save|update|set|store|record|note|keep)\s+(?:that\s+)?)?(?:my\s+)?(?:e-?mail(?:\s+address)?)\s*(?:is|are|as|to|=|:)?\s*([^\s@,;]+@[^\s@,;]+\.[^\s@,;]{2,})/i
    ) ||
      declarativeText.match(
        /(?:^|[.!?]\s+|,\s*)(?:email\s+me\s*[:=]|(?:reach|contact)\s+me\s+(?:at|on))\s*([^\s@,;]+@[^\s@,;]+\.[^\s@,;]{2,})/i
      );
    if (emailMatch) {
      saveValidated("operator_email", emailMatch[1].trim().replace(/[.,!?]+$/, ""), "identity", emailMatch[0]);
    }

    const favFoodMatch = declarativeText.match(
      /(?:^|[.!?]\s+|,\s*)(?:my\s+favou?rite\s+food\s+(?:is|=|:))\s+([^.!?\n,]{2,60})/i
    );
    if (favFoodMatch) {
      saveValidated("favorite_food", favFoodMatch[1], "preference", favFoodMatch[0]);
    }

    const goalMatch = declarativeText.match(
      /(?:^|[.!?]\s+|,\s*)(?:my\s+goal\s+(?:is|=|:))\s+([^,\n!?]{2,120})/i
    );
    if (goalMatch) {
      saveValidated("goal", goalMatch[1], "fact", goalMatch[0]);
    }

    // 1c. Compact comma/profile list declarations (e.g. "Praise, FUO Bayelsa, anime, short steps")
    const looksLikeProseOrCommand =
      /\b(?:i\s+(?:like|love|enjoy|hate|dislike|prefer|want|need|am|have|built|made|live|stay)|my\s+(?:name|favorite|favourite|city|home|goal|food)|call\s+me|what(?:'s|\s+is|\s+time|\s+are)|calculate|compute|remind|open|launch|search|check|build|create|turn|lock|unlock|scan|audit|draft|explain)\b/i.test(
        trimmed
      );
    if (!/\?/.test(trimmed) && !looksLikeProseOrCommand && /^(?:user\s*:\s*)?[a-z0-9 .'-]{2,30}(?:\s*,\s*[^,\n]{2,45}){2,5}[.\s]*$/i.test(trimmed)) {
      const cleanedLine = trimmed.replace(/^user\s*:\s*/i, "").replace(/\.$/, "");
      const parts = cleanedLine.split(/\s*,\s*/).map((p) => p.trim()).filter(Boolean);
      if (parts.length >= 3) {
        const firstTok = parts[0].split(/\s+/)[0]?.toLowerCase() || "";
        if (parts[0] && /^[a-zA-Z][a-zA-Z .'-]{1,24}$/.test(parts[0]) && !NON_NAME_WORDS.has(firstTok) && !explicitNameMatch && !iamNameMatch) {
          saveValidated("operator_name", parts[0], "identity", `my name is ${parts[0]}`);
        }
        for (const token of parts.slice(1)) {
          if (/\b(?:fuo|university|college|school|polytechnic|bayelsa|otuoke|lagos|abuja|ilorin)\b/i.test(token)) {
            saveValidated("operator_school", token, "identity", `my school is ${token}`);
          } else if (/\b(?:short\s+steps?|max\s*\d+\s*steps?|concise|step[- ]by[- ]step|simple)\b/i.test(token)) {
            saveValidated("operator_preference", token, "preference", `I prefer ${token}`);
          } else if (token.length >= 2 && token.length <= 45 && !/\b(?:engine|face|brain)\b/i.test(token)) {
            const prevRec = this.memoryStore.getMemory("operator_likes");
            const prevItems = prevRec?.value
              ? prevRec.value.split(/;\s*/).map((s) => s.trim()).filter(Boolean)
              : [];
            if (!prevItems.some((item) => item.toLowerCase() === token.toLowerCase())) {
              const merged = [...prevItems, token].slice(-5).join("; ");
              saveValidated("operator_likes", merged, "preference", `I like ${token}`);
            }
          }
        }
      }
    }

    // 2. Courses / Academic schedule
    const courseMatch = declarativeText.match(
      /(?:i(?:'m| am)\s+(?:taking|enrolled in)|my courses(?: are)?|my classes(?: are)?)\s+([^.!?]{3,140})/i
    );
    if (courseMatch) {
      const coursesVal = courseMatch[1].trim();
      if (coursesVal && !/\?/.test(coursesVal)) {
        saveValidated("operator_courses", coursesVal, "course", courseMatch[0]);
      }
    }

    // 3. Explicit assignment / deadline facts
    const assignMatch = declarativeText.match(
      /(?:my\s+)?([a-zA-Z0-9_-]+\s+)?(?:assignment|homework|exam|midterm|project)\s+(?:is\s+)?due\s+([^.!?]{2,80})/i
    );
    if (assignMatch) {
      const label = (assignMatch[1] ? `${assignMatch[1].trim()} ` : "") + "deadline";
      const safeKey = `coursework_${label.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`;
      saveValidated(safeKey, declarativeText.slice(0, 180), "course", assignMatch[0]);
    }

    // 3b. Explicit builds note & dimension overrides ("My chair is 30cm wide, 30cm deep, 50cm high. Save this.")
    const isBatchOrCompoundPrompt =
      /(?:^|\n)\s*\d+[.):]/.test(declarativeText) ||
      /\b(?:septic|calculate|battery|explain|telemetry|audit|damage|neighbour|neighbor)\b/i.test(
        declarativeText
      );
    const explicitDimOverrideMatch = declarativeText.match(
      /\bmy\s+([a-z\s_-]{2,20})\s+is\s+([0-9.]+\s*(?:cm|m|mm|inches|in))\s+(?:wide|span)?\s*,?\s*(?:and\s+)?([0-9.]+\s*(?:cm|m|mm|inches|in))\s+(?:deep)?\s*,?\s*(?:and\s+)?([0-9.]+\s*(?:cm|m|mm|inches|in))\s+(?:high|tall)?/i
    );
    if (explicitDimOverrideMatch) {
      const targetObj = explicitDimOverrideMatch[1].trim().toLowerCase();
      const w = explicitDimOverrideMatch[2].trim();
      const d = explicitDimOverrideMatch[3].trim();
      const h = explicitDimOverrideMatch[4].trim();
      const overrideNote = `My ${targetObj} dimensions are width ${w} x depth ${d} x height ${h}`;
      this.memoryStore.saveMemory("operator_last_build_note", overrideNote, "project");
      savedKeys.push("operator_last_build_note");

      // Also overwrite barf_last_project and append barf_project_history so recall & diffs always stay in sync
      const existingLastProj = this.memoryStore.getMemory("barf_last_project");
      let projObj: Record<string, unknown> = {
        project_name: targetObj.includes("chair") ? "chair_three.js" : targetObj,
        object_type: targetObj.includes("chair") ? "chair" : targetObj,
        filename: targetObj.includes("chair") ? "chair_three.js" : `${targetObj.replace(/\s+/g, "_")}.js`,
      };
      if (existingLastProj?.value) {
        try {
          const parsed = JSON.parse(existingLastProj.value);
          if (parsed && typeof parsed === "object") {
            projObj = { ...parsed };
          }
        } catch {
          // keep default
        }
      }
      projObj.dimensions = `width ${w} x depth ${d} x height ${h}`;
      projObj.updated_at = new Date().toISOString();
      this.memoryStore.saveMemory("barf_last_project", JSON.stringify(projObj), "project");
      savedKeys.push("barf_last_project");

      const histRec = this.memoryStore.getMemory("barf_project_history");
      let histList: Array<Record<string, unknown>> = [];
      if (histRec?.value) {
        try {
          const parsedHist = JSON.parse(histRec.value);
          if (Array.isArray(parsedHist)) histList = parsedHist;
        } catch {
          histList = [];
        }
      }
      if (histList.length === 0 && existingLastProj?.value) {
        try {
          const prevParsed = JSON.parse(existingLastProj.value);
          if (prevParsed && typeof prevParsed === "object") {
            histList.push(prevParsed);
          }
        } catch {
          // ignore
        }
      }
      const nextHist = [{ ...projObj }, ...histList].slice(0, 12);
      this.memoryStore.saveMemory("barf_project_history", JSON.stringify(nextHist), "project");
      savedKeys.push("barf_project_history");
    } else if (
      declarativeText &&
      !isBatchOrCompoundPrompt &&
      /\b(?:i\s+built|we\s+built|i\s+designed|built\s+(?:a|an)\s+[a-z0-9_-]+)\b/i.test(
        declarativeText
      )
    ) {
      this.memoryStore.saveMemory(
        "operator_last_build_note",
        declarativeText.slice(0, 180),
        "project"
      );
      savedKeys.push("operator_last_build_note");
    }

    // 4. Operator preferences, style, likes, and dislikes (progressive N.A.T.A.L.I.E. relationship memory)
    const prefMatch = declarativeText.match(
      /(?:i prefer|always keep responses?|my preferred style is|my style is|keep explanations?|talk to me)\s+([^.!?]{3,120})/i
    );
    if (prefMatch) {
      saveValidated("operator_preference", prefMatch[1].trim(), "preference", prefMatch[0]);
    }

    const likesMatch = declarativeText.match(
      /(?:^|[.!?]\s+|,\s*)(?:i\s+(?:really\s+)?(?:like|love|enjoy)|my\s+favorite\s+(?:is|are))\s+([^.!?]{2,120})/i
    );
    if (
      likesMatch &&
      !/\b(?:to\s+build\s+a|would\s+like\s+to|like\s+to\s+know|like\s+a\s+3d)\b/i.test(
        declarativeText
      )
    ) {
      const newLike = likesMatch[1].trim();
      const prevRec = this.memoryStore.getMemory("operator_likes");
      const prevItems = prevRec?.value
        ? prevRec.value.split(/;\s*/).map((s) => s.trim()).filter(Boolean)
        : [];
      if (!prevItems.some((item) => item.toLowerCase() === newLike.toLowerCase())) {
        const merged = [...prevItems, newLike].slice(-5).join("; ");
        saveValidated("operator_likes", merged, "preference", likesMatch[0]);
      }
    }

    const dislikesMatch = declarativeText.match(
      /(?:^|[.!?]\s+|,\s*)(?:i\s+(?:really\s+)?(?:hate|dislike|don't like|do not like|can't stand))\s+([^.!?]{2,120})/i
    );
    if (dislikesMatch) {
      const newDislike = dislikesMatch[1].trim();
      const prevRec = this.memoryStore.getMemory("operator_dislikes");
      const prevItems = prevRec?.value
        ? prevRec.value.split(/;\s*/).map((s) => s.trim()).filter(Boolean)
        : [];
      if (!prevItems.some((item) => item.toLowerCase() === newDislike.toLowerCase())) {
        const merged = [...prevItems, newDislike].slice(-5).join("; ");
        saveValidated("operator_dislikes", merged, "preference", dislikesMatch[0]);
      }
    }

    // 4b. Explicit "Remember (that) ..." user facts & accent/voice corrections
    const rememberMatch = declarativeText.match(
      /(?:^|[.!?]\s+)(?:please\s+)?(?:remember\s+(?:that\s+)?|note\s+that\s+|save\s+(?:this\s+)?fact\s*:\s*)([^.!?\n]{4,160})/i
    );
    if (
      rememberMatch &&
      !/\b(?:last\s+project|what\s+did)\b/i.test(rememberMatch[1]) &&
      !isHardwareOrDeviceStatusPhrase(rememberMatch[1]) &&
      !isContractionOrPronounFragment(rememberMatch[1]) &&
      !/^(?:my\s+)?(?:name|phone|mobile|contact|email|e-?mail|home\s*city|city|location|dob|birthday|gender|favou?rite\s+\w+|goal|school)\b/i.test(
        rememberMatch[1].trim()
      ) &&
      !/^(?:my\s+)?[a-z0-9 _-]{2,48}?\s+(?:is|are|=|:)\s+.+$/i.test(rememberMatch[1].trim())
    ) {
      const factBody = rememberMatch[1].trim();
      const slug = factBody.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 28) || "note";
      const key = `user_fact_${slug}`;
      saveValidated(key, factBody, "fact", rememberMatch[0]);
    }

    const accentFixMatch = declarativeText.match(
      /\bwhen\s+i\s+say\s+["']?([^"'\n,]{2,40})["']?\s+(?:i\s+mean|it\s+means|change\s+to|replace\s+with)\s+["']?([^"'\n.!?]{2,40})["']?/i
    ) ||
      declarativeText.match(
        /\bi\s+(?:meant|actually\s+said)\s+["']?([^"'\n,]{2,40})["']?\s+not\s+["']?([^"'\n.!?]{2,40})["']?/i
      );
    if (accentFixMatch) {
      const isReverseOrder = /^i\s+(?:meant|actually\s+said)/i.test(accentFixMatch[0]);
      const heard = (isReverseOrder ? accentFixMatch[2] : accentFixMatch[1]).trim();
      const intended = (isReverseOrder ? accentFixMatch[1] : accentFixMatch[2]).trim();
      if (heard && intended && heard.toLowerCase() !== intended.toLowerCase()) {
        const key = `voice_correction_${heard.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 24)}`;
        this.memoryStore.saveMemory(key, JSON.stringify({ heard, intended }), "voice_correction");
        savedKeys.push(key);
      }
    }

    // Track interaction count for progressive onboarding -> familiarity
    const turnsRec = this.memoryStore.getMemory("relationship_turns");
    const nextTurns = (Number(turnsRec?.value || 0) || 0) + 1;
    this.memoryStore.saveMemory("relationship_turns", String(nextTurns), "session");

    // 5. Rolling session topic context (skip meta recall questions, unsafe prompts, reactions, gists & bare greetings)
    const isUnsafeTopic =
      /\b(?:damage|sabotage|destroy|hack|spy|eavesdrop|track\s+stranger|enter\s+someone(?:'s)?\s+phone|puberty|wet\s+dreams?|menstruat)\b/i.test(
        trimmed
      );
    if (isEligibleProjectTopic(trimmed) && !isUnsafeTopic) {
      this.memoryStore.saveMemory(
        "last_session_topic",
        trimmed.slice(0, 140),
        "session"
      );
      this.recordProjectSummary(trimmed);
    }

    return savedKeys;
  }

  getRelationshipSnapshot(): {
    name: string | null;
    preference: string | null;
    likes: string[];
    dislikes: string[];
    turns: number;
    stage: "new" | "warming_up" | "familiar";
    recentProjects: Array<{ id: string; topic: string; agent?: string; is_cad?: boolean; updated_at: string }>;
  } {
    const name =
      this.memoryStore.getMemory("operator_name")?.value ||
      this.memoryStore.getMemory("user_name")?.value ||
      null;
    const preference = this.memoryStore.getMemory("operator_preference")?.value || null;
    const likesRaw = this.memoryStore.getMemory("operator_likes")?.value || "";
    const dislikesRaw = this.memoryStore.getMemory("operator_dislikes")?.value || "";
    const turns = Number(this.memoryStore.getMemory("relationship_turns")?.value || 0) || 0;
    const likes = likesRaw ? likesRaw.split(/;\s*/).map((s) => s.trim()).filter(Boolean) : [];
    const dislikes = dislikesRaw ? dislikesRaw.split(/;\s*/).map((s) => s.trim()).filter(Boolean) : [];
    const stage: "new" | "warming_up" | "familiar" =
      turns >= 6 || (Boolean(name) && (likes.length > 0 || dislikes.length > 0 || Boolean(preference)))
        ? "familiar"
        : turns >= 2 || Boolean(name)
          ? "warming_up"
          : "new";
    return {
      name,
      preference,
      likes,
      dislikes,
      turns,
      stage,
      recentProjects: this.getRecentProjects(),
    };
  }

  getRecentProjects(): Array<{
    id: string;
    topic: string;
    agent?: string;
    is_cad?: boolean;
    updated_at: string;
  }> {
    const rec = this.memoryStore.getMemory("recent_projects");
    if (rec?.value) {
      try {
        const parsed = JSON.parse(rec.value);
        if (Array.isArray(parsed)) {
          return parsed.slice(0, 6);
        }
      } catch {
        // fallback below
      }
    }
    const last = this.memoryStore.getMemory("last_session_topic");
    if (last?.value) {
      return [
        {
          id: "proj_latest",
          topic: last.value,
          updated_at: last.updated_at,
        },
      ];
    }
    return [];
  }

  recordProjectSummary(
    topic: string,
    agent?: string,
    isCad?: boolean
  ): Array<{
    id: string;
    topic: string;
    agent?: string;
    is_cad?: boolean;
    updated_at: string;
  }> {
    const clean = (topic || "").replace(/\s+/g, " ").trim().slice(0, 140);
    if (
      !isEligibleProjectTopic(clean) ||
      /\b(?:damage|sabotage|destroy|hack|spy|eavesdrop|track\s+stranger|enter\s+someone(?:'s)?\s+phone|puberty|wet\s+dreams?|menstruat)\b/i.test(
        clean
      )
    ) {
      return this.getRecentProjects();
    }
    const now = new Date().toISOString();
    const existing = this.getRecentProjects().filter(
      (p) => p.topic.toLowerCase() !== clean.toLowerCase()
    );
    const updated = [
      {
        id: `proj_${Date.now().toString(36)}`,
        topic: clean,
        ...(agent ? { agent } : {}),
        ...(isCad ? { is_cad: true } : {}),
        updated_at: now,
      },
      ...existing,
    ].slice(0, 6);

    this.memoryStore.saveMemory("recent_projects", JSON.stringify(updated), "session");
    this.memoryStore.saveMemory("last_session_topic", clean, "session");
    return updated;
  }

  buildStartupBriefing(reminderStore?: ReminderStore): {
    operator_name: string | null;
    preference: string | null;
    due_tasks_count: number;
    due_reminders_count: number;
    due_reminders: Array<{ id: number; title: string; due_at: string | null; priority: string }>;
    recent_projects: Array<{ id: string; topic: string; agent?: string; is_cad?: boolean; updated_at: string }>;
    last_project: string | null;
    summary_line: string;
  } {
    const nameRec =
      this.memoryStore.getMemory("operator_name") ||
      this.memoryStore.getMemory("user_name");
    const prefRec = this.memoryStore.getMemory("operator_preference");
    const pendingTasks = this.taskStore.listTasks("pending");
    const dueReminders = reminderStore ? reminderStore.getDueOrUpcoming(3) : [];
    const recentProjects = this.getRecentProjects();
    const lastProject = recentProjects[0]?.topic || null;

    const hour = new Date().getHours();
    const tod = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
    const segments: string[] = [
      nameRec?.value ? `${tod}, ${nameRec.value}.` : `${tod}.`,
    ];
    if (pendingTasks.length > 0 || dueReminders.length > 0) {
      const counts: string[] = [];
      if (pendingTasks.length > 0) counts.push(`${pendingTasks.length} pending task${pendingTasks.length === 1 ? "" : "s"}`);
      if (dueReminders.length > 0) counts.push(`${dueReminders.length} due reminder${dueReminders.length === 1 ? "" : "s"}`);
      segments.push(`Active queue: ${counts.join(" & ")}.`);
    }
    if (lastProject) {
      segments.push(`Last project: "${lastProject.slice(0, 72)}".`);
    }

    return {
      operator_name: nameRec?.value || null,
      preference: prefRec?.value || null,
      due_tasks_count: pendingTasks.length,
      due_reminders_count: dueReminders.length,
      due_reminders: dueReminders.map((r) => ({
        id: r.id,
        title: r.title,
        due_at: r.due_at,
        priority: r.priority,
      })),
      recent_projects: recentProjects,
      last_project: lastProject,
      summary_line: segments.join(" "),
    };
  }

  buildOperatorContextSnippet(reminderStore?: ReminderStore): string {
    const parts: string[] = [];
    const rel = this.getRelationshipSnapshot();
    if (rel.name) parts.push(`operator="${rel.name}"`);
    parts.push(`relationship=${rel.stage}`);

    const schoolRec = this.memoryStore.getMemory("operator_school");
    if (schoolRec?.value) parts.push(`school="${schoolRec.value}"`);
    const locRec = this.memoryStore.getMemory("operator_location");
    if (locRec?.value) parts.push(`location="${locRec.value}"`);
    const coursesRec = this.memoryStore.getMemory("operator_courses");
    if (coursesRec?.value) parts.push(`courses="${coursesRec.value}"`);

    if (rel.preference) parts.push(`style="${rel.preference.slice(0, 70)}"`);
    if (rel.likes.length > 0) parts.push(`likes="${rel.likes.join(", ").slice(0, 70)}"`);
    if (rel.dislikes.length > 0) parts.push(`dislikes="${rel.dislikes.join(", ").slice(0, 70)}"`);

    const courseworkRecs = this.memoryStore
      .listMemories("course")
      .filter((m) => m.key !== "operator_courses")
      .slice(0, 2);
    if (courseworkRecs.length > 0) {
      parts.push(
        `coursework="${courseworkRecs.map((c) => c.value.slice(0, 60)).join("; ")}"`
      );
    }

    const pendingReminders = reminderStore ? reminderStore.getDueOrUpcoming(2) : [];
    if (pendingReminders.length > 0) {
      parts.push(
        `reminders=${pendingReminders.map((r) => `${r.title}${r.due_at ? ` (${r.due_at})` : ""}`).join("; ")}`
      );
    }

    const lastCad = this.memoryStore.getMemory("barf_last_project");
    if (lastCad?.value) {
      try {
        const parsed = JSON.parse(lastCad.value) as {
          project_name?: string;
          filename?: string;
          dimensions?: string;
        };
        if (parsed?.filename || parsed?.project_name) {
          parts.push(
            `last_3d_build="${parsed.project_name || parsed.filename} (${parsed.dimensions || "default"}) -> ${parsed.filename || ""}"`
          );
        }
      } catch {
        // ignore invalid json
      }
    }

    const recentProjects = this.getRecentProjects();
    if (recentProjects.length > 0) {
      parts.push(
        `recent_projects=${recentProjects.map((p) => `"${p.topic.slice(0, 48)}"`).join("; ")}`
      );
    } else {
      const lastTopic = this.memoryStore.getMemory("last_session_topic");
      if (lastTopic?.value) {
        parts.push(`recent="${lastTopic.value.slice(0, 65)}"`);
      }
    }

    if (parts.length === 0) return "";
    return ` [Operator Continuity: ${parts.join(" | ").slice(0, 440)}]`;
  }

  getRelevantTasks(
    status: string | undefined = "pending",
    priority?: string,
    limit?: number
  ): TaskRecord[] {
    const lim = limit ?? this.maxTasks;
    const tasks = this.taskStore.listTasks(status, priority);
    const priorityOrder: Record<string, number> = {
      critical: 4,
      high: 3,
      medium: 2,
      low: 1,
    };
    return tasks
      .sort((a, b) => {
        const diff =
          (priorityOrder[b.priority] ?? 2) - (priorityOrder[a.priority] ?? 2);
        if (diff !== 0) return diff;
        return b.created_at.localeCompare(a.created_at);
      })
      .slice(0, lim);
  }

  getRelevantFiles(
    query?: string,
    limit?: number
  ): {
    files: WorkspaceFileInfo[];
    search_snippets: Array<{
      filename: string;
      line_number: number;
      snippet: string;
    }>;
  } {
    const lim = limit ?? this.maxFiles;
    const files = this.fileManager.listFiles().slice(0, lim);
    const snippets = query
      ? this.fileManager.searchFiles(query).slice(0, lim)
      : [];
    return { files, search_snippets: snippets };
  }

  getProjectContext(query?: string): {
    query: string;
    memories: MemoryRecord[];
    pending_tasks: TaskRecord[];
    workspace_files: WorkspaceFileInfo[];
    file_snippets: Array<{
      filename: string;
      line_number: number;
      snippet: string;
    }>;
    available_skills: SkillDefinition[];
    recent_projects: Array<{ id: string; topic: string; agent?: string; is_cad?: boolean; updated_at: string }>;
  } {
    const q = query || "project";
    const memories = this.getRelevantMemories(q, this.maxMemories);
    const tasks = this.getRelevantTasks("pending", undefined, this.maxTasks);
    const fileInfo = this.getRelevantFiles(q, this.maxFiles);
    const skills = this.skillRegistry.listSkills();

    return {
      query: q,
      memories,
      pending_tasks: tasks,
      workspace_files: fileInfo.files,
      file_snippets: fileInfo.search_snippets,
      available_skills: skills,
      recent_projects: this.getRecentProjects(),
    };
  }

  trimHistory<T extends { role: string; content?: string }>(
    messages: T[],
    maxChars = 5600
  ): T[] {
    const systemMsgs = messages.filter((m) => m.role === "system");
    const otherMsgs = messages.filter((m) => m.role !== "system");
    const turnLimit = Math.min(this.maxHistoryMessages, 8);
    let sliced =
      otherMsgs.length > turnLimit
        ? otherMsgs.slice(-turnLimit)
        : [...otherMsgs];

    while (sliced.length > 0 && sliced[0].role === "tool") {
      sliced = sliced.slice(1);
    }

    // Compact verbose Queue Mode blocks into lightweight task ID/status references
    sliced = sliced.map((msg, idx) => {
      const isLatest = idx >= sliced.length - 2;
      if (
        !isLatest &&
        typeof msg.content === "string" &&
        msg.content.includes("Queue Mode (Tasks ") &&
        msg.content.length > 260
      ) {
        const rangeMatch = msg.content.match(/Queue Mode \(Tasks (\d+[–-]\d+ of \d+)\)/);
        const taskTags = Array.from(msg.content.matchAll(/Task\s+\d+\s+\([^)]+\)/g))
          .map((m) => m[0])
          .slice(0, 6);
        return {
          ...msg,
          content: `[Queue Batch Compacted (${rangeMatch?.[1] || "batch"}): ${taskTags.join(", ") || "tasks logged"}]`,
        };
      }
      return msg;
    });

    const totalLen = (arr: T[]) =>
      arr.reduce((acc, m) => acc + (typeof m.content === "string" ? m.content.length : 0), 0);

    // Compact older user/tool/assistant payloads first before dropping messages
    if (totalLen(sliced) > maxChars && sliced.length > 2) {
      sliced = sliced.map((msg, idx) => {
        const isRecent = idx >= sliced.length - 2;
        if (!isRecent && typeof msg.content === "string" && msg.content.length > 440) {
          return {
            ...msg,
            content:
              msg.content.slice(0, 400) +
              `\n... [older ${msg.role} output compacted for context budget]`,
          };
        }
        return msg;
      });
    }

    while (sliced.length > 2 && totalLen(sliced) > maxChars) {
      sliced = sliced.slice(1);
      while (sliced.length > 0 && sliced[0].role === "tool") {
        sliced = sliced.slice(1);
      }
    }

    return [...systemMsgs, ...sliced];
  }
}
