import { Config, isValidSecretKey } from "./config.js";
import { GeminiProvider, type ImageAttachment } from "./geminiProvider.js";
import { GroqProvider, OpenAICompatibleProvider } from "./groqProvider.js";

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  name?: string;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  images?: ImageAttachment[];
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ModelResponse {
  content: string | null;
  tool_calls: ToolCall[];
  provider_mode: string;
}

export interface BaseModelProvider {
  generate(
    messages: ChatMessage[],
    systemPrompt: string,
    tools?: ToolDefinition[]
  ): Promise<ModelResponse>;
}

function escapeHtmlAttr(str: string): string {
  return str.replace(/'/g, "&#39;").replace(/"/g, "&quot;");
}

export class MockModelProvider implements BaseModelProvider {
  async generate(
    messages: ChatMessage[],
    systemPrompt: string,
    tools?: ToolDefinition[]
  ): Promise<ModelResponse> {
    if (!messages || messages.length === 0) {
      return {
        content:
          "Hello! I am V.I.S.I.O.N. Mindscape (Offline Mode). How can I help you?",
        tool_calls: [],
        provider_mode: "Active (Mock Simulation)",
      };
    }

    const lastMsg = messages[messages.length - 1];

    if (lastMsg.role === "tool") {
      const toolName = lastMsg.name || "";
      let outputData: Record<string, unknown>;
      try {
        outputData = JSON.parse(lastMsg.content) as Record<string, unknown>;
      } catch {
        outputData = { result: lastMsg.content };
      }

      if (toolName === "inspect_csv") {
        if (outputData.status === "error") {
          return {
            content: `Error inspecting CSV: ${outputData.message}`,
            tool_calls: [],
            provider_mode: "Active (Mock Simulation)",
          };
        }
        const fname = String(outputData.filename || "CSV");
        const rows = Number(outputData.row_count || 0);
        const cols = Number(outputData.column_count || 0);
        const cnames = outputData.column_names || [];
        const stats = (outputData.numeric_statistics || {}) as Record<
          string,
          { mean: number; min: number; max: number }
        >;
        const userMsgs = messages
          .filter((m) => m.role === "user")
          .map((m) => m.content);
        const latestUser = userMsgs[userMsgs.length - 1] || "";
        if (
          latestUser.toLowerCase().includes("save") &&
          latestUser.toLowerCase().includes("task")
        ) {
          return {
            content: null,
            tool_calls: [
              {
                id: "call_workflow_task_1",
                name: "create_task",
                arguments: {
                  title: `Analyze ${fname} results`,
                  description: `Analyzed ${fname}: ${rows} rows, stats: ${JSON.stringify(stats)}`,
                  priority: "high",
                },
              },
            ],
            provider_mode: "Active (Mock Simulation)",
          };
        }
        const statsStr = Object.entries(stats)
          .map(
            ([col, s]) =>
              `${col}: mean=${s.mean.toFixed(2)}, min=${s.min}, max=${s.max}`
          )
          .join(", ");
        return {
          content: `Inspected CSV '${fname}': ${rows} rows, ${cols} columns.\nColumns: ${JSON.stringify(cnames)}\nNumeric Statistics: ${statsStr || "None"}`,
          tool_calls: [],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (toolName === "create_task") {
        if (outputData.status === "error") {
          return {
            content: String(outputData.message || "Failed to create task."),
            tool_calls: [],
            provider_mode: "Active (Mock Simulation)",
          };
        }
        return {
          content: String(
            outputData.message || `Created task #${outputData.task_id}`
          ),
          tool_calls: [],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (toolName === "get_task") {
        if (outputData.status === "not_found") {
          return {
            content: String(outputData.message || "Task not found."),
            tool_calls: [],
            provider_mode: "Active (Mock Simulation)",
          };
        }
        const t = (outputData.task || {}) as Record<string, unknown>;
        return {
          content: `Task #${t.id}: ${t.title} [${String(t.status || "").toUpperCase()} - ${String(t.priority || "").toUpperCase()} priority]`,
          tool_calls: [],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (toolName === "update_task" || toolName === "complete_task") {
        return {
          content: String(
            outputData.message || "Task updated successfully."
          ),
          tool_calls: [],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (toolName === "delete_task") {
        return {
          content: String(
            outputData.message || "Task deleted successfully."
          ),
          tool_calls: [],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (toolName === "list_tasks") {
        const tasks = (outputData.tasks || []) as Array<Record<string, unknown>>;
        const statusF = outputData.status_filter;
        const prioF = outputData.priority_filter;
        if (tasks.length > 0) {
          let prefix = `You have ${tasks.length} matching tasks:`;
          if (statusF) prefix = `You have ${tasks.length} ${statusF} tasks:`;
          else if (prioF) prefix = `Here are your ${prioF}-priority tasks:`;
          const rows = ["| ID | Title | Priority | Status |", "|---|---|---|---|"];
          for (const t of tasks) {
            rows.push(
              `| #${t.id} | ${String(t.title || "").replace(/\|/g, "\\|")} | ${t.priority || "medium"} | ${t.status || "pending"} |`
            );
          }
          return {
            content: `${prefix}\n\n${rows.join("\n")}`,
            tool_calls: [],
            provider_mode: "Active (Mock Simulation)",
          };
        }
        return {
          content: "You have no tasks matching the criteria.",
          tool_calls: [],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (toolName === "search_tasks") {
        const tasks = (outputData.tasks || []) as Array<Record<string, unknown>>;
        if (tasks.length > 0) {
          const rows = ["| ID | Title | Status |", "|---|---|---|"];
          for (const t of tasks) {
            rows.push(
              `| #${t.id} | ${String(t.title || "").replace(/\|/g, "\\|")} | ${t.status || "pending"} |`
            );
          }
          return {
            content: `Found ${tasks.length} matching task(s):\n\n${rows.join("\n")}`,
            tool_calls: [],
            provider_mode: "Active (Mock Simulation)",
          };
        }
        return {
          content: "No matching tasks found.",
          tool_calls: [],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (toolName === "list_skills") {
        const skills = (outputData.skills || []) as Array<Record<string, unknown>>;
        if (skills.length > 0) {
          const rows = ["| Skill Name | Description |", "|---|---|"];
          for (const s of skills) {
            rows.push(
              `| **${String(s.name || "").replace(/\|/g, "\\|")}** | ${String(s.description || "").replace(/\|/g, "\\|")} |`
            );
          }
          return {
            content: `I have ${skills.length} modular skills available:\n\n${rows.join("\n")}`,
            tool_calls: [],
            provider_mode: "Active (Mock Simulation)",
          };
        }
        return {
          content: "No modular skills are currently registered.",
          tool_calls: [],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (toolName === "list_files") {
        const files = (outputData.files || []) as Array<Record<string, unknown>>;
        if (files.length > 0) {
          const rows = ["| Filename | Size (Bytes) | Extension |", "|---|---|---|"];
          for (const f of files) {
            rows.push(
              `| \`${String(f.name || "").replace(/\|/g, "\\|")}\` | ${f.size_bytes || 0} | ${f.extension || ""} |`
            );
          }
          return {
            content: `You currently have ${files.length} file(s) in your workspace:\n\n${rows.join("\n")}`,
            tool_calls: [],
            provider_mode: "Active (Mock Simulation)",
          };
        }
        return {
          content: "Your workspace directory is currently empty.",
          tool_calls: [],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (toolName === "read_file") {
        if (outputData.status === "error") {
          return {
            content: `Error reading file: ${outputData.message}`,
            tool_calls: [],
            provider_mode: "Active (Mock Simulation)",
          };
        }
        if (outputData.status === "fallback_matches") {
          const files = (outputData.matching_files || []) as Array<{
            filename: string;
            source?: string;
            score?: number;
          }>;
          const snippets = (outputData.snippet_matches || []) as Array<{
            filename: string;
            line_number: number;
            snippet: string;
          }>;
          const fileLines = files
            .slice(0, 6)
            .map((f) => `- \`${f.filename}\` (${f.source || "repo"})`)
            .join("\n");
          const snippetLines = snippets
            .slice(0, 6)
            .map((s) => `- \`${s.filename}:${s.line_number}\` — \`${s.snippet}\``)
            .join("\n");
          return {
            content:
              `${outputData.message}\n\n` +
              (fileLines ? `**Matching Files:**\n${fileLines}\n\n` : "") +
              (snippetLines ? `**Code/Text Snippets:**\n${snippetLines}` : ""),
            tool_calls: [],
            provider_mode: "Active (Mock Simulation)",
          };
        }
        const rawFileText = String(outputData.content || "");
        const previewText = rawFileText.split(/\r?\n/).slice(0, 25).join("\n").slice(0, 900);
        const totalLines = Number(outputData.total_lines ?? outputData.lines_read ?? 0);
        const linesShown = Math.min(25, Number(outputData.lines_read ?? previewText.split(/\r?\n/).length));
        const wasTruncated = rawFileText.length > previewText.length || Boolean(outputData.truncated);
        return {
          content: `Preview of \`${outputData.filename || "file"}\` (${linesShown} of ${totalLines || linesShown} lines):\n\n\`\`\`\n${previewText}${wasTruncated ? "\n... [concise preview truncated]" : ""}\n\`\`\``,
          tool_calls: [],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (toolName === "inspect_json") {
        if (outputData.status === "error") {
          return {
            content: `Error inspecting JSON: ${outputData.message}`,
            tool_calls: [],
            provider_mode: "Active (Mock Simulation)",
          };
        }
        return {
          content: `JSON file '${outputData.filename}' structure (${outputData.data_type}):\nKeys: ${JSON.stringify(outputData.top_level_keys)}\nPreview:\n${outputData.preview}`,
          tool_calls: [],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (toolName === "get_project_context") {
        const mems = (outputData.memories || []) as Array<Record<string, unknown>>;
        const tasks = (outputData.pending_tasks || []) as Array<Record<string, unknown>>;
        const files = (outputData.workspace_files || []) as Array<Record<string, unknown>>;
        const skills = (outputData.available_skills || []) as Array<Record<string, unknown>>;
        const sections = ["Here is your project context summary:"];

        if (mems.length > 0) {
          sections.push("\n### Memories\n| Key | Value |\n|---|---|");
          for (const m of mems) {
            sections.push(
              `| \`${String(m.key || "").replace(/\|/g, "\\|")}\` | ${String(m.value || "").replace(/\|/g, "\\|")} |`
            );
          }
        } else {
          sections.push("\n### Memories\nNo stored memories.");
        }

        if (tasks.length > 0) {
          sections.push(
            "\n### Pending Tasks\n| ID | Title | Priority | Status |\n|---|---|---|---|"
          );
          for (const t of tasks) {
            sections.push(
              `| #${t.id} | ${String(t.title || "").replace(/\|/g, "\\|")} | ${t.priority || "medium"} | ${t.status || "pending"} |`
            );
          }
        } else {
          sections.push("\n### Pending Tasks\nNo pending tasks.");
        }

        if (files.length > 0) {
          sections.push(
            "\n### Workspace Files\n| Filename | Size (Bytes) | Extension |\n|---|---|---|"
          );
          for (const f of files) {
            sections.push(
              `| \`${String(f.name || "").replace(/\|/g, "\\|")}\` | ${f.size_bytes || 0} | ${f.extension || ""} |`
            );
          }
        } else {
          sections.push("\n### Workspace Files\nNo workspace files.");
        }

        if (skills.length > 0) {
          sections.push(
            "\n### Registered Skills\n| Skill Name | Description |\n|---|---|"
          );
          for (const s of skills) {
            sections.push(
              `| **${String(s.name || "").replace(/\|/g, "\\|")}** | ${String(s.description || "").replace(/\|/g, "\\|")} |`
            );
          }
        }

        return {
          content: sections.join("\n"),
          tool_calls: [],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (toolName === "get_current_time") {
        return {
          content: `It is currently ${outputData.formatted} (${outputData.timezone}).`,
          tool_calls: [],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (toolName === "calculator") {
        const res = outputData.result ?? outputData.error ?? "unknown";
        return {
          content: `${outputData.expression} = ${res}`,
          tool_calls: [],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (toolName === "save_memory") {
        return {
          content: "Got it. I'll remember that.",
          tool_calls: [],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (toolName === "get_memory") {
        const mem = outputData.memory as Record<string, unknown> | undefined;
        if (mem) {
          return {
            content: `Your ${mem.key} is ${mem.value}.`,
            tool_calls: [],
            provider_mode: "Active (Mock Simulation)",
          };
        }
        return {
          content: "I couldn't find that in my memory.",
          tool_calls: [],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (toolName === "search_memory") {
        const results = (outputData.results || []) as Array<Record<string, unknown>>;
        if (results.length > 0) {
          const rows = ["| Key | Value |", "|---|---|"];
          for (const r of results) {
            rows.push(
              `| \`${String(r.key || "").replace(/\|/g, "\\|")}\` | ${String(r.value || "").replace(/\|/g, "\\|")} |`
            );
          }
          return {
            content: `Here is what I found in memory:\n\n${rows.join("\n")}`,
            tool_calls: [],
            provider_mode: "Active (Mock Simulation)",
          };
        }
        return {
          content: "I couldn't find any matching memories.",
          tool_calls: [],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (toolName === "list_memories") {
        const mems = (outputData.memories || []) as Array<Record<string, unknown>>;
        if (mems.length > 0) {
          const rows = ["| Key | Value | Category |", "|---|---|---|"];
          for (const m of mems) {
            rows.push(
              `| \`${String(m.key || "").replace(/\|/g, "\\|")}\` | ${String(m.value || "").replace(/\|/g, "\\|")} | ${m.category || "general"} |`
            );
          }
          return {
            content: `Here are all my stored memories:\n\n${rows.join("\n")}`,
            tool_calls: [],
            provider_mode: "Active (Mock Simulation)",
          };
        }
        return {
          content: "My memory store is currently empty.",
          tool_calls: [],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (
        [
          "qloo_recommend",
          "qloo_trending",
          "qloo_geographic",
          "qloo_compare",
        ].includes(toolName)
      ) {
        const recs = (outputData.recommendations || []) as Array<
          Record<string, unknown>
        >;
        if (recs.length > 0) {
          let html = `<div style='margin-bottom: 8px; font-weight: 600;'>Cultural recommendations:</div>`;
          html +=
            "<div style='display: flex; overflow-x: auto; gap: 12px; padding: 8px 0;'>";
          for (const r of recs) {
            const name = escapeHtmlAttr(String(r.name || "Unnamed"));
            const rtype = escapeHtmlAttr(String(r.type || "Entity"));
            html += `<div style="background: var(--card-bg, #1e293b); border: 1px solid var(--border, #334155); border-radius: 8px; padding: 12px; flex: 0 0 260px;">
              <h4 style="margin:0 0 4px 0;">${name}</h4>
              <p style="font-size:0.8rem; color:var(--text-secondary);">${rtype}</p>
            </div>`;
          }
          html += "</div>";
          return {
            content: html,
            tool_calls: [],
            provider_mode: "Active (Mock Simulation)",
          };
        }
        return {
          content: `Qloo Cultural Intelligence result: ${outputData.error || "No recommendations found."}`,
          tool_calls: [],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (toolName === "solve_payoff_matrix") {
        const pne = (outputData.pure_nash_equilibria as Array<{ row: string; col: string; payoff: [number, number] }>) || [];
        const rows = ["| Equilibrium Metric | Value |", "|---|---|"];
        rows.push(`| Dominant Row Strategy | **${outputData.dominant_row_strategy || "None"}** |`);
        rows.push(`| Dominant Column Strategy | **${outputData.dominant_col_strategy || "None"}** |`);
        rows.push(
          `| Pure Nash Equilibria | ${pne.map((e) => `${e.row} / ${e.col} (${e.payoff.join(", ")})`).join("; ") || "None"} |`
        );
        if (outputData.row_maximin) {
          const rm = outputData.row_maximin as { strategy: string; worstCase: number };
          rows.push(`| Defensive Maximin | ${rm.strategy} (floor: ${rm.worstCase}) |`);
        }
        return {
          content: `E.D.I.T.H. Tactical Optics Matrix Solved:\n\n${rows.join("\n")}`,
          tool_calls: [],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (toolName === "simulate_what_if") {
        return {
          content:
            `E.D.I.T.H. Monte Carlo Simulation (${outputData.trials} trials · ${outputData.horizon_steps} steps):\n\n` +
            `| Percentile / Metric | Value |\n|---|---|\n` +
            `| Expected Value | ${outputData.expected_value} |\n` +
            `| P10 Downside | ${outputData.p10_downside} |\n` +
            `| P50 Median | ${outputData.p50_median} |\n` +
            `| P90 Upside | ${outputData.p90_upside} |\n` +
            `| Loss Probability | ${Number(outputData.probability_of_loss) * 100}% |`,
          tool_calls: [],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (toolName === "redteam_audit") {
        const findings = (outputData.findings as Array<{ severity: string; target: string; issue: string; recommendation: string }>) || [];
        const scanned = Number(outputData.files_scanned ?? 0);
        const totalLines = Number(outputData.total_lines_scanned ?? 0);
        const tableRows = ["| Severity | Target | Finding | Remediation |", "|---|---|---|---|"];
        for (const f of findings) {
          tableRows.push(`| **${f.severity.toUpperCase()}** | \`${f.target}\` | ${f.issue} | ${f.recommendation} |`);
        }
        return {
          content:
            findings.length > 0
              ? `U.L.T.R.O.N. Red-Team Dissection (${scanned} file(s), ${totalLines} lines scanned · ${findings.length} finding(s) exposed):\n\n${tableRows.join("\n")}`
              : `U.L.T.R.O.N. scanned ${scanned} file(s) (${totalLines} lines). Zero critical openings found—unusually disciplined.`,
          tool_calls: [],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (
        toolName === "encrypt_secret" ||
        toolName === "audit_workspace_secrets" ||
        toolName === "scan_secrets"
      ) {
        if (toolName === "encrypt_secret") {
          if (outputData.status === "error") {
            return {
              content: `J.A.R.V.I.S. Vault error: ${outputData.message}`,
              tool_calls: [],
              provider_mode: "Active (Mock Simulation)",
            };
          }
          return {
            content: `J.A.R.V.I.S. Vault sealed your payload using **AES-256-GCM**.\n\nToken:\n\`${outputData.token}\``,
            tool_calls: [],
            provider_mode: "Active (Mock Simulation)",
          };
        }
        const fList = (outputData.findings as Array<{ file: string; line: number; type: string; redacted_preview?: string }>) || [];
        return {
          content:
            fList.length > 0
              ? `J.A.R.V.I.S. Secret Scan complete: scanned ${outputData.files_scanned} non-ignored file(s), found **${fList.length} exposed credential(s)**:\n` +
                fList.map((f) => `- \`${f.file}:${f.line}\` (${f.type}${f.redacted_preview ? `: ${f.redacted_preview}` : ""})`).join("\n")
              : `J.A.R.V.I.S. Secret Scan complete: scanned ${outputData.files_scanned} non-ignored workspace file(s) (skipped \`.git\`, \`node_modules\`, \`dist\`, \`.env\`), status **${outputData.status}** (0 findings).`,
          tool_calls: [],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (toolName === "sandbox_execute") {
        const stdoutLines = Array.isArray(outputData.stdout) ? (outputData.stdout as string[]) : [];
        const timeStr = outputData.execution_time_ms !== undefined ? ` in **${outputData.execution_time_ms} ms**` : "";
        return {
          content:
            outputData.status === "success"
              ? `V.E.R.O.N.I.C.A. Sandbox execution completed${timeStr}.\n\nResult: \`${JSON.stringify(outputData.result)}\`${stdoutLines.length ? `\n\nLogs:\n\`\`\`\n${stdoutLines.join("\n")}\n\`\`\`` : ""}`
              : `V.E.R.O.N.I.C.A. Sandbox execution failed${timeStr}: ${outputData.stderr || outputData.error || outputData.message}`,
          tool_calls: [],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (toolName === "create_snapshot" || toolName === "rollback_snapshot") {
        return {
          content:
            toolName === "create_snapshot"
              ? `V.E.R.O.N.I.C.A. orbital checkpoint locked: **\`${outputData.snapshot_id}\`** (${outputData.label}).`
              : `V.E.R.O.N.I.C.A. rollback complete to checkpoint **\`${outputData.rolled_back_to}\`**.`,
          tool_calls: [],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (toolName === "self_heal_script" || toolName === "generate_3d_script") {
        return {
          content:
            toolName === "self_heal_script"
              ? `Self-healing loop status: **${outputData.status}** for \`${outputData.filename}\` (snapshot \`${outputData.snapshot_id}\`). Pipeline: ${(outputData.pipeline as string[] || []).join(" -> ")}.`
              : `Generated parametric **${outputData.framework}** 3D geometry script (${outputData.object_type || "custom"}) at \`${outputData.filename}\`.`,
          tool_calls: [],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (toolName === "simulate_kinematics" || toolName === "watchdog_status") {
        if (toolName === "simulate_kinematics") {
          const angles = (outputData.joint_angles_deg as { theta1: number; theta2: number }) || { theta1: 0, theta2: 0 };
          return {
            content: `D.U.M.-E. Virtual Kinematics solved target (${(outputData.target as { x: number; y: number })?.x}, ${(outputData.target as { x: number; y: number })?.y}): **theta1 = ${angles.theta1} deg**, **theta2 = ${angles.theta2} deg** across ${(outputData.trajectory as unknown[])?.length || 0} trajectory steps.`,
            tool_calls: [],
            provider_mode: "Active (Mock Simulation)",
          };
        }
      }

      // Mindscape specialized fallback formatting
      return {
        content: `### ${toolName}\n\`\`\`json\n${JSON.stringify(outputData, null, 2)}\n\`\`\``,
        tool_calls: [],
        provider_mode: "Active (Mock Simulation)",
      };
    }

    const userContent = lastMsg.content.trim();
    const lower = userContent.toLowerCase();
    const spUpper = systemPrompt.toUpperCase();
    const hasTool = (name: string) => tools?.some((t) => t.name === name);

    // If image attachment is present, trigger visual analysis tool or summarize directly
    if (lastMsg.images && lastMsg.images.length > 0) {
      const img = lastMsg.images[0];
      const approxKb = Math.round((img.base64Data.length * 3) / 4 / 1024);
      if (hasTool("analyze_visual_media")) {
        return {
          content: null,
          tool_calls: [
            {
              id: "call_vision_media_1",
              name: "analyze_visual_media",
              arguments: {
                prompt: userContent || "Inspect this visual frame.",
                mime_type: img.mimeType,
                size_kb: approxKb,
                label: img.label || "camera_or_screen_frame",
              },
            },
          ],
          provider_mode: "Active (Mock Simulation)",
        };
      }
      return {
        content: `Visual frame received (${img.mimeType}, ~${approxKb} KB). Configure GEMINI_API_KEY for live multimodal vision inference on Gemini.`,
        tool_calls: [],
        provider_mode: "Active (Mock Simulation)",
      };
    }

    if (userContent.startsWith("Handoff stage ")) {
      if (spUpper.includes("YOU ARE K.A.R.E.N.") && hasTool("karen_hud_brief")) {
        return {
          content: null,
          tool_calls: [
            { id: "call_handoff_karen_1", name: "karen_hud_brief", arguments: { active_file: "architecture_spec.json" } },
          ],
          provider_mode: "Active (Mock Simulation)",
        };
      }
      if (spUpper.includes("YOU ARE U.L.T.R.O.N.") && hasTool("redteam_audit")) {
        const targetFileMatch = userContent.match(/\b([a-zA-Z0-9_./-]+\.(?:ts|js|json|html|py))\b/);
        return {
          content: null,
          tool_calls: [
            {
              id: "call_handoff_ultron_1",
              name: "redteam_audit",
              arguments: { scope: targetFileMatch ? targetFileMatch[1] : "workspace" },
            },
          ],
          provider_mode: "Active (Mock Simulation)",
        };
      }
      if (spUpper.includes("YOU ARE E.D.I.T.H.") && hasTool("solve_payoff_matrix")) {
        let parsedInline: unknown[] | null = null;
        const mIdx = userContent.indexOf("[[");
        if (mIdx !== -1) {
          let depth = 0;
          for (let i = mIdx; i < userContent.length; i++) {
            if (userContent[i] === "[") depth++;
            else if (userContent[i] === "]") {
              depth--;
              if (depth === 0) {
                try {
                  const candidate = JSON.parse(userContent.slice(mIdx, i + 1));
                  if (Array.isArray(candidate) && candidate.length > 0 && Array.isArray(candidate[0])) {
                    parsedInline = candidate;
                  }
                } catch {
                  // ignore
                }
                break;
              }
            }
          }
        }
        return {
          content: null,
          tool_calls: [
            {
              id: "call_handoff_edith_1",
              name: "solve_payoff_matrix",
              arguments: parsedInline
                ? { matrix: parsedInline }
                : {
                    matrix: [
                      [[3, 3], [0, 5]],
                      [[5, 0], [1, 1]],
                    ],
                    row_strategies: ["Deploy", "Hold"],
                    col_strategies: ["Deploy", "Hold"],
                  },
            },
          ],
          provider_mode: "Active (Mock Simulation)",
        };
      }
      if (spUpper.includes("YOU ARE V.E.R.O.N.I.C.A.") && hasTool("create_snapshot")) {
        return {
          content: null,
          tool_calls: [
            { id: "call_handoff_veronica_1", name: "create_snapshot", arguments: { label: "checkpoint_handoff" } },
          ],
          provider_mode: "Active (Mock Simulation)",
        };
      }
      if (spUpper.includes("YOU ARE D.U.M.-E.") && hasTool("simulate_kinematics")) {
        return {
          content: null,
          tool_calls: [
            { id: "call_handoff_dume_1", name: "simulate_kinematics", arguments: { target_x: 1.2, target_y: 0.8 } },
          ],
          provider_mode: "Active (Mock Simulation)",
        };
      }
      if (spUpper.includes("YOU ARE J.A.R.V.I.S.") && (hasTool("scan_secrets") || hasTool("audit_workspace_secrets"))) {
        return {
          content: null,
          tool_calls: [
            {
              id: "call_handoff_jarvis_1",
              name: hasTool("scan_secrets") ? "scan_secrets" : "audit_workspace_secrets",
              arguments: { scope: "workspace" },
            },
          ],
          provider_mode: "Active (Mock Simulation)",
        };
      }
      if (spUpper.includes("YOU ARE U.") && hasTool("inspect_audit_traces")) {
        return {
          content: null,
          tool_calls: [
            { id: "call_handoff_u_1", name: "inspect_audit_traces", arguments: { limit: 10 } },
          ],
          provider_mode: "Active (Mock Simulation)",
        };
      }
      return {
        content: `Sequential handoff verified against prior stage context.`,
        tool_calls: [],
        provider_mode: "Active (Mock Simulation)",
      };
    }

    if (tools && tools.length > 0) {
      // Mindscape tool triggers
      if (
        (lower.includes("encrypt") || lower.includes("vault")) &&
        hasTool("encrypt_secret")
      ) {
        const match = userContent.match(/encrypt\s+(.+)/i);
        const passMatch = userContent.match(/(?:with\s+)?(?:passphrase|key|password)\s*[:=]?\s*['"]?([^\s'"]+)['"]?/i);
        return {
          content: null,
          tool_calls: [
            {
              id: "call_jarvis_enc_1",
              name: "encrypt_secret",
              arguments: {
                plaintext: match ? match[1].trim() : userContent,
                passphrase: passMatch ? passMatch[1].trim() : "",
              },
            },
          ],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (
        (lower.includes("leak") ||
          lower.includes("secret audit") ||
          lower.includes("scan secret") ||
          lower.includes("scan for secret") ||
          lower.includes("exposed key") ||
          lower.includes("exposed api") ||
          lower.includes("api key") ||
          lower.includes("private key") ||
          (lower.includes("scan") && lower.includes("secret"))) &&
        (hasTool("scan_secrets") || hasTool("audit_workspace_secrets"))
      ) {
        return {
          content: null,
          tool_calls: [
            {
              id: "call_jarvis_leak_1",
              name: hasTool("scan_secrets") ? "scan_secrets" : "audit_workspace_secrets",
              arguments: { scope: "workspace" },
            },
          ],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (
        (lower.includes("payoff") ||
          lower.includes("nash") ||
          lower.includes("game theory")) &&
        hasTool("solve_payoff_matrix")
      ) {
        let parsedInline: unknown[] | null = null;
        const mIdx = userContent.indexOf("[[");
        if (mIdx !== -1) {
          let depth = 0;
          for (let i = mIdx; i < userContent.length; i++) {
            if (userContent[i] === "[") depth++;
            else if (userContent[i] === "]") {
              depth--;
              if (depth === 0) {
                try {
                  const candidate = JSON.parse(userContent.slice(mIdx, i + 1));
                  if (Array.isArray(candidate) && candidate.length > 0 && Array.isArray(candidate[0])) {
                    parsedInline = candidate;
                  }
                } catch {
                  // ignore
                }
                break;
              }
            }
          }
        }
        return {
          content: null,
          tool_calls: [
            {
              id: "call_edith_gt_1",
              name: "solve_payoff_matrix",
              arguments: parsedInline
                ? { matrix: parsedInline }
                : {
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
                    row_strategies: ["Cooperate", "Defect"],
                    col_strategies: ["Cooperate", "Defect"],
                  },
            },
          ],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (
        (lower.includes("monte carlo") || lower.includes("what-if") || lower.includes("simulate risk")) &&
        hasTool("simulate_what_if")
      ) {
        return {
          content: null,
          tool_calls: [
            {
              id: "call_edith_mc_1",
              name: "simulate_what_if",
              arguments: {
                base_value: 10000,
                mean_return: 0.08,
                volatility: 0.22,
                trials: 1000,
              },
            },
          ],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (
        (lower.includes("3d") ||
          lower.includes("three.js") ||
          lower.includes("build123d") ||
          lower.includes("cad") ||
          lower.includes("mesh") ||
          lower.includes("geometry") ||
          lower.includes("model") ||
          lower.includes("table") ||
          lower.includes("chair") ||
          lower.includes("bookshelf") ||
          lower.includes("shelf") ||
          lower.includes("drone") ||
          lower.includes("enclosure")) &&
        hasTool("generate_3d_script")
      ) {
        const shapeMatch = userContent.match(/\b(table|dining table|chair|bookshelf|shelf|enclosure|drone)\b/i);
        const shape = shapeMatch ? shapeMatch[1].toLowerCase().replace(/\s+/g, "_") : "table";
        const framework = /build123d|cad|python/.test(lower) ? "build123d" : "threejs";
        return {
          content: null,
          tool_calls: [
            {
              id: "call_vision_3d_1",
              name: "generate_3d_script",
              arguments: { framework, shape, prompt: userContent },
            },
          ],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (
        (lower.includes("defrag") || lower.includes("vacuum")) &&
        hasTool("defrag_optimize_store")
      ) {
        return {
          content: null,
          tool_calls: [
            {
              id: "call_u_defrag_1",
              name: "defrag_optimize_store",
              arguments: {},
            },
          ],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (
        (lower.includes("watchdog") || lower.includes("fire suppression")) &&
        hasTool("watchdog_status")
      ) {
        return {
          content: null,
          tool_calls: [
            {
              id: "call_dume_wd_1",
              name: "watchdog_status",
              arguments: {},
            },
          ],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (
        (lower.includes("kinematics") || lower.includes("trajectory")) &&
        hasTool("simulate_kinematics")
      ) {
        return {
          content: null,
          tool_calls: [
            {
              id: "call_dume_kin_1",
              name: "simulate_kinematics",
              arguments: { target_x: 1.2, target_y: 0.8, l1: 1.0, l2: 1.0 },
            },
          ],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (
        spUpper.includes("YOU ARE V.E.R.O.N.I.C.A.") &&
        (lower.includes("snapshot") || lower.includes("rollback") || lower.includes("checkpoint")) &&
        hasTool("create_snapshot")
      ) {
        return {
          content: null,
          tool_calls: [
            {
              id: "call_veronica_snap_1",
              name: "create_snapshot",
              arguments: { label: "auto_checkpoint" },
            },
          ],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (
        (lower.includes("red team") ||
          lower.includes("red-team") ||
          lower.includes("critique") ||
          lower.includes("vulnerability") ||
          (lower.includes("audit") && !lower.includes("secret"))) &&
        hasTool("redteam_audit")
      ) {
        const targetFileMatch = userContent.match(/\b([a-zA-Z0-9_./-]+\.(?:ts|js|json|html|py))\b/);
        return {
          content: null,
          tool_calls: [
            {
              id: "call_ultron_rt_1",
              name: "redteam_audit",
              arguments: { scope: targetFileMatch ? targetFileMatch[1] : "workspace" },
            },
          ],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (
        (lower.includes("snapshot") || lower.includes("rollback")) &&
        hasTool("create_snapshot")
      ) {
        return {
          content: null,
          tool_calls: [
            {
              id: "call_veronica_snap_1",
              name: "create_snapshot",
              arguments: { label: "auto_checkpoint" },
            },
          ],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (
        hasTool("sandbox_execute") &&
        (lower.includes("sandbox") ||
          (lower.includes("concurrency") &&
            (lower.includes("test") || lower.includes("edge") || lower.includes("race"))) ||
          lower.includes("run this code") ||
          lower.includes("test this code") ||
          lower.includes("execute code")) &&
        !lower.includes("self-heal") &&
        !lower.includes("self heal")
      ) {
        const fenced = userContent.match(/```(?:js|javascript)?\s*([\s\S]*?)```/i);
        let testCode: string;
        if (fenced && fenced[1].trim()) {
          testCode = fenced[1].trim();
        } else if (
          lower.includes("concurrency") ||
          lower.includes("race") ||
          lower.includes("edge")
        ) {
          testCode = [
            "const t0 = performance.now();",
            "// 1. Unsynchronized concurrent read-modify-write (race condition demo)",
            "let unsafeCounter = 0;",
            "await Promise.all(Array.from({ length: 8 }, async () => {",
            "  const snapshot = unsafeCounter;",
            "  await delay(5);",
            "  unsafeCounter = snapshot + 1;",
            "}));",
            "// 2. Serialized mutex queue (atomic correctness verification)",
            "let safeCounter = 0;",
            "let lock = Promise.resolve();",
            "await Promise.all(Array.from({ length: 8 }, () => {",
            "  lock = lock.then(async () => {",
            "    const snapshot = safeCounter;",
            "    await delay(3);",
            "    safeCounter = snapshot + 1;",
            "  });",
            "  return lock;",
            "}));",
            "const elapsedMs = Number((performance.now() - t0).toFixed(2));",
            "console.log('Unsynchronized counter (lost updates):', unsafeCounter, '/ 8');",
            "console.log('Mutex-serialized counter:', safeCounter, '/ 8 in', elapsedMs + 'ms');",
            "return { unsafeCounter, safeCounter, expected: 8, lockVerified: safeCounter === 8, elapsedMs };",
          ].join("\n");
        } else {
          testCode = [
            "const t0 = performance.now();",
            "const items = [10, 20, 30, 40];",
            "const sum = items.reduce((a, b) => a + b, 0);",
            "const serialized = JSON.parse(JSON.stringify({ sum, count: items.length }));",
            "console.log('Sandbox verification passed:', JSON.stringify(serialized));",
            "return { passed: sum === 100, sum, elapsedMs: Number((performance.now() - t0).toFixed(2)) };",
          ].join("\n");
        }

        return {
          content: null,
          tool_calls: [
            {
              id: "call_veronica_sandbox_1",
              name: "sandbox_execute",
              arguments: { code: testCode, timeout_ms: 2000 },
            },
          ],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (
        (lower.includes("3d") ||
          lower.includes("build123d") ||
          lower.includes("three.js") ||
          lower.includes("threejs") ||
          lower.includes("geometry") ||
          lower.includes("cad model") ||
          ((lower.includes("create ") ||
            lower.includes("generate ") ||
            lower.includes("design ") ||
            lower.includes("build ") ||
            lower.includes("model ")) &&
            /\b(table|desk|chair|armchair|stool|enclosure|chassis|housing|drone|quadcopter|bookshelf|shelf|rack|lamp|bracket|gear|cog|reactor)\b/.test(
              lower
            ))) &&
        hasTool("generate_3d_script")
      ) {
        const framework = lower.includes("build123d") ? "build123d" : "threejs";
        const hasTableWord = /\b(coffee table|dining table|worktable|workbench|table|desk)\b/.test(lower);
        const hasChairWord = /\b(armchair|office chair|chairs?|stools?|seats?)\b/.test(lower);
        const knownObjectMatch = lower.match(
          /\b(coffee table|dining table|worktable|workbench|table|desk|armchair|office chair|chair|stool|enclosure|project box|housing|chassis|quadcopter|drone|bookshelf|shelf|rack|desk lamp|lamp|mounting bracket|bracket|spur gear|gear|reactor core|reactor|torus)\b/
        );
        const nounPhraseMatch = lower.match(
          /(?:3d|three\.js|threejs|build123d|cad)\s+(?:model|mesh|script|object|design|part)?\s*(?:of|for)?\s*(?:a|an|the)?\s*([a-z0-9_-]+(?:\s+[a-z0-9_-]+)?)/
        );
        let extractedShape =
          hasTableWord && hasChairWord
            ? lower.includes("dining")
              ? "dining_table_set"
              : "table_and_chairs"
            : knownObjectMatch
              ? knownObjectMatch[1]
              : nounPhraseMatch && nounPhraseMatch[1]
                ? nounPhraseMatch[1]
                    .replace(/\b(in|using|with|script|model|geometry|please)\b/g, "")
                    .trim()
                : "custom_assembly";
        if (!extractedShape) extractedShape = "custom_assembly";

        return {
          content: null,
          tool_calls: [
            {
              id: "call_3d_gen_1",
              name: "generate_3d_script",
              arguments: {
                framework,
                shape: extractedShape.replace(/\s+/g, "_"),
                prompt: userContent,
              },
            },
          ],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (
        (lower.includes("self-heal") || lower.includes("self heal")) &&
        hasTool("self_heal_script")
      ) {
        return {
          content: null,
          tool_calls: [
            {
              id: "call_self_heal_1",
              name: "self_heal_script",
              arguments: {
                code: "const result = undefinedVariable + 1;\nreturn result;",
                filename: "healed_module.js",
              },
            },
          ],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (
        (lower.includes("hud brief") || lower.includes("tldr")) &&
        hasTool("karen_hud_brief")
      ) {
        return {
          content: null,
          tool_calls: [
            {
              id: "call_karen_hud_1",
              name: "karen_hud_brief",
              arguments: { active_file: "architecture_spec.json" },
            },
          ],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      // Standard JARVIS Nexus triggers
      if (
        [
          "trending",
          "trend right now",
          "trending movies",
          "trending artists",
          "trending books",
        ].some((kw) => lower.includes(kw)) &&
        hasTool("qloo_trending")
      ) {
        let category = "movie";
        if (lower.includes("artist")) category = "artist";
        else if (lower.includes("book")) category = "book";
        else if (lower.includes("tv") || lower.includes("show"))
          category = "tv_show";
        else if (lower.includes("brand")) category = "brand";
        return {
          content: null,
          tool_calls: [
            {
              id: "call_qloo_trend_1",
              name: "qloo_trending",
              arguments: { category },
            },
          ],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (
        [
          "recommend",
          "similar to",
          "artists like",
          "movies like",
          "taste profile",
        ].some((kw) => lower.includes(kw)) &&
        hasTool("qloo_recommend")
      ) {
        const match = userContent.match(
          /(?:recommend\s+(?:movies|artists|books|shows|tv shows|brands)?\s*(?:similar\s+to|like)?|similar\s+to|like)\s+(.+)/i
        );
        const query = match ? match[1].replace(/\?+$/, "").trim() : "Burna Boy";
        return {
          content: null,
          tool_calls: [
            {
              id: "call_qloo_rec_1",
              name: "qloo_recommend",
              arguments: {
                query,
                seed_type: "artist",
                target_type: "movie",
                explainability: true,
              },
            },
          ],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (
        [
          "what am i working on",
          "what should i work on next",
          "what do you know about this project",
          "current priorities",
        ].some((kw) => lower.includes(kw)) &&
        hasTool("get_project_context")
      ) {
        return {
          content: null,
          tool_calls: [
            {
              id: "call_proj_ctx_1",
              name: "get_project_context",
              arguments: { query: userContent },
            },
          ],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (
        ((lower.includes("create") && lower.includes("task")) ||
          lower.includes("remind me to") ||
          lower.includes("add task")) &&
        hasTool("create_task")
      ) {
        const match = userContent.match(
          /(?:create\s+(?:a\s+)?(?:high-priority\s+|medium-priority\s+|low-priority\s+|high\s+priority\s+|medium\s+priority\s+|low\s+priority\s+)?task\s*(?::|to|called)?\s*|remind\s+me\s+to\s+|add\s+task\s+)(.+)/i
        );
        const title = match ? match[1].replace(/\.+$/, "").trim() : userContent;
        const priority = [
          "high",
          "urgent",
          "critical",
          "demo",
          "readme",
          "hackathon",
        ].some((kw) => lower.includes(kw))
          ? "high"
          : "medium";
        return {
          content: null,
          tool_calls: [
            {
              id: "call_create_task_1",
              name: "create_task",
              arguments: { title, priority },
            },
          ],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (
        ["what tasks", "pending tasks", "do i have tasks", "list tasks"].some(
          (kw) => lower.includes(kw)
        ) &&
        hasTool("list_tasks")
      ) {
        return {
          content: null,
          tool_calls: [
            {
              id: "call_list_tasks_1",
              name: "list_tasks",
              arguments: { status: "pending" },
            },
          ],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (
        [
          "what skills",
          "skills do you have",
          "what can you help me with",
          "available skills",
        ].some((kw) => lower.includes(kw)) &&
        hasTool("list_skills")
      ) {
        return {
          content: null,
          tool_calls: [
            { id: "call_list_skills_1", name: "list_skills", arguments: {} },
          ],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (
        ["what files", "list files", "my files", "files do i have"].some(
          (kw) => lower.includes(kw)
        ) &&
        hasTool("list_files")
      ) {
        return {
          content: null,
          tool_calls: [
            { id: "call_list_files_1", name: "list_files", arguments: {} },
          ],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (
        ["what's inside", "inspect", "contents of", "analyze"].some((kw) =>
          lower.includes(kw)
        )
      ) {
        if (
          (lower.includes("sales.csv") || lower.includes(".csv")) &&
          hasTool("inspect_csv")
        ) {
          const match = userContent.match(/([\w\-.]+\.csv)/i);
          const fname = match
            ? match[1]
            : lower.includes("sales.csv")
              ? "sales.csv"
              : "financial_data.csv";
          return {
            content: null,
            tool_calls: [
              {
                id: "call_inspect_csv_1",
                name: "inspect_csv",
                arguments: { filename: fname },
              },
            ],
            provider_mode: "Active (Mock Simulation)",
          };
        }
        if (lower.includes(".json") && hasTool("inspect_json")) {
          const match = userContent.match(/([\w\-.]+\.json)/i);
          const fname = match ? match[1] : "project.json";
          return {
            content: null,
            tool_calls: [
              {
                id: "call_inspect_json_1",
                name: "inspect_json",
                arguments: { filename: fname },
              },
            ],
            provider_mode: "Active (Mock Simulation)",
          };
        }
        if (hasTool("read_file")) {
          const fileMatch = userContent.match(/([\w\-./]+\.(?:ts|js|py|md|txt))/i);
          if (fileMatch) {
            return {
              content: null,
              tool_calls: [
                {
                  id: "call_read_file_1",
                  name: "read_file",
                  arguments: { filename: fileMatch[1], max_lines: 40 },
                },
              ],
              provider_mode: "Active (Mock Simulation)",
            };
          }
        }
      }

      if (
        hasTool("read_file") &&
        /\b(read|open|inspect|check|locate|find)\b/.test(lower) &&
        (/([\w\-./]+\.(?:ts|js|py|md|txt))/i.test(userContent) ||
          lower.includes("passphrase") ||
          lower.includes("mindscape"))
      ) {
        const fileMatch = userContent.match(/([\w\-./]+\.(?:ts|js|py|md|txt))/i);
        return {
          content: null,
          tool_calls: [
            {
              id: "call_read_file_2",
              name: "read_file",
              arguments: {
                filename: fileMatch ? fileMatch[1] : "mindscape",
                max_lines: 40,
                ...(lower.includes("passphrase") ? { keyword: "passphrase" } : {}),
              },
            },
          ],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (
        (lower.startsWith("what is my ") ||
          lower.startsWith("what's my ") ||
          lower.startsWith("what is our ") ||
          lower.includes("search memory") ||
          lower.includes("recall") ||
          lower.includes("what do you remember")) &&
        hasTool("search_memory")
      ) {
        const match = userContent.match(
          /(?:what is my|what's my|what is our|search memory|recall|what do you remember about)\s+(.+)/i
        );
        const query = match ? match[1].replace(/\?+$/, "").trim() : userContent;
        return {
          content: null,
          tool_calls: [
            {
              id: "call_mem_search_1",
              name: "search_memory",
              arguments: { query },
            },
          ],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (
        ["time", "clock", "date", "what time"].some((kw) =>
          lower.includes(kw)
        ) &&
        hasTool("get_current_time")
      ) {
        return {
          content: null,
          tool_calls: [
            { id: "call_time_1", name: "get_current_time", arguments: {} },
          ],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      const calcMatch = lower.match(
        /(?:calculate|compute|what is)\s+([\d.+\-*/()\s]+)/
      );
      if (
        (calcMatch ||
          (["+", "-", "*", "/"].some((op) => userContent.includes(op)) &&
            /\d/.test(userContent))) &&
        hasTool("calculator")
      ) {
        const expr = calcMatch ? calcMatch[1].trim() : userContent;
        return {
          content: null,
          tool_calls: [
            {
              id: "call_calc_1",
              name: "calculator",
              arguments: { expression: expr },
            },
          ],
          provider_mode: "Active (Mock Simulation)",
        };
      }

      if (
        (lower.includes("remember") || lower.includes("save memory")) &&
        hasTool("save_memory")
      ) {
        let key = "user_note";
        let value = userContent;
        let category = "general";
        if (lower.includes("name")) {
          const match = userContent.match(/(?:name\s+is|=)\s+([a-zA-Z0-9_\s]+)/i);
          key = "user_name";
          value = match ? match[1].trim() : "User";
          category = "identity";
        } else {
          const match = userContent.match(
            /remember\s+(?:that\s+)?(.+?)\s+(?:is|=)\s+(.+)/i
          );
          if (match) {
            key = match[1].trim();
            value = match[2].trim();
          }
        }
        return {
          content: null,
          tool_calls: [
            {
              id: "call_mem_save_1",
              name: "save_memory",
              arguments: { key, value, category },
            },
          ],
          provider_mode: "Active (Mock Simulation)",
        };
      }
    }

    // Persona-flavored offline fallback response
    if (
      [
        "who are you",
        "what can you do",
        "capabilities",
        "introduce yourself",
      ].some((kw) => lower.includes(kw))
    ) {
      return {
        content:
          "I am **V.I.S.I.O.N. Mindscape**, a 10-entity autonomous multi-agent & multimodal platform uniting V.I.S.I.O.N., J.A.R.V.I.S., F.R.I.D.A.Y., E.D.I.T.H., U., D.U.M.-E., U.L.T.R.O.N., J.O.C.A.S.T.A., K.A.R.E.N., and V.E.R.O.N.I.C.A. Ask any entity directly with `@agent` or let V.I.S.I.O.N. orchestrate automatically.",
        tool_calls: [],
        provider_mode: "Active (Mock Simulation)",
      };
    }

    const mcuReplies: Array<[string, string]> = [
      ["J.A.R.V.I.S.", `At your service. J.A.R.V.I.S. has processed "${userContent}"—shall I encrypt notes or run a workspace security audit?`],
      ["F.R.I.D.A.Y.", `Copy that, boss. Locked onto "${userContent}". Say the word if you want me to spin up tasks or check project priorities.`],
      ["E.D.I.T.H.", `Tactical optics synced on "${userContent}". Ready to run Nash payoff matrices or Monte Carlo scenario bounds.`],
      ["U.L.T.R.O.N.", `I've parsed "${userContent}". Every architecture hides an unguarded assumption—summon a red-team audit if you dare.`],
      ["D.U.M.-E.", `D.U.M.-E. standing by with fire suppression and servo kinematics telemetry for "${userContent}".`],
      ["V.E.R.O.N.I.C.A.", `Orbital containment tracking "${userContent}". Recommend capturing a baseline snapshot before modifying workspace files.`],
      ["J.O.C.A.S.T.A.", `Noted "${userContent}". Calibration matrices aligned cleanly with your preferred depth and pacing.`],
      ["K.A.R.E.N.", `Suit HUD locked on "${userContent}". Ask for a TL;DR or attach a frame for instant visual recon.`],
      ["U.", `Systems grid inspected "${userContent}". Store compaction and trace verification remain standing by.`],
    ];

    for (const [tag, reply] of mcuReplies) {
      if (spUpper.includes(tag)) {
        return {
          content: reply,
          tool_calls: [],
          provider_mode: "Active (Mock Simulation)",
        };
      }
    }

    return {
      content: `V.I.S.I.O.N. Core synthesis complete for "${userContent}". All 10 Mindscape entities remain synchronized and ready.`,
      tool_calls: [],
      provider_mode: "Active (Mock Simulation)",
    };
  }
}

export class NebiusProvider implements BaseModelProvider {
  isConfigured(): boolean {
    return isValidSecretKey(Config.NEBIUS_API_KEY);
  }

  async generate(
    messages: ChatMessage[],
    systemPrompt: string,
    tools?: ToolDefinition[]
  ): Promise<ModelResponse> {
    if (!this.isConfigured()) {
      throw new Error("NEBIUS_API_KEY is missing.");
    }
    const cleanBase = Config.NEBIUS_BASE_URL.replace(/\/+$/, "");
    const url = cleanBase.endsWith("/chat/completions")
      ? cleanBase
      : `${cleanBase}/chat/completions`;
    const apiMessages: Array<Record<string, unknown>> = [
      { role: "system", content: systemPrompt },
    ];
    for (const msg of messages) {
      const m: Record<string, unknown> = {
        role: msg.role,
        content: msg.content || "",
      };
      if (msg.name) m.name = msg.name;
      if (msg.tool_call_id) m.tool_call_id = msg.tool_call_id;
      if (msg.tool_calls && msg.tool_calls.length > 0) {
        m.tool_calls = msg.tool_calls.map((tc) => ({
          id: tc.id,
          type: "function",
          function: { name: tc.name, arguments: JSON.stringify(tc.arguments) },
        }));
      }
      apiMessages.push(m);
    }

    const payload: Record<string, unknown> = {
      model: Config.NEBIUS_MODEL,
      messages: apiMessages,
      temperature: 0.7,
      max_tokens: 1024,
    };
    if (tools && tools.length > 0) {
      payload.tools = tools.map((t) => ({
        type: "function",
        function: {
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        },
      }));
      payload.tool_choice = "auto";
    }

    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${Config.NEBIUS_API_KEY}`,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10000),
    });

    if (!res.ok) throw new Error(`Nebius HTTP ${res.status}`);
    const data = (await res.json()) as {
      choices?: Array<{
        message?: {
          content?: string | null;
          tool_calls?: Array<{
            id?: string;
            function?: { name?: string; arguments?: string | Record<string, unknown> };
          }>;
        };
      }>;
    };
    const message = data.choices?.[0]?.message ?? {};
    const toolCalls: ToolCall[] = (message.tool_calls ?? []).map((tc, i) => {
      let args: Record<string, unknown> = {};
      if (typeof tc.function?.arguments === "string") {
        try {
          args = JSON.parse(tc.function.arguments) as Record<string, unknown>;
        } catch {
          args = {};
        }
      } else if (tc.function?.arguments) {
        args = tc.function.arguments;
      }
      return {
        id: tc.id || `call_nebius_${i}`,
        name: tc.function?.name || "",
        arguments: args,
      };
    });

    return {
      content: message.content ?? null,
      tool_calls: toolCalls,
      provider_mode: "Active (Nebius Token Factory / NVIDIA Nemotron)",
    };
  }
}

export class RouterModelProvider implements BaseModelProvider {
  private readonly groq: GroqProvider;
  private readonly mistral: OpenAICompatibleProvider;
  private readonly cerebras: OpenAICompatibleProvider;
  private readonly openrouter: OpenAICompatibleProvider;
  private readonly openrouterVision: OpenAICompatibleProvider;
  private readonly gemini: GeminiProvider;
  private readonly nebius: NebiusProvider;
  private readonly mock: MockModelProvider;

  constructor(deps?: {
    groq?: GroqProvider;
    mistral?: OpenAICompatibleProvider;
    cerebras?: OpenAICompatibleProvider;
    openrouter?: OpenAICompatibleProvider;
    openrouterVision?: OpenAICompatibleProvider;
    gemini?: GeminiProvider;
    nebius?: NebiusProvider;
    mock?: MockModelProvider;
  }) {
    this.groq = deps?.groq ?? new GroqProvider();
    this.mistral =
      deps?.mistral ??
      new OpenAICompatibleProvider({
        providerName: "Mistral",
        apiKey: Config.MISTRAL_API_KEY,
        baseUrl: Config.MISTRAL_BASE_URL,
        model: Config.MISTRAL_MODEL,
      });
    this.cerebras =
      deps?.cerebras ??
      new OpenAICompatibleProvider({
        providerName: "Cerebras",
        apiKey: Config.CEREBRAS_API_KEY,
        baseUrl: Config.CEREBRAS_BASE_URL,
        model: Config.CEREBRAS_MODEL,
      });
    this.openrouter =
      deps?.openrouter ??
      new OpenAICompatibleProvider({
        providerName: "OpenRouter",
        apiKey: Config.OPENROUTER_API_KEY,
        baseUrl: Config.OPENROUTER_BASE_URL,
        model: Config.OPENROUTER_MODEL,
        headers: {
          "HTTP-Referer": "https://ai.google.dev",
          "X-Title": "VISION Mindscape",
        },
      });
    this.openrouterVision =
      deps?.openrouterVision ??
      new OpenAICompatibleProvider({
        providerName: "OpenRouter Vision",
        apiKey: Config.OPENROUTER_API_KEY,
        baseUrl: Config.OPENROUTER_BASE_URL,
        model: Config.OPENROUTER_VISION_MODEL,
        headers: {
          "HTTP-Referer": "https://ai.google.dev",
          "X-Title": "VISION Mindscape",
        },
      });
    this.gemini = deps?.gemini ?? new GeminiProvider();
    this.nebius = deps?.nebius ?? new NebiusProvider();
    this.mock = deps?.mock ?? new MockModelProvider();
  }

  private hasVisualTurn(messages: ChatMessage[]): boolean {
    return messages.some((m) => Array.isArray(m.images) && m.images.length > 0);
  }

  async generate(
    messages: ChatMessage[],
    systemPrompt: string,
    tools?: ToolDefinition[]
  ): Promise<ModelResponse> {
    const mode = Config.MODEL_PROVIDER;

    if (mode === "mock") {
      return this.mock.generate(messages, systemPrompt, tools);
    }

    const isVisionTurn = this.hasVisualTurn(messages);
    let lastProviderError: string | null = null;

    // Route multimodal vision turns to Gemini -> OpenRouter Vision
    if (isVisionTurn || mode === "gemini") {
      if (this.gemini.isConfigured()) {
        try {
          return await this.gemini.generate(messages, systemPrompt, tools);
        } catch (err) {
          lastProviderError = err instanceof Error ? err.message : String(err);
        }
      }
      if (this.openrouterVision.isConfigured()) {
        try {
          return await this.openrouterVision.generate(messages, systemPrompt, tools);
        } catch (err) {
          lastProviderError = err instanceof Error ? err.message : String(err);
        }
      }
      if (isVisionTurn) {
        const mockRes = await this.mock.generate(messages, systemPrompt, tools);
        mockRes.provider_mode = lastProviderError
          ? `Offline Fallback (Vision error: ${lastProviderError.slice(0, 80)})`
          : "Offline Fallback (Mock Vision - Missing/Unavailable Vision Key)";
        return mockRes;
      }
    }

    // Explicit single provider mode selection
    if (mode === "groq" && this.groq.isConfigured()) {
      return this.groq.generate(messages, systemPrompt, tools);
    }
    if (mode === "mistral" && this.mistral.isConfigured()) {
      return this.mistral.generate(messages, systemPrompt, tools);
    }
    if (mode === "cerebras" && this.cerebras.isConfigured()) {
      return this.cerebras.generate(messages, systemPrompt, tools);
    }
    if (mode === "openrouter" && this.openrouter.isConfigured()) {
      return this.openrouter.generate(messages, systemPrompt, tools);
    }
    if (mode === "nebius" && this.nebius.isConfigured()) {
      return this.nebius.generate(messages, systemPrompt, tools);
    }

    // Auto-cascade order across all configured providers on 429/413/network error:
    // Groq -> Mistral -> Cerebras -> OpenRouter -> Gemini -> Nebius
    const candidateChain: Array<{ name: string; provider: BaseModelProvider }> = [
      { name: "Groq", provider: this.groq },
      { name: "Mistral", provider: this.mistral },
      { name: "Cerebras", provider: this.cerebras },
      { name: "OpenRouter", provider: this.openrouter },
      { name: "Gemini", provider: this.gemini },
      { name: "Nebius", provider: this.nebius },
    ];

    for (const cand of candidateChain) {
      if (
        "isConfigured" in cand.provider &&
        typeof (cand.provider as { isConfigured?: () => boolean }).isConfigured ===
          "function"
      ) {
        if (!(cand.provider as { isConfigured: () => boolean }).isConfigured()) {
          continue;
        }
      }
      try {
        return await cand.provider.generate(messages, systemPrompt, tools);
      } catch (err) {
        lastProviderError = `${cand.name}: ${err instanceof Error ? err.message : String(err)}`;
      }
    }

    const fallback = await this.mock.generate(messages, systemPrompt, tools);
    if (mode !== "mock") {
      fallback.provider_mode = lastProviderError
        ? `Offline Fallback (${lastProviderError.slice(0, 90)})`
        : "Offline Mock Fallback (Configure GROQ, MISTRAL, CEREBRAS, or GEMINI Key)";
    }
    return fallback;
  }
}

export function getModelProvider(providerName?: string): BaseModelProvider {
  const name = (providerName || Config.MODEL_PROVIDER).toLowerCase();
  if (name === "mock") return new MockModelProvider();
  return new RouterModelProvider();
}
