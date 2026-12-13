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

  listFiles(options?: { includeProject?: boolean } | boolean): WorkspaceFileInfo[] {
    const includeProject =
      typeof options === "boolean" ? options : options?.includeProject ?? true;
    const results: WorkspaceFileInfo[] = [];
    const seenNames = new Set<string>();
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

    const walk = (dir: string, baseDir: string) => {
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
            walk(path.join(dir, entry.name), baseDir);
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
            const relName = path.relative(baseDir, fullPath).replace(/\\/g, "/");
            if (!seenNames.has(relName)) {
              seenNames.add(relName);
              results.push({
                name: relName,
                size_bytes: stat.size,
                modified_at: stat.mtimeMs / 1000,
                extension: ext,
              });
            }
          } catch {
            // ignore unreadable
          }
        }
      }
    };

    try {
      walk(this.workspaceDir, this.workspaceDir);
    } catch {
      // ignore
    }

    if (includeProject) {
      const cwd = process.cwd();
      const projectDirs = ["src", "public"];
      for (const pDir of projectDirs) {
        const fullDir = path.join(cwd, pDir);
        if (fs.existsSync(fullDir)) {
          walk(fullDir, cwd);
        }
      }
      const rootFiles = ["server.ts", "package.json", "tsconfig.json", "metadata.json"];
      for (const rFile of rootFiles) {
        const fullRoot = path.join(cwd, rFile);
        if (fs.existsSync(fullRoot)) {
          try {
            const stat = fs.statSync(fullRoot);
            if (!seenNames.has(rFile)) {
              seenNames.add(rFile);
              results.push({
                name: rFile,
                size_bytes: stat.size,
                modified_at: stat.mtimeMs / 1000,
                extension: path.extname(rFile).toLowerCase(),
              });
            }
          } catch {}
        }
      }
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

  writeUploadedBuffer(filename: string, buffer: Buffer): { filename: string; size_bytes: number; extension: string } {
    const baseName = path.basename((filename || "uploaded_file.txt").trim()).replace(/[^a-zA-Z0-9._-]+/g, "_");
    const safeName = baseName || "uploaded_file.txt";
    const safePath = this.sanitizePath(safeName);
    if (buffer.byteLength > this.maxFileSizeBytes) {
      throw new Error(`Uploaded file '${safeName}' exceeds maximum allowed size (${Math.round(this.maxFileSizeBytes / (1024 * 1024))}MB).`);
    }
    const ext = path.extname(safePath).toLowerCase();
    const allowedUploadExts = new Set([".txt", ".md", ".csv", ".json", ".js", ".py", ".ts", ".pdf"]);
    if (!allowedUploadExts.has(ext)) {
      throw new Error(`Unsupported upload extension '${ext}'. Supported: .pdf, .txt, .md, .csv, .json, .js, .py, .ts`);
    }
    fs.mkdirSync(path.dirname(safePath), { recursive: true });
    fs.writeFileSync(safePath, buffer);
    return {
      filename: safeName,
      size_bytes: buffer.byteLength,
      extension: ext,
    };
  }

  extractPdfText(bufferOrPath: Buffer | string): string {
    const buf = typeof bufferOrPath === "string" ? fs.readFileSync(bufferOrPath) : bufferOrPath;
    const latin = buf.toString("latin1");
    const chunks: string[] = [];

    // 1. Extract literal text operators (...) inside PDF text blocks
    const tjMatches = latin.match(/\((?:\\.|[^\\()]){2,240}\)\s*(?:Tj|TJ|'|")/g) || [];
    for (const m of tjMatches) {
      const inner = m
        .replace(/^\(/, "")
        .replace(/\)\s*(?:Tj|TJ|'|")$/, "")
        .replace(/\\n/g, "\n")
        .replace(/\\r/g, "")
        .replace(/\\t/g, " ")
        .replace(/\\([()\\])/g, "$1")
        .replace(/[^\x20-\x7E\n]/g, " ")
        .trim();
      if (inner.length >= 2) {
        chunks.push(inner);
      }
      if (chunks.join(" ").length > 16000) break;
    }

    // 2. Fallback: look for parentheses-delimited strings if minimal TJ tokens found
    if (chunks.length < 3) {
      const parenMatches = latin.match(/\([A-Za-z0-9 ,.;:!?'"@#$%&*/+-]{3,160}\)/g) || [];
      for (const m of parenMatches) {
        const inner = m.slice(1, -1).trim();
        if (inner && !chunks.includes(inner)) {
          chunks.push(inner);
        }
        if (chunks.join(" ").length > 12000) break;
      }
    }

    // 3. Last-resort printable UTF-8 lines for uncompressed/simple PDFs
    if (chunks.length === 0) {
      const utf = buf.toString("utf-8");
      const printableLines = utf
        .split(/\r?\n/)
        .map((l) => l.replace(/[^\x20-\x7E]/g, " ").trim())
        .filter((l) => l.length >= 4 && !/^(?:%PDF|obj|endobj|stream|endstream|xref|trailer|startxref|<<|>>|\/[A-Z])/.test(l));
      chunks.push(...printableLines.slice(0, 80));
    }

    return chunks
      .join("\n")
      .replace(/[ \t]{2,}/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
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

  private boundLinesOutput(
    allLines: string[],
    maxLines: number,
    maxChars = 2200
  ): { text: string; linesRead: number; truncated: boolean } {
    const cappedMaxLines = Math.max(1, Math.min(maxLines || 60, 80));
    const selected: string[] = [];
    let chars = 0;
    let truncated = allLines.length > cappedMaxLines;

    for (let i = 0; i < Math.min(allLines.length, cappedMaxLines); i++) {
      const line = allLines[i];
      if (selected.length > 0 && chars + line.length + 1 > maxChars) {
        truncated = true;
        break;
      }
      if (line.length > maxChars) {
        selected.push(line.slice(0, maxChars));
        truncated = true;
        break;
      }
      selected.push(line);
      chars += line.length + 1;
    }

    let text = selected.join("\n");
    if (truncated) {
      text += `\n... [truncated preview; showing ${selected.length} of ${allLines.length} lines]`;
    }
    return { text, linesRead: selected.length, truncated };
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
      if (![".txt", ".md", ".csv", ".json", ".js", ".py", ".ts", ".pdf"].includes(ext)) {
        return {
          status: "error",
          message: `Unsupported file extension '${ext}'. Supported: .pdf, .txt, .md, .csv, .json, .js, .py, .ts`,
        };
      }
      const rawText =
        ext === ".pdf"
          ? this.extractPdfText(safePath) || `[PDF Document: ${filename} (${stat.size} bytes) — compressed or scanned image PDF without embedded plain-text streams]`
          : fs.readFileSync(safePath, "utf-8");
      const allLines = rawText.split(/\r?\n/);
      const bounded = this.boundLinesOutput(allLines, maxLines);
      return {
        status: "success",
        filename,
        file_type: ext.replace(".", ""),
        lines_read: bounded.linesRead,
        total_lines: allLines.length,
        truncated: bounded.truncated,
        content: bounded.text,
      };
    } catch (err) {
      return {
        status: "error",
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private collectSafeSearchableFiles(): Array<{
    displayPath: string;
    fullPath: string;
    ext: string;
    source: "workspace" | "project";
  }> {
    const allowedExts = new Set([
      ".txt",
      ".md",
      ".csv",
      ".json",
      ".js",
      ".py",
      ".ts",
      ".html",
      ".css",
      ".yaml",
      ".yml",
    ]);
    const ignoredDirs = new Set([
      ".git",
      "node_modules",
      "dist",
      "data",
      ".next",
      "coverage",
      ".turbo",
      ".cache",
    ]);
    const results: Array<{
      displayPath: string;
      fullPath: string;
      ext: string;
      source: "workspace" | "project";
    }> = [];
    const seen = new Set<string>();

    for (const f of this.listFiles()) {
      if (!allowedExts.has(f.extension)) continue;
      const base = path.basename(f.name);
      if (base === ".env" || (base.startsWith(".env.") && base !== ".env.example")) {
        continue;
      }
      try {
        const full = this.sanitizePath(f.name);
        seen.add(path.resolve(full));
        results.push({
          displayPath: f.name.replace(/\\/g, "/"),
          fullPath: full,
          ext: f.extension,
          source: "workspace",
        });
      } catch {
        // ignore invalid
      }
    }

    const cwd = process.cwd();
    const walkProject = (dir: string, depth: number) => {
      if (depth > 3 || results.length >= 120) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (results.length >= 120) break;
        if (
          ignoredDirs.has(entry.name) ||
          entry.name === ".env" ||
          (entry.name.startsWith(".env.") && entry.name !== ".env.example")
        ) {
          continue;
        }
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walkProject(full, depth + 1);
        } else if (entry.isFile()) {
          const resolved = path.resolve(full);
          if (seen.has(resolved)) continue;
          const ext = path.extname(entry.name).toLowerCase();
          if (!allowedExts.has(ext)) continue;
          if (
            entry.name === "package-lock.json" ||
            entry.name.endsWith(".lock")
          ) {
            continue;
          }
          seen.add(resolved);
          results.push({
            displayPath: path.relative(cwd, resolved).replace(/\\/g, "/"),
            fullPath: resolved,
            ext,
            source: "project",
          });
        }
      }
    };
    walkProject(cwd, 0);
    return results;
  }

  readFileSmart(
    filename: string,
    maxLines = 100,
    keyword?: string
  ): Record<string, unknown> {
    const normalized = (filename || "").replace(/\\/g, "/").trim();
    if (!normalized) {
      return { status: "error", message: "Filename or search query is required." };
    }
    if (
      path.isAbsolute(normalized) ||
      normalized.split("/").includes("..")
    ) {
      return this.readFile(filename, maxLines);
    }

    const directWs = this.readFile(filename, maxLines);
    if (directWs.status === "success") {
      return directWs;
    }

    // Check safe relative path directly in project root (e.g. "src/mindscape.ts")
    const cwd = process.cwd();
    const cleanRel = normalized.replace(/^\.\//, "");
    const relParts = cleanRel.split("/");
    const baseName = relParts[relParts.length - 1] || "";
    const blockedSegs = new Set([".git", "node_modules", "dist", "data"]);
    const isSecretFile =
      baseName === ".env" ||
      (baseName.startsWith(".env.") && baseName !== ".env.example");

    if (
      !relParts.some((p) => blockedSegs.has(p)) &&
      !isSecretFile
    ) {
      const candidatePath = path.resolve(cwd, cleanRel);
      const cwdRel = path.relative(cwd, candidatePath);
      if (
        !cwdRel.startsWith("..") &&
        !path.isAbsolute(cwdRel) &&
        fs.existsSync(candidatePath)
      ) {
        try {
          const stat = fs.lstatSync(candidatePath);
          const real = stat.isSymbolicLink()
            ? fs.realpathSync(candidatePath)
            : candidatePath;
          const realRel = path.relative(cwd, real);
          const ext = path.extname(real).toLowerCase();
          if (
            !realRel.startsWith("..") &&
            !path.isAbsolute(realRel) &&
            stat.isFile() &&
            stat.size <= this.maxFileSizeBytes &&
            [
              ".txt",
              ".md",
              ".csv",
              ".json",
              ".js",
              ".py",
              ".ts",
              ".html",
              ".css",
              ".yaml",
              ".yml",
            ].includes(ext)
          ) {
            const allLines = fs.readFileSync(real, "utf-8").split(/\r?\n/);
            const bounded = this.boundLinesOutput(allLines, maxLines, 2200);
            const kwLower = (keyword || "").trim().toLowerCase();
            const keywordMatches = kwLower
              ? allLines
                  .map((line, i) => ({ line_number: i + 1, snippet: line.trim().slice(0, 200) }))
                  .filter((entry) => entry.snippet.toLowerCase().includes(kwLower))
                  .slice(0, 12)
              : [];
            return {
              status: "success",
              filename: cleanRel,
              resolved_from: "project_root",
              lines_read: bounded.linesRead,
              total_lines: allLines.length,
              truncated: bounded.truncated,
              content: bounded.text,
              ...(keywordMatches.length > 0 ? { keyword_matches: keywordMatches } : {}),
            };
          }
        } catch {
          // fall through to fallback search
        }
      }
    }

    // Search workspace and project files by basename or keywords
    const searchable = this.collectSafeSearchableFiles();
    const reqBaseLower = path.basename(cleanRel).toLowerCase();
    const reqStem = reqBaseLower.replace(/\.[a-z0-9]+$/, "");
    const stopWords = new Set([
      "src",
      "lib",
      "app",
      "public",
      "dist",
      "file",
      "index",
      "ts",
      "js",
      "py",
      "md",
      "txt",
      "json",
      "csv",
    ]);
    const rawTokens = `${cleanRel} ${keyword || ""}`
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 3 && !stopWords.has(t));
    const searchTerms = Array.from(new Set(rawTokens));
    if (searchTerms.length === 0 && reqStem.length >= 2) {
      searchTerms.push(reqStem);
    }

    const fileHits: Array<{
      filename: string;
      source: "workspace" | "project";
      score: number;
      fullPath: string;
    }> = [];
    const snippetMatches: Array<{
      filename: string;
      line_number: number;
      snippet: string;
    }> = [];

    for (const item of searchable) {
      const fLower = item.displayPath.toLowerCase();
      const fBaseLower = path.basename(fLower);
      let score = 0;

      if (reqBaseLower && fBaseLower === reqBaseLower) {
        score += 100;
      } else if (reqStem.length >= 3 && fBaseLower.includes(reqStem)) {
        score += 50;
      }

      for (const term of searchTerms) {
        if (fLower.includes(term)) score += 20;
      }

      try {
        const stat = fs.statSync(item.fullPath);
        if (stat.size <= 512 * 1024) {
          const lines = fs.readFileSync(item.fullPath, "utf-8").split(/\r?\n/);
          let matchedInFile = 0;
          for (let i = 0; i < lines.length; i++) {
            const lineLower = lines[i].toLowerCase();
            if (searchTerms.some((term) => lineLower.includes(term))) {
              score += 2;
              matchedInFile++;
              if (snippetMatches.length < 15 && matchedInFile <= 4) {
                snippetMatches.push({
                  filename: item.displayPath,
                  line_number: i + 1,
                  snippet: lines[i].trim().slice(0, 220),
                });
              }
            }
          }
        }
      } catch {
        // ignore unreadable file
      }

      if (score > 0) {
        fileHits.push({
          filename: item.displayPath,
          source: item.source,
          score,
          fullPath: item.fullPath,
        });
      }
    }

    fileHits.sort((a, b) => b.score - a.score);

    if (fileHits.length === 0 && snippetMatches.length === 0) {
      return directWs;
    }

    const topHit = fileHits[0];
    let topContentPreview = "";
    let topLinesRead = 0;
    if (topHit) {
      try {
        const allLines = fs.readFileSync(topHit.fullPath, "utf-8").split(/\r?\n/);
        const bounded = this.boundLinesOutput(allLines, Math.min(maxLines, 60), 2200);
        topLinesRead = bounded.linesRead;
        topContentPreview = bounded.text;
      } catch {
        // ignore
      }
    }

    return {
      status: "fallback_matches",
      requested_filename: filename,
      search_terms: searchTerms,
      message: `Exact path '${filename}' not found; located ${fileHits.length} matching file(s) and ${snippetMatches.length} matching snippet(s).`,
      matching_files: fileHits.slice(0, 8).map((h) => ({
        filename: h.filename,
        source: h.source,
        score: h.score,
      })),
      snippet_matches: snippetMatches.slice(0, 10),
      top_match_file: topHit?.filename ?? null,
      lines_read: topLinesRead,
      content: topContentPreview,
    };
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
    const items = this.collectSafeSearchableFiles();
    const qLower = (query || "").toLowerCase();
    if (!qLower) return results;

    for (const item of items) {
      if (extension && item.ext !== extension.toLowerCase()) continue;
      try {
        const lines = fs.readFileSync(item.fullPath, "utf-8").split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          if (lines[i].toLowerCase().includes(qLower)) {
            results.push({
              filename: item.displayPath,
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
