const PLACEHOLDER_PATTERN = /\{\{([^{}\r\n]+?)\}\}/g;

/**
 * Extracts all `{{...}}` placeholder keys found in one or more template text
 * fragments, preserving first-seen order and deduplicating trimmed keys.
 */
export function extractTemplatePlaceholders(
  input: string | readonly (string | null | undefined)[],
): string[] {
  const texts = Array.isArray(input) ? input : [input];
  const seen = new Set<string>();
  const result: string[] = [];

  for (const text of texts) {
    if (!text) continue;
    PLACEHOLDER_PATTERN.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = PLACEHOLDER_PATTERN.exec(text)) !== null) {
      const key = match[1].trim();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      result.push(key);
    }
  }

  return result;
}

/**
 * Returns all `{{...}}` placeholder keys present in `input` that are not in
 * `allowedVariables`, in order of first appearance (deduplicated).
 */
export function findUnrecognizedPlaceholders(
  input: string | readonly (string | null | undefined)[],
  allowedVariables: readonly string[],
): string[] {
  const allowed = new Set(
    allowedVariables.map((variable) => variable.trim()).filter(Boolean),
  );
  return extractTemplatePlaceholders(input).filter((key) => !allowed.has(key));
}
