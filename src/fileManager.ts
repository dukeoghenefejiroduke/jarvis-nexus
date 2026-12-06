import fs from "node:fs";
import path from "node:path";

export interface WorkspaceFileInfo {
  name: string;
  size_bytes: number;
  modified_at: number;
  extension: string;
}

export class FileManager {
  public readonly workspaceDir: string;
  private readonly maxFileSizeBytes: number;

  constructor(
    workspaceDir?: string,
    maxFileSizeBytes = 10 * 1024 * 1024
  ) {
    this.workspaceDir = path.resolve(workspaceDir || "data/workspace");
    fs.mkdirSync(this.workspaceDir, { recursive: true });
    this.maxFileSizeBytes = maxFileSizeBytes;
  }

  private sanitizePath(filename: string): string {
    const resolved = path.isAbsolute(filename)
      ? path.resolve(filename)
      : path.resolve(this.workspaceDir, filename);

    const rel = path.relative(this.workspaceDir, resolved);
    if (rel.startsWith("..") || path.isAbsolute(rel) || rel === "") {
      if (resolved !== this.workspaceDir) {
        throw new Error(
          `Security Error: Access denied for path '${filename}' outside workspace.`
        );
      }
    }

    if (fs.existsSync(resolved)) {
      const stat = fs.lstatSync(resolved);
      if (stat.isSymbolicLink()) {
        const real = fs.realpathSync(resolved);
        const realRel = path.relative(this.workspaceDir, real);
        if (realRel.startsWith("..") || path.isAbsolute(realRel)) {
          throw new Error(
            `Security Error: Symbolic link escapes workspace for '${filename}'.`
          );
        }
      }
    }

    return resolved;
  }

  listFiles(): WorkspaceFileInfo[] {
    const results: WorkspaceFileInfo[] = [];
    const IGNORED_DIRS = new Set([
      "node_modules",
      ".git",
      "dist",
      "data",
      ".next",
      ".cache",
      ".turbo",
      "build",
      "out",
      "coverage",
      ".vscode",
      ".idea",
    ]);
    const IGNORED_EXTS = new Set([
      ".lock",
      ".png",
      ".jpg",
      ".jpeg",
      ".gif",
      ".ico",
      ".webp",
      ".pdf",
      ".zip",
      ".tar",
      ".gz",
      ".step",
      ".bin",
      ".woff",
      ".woff2",
      ".ttf",
      ".mp4",
      ".webm",
      ".mp3",
      ".wav",
      ".map",
      ".pyc",
    ]);

    const walk = (dir: string) => {
      if (results.length >= 150) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (results.length >= 150) break;
        if (entry.name.startsWith(".") && entry.name !== ".env") continue;
        if (entry.isDirectory()) {
          if (!IGNORED_DIRS.has(entry.name)) {
            walk(path.join(dir, entry.name));
          }
        } else if (entry.isFile()) {
          const ext = path.extname(entry.name).toLowerCase();
          if (IGNORED_EXTS.has(ext)) continue;
          if (
            entry.name === "package-lock.json" ||
            entry.name === "bun.lock" ||
            entry.name === "yarn.lock"
          ) {
            continue;
          }
          const fullPath = path.join(dir, entry.name);
          try {
            const stat = fs.statSync(fullPath);
            results.push({
              name: path.relative(this.workspaceDir, fullPath),
              size_bytes: stat.size,
              modified_at: stat.mtimeMs / 1000,
              extension: ext,
            });
          } catch {
            // ignore unreadable
          }
        }
      }
    };
    try {
      walk(this.workspaceDir);
    } catch {
      // ignore
    }
    return results;
  }

  writeFile(filename: string, content: string): boolean {
    const safePath = this.sanitizePath(filename);
    const dir = path.dirname(safePath);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(safePath, content, "utf-8");
    return true;
  }

  deleteFile(filename: string): boolean {
    try {
      const safePath = this.sanitizePath(filename);
      if (!fs.existsSync(safePath)) return false;
      const stat = fs.lstatSync(safePath);
      if (stat.isFile() || stat.isSymbolicLink()) {
        fs.unlinkSync(safePath);
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  readFile(filename: string, maxLines = 100): Record<string, unknown> {
    try {
      const safePath = this.sanitizePath(filename);
      if (!fs.existsSync(safePath)) {
        return { status: "error", message: `File '${filename}' not found.` };
      }
      const stat = fs.statSync(safePath);
      if (stat.size > this.maxFileSizeBytes) {
        return {
          status: "error",
          message: `File '${filename}' exceeds maximum allowed size.`,
        };
      }
      const ext = path.extname(safePath).toLowerCase();
      if (![".txt", ".md", ".csv", ".json", ".js", ".py", ".ts"].includes(ext)) {
        return {
          status: "error",
          message: `Unsupported file extension '${ext}'. Supported: .txt, .md, .csv, .json, .js, .py, .ts`,
        };
      }
      const allLines = fs.readFileSync(safePath, "utf-8").split(/\r?\n/);
      const lines = allLines.slice(0, maxLines);
      return {
        status: "success",
        filename,
        lines_read: lines.length,
        truncated: allLines.length > maxLines,
        content: lines.join("\n"),
      };
    } catch (err) {
      return {
        status: "error",
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  inspectCsv(filename: string, sampleRows = 5): Record<string, unknown> {
    try {
      const safePath = this.sanitizePath(filename);
      if (!fs.existsSync(safePath)) {
        return { status: "error", message: `File '${filename}' not found.` };
      }
      const stat = fs.statSync(safePath);
      if (stat.size > this.maxFileSizeBytes) {
        return {
          status: "error",
          message: `File '${filename}' exceeds maximum allowed size.`,
        };
      }

      const raw = fs.readFileSync(safePath, "utf-8").trim();
      if (!raw) {
        return {
          status: "success",
          filename,
          rows: 0,
          columns: 0,
          column_names: [],
          samples: [],
        };
      }

      const lines = raw.split(/\r?\n/).filter((l) => l.length > 0);
      const parseLine = (line: string): string[] => {
        const cells: string[] = [];
        let cur = "";
        let inQuotes = false;
        for (let i = 0; i < line.length; i++) {
          const ch = line[i];
          if (ch === '"') {
            inQuotes = !inQuotes;
          } else if (ch === "," && !inQuotes) {
            cells.push(cur.trim());
            cur = "";
          } else {
            cur += ch;
          }
        }
        cells.push(cur.trim());
        return cells;
      };

      const header = parseLine(lines[0]);
      const rows = lines.slice(1).map(parseLine);
      const stats: Record<
        string,
        { min: number; max: number; mean: number; count: number }
      > = {};

      header.forEach((colName, colIdx) => {
        const nums: number[] = [];
        for (const row of rows) {
          if (colIdx < row.length) {
            const valStr = row[colIdx].trim();
            if (valStr !== "" && !Number.isNaN(Number(valStr))) {
              nums.push(Number(valStr));
            }
          }
        }
        if (nums.length > 0) {
          const sum = nums.reduce((a, b) => a + b, 0);
          stats[colName] = {
            min: Math.min(...nums),
            max: Math.max(...nums),
            mean: sum / nums.length,
            count: nums.length,
          };
        }
      });

      return {
        status: "success",
        filename,
        row_count: rows.length,
        column_count: header.length,
        column_names: header,
        sample_rows: rows.slice(0, sampleRows),
        numeric_statistics: stats,
      };
    } catch (err) {
      return {
        status: "error",
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  inspectJson(filename: string): Record<string, unknown> {
    try {
      const safePath = this.sanitizePath(filename);
      if (!fs.existsSync(safePath)) {
        return { status: "error", message: `File '${filename}' not found.` };
      }
      const stat = fs.statSync(safePath);
      if (stat.size > this.maxFileSizeBytes) {
        return {
          status: "error",
          message: `File '${filename}' exceeds maximum allowed size.`,
        };
      }
      const data = JSON.parse(fs.readFileSync(safePath, "utf-8"));
      const dataType = Array.isArray(data)
        ? "list"
        : data !== null && typeof data === "object"
          ? "dict"
          : typeof data;
      const topKeys =
        data !== null && typeof data === "object" && !Array.isArray(data)
          ? Object.keys(data)
          : null;
      const itemCount = Array.isArray(data)
        ? data.length
        : topKeys
          ? topKeys.length
          : null;
      let preview = JSON.stringify(data, null, 2);
      if (preview.length > 2000) {
        preview = preview.slice(0, 2000) + "\n... [truncated]";
      }
      return {
        status: "success",
        filename,
        data_type: dataType,
        top_level_keys: topKeys,
        item_count: itemCount,
        preview,
      };
    } catch (err) {
      return {
        status: "error",
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  searchFiles(
    query: string,
    extension?: string
  ): Array<{ filename: string; line_number: number; snippet: string }> {
    const results: Array<{
      filename: string;
      line_number: number;
      snippet: string;
    }> = [];
    const files = this.listFiles();
    const qLower = query.toLowerCase();

    for (const fileInfo of files) {
      if (extension && fileInfo.extension !== extension.toLowerCase()) continue;
      if (
        ![".txt", ".md", ".csv", ".json", ".js", ".py", ".ts"].includes(
          fileInfo.extension
        )
      ) {
        continue;
      }
      try {
        const safePath = this.sanitizePath(fileInfo.name);
        const lines = fs.readFileSync(safePath, "utf-8").split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          if (lines[i].toLowerCase().includes(qLower)) {
            results.push({
              filename: fileInfo.name,
              line_number: i + 1,
              snippet: lines[i].trim(),
            });
            if (results.length >= 50) return results;
          }
        }
      } catch {
        // ignore
      }
    }
    return results;
  }
}
