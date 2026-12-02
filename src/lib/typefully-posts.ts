import { PLATFORM_FIELD_MAP } from "@/lib/platform-field-schemas";
import type { TypefullyPlatform } from "@/lib/typefully";

/**
 * What goes into a Typefully draft for a post, from what the post page
 * already holds (pure; the task loads the rows and uploads the media).
 *
 * - Text: the current draft's caption field (X `tweet`, LinkedIn `body`),
 *   else `contentBody`, else the title. Typefully refuses empty text.
 * - X reply-CTA (the draft's `cta`) becomes post 2 of the thread, so it
 *   goes out as the reply under the tweet. LinkedIn's CTA is a first
 *   comment, which a Typefully draft can't hold, so it stays out.
 * - Media: the post's first video alone (X takes one video per post), else
 *   up to 4 images, in the post's order. Only types Typefully takes.
 */
export interface DraftSource {
  postType: TypefullyPlatform;
  draftContent: Record<string, unknown> | null;
  contentBody: string | null;
  title: string | null;
}

export interface PlannedPost {
  text: string;
  withMedia: boolean;
}

function field(content: Record<string, unknown> | null, key: string | null): string {
  if (!content || !key) return "";
  const v = content[key];
  return typeof v === "string" ? v.trim() : "";
}

export function planTypefullyPosts(src: DraftSource): PlannedPost[] {
  const map = PLATFORM_FIELD_MAP[src.postType];
  const text =
    field(src.draftContent, map.caption) ||
    (src.contentBody ?? "").trim() ||
    (src.title ?? "").trim() ||
    " ";
  const posts: PlannedPost[] = [{ text, withMedia: true }];
  if (src.postType === "x") {
    const cta = field(src.draftContent, map.cta);
    if (cta) posts.push({ text: cta, withMedia: false });
  }
  return posts;
}

export interface MediaRow {
  index: number;
  kind: string;
  contentType: string;
  s3Key: string;
  s3Bucket: string;
  sizeBytes: number | null;
}

const TYPEFULLY_TYPES: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
};

/** File extension Typefully accepts for this content type, or null. */
export function typefullyExtension(contentType: string): string | null {
  return TYPEFULLY_TYPES[contentType.toLowerCase().split(";")[0].trim()] ?? null;
}

export function pickTypefullyMedia(rows: MediaRow[]): MediaRow[] {
  const usable = [...rows]
    .sort((a, b) => a.index - b.index)
    .filter((r) => typefullyExtension(r.contentType));
  const video = usable.find((r) => r.contentType.toLowerCase().startsWith("video/"));
  if (video) return [video];
  return usable.filter((r) => r.contentType.toLowerCase().startsWith("image/")).slice(0, 4);
}

/** A Typefully draft named by a link someone pasted (a comment on the post). */
export interface DraftLink {
  draftId: number;
  /** The social set from `?a=`, when the link carries it. */
  socialSetId: number | null;
  url: string;
}

/**
 * Typefully draft links in a piece of text, last one last (structural URL
 * parsing, not content meaning). The writer who drafts an X thread in
 * Typefully hands it in as a comment with the draft's share link,
 * `https://typefully.com/?a=<social set>&d=<draft id>`; comment bodies are
 * HTML, so `&amp;` is read as `&`. The app's own `/d/<id>` links count too.
 */
export function parseTypefullyDraftLinks(text: string | null | undefined): DraftLink[] {
  if (!text) return [];
  const out: DraftLink[] = [];
  const re = /https?:\/\/(?:www\.)?typefully\.com\/[^\s"'<>)]*/gi;
  for (const m of text.matchAll(re)) {
    const raw = m[0].replace(/&amp;/g, "&").replace(/[.,;:!?]+$/, "");
    let u: URL;
    try {
      u = new URL(raw);
    } catch {
      continue;
    }
    const pathId = u.pathname.match(/^\/d\/(\d+)\/?$/)?.[1];
    const d = u.searchParams.get("d") ?? pathId ?? null;
    if (!d || !/^\d+$/.test(d)) continue;
    const a = u.searchParams.get("a");
    out.push({ draftId: Number(d), socialSetId: a && /^\d+$/.test(a) ? Number(a) : null, url: raw });
  }
  return out;
}

/** The draft a post was handed in with: the last link on this social set. */
export function pickHandedInDraft(links: DraftLink[], socialSetId: number): DraftLink | null {
  for (let i = links.length - 1; i >= 0; i--) {
    const l = links[i];
    if (l.socialSetId === null || l.socialSetId === socialSetId) return l;
  }
  return null;
}
