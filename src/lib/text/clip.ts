/**
 * Cut text for an LLM request without breaking it. A UTF-16 `slice` can land
 * between the two halves of an astral character (emoji, the Unicode "bold"
 * letters LinkedIn captions use: 𝐖𝐡𝐚𝐭), leaving a lone surrogate — and the
 * Anthropic API rejects the whole request as invalid JSON ("unexpected end of
 * hex escape"). Cut by code point, and drop any lone surrogate already in the
 * data (a caption truncated upstream).
 */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

export function wellFormed(s: string): string {
  return s.replace(LONE_SURROGATE, "");
}

/** At most `max` characters (code points), with "…" when cut. */
export function clipText(s: string, max: number): string {
  const t = wellFormed(s);
  const chars = Array.from(t);
  if (chars.length <= max) return t;
  return `${chars.slice(0, max).join("").trimEnd()}…`;
}
