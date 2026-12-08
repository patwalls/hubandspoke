import { loadSourceCaption } from "@/lib/services/source-caption";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  clipIdeas,
  contentDrafts,
  formats,
  productionItemMedia,
  productionItems,
} from "@/lib/db/schema";
import { getTranscriptForPrompt } from "@/lib/services/whisper-transcribe";
import { isUploadedClip } from "@/lib/new-post-kinds";
import {
  generateDraft,
  GENERATED_BY as AGENT_GENERATED_BY,
  PROMPT_VERSION,
  type EditorialContext,
  type MediaAction,
  type MediaContext,
} from "@/lib/draft-agent";
import {
  getSchemaForPostType,
  PLATFORM_FIELD_MAP,
  type PostType,
} from "@/lib/platform-field-schemas";
import { getMediaRule } from "@/lib/platform-media-rules";
import { addMediaRowsToDraft } from "@/lib/services/draft-media";
import {
  recordContentChanges,
  type ContentChange,
} from "@/lib/services/content-revisions";
import { defaultCrossPostRules } from "./cross-post-defaults";
import {
  extractCrossPostRulesSection,
  extractDescriptSection,
  injectLayoutPackInstruction,
} from "@/lib/format-skill";
import { loadLayoutPackRef } from "@/lib/services/layout-pack";
import { buildCompositionName } from "@/lib/services/descript-composition";
import { stripDateOpenerWithLLM } from "@/lib/services/repost-text-cleanup";
import { getTopPerformingCaptions } from "./exemplars";
import { loadPriorCrossPostExamples } from "./prior-cross-post-examples";
import { loadEditorRewrites } from "./editor-rewrites";
import { generateTrackedCta } from "./tracked-cta";
import { dmKeywordContext } from "./dm-keyword-context";
import {
  runDescriptStepForDerivative,
  type DescriptStepStatus,
} from "./descript-step";
import { loadClipCut } from "@/lib/services/clip-editor/post-draft";

/**
 * Coerce a content-draft field value to the primitive shape the
 * `content_changed` event payload expects. String/number/boolean pass
 * through; tags (string[]) become a comma-joined string so the diff
 * renders compactly; anything else lands as null.
 */
function coerceForEvent(v: unknown): string | number | boolean | null {
  if (v == null) return null;
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
    return v;
  }
  if (Array.isArray(v)) {
    const parts = v
      .filter((x): x is string => typeof x === "string")
      .map((x) => x.trim())
      .filter(Boolean);
    return parts.join(", ");
  }
  return null;
}

// The Draft Algorithm — V1.
//
// Generalizes the IG-only `generate-instagram-caption` path. Same Opus 4.7
// agent, same cached preamble, same demote-then-insert tx — but:
//   1. Source-type aware: skips repost (verbatim seed stays). Runs on
//      cross_post, on `original` items that have a pillar (= a manual
//      repurpose), and on `repurposed` items — which covers both the
//      threshold-monitor auto-spawns AND clip-idea-promoted rows (these
//      set sourceClipIdeaId; promote-clip-idea.ts fires the enqueue).
//   2. Platform-general: every post type in PLATFORM_FIELD_MAP that's in
//      the V1 supported set gets a draft. Schema is resolved per-postType.
//   3. Exemplars are view-ranked, not recency-ranked. See exemplars.ts.
//
// Bumping `DRAFT_ALGORITHM_VERSION` invalidates audits — use it when the
// branch logic / data assembly changes meaningfully. Prompt-string changes
// belong in `PROMPT_VERSION` on the agent.
//
// V1.1 (2026-05-08): the agent now also picks a `media_action` (attach
// pillar full video / attach pillar poster / none); the service translates
// that into a `production_item_media` row inside the same tx. The
// per-format Skill text is the directive — see draft-agent.ts MEDIA ACTION
// RULES. Idempotent on re-run: if any media row already exists on the
// item, media attachment is skipped (preserves manual edits).
//
// V1.2 (2026-05-09): exemplar selection becomes format-aware. Previously
// the prompt header said "PAST CAPTIONS FOR THIS FORMAT" but the query
// filtered only by (brand, post_type) — so an X repost in "Full Video On
// X!" got the top 8 X tweets across every format on the brand, diluting
// the structural signal that lives at the format level (timestamp
// breakdown, listicle, etc.). The exemplars helper now pulls format-scoped
// winners first and tops up with platform-scoped rows only when a format
// is sparse; the prompt labels each block honestly. See exemplars.ts.
//
// V1.3 (2026-05-09): the algorithm no longer requires a transcript to
// run. Cross-posts from text-primary sources (LinkedIn, X, Threads)
// have nothing to transcribe — the source body IS the substance — but
// V1.2 skipped them with `no_transcript` and produced empty drafts.
// `loadDraftSubstrate` now returns either a transcript (long-form pillar
// derivatives — unchanged path) or the upstream item's contentBody/title
// (text-primary fallback). Skip code renamed to `no_substrate` for the
// genuinely-empty case. Upstream resolution chain expanded from
// `pillarContentItemId ?? item.id` to
// `pillarContentItemId ?? repostedFromItemId ?? item.id` so cross-posts
// actually resolve their source row. See draft-agent.ts for the
// substrate-aware prompt rendering.
//
// V1.4 (2026-05-09): three lifts. (1) Substrate chain now includes the
// `description` column — LinkedIn enrichment routinely populates that
// long-form column with the full post body when SC's short-form fields
// come back empty, and v1.3 walked right past it (echoing the four-word
// title). Chain is now contentBody → description → title. (2) The agent
// gets a "rich substrate" prompt directive when the source body is
// multi-paragraph, telling it to adapt EVERY concrete element rather
// than echo the opener. (3) `MediaContext.itemAlreadyHasMedia` surfaces
// source-mirrored media on cross-posts so the agent picks
// `media_action: "none"` and composes a caption that assumes the images
// are visible.
//
// V1.5 (2026-05-10): the agent gets specialized tools, the first of
// which is `find_interesting_timestamps`. v1.4 handed the agent the
// transcript markdown and asked it to compose copy + scout interesting
// moments + write timestamps in one shot. That conflated editorial
// scouting with copywriting — agents hallucinated mmss values or wrote
// vague ranges. v1.5 splits scouting into a dedicated Opus 4.7
// sub-agent the main agent can call mid-draft. `generateDraft` is now
// a multi-turn loop (max 5 iterations) with `tool_choice: "auto"`; the
// timestamp tool is registered only when substrate.kind === "transcript"
// so cross-posts using source-body substrate single-shot exactly like
// v1.4. Architecture supports adding more tools (find_money_quote,
// find_image_moment) without further plumbing.
//
// V1.6 (2026-05-10): train on real top performers + honor Skill counts.
// (1) Exemplar selection no longer pre-filters on contentBody — it
// pulls the top N by views regardless, then on-demand enriches any
// missing bodies (10s wall-time cap). The previous behavior silently
// excluded top-performer items that hadn't been enriched yet — the
// 373K-view tweet for "Full Video On X!" was sitting in the DB
// unenriched and never reaching the agent. (2) Diagnostic logs at
// draft start surface the format name + Skill chars + Skill head so
// "is the algorithm reading the Skill?" is observable in worker
// logs. (3) System prompt + tool_result payloads now teach the main
// agent to honor Skill-specified counts (e.g. "4-6 timestamp
// bulletpoints") by passing the count to the timestamp tool and
// retrying ONCE if the tool short-returns. See draft-agent.ts +
// timestamp-finder.ts.
//
// V1.7 (2026-05-15): auto-draft the reply CTA. v1.6 left the `cta` field
// on x / linkedin / youtube_community drafts empty whenever the format
// Skill was silent — every editor opening a draft hit an empty "Add a
// reply with the CTA..." placeholder. v1.7 derives a `channel` from
// item.postType (x → "x", linkedin → "linkedin", youtube_community →
// "ytcommunity") and passes (channel, utmCampaign) to the agent;
// draft-agent.ts CTA BASELINE TEMPLATE then renders a standard "If you
// want more stuff like this, check out\n\n<link>" reply with UTMs pasted
// verbatim. Format Skill still wins when it specifies an explicit CTA.
// Anthropic web_search server tool registered for the lookup case (link
// to the published episode rather than a lead magnet). Other post types
// (instagram_*, tiktok, threads, youtube_long/shorts) don't have a cta
// field — the cta arg stays undefined and the agent runs the v1.6
// single-shot path for them.
export const DRAFT_ALGORITHM_VERSION = "1.7";
export const GENERATED_BY = `draft-algo:v${DRAFT_ALGORITHM_VERSION}:${AGENT_GENERATED_BY}`;

// v1.7: which `utm_source` value to paste into the auto-drafted CTA reply
// for each post type. Only post types with a `cta` field in
// PLATFORM_FIELD_SCHEMAS are mapped here — instagram_*, tiktok,
// youtube_long/shorts don't carry a CTA slot. A post type not present
// in this map means "no CTA auto-draft" and the algorithm passes the
// v1.6 single-shot args (no cta context, no web_search tool). Add a row
// here when a new post type gains a cta field in the platform schema.
const CTA_CHANNEL_BY_POST_TYPE: Partial<Record<PostType, string>> = {
  x: "x",
  linkedin: "linkedin",
  youtube_community: "ytcommunity",
  threads: "threads",
};

// Translate the agent's MediaAction into a concrete file payload for
// `addMediaRowsToDraft`, or return null if unfulfillable. Two reasons we'd
// return null even when the agent picked something:
//   1. The pillar doesn't have the requested asset (e.g. agent said attach
//      full video but pillar has no archived video).
//   2. The platform rule rejects the kind (e.g. youtube_community is text-
//      only). The prompt also surfaces the rule, so this is belt-and-braces.
function resolveAttachment(
  action: MediaAction,
  pillar: {
    mediaS3Bucket: string | null;
    mediaS3Key: string | null;
    mediaContentType: string | null;
    posterS3Key: string | null;
  },
  rule: ReturnType<typeof getMediaRule>,
): {
  s3Bucket: string;
  s3Key: string;
  contentType: string;
  sizeBytes: number;
  kind: "image" | "video";
  posterS3Key?: string | null;
} | null {
  if (action === "attach_pillar_full_video") {
    if (!pillar.mediaS3Key || !pillar.mediaS3Bucket) return null;
    if (!rule.allowedKinds.includes("video")) return null;
    return {
      s3Bucket: pillar.mediaS3Bucket,
      s3Key: pillar.mediaS3Key,
      contentType: pillar.mediaContentType ?? "video/mp4",
      // sizeBytes is required by AddDraftMediaInput's schema, but we don't
      // re-fetch the S3 HEAD here — the upload-confirm path already
      // populated it on the pillar. 0 is a benign placeholder; consumers
      // that care (UI byte-meter) read the row's stored value, not this.
      sizeBytes: 0,
      kind: "video",
      posterS3Key: pillar.posterS3Key ?? null,
    };
  }
  if (action === "attach_pillar_poster") {
    if (!pillar.posterS3Key || !pillar.mediaS3Bucket) return null;
    if (!rule.allowedKinds.includes("image")) return null;
    return {
      s3Bucket: pillar.mediaS3Bucket,
      s3Key: pillar.posterS3Key,
      // Posters are archived as JPEG by the YouTube enrichment path
      // (services/enrichment/youtube.ts:archiveRemoteToS3).
      contentType: "image/jpeg",
      sizeBytes: 0,
      kind: "image",
    };
  }
  return null;
}

/**
 * Repost manual-Regenerate path. Re-seeds the current draft from the
 * source row's `contentBody`, running it through `stripDateOpenerWithLLM`
 * (same Haiku cleanup the creation route uses) and writing a new draft
 * version. Does NOT call the draft-agent — repost is same-content
 * same-platform, no rewrite is wanted; the only point of Regenerate is
 * to pick up changes (or initial enrichment) on the source body.
 *
 * Returns `{ status: "skipped", reason }` for the unhappy cases the
 * route surfaces as friendly toasts: no source row, no caption field,
 * empty source body even after the strip.
 *
 * `generatedBy="copy:source:reseed"` distinguishes this row from the
 * initial `copy:source` seed in the activity feed.
 */
async function reseedRepostDraft(args: {
  productionItemId: string;
  repostedFromItemId: string | null;
  postType: string | null;
  actorUserId: string | null;
}): Promise<RunDraftAlgorithmResult> {
  const { productionItemId, repostedFromItemId, postType, actorUserId } = args;

  if (!repostedFromItemId) {
    return { status: "skipped", reason: "no_source_for_reseed" };
  }
  if (!postType) {
    return { status: "skipped", reason: "unsupported_post_type" };
  }
  const captionFieldKey = PLATFORM_FIELD_MAP[postType as PostType]?.caption;
  if (!captionFieldKey) {
    return { status: "skipped", reason: "no_caption_field" };
  }
  const fieldSchema = getSchemaForPostType(postType);
  if (!fieldSchema) {
    return { status: "skipped", reason: "no_platform_schema" };
  }

  const [source] = await db
    .select({
      id: productionItems.id,
      contentBody: productionItems.contentBody,
      postType: productionItems.postType,
    })
    .from(productionItems)
    .where(eq(productionItems.id, repostedFromItemId))
    .limit(1);
  if (!source) {
    return { status: "skipped", reason: "no_source_for_reseed" };
  }
  // Never re-seed a clip's clip-idea notes as the caption.
  const rawBody = (await loadSourceCaption(source))?.trim() ?? "";
  if (rawBody.length === 0) {
    return { status: "skipped", reason: "source_body_empty" };
  }

  // Run the Haiku cleanup outside the transaction — LLM round-trip is
  // ~hundreds of ms and we don't want to hold a Postgres tx across it.
  // Fail-soft inside the helper returns the original body unchanged.
  const cleanedBody = (await stripDateOpenerWithLLM(rawBody)) ?? rawBody;

  const inserted = await db.transaction(async (tx) => {
    const [prevCurrent] = await tx
      .select({
        version: contentDrafts.version,
        content: contentDrafts.content,
        id: contentDrafts.id,
      })
      .from(contentDrafts)
      .where(eq(contentDrafts.productionItemId, productionItemId))
      .orderBy(desc(contentDrafts.version))
      .limit(1);
    const nextVersion = (prevCurrent?.version ?? 0) + 1;

    await tx
      .update(contentDrafts)
      .set({ isCurrent: false, updatedAt: new Date() })
      .where(
        and(
          eq(contentDrafts.productionItemId, productionItemId),
          eq(contentDrafts.isCurrent, true),
        ),
      );

    const newContent: Record<string, string> = {
      [captionFieldKey]: cleanedBody,
    };
    const [row] = await tx
      .insert(contentDrafts)
      .values({
        productionItemId,
        version: nextVersion,
        isCurrent: true,
        content: newContent,
        fieldSchemaSnapshot: fieldSchema,
        generatedBy: "copy:source:reseed",
        createdByUserId: actorUserId,
      })
      .returning();

    // Record one draft_field change so the activity feed shows the
    // re-seed under the import source (matches the initial seed's
    // recording in `seedRepostContent`).
    if (prevCurrent) {
      const prevContent = (prevCurrent.content ?? {}) as Record<string, unknown>;
      const prevValue = prevContent[captionFieldKey];
      await recordContentChanges({
        tx,
        contentItemId: productionItemId,
        userId: actorUserId,
        source: { kind: "import" },
        changes: [
          {
            target: {
              kind: "draft_field",
              draftId: row.id,
              version: row.version,
              field: captionFieldKey,
            },
            from: coerceForEvent(prevValue),
            to: coerceForEvent(cleanedBody),
          },
        ],
      });
    }
    return row;
  });

  return {
    status: "generated",
    draftId: inserted.id,
    captionPreview: cleanedBody.slice(0, 280),
  };
}

// Platforms the algorithm drafts for. youtube_long is still out of
// scope — pillar videos are hand-edited. Newsletter joined the set
// 2026-05-15: the field schema already carries subject / preview_text
// / body prompts, exemplars query is platform-aware (handles the
// newsletter_body_html-vs-content_body column split, see
// exemplars.ts), and the pillar-transcript substrate path works
// generically.
const SUPPORTED_POST_TYPES: ReadonlySet<PostType> = new Set<PostType>([
  "x",
  "linkedin",
  "instagram_post",
  "instagram_reel",
  "instagram_story",
  "tiktok",
  "youtube_community",
  "youtube_shorts",
  "threads",
  "newsletter",
]);

export type DraftAlgorithmSkipReason =
  | "item_not_found"
  | "repost_kept_verbatim"
  | "pillar_item_no_draft"
  | "unsupported_post_type"
  | "no_platform_schema"
  | "no_caption_field"
  | "already_filled"
  // No transcript AND no source body/title to draft from. Renamed in v1.3
  // from `no_transcript` — the algorithm now also accepts source post text
  // as a substrate, so a missing transcript alone no longer skips.
  | "no_substrate"
  // Repost manual Regenerate: the source row exists but its contentBody is
  // empty (enrichment may not have run yet, or the source genuinely has no
  // text). Surfaced as a friendly toast on the /draft route so the editor
  // knows to wait for enrichment or hand-write the body.
  | "source_body_empty"
  // Repost manual Regenerate: the row's `repostedFromItemId` is null or
  // points at a missing row. Defensive — repost-creation enforces this FK,
  // but a hand-edited row could land here.
  | "no_source_for_reseed";

export interface RunDraftAlgorithmResult {
  status: "generated" | "skipped";
  reason?: DraftAlgorithmSkipReason;
  draftId?: string;
  /** What the agent wrote into the primary caption field — handy for the
   *  manual endpoint to surface in its response without an extra DB read. */
  captionPreview?: string;
  /** Set when the format is flagged `is_clip_descript_format` and the
   *  algorithm attempted the Descript branch (regardless of whether it
   *  actually fired Underlord — see DescriptStepStatus for the outcomes).
   *  Lets the manual /draft route surface "Descript started" / "Descript
   *  skipped because pillar isn't in Descript yet" without an extra read. */
  descriptStep?: DescriptStepStatus;
}

export interface RunDraftAlgorithmOpts {
  /** Override the "already-filled" idempotency guard. Set when an editor
   *  explicitly clicks Regenerate on a draft that already has content. */
  force?: boolean;
  actorUserId?: string | null;
  /** True when an editor explicitly clicked Redraft (vs an auto-fire from
   *  cross-post / repurpose / job retry). When true + actorUserId is set,
   *  the per-field change events are attributed to the user — they show up
   *  in the activity feed by default instead of being bucketed under the
   *  "Show system changes" toggle. */
  userInitiated?: boolean;
}

/**
 * V1.4: resolve the substrate the agent will draft from. Tries in order:
 *   1. The upstream's transcript (long-form pillar derivatives — usual path).
 *   2. The upstream's contentBody (text-primary cross-posts: tweet body,
 *      IG caption — what the SC enrichers normally populate).
 *   3. The upstream's `description` long-form column (LinkedIn share posts:
 *      SC returns the multi-paragraph body under `data.description` and the
 *      LinkedIn enricher writes it here, NOT into contentBody. v1.3 missed
 *      this column entirely and ended up echoing the four-word title
 *      because that was the only non-empty field in its chain).
 *   4. The upstream's title (last fallback when SC came up empty on body
 *      and description — common for one-line tweets).
 *   5. The item's own contentBody/description/title (covers an exotic case
 *      where seed copied the source body but no `repostedFromItemId` was set).
 *
 * Upstream chain is `pillarContentItemId ?? repostedFromItemId ?? item.id`,
 * so cross-posts (which set `repostedFromItemId` but not pillar) actually
 * resolve their source — V1.2 always fell back to `item.id` for those,
 * which is the just-created empty new row.
 *
 * Returns null only when nothing resolves; the algorithm then skips with
 * `no_substrate`.
 */
export async function loadDraftSubstrate(item: {
  id: string;
  title: string | null;
  contentBody: string | null;
  description: string | null;
  pillarContentItemId: string | null;
  repostedFromItemId: string | null;
  createdVia: string | null;
}): Promise<
  | {
      kind: "transcript";
      segmentsMarkdown: string;
      durationSec: number;
      segments: ReadonlyArray<{
        startSec: number;
        endSec: number;
        text: string;
        speaker?: string;
      }>;
    }
  | { kind: "source_body"; text: string; sourcePostType: string | null }
  | null
> {
  const upstreamId =
    item.pillarContentItemId ?? item.repostedFromItemId ?? item.id;

  // An uploaded finished clip is captioned from what's said IN the clip —
  // the pillar's transcript would describe the whole long video. Falls
  // through to the pillar when the clip has no transcript (silent clip,
  // Whisper off).
  const ownClip = isUploadedClip(item) ? await getTranscriptForPrompt(item.id) : null;
  const transcript = ownClip ?? (await getTranscriptForPrompt(upstreamId));
  if (transcript) {
    return {
      kind: "transcript",
      segmentsMarkdown: transcript.segmentsMarkdown,
      durationSec: transcript.durationSec,
      // v1.5: surface the raw segments[] so the find_interesting_timestamps
      // tool can ground its picks in real segment text (not just the
      // rendered markdown). Tool implementation in
      // src/lib/services/draft-algorithm/timestamp-finder.ts.
      segments: transcript.segments,
    };
  }

  // No transcript on the upstream. For cross-posts (and the rare
  // self-pointing case) fall back to the upstream's body / description /
  // title. Description ranks ABOVE title because LinkedIn enrichment
  // routinely populates description with the full post body when SC
  // doesn't surface text/bodyText/postBody/headline.
  if (upstreamId !== item.id) {
    const [upstream] = await db
      .select({
        contentBody: productionItems.contentBody,
        description: productionItems.description,
        title: productionItems.title,
        postType: productionItems.postType,
      })
      .from(productionItems)
      .where(eq(productionItems.id, upstreamId))
      .limit(1);
    const body = upstream?.contentBody?.trim();
    if (body && body.length > 0) {
      return {
        kind: "source_body",
        text: body,
        sourcePostType: upstream?.postType ?? null,
      };
    }
    const description = upstream?.description?.trim();
    if (description && description.length > 0) {
      return {
        kind: "source_body",
        text: description,
        sourcePostType: upstream?.postType ?? null,
      };
    }
    const title = upstream?.title?.trim();
    if (title && title.length > 0) {
      return {
        kind: "source_body",
        text: title,
        sourcePostType: upstream?.postType ?? null,
      };
    }
  }

  // Last-ditch: maybe the seed copied the source body onto the new
  // item's own contentBody / description / title before this ran.
  // Almost never the right path but cheaper to read than to skip and
  // confuse the editor.
  const ownBody = item.contentBody?.trim();
  if (ownBody && ownBody.length > 0) {
    return { kind: "source_body", text: ownBody, sourcePostType: null };
  }
  const ownDescription = item.description?.trim();
  if (ownDescription && ownDescription.length > 0) {
    return { kind: "source_body", text: ownDescription, sourcePostType: null };
  }
  const ownTitle = item.title?.trim();
  if (ownTitle && ownTitle.length > 0) {
    return { kind: "source_body", text: ownTitle, sourcePostType: null };
  }

  return null;
}

/**
 * Run the Draft Algorithm against a production item.
 *
 * Idempotent on retry: skips with `already_filled` when a non-seeded
 * caption is already present and `force` is false. The auto-fire path
 * (cross-post + repurpose routes) fires-and-forgets after item creation,
 * so a retry must never clobber editor edits.
 */
export async function runDraftAlgorithm(
  productionItemId: string,
  opts: RunDraftAlgorithmOpts = {},
): Promise<RunDraftAlgorithmResult> {
  const {
    force = false,
    actorUserId = null,
    userInitiated = false,
  } = opts;

  const [item] = await db
    .select()
    .from(productionItems)
    .where(eq(productionItems.id, productionItemId))
    .limit(1);
  if (!item) return { status: "skipped", reason: "item_not_found" };

  // Source-type branch. The algorithm fires on items that need a new
  // first draft grounded in the pillar transcript + view-ranked exemplars.
  // Repost is the one explicit skip — same content, same platform, the
  // seed already copied the source caption verbatim.
  //
  // The full enum (see schema.ts:222 + comment): `original` (pillar OR
  // manually-created repurpose, the default), `repost`, `cross_post`,
  // `clip` (promoted from clip-idea), `repurposed` (auto-created by the
  // threshold-monitor-sweep cron). Both repurpose paths land here as
  // "draft me" — the manual route uses the `original` default + sets
  // `pillarContentItemId`, the cron writes `repurposed` explicitly.
  switch (item.sourceType) {
    case "repost":
      // Auto-fire (no explicit Regenerate click) skips — the repost route
      // already seeded the v1 draft verbatim from source.contentBody, and
      // same-content same-platform doesn't need an LLM rewrite.
      //
      // Manual Regenerate (`force=true`) takes the re-seed path instead.
      // The original seed runs once during repost creation; if the source
      // was unenriched at that moment (contentBody null) or got edited
      // since, the only way to "pull it all in" was to delete + recreate.
      // Re-seed fetches the source's current body, runs it through the
      // same date-opener strip the creation route uses, and writes a new
      // draft version — no LLM rewrite, just a fresh copy.
      if (!force) {
        return { status: "skipped", reason: "repost_kept_verbatim" };
      }
      return await reseedRepostDraft({
        productionItemId,
        repostedFromItemId: item.repostedFromItemId,
        postType: item.postType,
        actorUserId,
      });
    case "original":
      // `original` is two cases:
      //   - Pillar items (no parent) — these ARE the source. Long-form,
      //     editors hand-write the copy.
      //   - Manually-created repurpose items (pillarContentItemId set) —
      //     fall through.
      if (!item.pillarContentItemId) {
        return { status: "skipped", reason: "pillar_item_no_draft" };
      }
      break;
    case "cross_post":
    case "repurposed":
      // cross_post: different platform than the source; pillar transcript
      //   is the right grounding.
      // repurposed: derivative of a pillar — covers both threshold-monitor
      //   auto-spawns and clip-idea-promoted rows (sourceClipIdeaId set);
      //   in both cases the pillar transcript is the right grounding.
      break;
    default:
      return { status: "skipped", reason: "pillar_item_no_draft" };
  }

  if (!item.postType || !SUPPORTED_POST_TYPES.has(item.postType as PostType)) {
    return { status: "skipped", reason: "unsupported_post_type" };
  }

  const fieldSchema = getSchemaForPostType(item.postType);
  if (!fieldSchema) return { status: "skipped", reason: "no_platform_schema" };

  const captionFieldKey =
    PLATFORM_FIELD_MAP[item.postType as PostType]?.caption ?? null;
  if (!captionFieldKey) return { status: "skipped", reason: "no_caption_field" };

  // Idempotency guard. The auto-fire path runs right after seedRepostContent
  // (cross-post) writes the source's contentBody into the draft, so the
  // primary caption field is already non-empty — but it's just the source
  // body. We distinguish via `generatedBy`: "copy:source" means seed
  // (overwrite welcome); anything else (incl. "user", a prior draft-algo
  // run) means a human or agent has touched it (don't clobber unless
  // forced). Repurpose has no draft yet so this branch is harmless there.
  const [currentDraft] = await db
    .select()
    .from(contentDrafts)
    .where(
      and(
        eq(contentDrafts.productionItemId, productionItemId),
        eq(contentDrafts.isCurrent, true),
      ),
    )
    .limit(1);

  if (!force && currentDraft) {
    const existingCaption = (currentDraft.content as Record<string, unknown> | null)?.[
      captionFieldKey
    ];
    const isSeededCopy = currentDraft.generatedBy === "copy:source";
    const hasMeaningfulCaption =
      typeof existingCaption === "string" && existingCaption.trim().length > 0;
    if (hasMeaningfulCaption && !isSeededCopy) {
      return { status: "skipped", reason: "already_filled" };
    }
  }

  // V1.4 substrate resolution. Long-form pillar derivatives prefer the
  // pillar transcript (timestamps + segment text); cross-posts whose
  // source is text-primary fall back to the upstream's contentBody,
  // then `description` (LinkedIn long-form bodies live here), then
  // title. Skip with `no_substrate` only when nothing resolves.
  const substrate = await loadDraftSubstrate(item);
  if (!substrate) return { status: "skipped", reason: "no_substrate" };

  // Format instructions (editorial voice / style guide). Optional.
  // Also pull the format id so the Descript branch below can attribute its
  // `repurpose_triggers` row without a second lookup.
  let formatInstructions: string | null = null;
  let formatRow: {
    id: string;
  } | null = null;
  let formatLayoutPackId: string | null = null;
  if (item.format) {
    const [fmt] = await db
      .select({
        id: formats.id,
        instructions: formats.instructions,
        descriptLayoutPackId: formats.descriptLayoutPackId,
      })
      .from(formats)
      .where(and(eq(formats.brand, item.brand), eq(formats.name, item.format)))
      .limit(1);
    formatInstructions = fmt?.instructions ?? null;
    formatLayoutPackId = fmt?.descriptLayoutPackId ?? null;
    formatRow = fmt ? { id: fmt.id } : null;
  }

  // v1.6 diagnostic: surface what the agent will see. Pat can grep
  // `heroku logs --dyno worker` for `draft-algorithm v1.6 item=<id>`
  // and confirm the algorithm read the current Skill text and pulled
  // enough exemplars. Logs are concise on purpose — full prompts can
  // be reconstructed from PROMPT_VERSION + DRAFT_ALGORITHM_VERSION.
  const skillChars = formatInstructions?.length ?? 0;
  const skillHead = (formatInstructions ?? "")
    .slice(0, 160)
    .replace(/\s+/g, " ")
    .trim();
  console.info(
    `draft-algorithm v1.6 item=${productionItemId} format="${item.format ?? "(none)"}" substrate=${substrate.kind} skill_chars=${skillChars} skill_head="${skillHead}"`,
  );

  // Past captions, view-ranked. v1.2: format-scoped first, with a
  // platform-scoped top-up when the format is sparse (see exemplars.ts).
  // v1.6: format-scoped pulls top N by views regardless of contentBody
  // state; missing bodies are enriched on-demand with a 10s wall-time
  // cap before the exemplar pool is finalized.
  const pastCaptions = await getTopPerformingCaptions({
    brand: item.brand,
    postType: item.postType,
    format: item.format ?? null,
    excludeId: productionItemId,
  });
  const formatExemplarCount = pastCaptions.filter(
    (e) => e.source === "format",
  ).length;
  const platformExemplarCount = pastCaptions.filter(
    (e) => e.source === "platform",
  ).length;
  console.info(
    `draft-algorithm v1.6 item=${productionItemId} exemplars_format=${formatExemplarCount} exemplars_platform=${platformExemplarCount}`,
  );

  // Pillar title + media for context when this is a derivative. The media
  // metadata (S3 keys + poster) drives the V1.1 MediaContext: the agent
  // sees what's available, picks an action, and we attach in the tx below.
  // v14 widens this SELECT to pull pillar.hook / description / overlay too,
  // which feed the EditorialContext block in the agent prompt.
  let pillarTitle: string | null = item.title;
  let pillar: {
    id: string;
    mediaS3Bucket: string | null;
    mediaS3Key: string | null;
    mediaContentType: string | null;
    posterS3Key: string | null;
    hook: string | null;
    description: string | null;
    overlay: string | null;
  } | null = null;
  if (item.pillarContentItemId) {
    const [row] = await db
      .select({
        id: productionItems.id,
        title: productionItems.title,
        mediaS3Bucket: productionItems.mediaS3Bucket,
        mediaS3Key: productionItems.mediaS3Key,
        mediaContentType: productionItems.mediaContentType,
        posterS3Key: productionItems.posterS3Key,
        hook: productionItems.hook,
        description: productionItems.description,
        overlay: productionItems.overlay,
      })
      .from(productionItems)
      .where(eq(productionItems.id, item.pillarContentItemId))
      .limit(1);
    if (row) {
      pillarTitle = row.title;
      pillar = {
        id: row.id,
        mediaS3Bucket: row.mediaS3Bucket,
        mediaS3Key: row.mediaS3Key,
        mediaContentType: row.mediaContentType,
        posterS3Key: row.posterS3Key,
        hook: row.hook,
        description: row.description,
        overlay: row.overlay,
      };
    }
  }

  // v14: editorial context. Surfaces the operator's most recent thinking
  // (item.hook, overlay, coverDescription) PLUS the clip_idea's angle /
  // rationale / anchor quote when this item was spawned from one. The
  // pre-v14 prompt only knew about the pillar transcript + past captions,
  // so Pat's hand-edits to the hook field were ignored by the agent.
  let sourceClipIdea: {
    hook: string | null;
    angle: string | null;
    rationale: string | null;
    anchorQuote: string | null;
    anchorStartSec: number | null;
    blueprintAnchorHook: string | null;
    clip: Awaited<ReturnType<typeof loadClipCut>>;
    extras: Record<string, unknown> | null;
  } | null = null;
  if (item.sourceClipIdeaId) {
    const [row] = await db
      .select({
        hook: clipIdeas.hook,
        angle: clipIdeas.angle,
        rationale: clipIdeas.rationale,
        anchorQuote: clipIdeas.transcriptAnchorQuote,
        anchorStartSec: clipIdeas.transcriptAnchorStartSec,
        blueprintAnchorHook: clipIdeas.blueprintAnchorHook,
        extras: clipIdeas.extras,
      })
      .from(clipIdeas)
      .where(eq(clipIdeas.id, item.sourceClipIdeaId))
      .limit(1);
    if (row) {
      sourceClipIdea = {
        hook: row.hook,
        angle: row.angle,
        rationale: row.rationale,
        anchorQuote: row.anchorQuote,
        // transcript_anchor_start_sec is decimal in pg → string in JS;
        // coerce so the prompt block can format MM:SS.
        anchorStartSec:
          row.anchorStartSec == null ? null : Number(row.anchorStartSec),
        blueprintAnchorHook: row.blueprintAnchorHook,
        // v15: the words that actually make the video — the in-app edit's
        // kept text when there is one, else the idea's range — plus the
        // clip-idea agent's format-specific picks (X Quotables' quotables).
        clip: await loadClipCut(item.sourceClipIdeaId),
        extras: (row.extras as Record<string, unknown> | null) ?? null,
      };
    }
  }
  const editorialContext: EditorialContext = {
    editorAngle: item.angle ?? null,
    itemHook: item.hook ?? null,
    itemOverlay: item.overlay ?? null,
    itemCoverDescription: item.coverDescription ?? null,
    clipIdea: sourceClipIdea,
    pillar:
      pillar &&
      (pillar.hook || pillar.description || pillar.overlay || pillarTitle)
        ? {
            title: pillarTitle,
            hook: pillar.hook,
            description: pillar.description,
            overlay: pillar.overlay,
          }
        : null,
  };

  const platformArr = (item.platform as string[] | null) ?? [item.postType];

  // V1.4: count media rows already on the item itself. For cross-posts
  // `seedRepostContent` mirrors the source's `productionItemMedia` rows
  // onto the new row before the algorithm fires, so the agent should
  // know the post will publish with N images already attached and pick
  // `media_action: "none"` rather than try to attach pillar media on
  // top. The query is a single WHERE-by-id read; cheap.
  const existingMediaRows = await db
    .select({ kind: productionItemMedia.kind })
    .from(productionItemMedia)
    .where(eq(productionItemMedia.productionItemId, productionItemId));
  const itemAlreadyHasMedia = {
    count: existingMediaRows.length,
    kinds: Array.from(
      new Set(
        existingMediaRows
          .map((r) => r.kind)
          .filter((k): k is "image" | "video" => k === "image" || k === "video"),
      ),
    ),
  };

  // Build the MediaContext for the agent. Tells it what pillar media is
  // archived, what the target platform's media rule allows, and whether
  // media rows are ALREADY on this item from a source seed.
  const mediaRule = getMediaRule(item.postType);
  const mediaContext: MediaContext = {
    pillarHasFullVideo: !!pillar?.mediaS3Key,
    pillarHasPoster: !!pillar?.posterS3Key,
    platformMode: mediaRule.mode,
    platformAllowedKinds: mediaRule.allowedKinds,
    itemAlreadyHasMedia,
  };

  // Cross-post rules: only honor on the cross_post path. The same
  // `### Cross Post Rules` section is also read by Descript Underlord
  // (`descript-derivative-create` task) for framing rules — the section
  // is the shared source of truth and each consumer picks the bullets
  // relevant to it (caption-shape rules here, framing rules over there).
  // No section (most Skills don't have one) → built-in per-platform
  // defaults, so a repost still gets the house shape.
  const crossPostCaptionRules =
    item.sourceType === "cross_post"
      ? (formatInstructions ? extractCrossPostRulesSection(formatInstructions) : null) ??
        defaultCrossPostRules(item.postType)
      : null;

  // v2 (smart tracked CTA): the reply CTA is no longer drafted inside the body
  // agent. When a post type has both a cta field AND a mapped utm_source
  // channel, we draft the cta SEPARATELY after the body via generateTrackedCta
  // — it picks a real target (guest episode first, else best lead magnet) and
  // mints a tracked go.starterstory.com link. So we pass `cta: undefined` to
  // generateDraft (leaving the cta field blank) and fill it below.
  const ctaChannel = CTA_CHANNEL_BY_POST_TYPE[item.postType as PostType];
  const hasCtaField =
    PLATFORM_FIELD_MAP[item.postType as PostType]?.cta != null;
  const willTrackCta = Boolean(ctaChannel && hasCtaField);

  // v13: prior cross-post pairs for the (sourcePostType → targetPostType)
  // direction on this account. Only loaded for source_body substrates
  // (the only path where proximity matters); transcript substrates always
  // get the cross_family directive and don't benefit from pairs.
  const priorCrossPostExamples =
    substrate.kind === "source_body" && item.accountId && item.postType
      ? await loadPriorCrossPostExamples({
          accountId: item.accountId,
          sourcePostType: substrate.sourcePostType ?? null,
          targetPostType: item.postType,
        })
      : [];

  // v16: the latest drafts editors rewrote before publishing, same brand +
  // format. Fail-soft: a lookup error never sinks the draft.
  const editorRewrites = await loadEditorRewrites({
    brand: item.brand,
    format: item.format ?? null,
    excludeId: productionItemId,
  }).catch((err) => {
    console.warn(`draft-algorithm editor-rewrites failed item=${productionItemId}`, err);
    return [];
  });

  const result = await generateDraft({
    item: {
      id: item.id,
      title: item.title,
      format: item.format,
      platform: platformArr,
      brand: item.brand,
      postType: item.postType,
    },
    fieldSchema,
    formatInstructions,
    crossPostCaptionRules,
    pillarTitle,
    substrate,
    pastCaptions,
    mediaContext,
    cta: undefined,
    dmKeyword: dmKeywordContext(item),
    priorCrossPostExamples,
    editorialContext,
    editorRewrites,
  });

  // v2 smart tracked CTA: draft the reply CTA from the freshly-generated body,
  // pick a real target, and mint a per-post tracking link. Failures here must
  // not sink the whole draft — leave the cta blank and let the editor hit
  // Regenerate CTA.
  if (willTrackCta) {
    const captionKey = PLATFORM_FIELD_MAP[item.postType as PostType]?.caption;
    const ctaKey = PLATFORM_FIELD_MAP[item.postType as PostType]?.cta;
    const captionRaw = captionKey ? result.content[captionKey] : null;
    const postBody = Array.isArray(captionRaw)
      ? captionRaw.join("\n")
      : typeof captionRaw === "string"
        ? captionRaw
        : null;
    try {
      const tracked = await generateTrackedCta({
        productionItemId,
        channel: ctaChannel as string,
        utmCampaign: item.utmCampaign ?? null,
        postBody,
        pillarTitle,
        formatInstructions,
      });
      if (ctaKey) result.content[ctaKey] = tracked.cta;
    } catch (err) {
      console.error(
        `draft-algorithm: tracked CTA generation failed item=${productionItemId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  // Demote previous current + insert new current as version+1 in a tx —
  // keeps the partial unique index on (production_item_id) WHERE is_current
  // happy. Works for first insert too (prevCurrent is undefined → version 1).
  const inserted = await db.transaction(async (tx) => {
    const [prevCurrent] = await tx
      .select({
        version: contentDrafts.version,
        content: contentDrafts.content,
      })
      .from(contentDrafts)
      .where(eq(contentDrafts.productionItemId, productionItemId))
      .orderBy(desc(contentDrafts.version))
      .limit(1);
    const nextVersion = (prevCurrent?.version ?? 0) + 1;

    await tx
      .update(contentDrafts)
      .set({ isCurrent: false, updatedAt: new Date() })
      .where(
        and(
          eq(contentDrafts.productionItemId, productionItemId),
          eq(contentDrafts.isCurrent, true),
        ),
      );

    const [row] = await tx
      .insert(contentDrafts)
      .values({
        productionItemId,
        version: nextVersion,
        isCurrent: true,
        content: result.content,
        fieldSchemaSnapshot: fieldSchema,
        generatedBy: GENERATED_BY,
        promptVersion: PROMPT_VERSION,
        modelUsage: result.modelUsage,
        createdByUserId: actorUserId,
      })
      .returning();

    // Emit one `content_changed` event per content key that the algorithm
    // actually moved. Skipping first-time inserts where prevCurrent is null
    // avoids a useless "(empty) → ..." row on item creation.
    //
    // Attribution: when the editor explicitly clicked Redraft
    // (`userInitiated && actorUserId`), record as a USER change so it lands
    // in the default activity feed — the editor took deliberate action and
    // expects to see what changed. Auto-fires (cross-post seed, repurpose,
    // job retry) keep the algorithm attribution so they stay bucketed under
    // "Show system changes" and don't clutter the timeline with every
    // pipeline-driven rewrite.
    if (prevCurrent) {
      const prevContent = (prevCurrent.content ?? {}) as Record<string, unknown>;
      const nextContent = result.content as unknown as Record<string, unknown>;
      const allKeys = new Set([
        ...Object.keys(prevContent),
        ...Object.keys(nextContent),
      ]);
      const draftChanges: ContentChange[] = [];
      for (const key of allKeys) {
        draftChanges.push({
          target: {
            kind: "draft_field",
            draftId: row.id,
            version: row.version,
            field: key,
          },
          from: coerceForEvent(prevContent[key]),
          to: coerceForEvent(nextContent[key]),
        });
      }
      const userTriggered = userInitiated && !!actorUserId;
      await recordContentChanges({
        tx,
        contentItemId: productionItemId,
        userId: userTriggered ? actorUserId : null,
        source: userTriggered
          ? { kind: "user" }
          : { kind: "algorithm", name: "draft-algorithm" },
        changes: draftChanges,
      });
    }

    // V1.1 media attachment. Only attach when:
    //   1. Agent picked an actionable action (not "none").
    //   2. Item has zero existing media rows — preserves manual edits and
    //      makes Redraft idempotent (re-runs don't churn media).
    //   3. The action is fulfillable: pillar has the requested asset AND
    //      the platform rule accepts the implied kind. Belt-and-braces with
    //      the prompt — if the model misjudges, we silently skip here.
    //   4. Not a cross-post — cross-posts already have the source clip
    //      mirrored as their media via seedRepostContent; adding pillar
    //      media on top creates unwanted carousel slides on X/LinkedIn.
    if (result.mediaAction !== "none" && pillar && item.sourceType !== "cross_post") {
      const [hasMedia] = await tx
        .select({ id: productionItemMedia.id })
        .from(productionItemMedia)
        .where(eq(productionItemMedia.productionItemId, productionItemId))
        .limit(1);
      if (!hasMedia) {
        const file = resolveAttachment(result.mediaAction, pillar, mediaRule);
        if (file) {
          await addMediaRowsToDraft(tx, {
            itemId: productionItemId,
            files: [file],
          });
          // Mirror to the legacy single-media columns on production_items
          // (the index-0 carousel row is the source of truth; legacy
          // columns are a derived cache that other writers — enrichment,
          // seedRepostContent, the media route — keep in sync).
          await tx
            .update(productionItems)
            .set({
              mediaS3Bucket: file.s3Bucket,
              mediaS3Key: file.s3Key,
              mediaContentType: file.contentType,
              posterS3Key: file.posterS3Key ?? null,
            })
            .where(eq(productionItems.id, productionItemId));
        }
      }
    }

    return row;
  });

  const generatedCaption = (result.content as Record<string, unknown>)[captionFieldKey];

  // Descript branch — fires whenever the format's Skill carries a
  // `### Descript Clip & Pack Info` section. Editing in Descript is part
  // of the Draft Algorithm: clicking Create on a derivative (auto-fire)
  // and clicking Redraft (force=true) both land here. Errors are
  // swallowed so a flaky Descript / Underlord call never blocks a saved
  // caption.
  //
  // Why NOT gate on `formats.is_clip_descript_format`: that flag means
  // "this is the destination format for clip-idea promotion" and is
  // expected to be set on exactly one format per brand (the
  // `loadPromotedClipFormat` query is `LIMIT 1` with no ORDER BY). When
  // V1.7 originally gated the Descript step on the same flag, editors
  // who wanted to fire Descript on a SECOND format ticked the box on
  // that format too — which silently broke clip-idea routing because the
  // promoted-format lookup started returning whichever row Postgres
  // happened to emit first. The Skill section is the right signal: it's
  // per-format, explicit, and means "the Skill knows what to clip."
  // Splice the registry-backed layout-pack instruction into the Skill for
  // the Descript branch ONLY — `formatInstructions` itself keeps feeding
  // the caption prompts untouched. A format with a pack selected but no
  // Descript heading gets the section appended, so the dropdown alone is
  // enough to activate the branch.
  const descriptSkill = injectLayoutPackInstruction(
    formatInstructions,
    await loadLayoutPackRef(formatLayoutPackId),
  );
  const formatHasDescriptSection =
    extractDescriptSection(descriptSkill ?? "").trim().length > 0 &&
    // `extractDescriptSection` falls back to the WHOLE skill when no
    // `### Descript Clip & Pack Info` heading exists (back-compat for
    // legacy unsectioned skills). We don't want to fire on every format
    // that has any Skill text — only when the section heading is
    // actually present.
    /^[ \t]*##{1,2}[ \t]+Descript Clip & Pack Info[ \t]*$/im.test(
      descriptSkill ?? "",
    );
  let descriptStep: DescriptStepStatus | undefined;
  // An uploaded finished clip is already cut: never start a Descript edit.
  if (formatRow && formatHasDescriptSection && !isUploadedClip(item)) {
    try {
      const compositionName = buildCompositionName({
        title: item.hook?.trim() || item.title?.trim() || null,
        productionItemId,
      });
      const step = await runDescriptStepForDerivative({
        derivativeItemId: productionItemId,
        pillarItemId: item.pillarContentItemId ?? null,
        formatId: formatRow.id,
        formatName: item.format ?? "",
        brand: item.brand,
        formatSkill: descriptSkill,
        compositionName,
        force,
      });
      descriptStep = step.status;
      console.info(
        `draft-algorithm v1.6 item=${productionItemId} descript_step=${step.status}${step.jobId ? ` job=${step.jobId}` : ""}`,
      );
    } catch (err) {
      descriptStep = undefined;
      console.error(
        `draft-algorithm v1.6 item=${productionItemId} descript_step error:`,
        err,
      );
    }
  }

  return {
    status: "generated",
    draftId: inserted.id,
    captionPreview:
      typeof generatedCaption === "string" ? generatedCaption : undefined,
    descriptStep,
  };
}
