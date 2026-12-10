/**
 * Suggested formats in bulk (posts-find-their-format M3): the rules behind the
 * Formats page's "Suggest formats" review, kept pure so they're unit-tested.
 *
 * Most brands' synced posts arrive with no format (skill-leap 342 of 358 in
 * 90 days), so per-format numbers miss them. The worker sorts each one: the
 * structural rules first (`@/lib/format-suggestion`: a same-title copy, the
 * account's usual), else an LLM reads the post against the brand's formats —
 * each format's name, the start of its Skill, and posts already in it — and
 * picks one or says none fits. A lot of synced posts were made outside the
 * format workflow (a Threads text post, a personal tweet), so "none" is a
 * real answer, not a failure. People accept the picks in bulk; nothing is
 * set without a click.
 */

import { clipText, wellFormed } from "@/lib/text/clip";

/** Posts per LLM call. Small enough that Haiku keeps every index straight. */
export const SUGGEST_BATCH = 25;

/** The most posts one run sorts (the newest first). */
export const SUGGEST_MAX_POSTS = 400;

/** Caption characters the model reads per post. */
export const SUGGEST_CAPTION_CHARS = 280;

/** Skill characters the model reads per format. */
export const SUGGEST_SKILL_CHARS = 500;

/** Posts already in a format shown to the model as its examples. */
export const SUGGEST_EXAMPLES_PER_FORMAT = 5;

export interface ClassifyFormat {
  name: string;
  /** The start of the format's Skill (what it is). */
  skill: string | null;
  /** Posts already in this format. */
  examples: ReadonlyArray<{ postType: string | null; account: string | null; title: string | null }>;
}

export interface ClassifyPost {
  postType: string | null;
  account: string | null;
  title: string | null;
  caption: string | null;
}

export interface ClassifyPick {
  index: number;
  formatName: string | null;
  why: string | null;
}

/**
 * A stable key for the brand's format names. A stored suggestion whose key
 * differs was made against another format list and is sorted again.
 */
export function formatsKey(names: ReadonlyArray<string>): string {
  const s = [...new Set(names.map((n) => n.trim()))].sort().join("\n");
  // FNV-1a, 32-bit: short, deterministic, no crypto import (shared with tests).
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${names.length}:${(h >>> 0).toString(16)}`;
}

/**
 * One line of at most `max` characters, safe to send (see `clipText`).
 * Captions styled with Unicode "bold" letters (common on LinkedIn) are folded
 * to plain text (NFKC) so the model reads words, not symbols.
 */
export function oneLine(s: string | null | undefined, max: number): string {
  return clipText(wellFormed(s ?? "").normalize("NFKC").replace(/\s+/g, " ").trim(), max);
}

/**
 * What kind of post each post type is, in words the model reads better than
 * an enum ("youtube_long" read as a clip often enough to matter on real
 * MATG posts). Unknown types pass through as-is.
 */
const POST_KIND: Record<string, string> = {
  youtube_long: "YouTube video (full-length)",
  youtube_shorts: "YouTube Short (vertical clip)",
  youtube_community: "YouTube community post",
  instagram_reel: "Instagram Reel (vertical clip)",
  instagram_post: "Instagram post (image or carousel)",
  instagram_story: "Instagram story",
  tiktok: "TikTok",
  linkedin: "LinkedIn post",
  x: "X post",
  threads: "Threads post",
  facebook_post: "Facebook post",
  newsletter: "Newsletter issue",
};

export function postKind(postType: string | null | undefined): string {
  if (!postType) return "?";
  return POST_KIND[postType] ?? postType;
}

/** The user message: the brand's formats, then the numbered posts. */
export function buildClassifyPrompt(args: {
  formats: ReadonlyArray<ClassifyFormat>;
  posts: ReadonlyArray<ClassifyPost>;
}): string {
  const formats = args.formats
    .map((f) => {
      const lines = [`### ${f.name}`];
      const skill = oneLine(f.skill, SUGGEST_SKILL_CHARS);
      lines.push(skill ? `Skill: ${skill}` : "Skill: (none written)");
      if (f.examples.length) {
        lines.push("Posts already in this format:");
        for (const e of f.examples.slice(0, SUGGEST_EXAMPLES_PER_FORMAT)) {
          lines.push(`- [${postKind(e.postType)} @${e.account ?? "?"}] ${oneLine(e.title, 140)}`);
        }
      } else {
        lines.push("Posts already in this format: none yet");
      }
      return lines.join("\n");
    })
    .join("\n\n");
  const posts = args.posts
    .map((p, i) => {
      const title = oneLine(p.title, 160) || "(no title)";
      const caption = oneLine(p.caption, SUGGEST_CAPTION_CHARS);
      const capLine = caption && caption !== oneLine(p.title, SUGGEST_CAPTION_CHARS) ? `\n   Caption: ${caption}` : "";
      return `${i}. [${postKind(p.postType)} @${p.account ?? "?"}] ${title}${capLine}`;
    })
    .join("\n");
  return `THE BRAND'S FORMATS\n\n${formats}\n\nPOSTS TO SORT\n\n${posts}`;
}

/**
 * The model's answer, checked: indices in range and each answered once, and
 * only names in the brand's format list (case-insensitive; anything else is
 * read as "none fits"). Posts the model skipped are left out — they stay
 * unsorted and the next run asks again.
 */
export function parseClassifyAnswer(
  raw: unknown,
  args: { postCount: number; formatNames: ReadonlyArray<string> },
): ClassifyPick[] {
  const list = (raw as { picks?: unknown } | null)?.picks;
  if (!Array.isArray(list)) return [];
  const byLower = new Map(args.formatNames.map((n) => [n.trim().toLowerCase(), n]));
  const seen = new Set<number>();
  const out: ClassifyPick[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const r = item as { index?: unknown; format?: unknown; why?: unknown };
    const index = typeof r.index === "number" ? r.index : Number(r.index);
    if (!Number.isInteger(index) || index < 0 || index >= args.postCount || seen.has(index)) continue;
    seen.add(index);
    const name =
      typeof r.format === "string" ? byLower.get(r.format.trim().toLowerCase()) ?? null : null;
    const why = typeof r.why === "string" && r.why.trim() ? oneLine(r.why, 160) : null;
    out.push({ index, formatName: name, why: name ? why : null });
  }
  return out;
}

export interface SuggestionRow {
  id: string;
  title: string | null;
  postType: string | null;
  publishedDate: string | null;
  formatName: string;
  reason: "copy" | "usual" | "ai";
  why: string | null;
}

export interface SuggestionGroup {
  formatName: string;
  rows: SuggestionRow[];
}

/** The review list: one group per format, biggest first, newest post first. */
export function groupSuggestions(rows: ReadonlyArray<SuggestionRow>): SuggestionGroup[] {
  const groups = new Map<string, SuggestionRow[]>();
  for (const r of rows) {
    const g = groups.get(r.formatName) ?? [];
    g.push(r);
    groups.set(r.formatName, g);
  }
  return [...groups.entries()]
    .map(([formatName, g]) => ({
      formatName,
      rows: [...g].sort((a, b) => (b.publishedDate ?? "").localeCompare(a.publishedDate ?? "")),
    }))
    .sort((a, b) => b.rows.length - a.rows.length || a.formatName.localeCompare(b.formatName));
}

/** The line a reviewer reads under a post: why this format. */
export function suggestionWhy(row: Pick<SuggestionRow, "reason" | "why">): string {
  if (row.reason === "copy") return "The same post on another platform has this format";
  if (row.reason === "usual") return "The format people always set on this account's posts like this";
  return row.why ?? "AI read the post";
}

/**
 * What the model reads of a format's Skill: the "What this format is" section
 * when the Skill has one (many open with tool logins or Descript steps), else
 * its start.
 */
export function skillGist(instructions: string | null | undefined): string | null {
  const text = (instructions ?? "").trim();
  if (!text) return null;
  const m = /^#+\s*what this format is\s*$/im.exec(text);
  const from = m ? text.slice(m.index + m[0].length) : text;
  return oneLine(from, SUGGEST_SKILL_CHARS) || null;
}
