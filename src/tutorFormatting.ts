export function cleanTutorDisplayText(value: unknown): string {
  return String(value ?? "")
    .replace(/`/g, "")
    .replace(/\s+([,.!?;:])/g, "$1")
    .replace(/([.!?]){2,}/g, "$1")
    .trim();
}
