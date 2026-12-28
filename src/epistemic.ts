export type EpistemicTag = "memory" | "searched" | "inferred" | "unknown";

export interface EpistemicStatement {
  tag: EpistemicTag;
  phrase: string;
  text: string;
  source?: string;
  date?: string;
}

export const EPISTEMIC_PHRASES: Record<EpistemicTag, string> = {
  memory: "I remember",
  searched: "I just checked",
  inferred: "I'm guessing",
  unknown: "I don't know",
};

/**
 * Formats a concise voice phrase that communicates provenance naturally
 * without exposing internal tags like [memory] or [inferred].
 */
export function formatEpistemicVoice(
  tag: EpistemicTag,
  text: string,
  options?: { source?: string; date?: string }
): EpistemicStatement {
  const phrase = EPISTEMIC_PHRASES[tag];
  const body = String(text || "").trim();
  const skipMemoryPrefix =
    tag === "memory" &&
    /^(?:[-*•]\s|here\s+is\s+what\s+i\s+remember|i\s+don['’]?t\s+(?:have|know)|nothing\s+saved|no\s+(?:tasks|reminders|memory|memories)|you\s+have\s+no)/i.test(
      body
    );
  const lcFirst = body
    ? body[0] === "I" && /^I(?:['’\s]|$)/.test(body)
      ? body
      : body.length > 1 && /^[A-Z][a-z]/.test(body)
        ? `${body[0].toLowerCase()}${body.slice(1)}`
        : body
    : body;
  const formatted =
    !body
      ? `${phrase}.`
      : skipMemoryPrefix
        ? body
        : tag === "unknown"
          ? `${phrase} ${body.replace(/^(?:i\s+don['’]?t\s+know\s*)/i, "")}`.trim()
          : body.toLowerCase().startsWith(phrase.toLowerCase())
            ? body
            : `${phrase}, ${lcFirst}`;
  return {
    tag,
    phrase,
    text: formatted,
    source: options?.source,
    date: options?.date,
  };
}

/**
 * Ensures search results always carry source and date metadata for HUD display,
 * even when the spoken reply stays short.
 */
export function attachSearchMetadata<T extends Record<string, unknown>>(
  payload: T,
  fallbackSource = "web_search",
  fallbackDate?: string
): T & { source: string; date: string; epistemicTag: "searched" } {
  const existingSource =
    typeof payload.source === "string" && payload.source.trim()
      ? payload.source.trim()
      : fallbackSource;
  const existingDate =
    typeof payload.date === "string" && payload.date.trim()
      ? payload.date.trim()
      : fallbackDate || new Date().toISOString().slice(0, 10);
  return {
    ...payload,
    source: existingSource,
    date: existingDate,
    epistemicTag: "searched",
  };
}

/**
 * Preserves natural uncertainty phrasing — verifies none of the key honesty
 * markers are stripped by downstream response cleanup.
 */
export const UNCERTAINTY_MARKERS = [
  "i don't know",
  "not sure",
  "might be",
  "probably",
] as const;

export function hasUncertaintyMarker(text: string): boolean {
  const lower = String(text || "").toLowerCase();
  return UNCERTAINTY_MARKERS.some((marker) => lower.includes(marker));
}
