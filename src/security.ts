export function isPublicDemo(): boolean {
  const val = (process.env.JARVIS_PUBLIC_DEMO || "").toLowerCase();
  return val === "true" || val === "1" || val === "yes";
}

export function parseAllowedOrigins(raw?: string): string[] {
  const src = (raw ?? process.env.CORS_ALLOWED_ORIGINS ?? "").trim();
  if (!src) return [];
  return src
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function redactSecrets(text: string): string {
  let out = typeof text === "string" ? text : String(text);

  out = out.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, "[REDACTED_PRIVATE_KEY]");
  out = out.replace(/(mongodb(?:\+srv)?):\/\/[^\s/@]+@/gi, "$1://[REDACTED]@");
  out = out.replace(/bearer\s+[a-zA-Z0-9_\-.]+/gi, "Bearer [REDACTED]");
  out = out.replace(/\b(gsk_[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|sk-(?:or-)?[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{16,}|glpat-[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{12,})/g, "[REDACTED_CREDENTIAL]");
  out = out.replace(
    /(api[_-]?key|token|secret|password|vault[_-]?key|pin)[=:\s]+['"]?[a-zA-Z0-9_\-.]{8,}['"]?/gi,
    "$1: [REDACTED]"
  );
  out = out.replace(
    /nebius[_-]?api[_-]?key[=:\s]+[^\s]+/gi,
    "NEBIUS_API_KEY: [REDACTED]"
  );

  return out;
}

export function safeExceptionMessage(err: unknown): string {
  if (err instanceof Error) {
    return redactSecrets(err.message);
  }
  return redactSecrets(String(err));
}
