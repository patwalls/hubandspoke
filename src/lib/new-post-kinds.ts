// What the nav's New menu can make, beyond the newsletter (which has its own
// dialog). Shared by the menu (client) and the create route (server), so
// both agree on a kind's post type and which editor it opens in.
import type { PostType } from "@/lib/platform-field-schemas";
import { getMediaRule } from "@/lib/platform-media-rules";

export const NEW_POST_KINDS = [
  { key: "instagram_post", label: "Instagram post", platform: "instagram", postType: "instagram_post" },
  { key: "instagram_reel", label: "Instagram reel", platform: "instagram", postType: "instagram_reel" },
  { key: "youtube_short", label: "YouTube Short", platform: "youtube", postType: "youtube_shorts" },
  { key: "youtube_community", label: "YouTube post", platform: "youtube", postType: "youtube_community" },
  { key: "x_post", label: "X post", platform: "x", postType: "x" },
  { key: "linkedin_post", label: "LinkedIn post", platform: "linkedin", postType: "linkedin" },
  { key: "facebook_post", label: "Facebook post", platform: "facebook", postType: "facebook_post" },
] as const satisfies readonly { key: string; label: string; platform: string; postType: PostType }[];

export type NewPostKind = (typeof NEW_POST_KINDS)[number]["key"];

export function newPostKind(key: string): (typeof NEW_POST_KINDS)[number] | null {
  return NEW_POST_KINDS.find((k) => k.key === key) ?? null;
}

/** The kind that posts as this post type (a format channel's), if the menu makes it. */
export function kindForPostType(postType: string): (typeof NEW_POST_KINDS)[number] | null {
  return NEW_POST_KINDS.find((k) => k.postType === postType) ?? null;
}

/** Vertical video: always cut in the clip editor. */
const SHORT_POST_TYPES: ReadonlySet<string> = new Set(["instagram_reel", "youtube_shorts"]);

/** Image / carousel posts that open in the design editor when their format
 *  has a design template. */
const DESIGN_POST_TYPES: ReadonlySet<string> = new Set(["instagram_post", "facebook_post"]);

/** Feed posts whose video formats open in the clip editor, post first
 *  (formatsForClipPosts — CLIP_POST_TYPES in from-candidate.ts). */
const CLIP_FEED_POST_TYPES: ReadonlySet<string> = new Set(["x", "facebook_post"]);

export function isDesignPostType(postType: string): boolean {
  return DESIGN_POST_TYPES.has(postType);
}

export function isClipFeedPostType(postType: string): boolean {
  return CLIP_FEED_POST_TYPES.has(postType);
}

/**
 * Where a new post opens:
 *  - `design` — the design editor, for an Instagram or Facebook post whose
 *    format has a design template;
 *  - `clip` — the clip editor, for a reel or Short, and for an X or Facebook
 *    post whose format posts video (formatsForClipPosts);
 *  - `post` — the post's own page, where the Draft Algorithm writes the copy.
 * An editor the user doesn't have the flag for falls through to `post`.
 */
export function editorForNewPost(args: {
  postType: string;
  hasDesignTemplate: boolean;
  /** The format's feed posts (X / Facebook) carry a clip cut from the video. */
  isClipPostFormat: boolean;
  flags: { designEditor: boolean; clipEditor: boolean };
}): "design" | "clip" | "post" {
  if (args.flags.designEditor && DESIGN_POST_TYPES.has(args.postType) && args.hasDesignTemplate) return "design";
  if (args.flags.clipEditor && (SHORT_POST_TYPES.has(args.postType) || (CLIP_FEED_POST_TYPES.has(args.postType) && args.isClipPostFormat))) return "clip";
  return "post";
}

export function isShortPostType(postType: string): boolean {
  return SHORT_POST_TYPES.has(postType);
}

/**
 * New → a post → "Finished clip": the editor uploads a short / clip they
 * already cut, and the post is made around it (no editor, no AI cut). Every
 * kind whose platform posts video takes one; a YouTube community post can't
 * carry video, so it doesn't.
 */
export function takesUploadedClip(postType: string): boolean {
  return SHORT_POST_TYPES.has(postType) || clipIsPostMedia(postType);
}

/** Whether the uploaded clip becomes the post's media slide. A Short's media
 *  rule takes no manual uploads, so its clip is the item's own video only
 *  (`media_s3_key`). */
export function clipIsPostMedia(postType: string): boolean {
  return getMediaRule(postType).allowedKinds.includes("video");
}

/** `production_items.created_via` of a post made from an uploaded clip. The
 *  Draft Algorithm writes its caption from the clip's own transcript, once
 *  Whisper has it (transcribe-whisper → draft-algorithm-run). */
export const UPLOADED_CLIP_CREATED_VIA = "new-menu:upload";

export function isUploadedClip(item: { createdVia: string | null }): boolean {
  return item.createdVia === UPLOADED_CLIP_CREATED_VIA;
}
