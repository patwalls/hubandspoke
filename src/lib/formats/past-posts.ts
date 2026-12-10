// format-opens-its-queue M4: "Build with AI → From past posts". A brand
// being set up already has hundreds of published posts synced from its
// accounts (2026-12-09: skill-leap 1,023, hubspot-academy 283, howfinity
// 1,886 — almost none tagged with a format), while its new formats start with
// an empty Skill or one copied from another brand. This picks the brand's own
// best posts on the format's channel so the AI can write the Skill in that
// brand's voice.
//
// Which posts: published, on the format's post types (and its accounts when
// it has some), with a caption or a title. The format's own posts come
// first, then the rest by views. Captions are trimmed so a dozen fit
// comfortably in one Haiku call. YouTube videos have no caption here, only a
// title — still the subjects and the title style.

// Pure and client-safe; the DB read is ./load-past-posts.ts.

import { clipText, wellFormed } from "@/lib/text/clip";

export const PAST_POSTS_LIMIT = 12;
/** Fewer than this and there is nothing to learn a voice from. */
export const PAST_POSTS_MIN = 3;
const CAPTION_CHARS = 700;

export interface PastPostCandidate {
  id: string;
  title: string | null;
  contentBody: string | null;
  views: number | null;
  postType: string | null;
  format: string | null;
  publishedDate: string | null;
}

export interface PastPost {
  id: string;
  title: string | null;
  /** Caption / post text, trimmed to CAPTION_CHARS. */
  caption: string | null;
  views: number;
  postType: string | null;
  /** Tagged with this format already. */
  own: boolean;
  publishedDate: string | null;
}

function clean(s: string | null): string | null {
  const t = wellFormed(s ?? "").trim();
  return t ? t : null;
}

/** Order and trim the candidates. Pure — exported for tests. */
export function pickPastPosts(
  candidates: readonly PastPostCandidate[],
  formatName: string | null | undefined,
  limit = PAST_POSTS_LIMIT,
): PastPost[] {
  const own = formatName?.trim() || null;
  const seen = new Set<string>();
  const posts: PastPost[] = [];
  for (const c of candidates) {
    const caption = clean(c.contentBody);
    const title = clean(c.title);
    if (!caption && !title) continue;
    // Cross-posts of one post repeat the caption; keep the best-viewed copy.
    const key = (caption ?? title)!.slice(0, 200).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    posts.push({
      id: c.id,
      title,
      caption: caption ? clipText(caption, CAPTION_CHARS) : caption,
      views: c.views ?? 0,
      postType: c.postType,
      own: !!own && c.format === own,
      publishedDate: c.publishedDate,
    });
  }
  posts.sort((a, b) => Number(b.own) - Number(a.own) || b.views - a.views);
  return posts.slice(0, limit);
}

/** The posts as the AI reads them. Pure — exported for tests. */
export function pastPostsBrief(posts: readonly PastPost[]): string {
  return posts
    .map((p, i) => {
      const head = `Post ${i + 1} — ${p.views.toLocaleString("en-US")} views${p.postType ? `, ${p.postType}` : ""}${p.own ? ", already in this format" : ""}`;
      const lines = [head];
      if (p.title && p.title !== p.caption) lines.push(`Title: ${p.title}`);
      if (p.caption) lines.push(`Caption: ${p.caption}`);
      return lines.join("\n");
    })
    .join("\n\n");
}
