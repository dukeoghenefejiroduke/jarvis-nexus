import { FileManager, WorkspaceFileInfo } from "./fileManager.js";
import {
  MemoryRecord,
  MemoryStore,
  SkillDefinition,
  SkillRegistry,
  TaskRecord,
  TaskStore,
} from "./stores.js";

export class ContextManager {
  constructor(
    private memoryStore: MemoryStore,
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
        qLower.includes("name") &&
        (catLower === "identity" || keyLower.includes("name"))
      ) {
        score += 5;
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
    };
  }

  trimHistory<T extends { role: string; content?: string }>(
    messages: T[],
    maxChars = 14000
  ): T[] {
    const systemMsgs = messages.filter((m) => m.role === "system");
    const otherMsgs = messages.filter((m) => m.role !== "system");
    let sliced =
      otherMsgs.length > this.maxHistoryMessages
        ? otherMsgs.slice(-this.maxHistoryMessages)
        : [...otherMsgs];

    while (sliced.length > 0 && sliced[0].role === "tool") {
      sliced = sliced.slice(1);
    }

    const totalLen = (arr: T[]) =>
      arr.reduce((acc, m) => acc + (typeof m.content === "string" ? m.content.length : 0), 0);

    // Compact older tool/assistant payloads first before dropping messages
    if (totalLen(sliced) > maxChars && sliced.length > 2) {
      sliced = sliced.map((msg, idx) => {
        const isRecent = idx >= sliced.length - 2;
        if (
          !isRecent &&
          (msg.role === "tool" || msg.role === "assistant") &&
          typeof msg.content === "string" &&
          msg.content.length > 1000
        ) {
          return {
            ...msg,
            content:
              msg.content.slice(0, 900) +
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
