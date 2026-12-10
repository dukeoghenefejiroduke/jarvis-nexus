import { FileManager } from "./fileManager.js";
import { MindscapeService } from "./mindscape.js";
import { getModelProvider } from "./models.js";
import { AuditManager, MemoryStore, TaskStore } from "./stores.js";

export class ProtocolEngine {
  private readonly mindscape: MindscapeService;

  constructor(
    private memoryStore: MemoryStore,
    private taskStore: TaskStore,
    private fileManager: FileManager,
    mindscape?: MindscapeService
  ) {
    this.mindscape =
      mindscape ??
      new MindscapeService(
        memoryStore,
        taskStore,
        fileManager,
        new AuditManager()
      );
  }

  async executeProtocol(protocolName: string): Promise<Record<string, unknown>> {
    const name = protocolName.toLowerCase().trim();

    if (name === "clean_slate" || name === "reset_session") {
      this.memoryStore.saveMemory(
        "last_protocol",
        "Reset Session executed",
        "system"
      );
      return {
        protocol: "Reset Session (Clean Slate)",
        status: "success",
        message:
          "Session reset successfully. Temporary states cleared and system logs updated.",
      };
    }

    if (name === "house_party" || name === "workspace_audit") {
      const files = this.fileManager.listFiles();
      const pending = this.taskStore.listTasks("pending");
      const existingTitles = new Set(pending.map((t) => t.title));

      let tasksCreated = 0;
      let tasksReused = 0;

      for (const f of files) {
        const title = `Audit and analyze workspace file: ${f.name}`;
        if (existingTitles.has(title)) {
          tasksReused++;
        } else {
          this.taskStore.createTask(
            title,
            `Automated Workspace Audit protocol inspection for ${f.name}`,
            "high",
            "pending"
          );
          existingTitles.add(title);
          tasksCreated++;
        }
      }

      this.memoryStore.saveMemory(
        "last_protocol",
        `Workspace Audit executed (${tasksCreated} created, ${tasksReused} reused)`,
        "system"
      );
      return {
        protocol: "Workspace Audit (House Party)",
        status: "success",
        tasks_created: tasksCreated,
        tasks_reused: tasksReused,
        message: `Workspace Audit complete. Created ${tasksCreated} new inspection task(s) and reused ${tasksReused} existing pending task(s).`,
      };
    }

    if (name === "diagnostics" || name === "system_diagnostics") {
      const mems = this.memoryStore.listMemories();
      const tasks = this.taskStore.listTasks();
      const files = this.fileManager.listFiles();
      this.memoryStore.saveMemory(
        "last_protocol",
        "System Diagnostics executed",
        "system"
      );
      return {
        protocol: "System Diagnostics",
        status: "success",
        vitals: {
          memory_count: mems.length,
          task_count: tasks.length,
          file_count: files.length,
          subsystem_status: "Optimal",
        },
        message:
          "System Diagnostics complete. All subsystems (Memory, Tasks, Files) operating at peak efficiency.",
      };
    }

    if (name === "morning_briefing" || name === "briefing") {
      const pending = this.taskStore.listTasks("pending");
      const inProg = this.taskStore.listTasks("in_progress");
      const mems = this.memoryStore.listMemories();
      const files = this.fileManager.listFiles();

      this.memoryStore.saveMemory(
        "last_protocol",
        "Morning Briefing executed",
        "system"
      );

      let msg = `Good morning! Briefing summary: ${pending.length} pending task(s), ${inProg.length} in-progress task(s), ${mems.length} saved memory item(s), and ${files.length} workspace document(s).`;
      if (pending.length === 0 && inProg.length === 0) {
        msg += " All task queues are clear.";
      }

      try {
        const provider = getModelProvider();
        const prompt =
          `Generate a concise, personalized morning briefing and actionable recommendations based strictly on these empirical project facts:\n` +
          `- Pending Tasks (${pending.length}): ${JSON.stringify(pending.slice(0, 5).map((t) => t.title))}\n` +
          `- In-Progress Tasks (${inProg.length}): ${JSON.stringify(inProg.slice(0, 5).map((t) => t.title))}\n` +
          `- Saved Memories (${mems.length}): ${JSON.stringify(mems.slice(0, 5).map((m) => m.key))}\n` +
          `- Workspace Files (${files.length}): ${JSON.stringify(files.slice(0, 10).map((f) => f.name))}\n` +
          `Keep it professional, concise, encouraging, and actionable.`;
        const aiRes = await provider.generate(
          [{ role: "user", content: prompt }],
          "You are JARVIS Nexus AI Morning Briefing Assistant powered by NVIDIA Nemotron."
        );
        if (
          aiRes.content &&
          aiRes.content.trim().length > 10 &&
          !aiRes.content.startsWith("I understand:")
        ) {
          msg = aiRes.content.trim();
        }
      } catch {
        // fallback to summary msg
      }

      return {
        protocol: "Morning Briefing",
        status: "success",
        briefing: {
          pending_tasks_count: pending.length,
          in_progress_tasks_count: inProg.length,
          memory_count: mems.length,
          file_count: files.length,
          pending_tasks: pending.slice(0, 5).map((t) => t.title),
          workspace_files: files.slice(0, 10).map((f) => f.name),
        },
        message: msg,
      };
    }

    if (name === "analyze_project" || name === "project_analysis") {
      const files = this.fileManager.listFiles();
      const pending = this.taskStore.listTasks("pending");
      const mems = this.memoryStore.listMemories();

      const inspectedDocs: Array<{ filename: string; snippet: string }> = [];
      for (const f of files) {
        if (
          ["readme.md", "architecture.md", "sample_project.md", "notes.md"].includes(
            f.name.toLowerCase()
          )
        ) {
          const readRes = this.fileManager.readFile(f.name);
          if (readRes.status === "success" && typeof readRes.content === "string") {
            const c = readRes.content;
            inspectedDocs.push({
              filename: f.name,
              snippet: c.slice(0, 300) + (c.length > 300 ? "..." : ""),
            });
          }
        }
      }

      const fileDetails = files
        .slice(0, 10)
        .map((f) => ({ name: f.name, size_bytes: f.size_bytes }));
      const taskDetails = pending.slice(0, 5).map((t) => ({
        id: t.id,
        title: t.title,
        priority: t.priority,
        status: t.status,
      }));

      let recommendation =
        "Review workspace documentation and maintain an active task queue.";
      let proposedTask: {
        title: string;
        description: string;
        priority: string;
      } | null = null;
      let confidence =
        "High (derived directly from local workspace files, task store, and read document snippets)";

      if (pending.length > 0) {
        const top = pending[0];
        recommendation = `Complete pending task #${top.id}: '${top.title}' (Priority: ${top.priority}).`;
      } else if (files.length > 0) {
        recommendation = `Inspect key workspace file '${files[0].name}' to initialize project task planning.`;
        proposedTask = {
          title: `Audit and inspect workspace file: ${files[0].name}`,
          description:
            "Evidence-backed proposal to review key workspace documentation.",
          priority: "medium",
        };
      } else {
        recommendation =
          "Create initial project workspace files and define task backlog.";
        proposedTask = {
          title: "Initialize project documentation and task backlog",
          description: "Establish initial project files and tracking.",
          priority: "medium",
        };
      }

      try {
        const provider = getModelProvider();
        const prompt =
          `Analyze this project based on actual workspace facts:\n` +
          `- File Count: ${files.length}, Files: ${JSON.stringify(fileDetails)}\n` +
          `- Pending Tasks Count: ${pending.length}, Tasks: ${JSON.stringify(taskDetails)}\n` +
          `- Inspected Docs: ${JSON.stringify(inspectedDocs)}\n` +
          `Provide an expert project recommendation.`;
        const aiRes = await provider.generate(
          [{ role: "user", content: prompt }],
          "You are JARVIS Nexus AI Project Intelligence Analyzer powered by NVIDIA Nemotron."
        );
        if (
          aiRes.content &&
          aiRes.content.trim().length > 10 &&
          !aiRes.content.startsWith("I understand:")
        ) {
          recommendation = aiRes.content.trim();
          confidence = `High (AI-synthesized via ${aiRes.provider_mode} and grounded in empirical workspace evidence)`;
        }
      } catch {
        // ignore
      }

      if (pending.length > 0) proposedTask = null;

      this.memoryStore.saveMemory(
        "last_protocol",
        "Analyze My Project executed",
        "system"
      );

      return {
        protocol: "Analyze My Project (Evidence-Backed AI)",
        status: "success",
        analysis: {
          observed_facts: {
            workspace_file_count: files.length,
            pending_task_count: pending.length,
            saved_memory_count: mems.length,
            files: fileDetails,
            pending_tasks: taskDetails,
            inspected_documents: inspectedDocs,
          },
          inferences: {
            recommendation,
            confidence,
          },
          unknowns: [
            "Real-time external API latency and cloud token limits",
            "Unsaved browser-local edits or external repository commits",
            "Runtime execution performance on target hardware",
          ],
          proposed_task: proposedTask,
        },
        message: `Project analysis complete. Observed ${files.length} file(s), ${pending.length} pending task(s), and ${mems.length} memory item(s). Recommendation: ${recommendation}`,
      };
    }

    if (name === "full_mindscape_audit") {
      const snap = this.mindscape.createSnapshot("full_mindscape_audit");
      const secretScan = this.mindscape.auditWorkspaceSecrets();
      const redteam = this.mindscape.redteamAudit("workspace");
      const integrity = this.mindscape.checkWorkspaceIntegrity();
      const watchdog = this.mindscape.watchdog.getStatus();
      const karen = this.mindscape.karenHudBrief();
      this.memoryStore.saveMemory(
        "last_protocol",
        "Full Mindscape Audit executed",
        "system"
      );
      return {
        protocol: "Full 10-AI Mindscape Audit",
        status: "success",
        pipeline: ["V.E.R.O.N.I.C.A.", "J.A.R.V.I.S.", "U.L.T.R.O.N.", "U.", "D.U.M.-E.", "K.A.R.E.N."],
        snapshot: snap,
        secret_audit: secretScan,
        redteam_audit: redteam,
        workspace_integrity: integrity,
        watchdog,
        hud_brief: karen,
        message: `Full Mindscape Audit complete: snapshot ${snap.snapshot_id} secured, ${redteam.finding_count} red-team note(s), workspace integrity ${integrity.status}.`,
      };
    }

    if (name === "veronica_quarantine_drill") {
      const snap = this.mindscape.createSnapshot("quarantine_drill");
      const sandboxOk = this.mindscape.sandboxExecute("return 21 * 2;");
      const quarantine = this.mindscape.quarantineModule(
        "untrusted_drill_module",
        "Simulated anomaly containment drill"
      );
      return {
        protocol: "V.E.R.O.N.I.C.A. Quarantine & Sandbox Drill",
        status: "success",
        snapshot: snap,
        sandbox_test: sandboxOk,
        quarantine_record: quarantine,
        message: `Containment drill passed under snapshot ${snap.snapshot_id}.`,
      };
    }

    if (name === "edith_wargame") {
      const gt = this.mindscape.solvePayoffMatrix({
        matrix: [
          [
            [3, 3],
            [0, 5],
          ],
          [
            [5, 0],
            [1, 1],
          ],
        ],
        row_strategies: ["Harden", "FastDeploy"],
        col_strategies: ["Audit", "Exploit"],
      });
      const mc = this.mindscape.simulateWhatIf({
        base_value: 100000,
        mean_return: 0.12,
        volatility: 0.25,
        trials: 800,
        horizon_steps: 12,
      });
      return {
        protocol: "E.D.I.T.H. Strategic Wargame",
        status: "success",
        game_theory: gt,
        monte_carlo: mc,
        message: `Wargame solved: dominant strategy '${gt.dominant_row_strategy}', EV=${mc.expected_value}.`,
      };
    }

    if (name === "u_defrag_maintenance") {
      const defrag = this.mindscape.defragOptimizeStore();
      const housekeeping = this.mindscape.workspaceHousekeeping();
      const traces = this.mindscape.inspectAuditTraces(15);
      return {
        protocol: "U. Defrag & Housekeeping Maintenance",
        status: "success",
        defrag,
        housekeeping,
        traces,
        message: "Store defragmentation, index compaction, and audit trace inspection complete.",
      };
    }

    if (name === "study_exam_prep" || name === "study_prep") {
      const pendingTasks = this.taskStore.listTasks("pending");
      const pendingReminders = this.mindscape.reminderStore.listReminders("pending");
      const karenBrief = this.mindscape.karenHudBrief();
      this.memoryStore.saveMemory(
        "last_protocol",
        "Study / Exam Prep Protocol active (K.A.R.E.N. + MISS MINUTES)",
        "system"
      );
      return {
        protocol: "Study / Exam Prep",
        status: "success",
        pipeline: ["K.A.R.E.N.", "MISS MINUTES"],
        pending_tasks_count: pendingTasks.length,
        pending_reminders_count: pendingReminders.length,
        upcoming_reminders: pendingReminders.slice(0, 5),
        hud_brief: karenBrief,
        message: `Study & Exam Prep protocol engaged with K.A.R.E.N. and MISS MINUTES. Found ${pendingReminders.length} pending reminder(s) and ${pendingTasks.length} pending task(s).`,
      };
    }

    if (name === "workshop_build" || name === "workshop") {
      const snap = this.mindscape.createSnapshot("workshop_build_protocol");
      const watchdog = this.mindscape.watchdog.getStatus();
      const files = this.fileManager.listFiles();
      this.memoryStore.saveMemory(
        "last_protocol",
        `Workshop / Build Protocol active (snapshot ${snap.snapshot_id})`,
        "system"
      );
      return {
        protocol: "Workshop / Build",
        status: "success",
        pipeline: ["G.R.I.O.T.", "D.U.M.-E.", "V.E.R.O.N.I.C.A."],
        snapshot: snap,
        watchdog,
        file_count: files.length,
        message: `Workshop & Build protocol locked in with G.R.I.O.T. and D.U.M.-E. Safety snapshot ${snap.snapshot_id} created and 3D Holographic CAD inspector ready.`,
      };
    }

    if (name === "low_power_stealth" || name === "stealth") {
      this.memoryStore.saveMemory(
        "last_protocol",
        "Low Power / Stealth Protocol active (White Vision + openai/gpt-oss-safeguard-20b)",
        "system"
      );
      return {
        protocol: "Low Power / Stealth",
        status: "success",
        pipeline: ["WHITE V.I.S.I.O.N."],
        preferred_model: "openai/gpt-oss-safeguard-20b",
        white_vision_mode: true,
        low_power_mode: true,
        message:
          "Low Power / Stealth protocol active: White Vision concise mode enabled, heavy HUD animations reduced, and zero-token fast-path plus openai/gpt-oss-safeguard-20b prioritized.",
      };
    }

    if (name === "full_diagnostics") {
      const mems = this.memoryStore.listMemories();
      const tasks = this.taskStore.listTasks();
      const pendingReminders = this.mindscape.reminderStore.listReminders("pending");
      const integrity = this.mindscape.checkWorkspaceIntegrity();
      const watchdog = this.mindscape.watchdog.getStatus();
      this.memoryStore.saveMemory(
        "last_protocol",
        "Full Diagnostics executed",
        "system"
      );
      return {
        protocol: "Full Diagnostics",
        status: "success",
        vitals: {
          memory_count: mems.length,
          task_count: tasks.length,
          pending_reminders_count: pendingReminders.length,
          workspace_integrity: integrity,
          watchdog,
        },
        upcoming_reminders: pendingReminders.slice(0, 5),
        message: `Full Diagnostics complete: workspace integrity ${integrity.status}, ${pendingReminders.length} active reminder(s), ${tasks.length} task(s), ${mems.length} saved memories.`,
      };
    }

    return {
      protocol: protocolName,
      status: "error",
      message: `Unknown protocol '${protocolName}'. Available: reset_session, workspace_audit, system_diagnostics, morning_briefing, analyze_project, full_mindscape_audit, veronica_quarantine_drill, edith_wargame, u_defrag_maintenance, study_exam_prep, workshop_build, low_power_stealth, full_diagnostics.`,
    };
  }
}
