export function isPublicDemo(): boolean {
  const val = (process.env.JARVIS_PUBLIC_DEMO || "").toLowerCase();
  return val === "true" || val === "1" || val === "yes";
}

export function redactSecrets(text: string): string {
  let out = typeof text === "string" ? text : String(text);

  out = out.replace(/bearer\s+[a-zA-Z0-9_\-.]+/gi, "Bearer [REDACTED]");
  out = out.replace(
    /(api[_-]?key|token|secret|password)[=:\s]+['"]?[a-zA-Z0-9_\-.]{8,}['"]?/gi,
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
