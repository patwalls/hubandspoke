/**
 * Design editor session — everything the editor needs to open on one
 * production item. On first open there is no document yet: the AI writes a
 * brief from the source transcript and the template builds the first draft.
 */
import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { accounts, brands, designDocs, designRenders, formats, productionItems, transcripts } from "@/lib/db/schema";
import { parseDesignDoc, type DesignDoc, type DesignImageSource } from "@/lib/design-editor/doc";
import type { DesignContext } from "@/lib/design-editor/shared";
import { applyDmKeyword, applyPhotoPick, fillTemplate, preferFounderPhoto, hasDmKeywordSlot, type DesignFill } from "@/lib/design-editor/template-fill";
import { DM_KEYWORD_TOKEN } from "@/lib/design-editor/doc";
import { commentKeywordFor } from "@/lib/cta-offer-brands";
import type { ChannelInfo } from "@/lib/design-editor/channel";
import { loadBrandChannels } from "./channels";
import { ensureDmKeyword } from "@/lib/services/dm-keyword";
import { resolveTranscriptWords, type EditorWord } from "@/lib/clip-editor/words";
import { getPresignedGetUrl } from "@/lib/s3";
import { generateDesignFill } from "./fill-brief";
import { generateRoundupFill, ROUNDUP_CREATED_VIA } from "./roundup-fill";
import { loadFormatTemplate } from "./format-template";
import { previewUrlFor, sourceImageCandidates, youtubeThumbnailFor, type ImageCandidate } from "./assets";
import { listBrandLogos } from "@/lib/services/brand-logos";
import { listFrames, pickedFrame, requestAutoFrames, storyFrames, type DesignFramesState } from "./frames";
import { cutoutFor, founderPhotoFor, listPhotos, type DesignPhoto, type DesignPhotosState } from "./photos";
import { seedCaption } from "./export";
import { enqueue } from "@/jobs/enqueue";
import type { ClipPost } from "@/lib/services/clip-editor/post-draft";
import { toDesignRenderStatus, type DesignRenderStatus } from "./render-status";

export class DesignItemNotFoundError extends Error {
  constructor() {
    super("Item not found");
    this.name = "DesignItemNotFoundError";
  }
}

export class DesignUnsupportedError extends Error {
  constructor(public readonly reason: "no_template" | "no_transcript" | "ai_failed", detail?: string) {
    super(
      reason === "no_template"
        ? "This format has no design template yet"
        : reason === "no_transcript"
          ? "The source video has no transcript yet"
          : `The AI couldn't draft this post${detail ? `: ${detail}` : ""}`,
    );
    this.name = "DesignUnsupportedError";
  }

  /** A `design-draft` job that failed: the worker stored the thrown message
   *  (already user-facing when it was one of these) as `last_error`. Never
   *  a bare "couldn't draft" — always says why, even when nothing was kept. */
  static draftFailed(lastError: string | null, attempts: number): DesignUnsupportedError {
    const err = new DesignUnsupportedError("ai_failed");
    const tries = attempts > 1 ? ` (tried ${attempts} times)` : "";
    const reason = lastError?.trim().split("\n")[0];
    err.message = !reason
      ? `The AI couldn't draft this post${tries}: the worker stopped without recording an error — likely a restart mid-draft. Open it again to retry.`
      : reason.startsWith("The ")
        ? `${reason}${tries}`
        : `The AI couldn't draft this post${tries}: ${reason}`;
    return err;
  }
}

export interface DesignEditorSession {
  item: {
    id: string;
    title: string | null;
    brand: string;
    format: string | null;
    /** The format row, for the link to its template on the format page. */
    formatId: string | null;
    status: string | null;
    postType: string | null;
    sourceItemId: string;
    sourceTitle: string | null;
  };
  design: { id: string; revision: number; doc: DesignDoc; brief: DesignFill | null; briefInstruction: string | null };
  /** Element id → URL the browser can load, for every image in the doc. */
  imageUrls: Record<string, string>;
  /** Pictures available to place. */
  images: ImageCandidate[];
  /** The source video's photo library (+ whether more frames are coming). */
  frames: DesignFramesState;
  /** The source's extra pictures: uploads, cutouts, screens found in the video. */
  photos: DesignPhotosState;
  /** The YouTube thumbnail — the cover's last resort when frames can't come. */
  thumbnail: ImageCandidate | null;
  /** The post this design goes out with — its caption is seeded from the
   *  brief when the editor opens, and edited in the Post tab. */
  post: ClipPost | null;
  /** The source video, for video slides and the frame scrubber. */
  source: { videoUrl: string; bucket: string | null; key: string; title: string | null } | null;
  /** The source transcript's words — captions on video slides are cut from
   *  these in the browser exactly as the exporter cuts them. */
  words: EditorWord[];
  /** The brand's accounts, for channel elements. */
  channels: ChannelInfo[];
  /** The post's attached ManyChat keyword (`short_link_slug`), if any. */
  dmKeyword: string | null;
  latestRender: DesignRenderStatus | null;
}

/** The first open's AI draft is still running on the worker — poll again. */
export interface DesignDraftPending {
  drafting: true;
}

export const designDraftJobKey = (productionItemId: string) => `design-draft:${productionItemId}`;
export const DESIGN_DRAFT_MAX_ATTEMPTS = 3;

/**
 * Open the editor. The FIRST open has no document yet: the AI draft takes
 * 15–25s+, past Heroku's 30s router limit on a slow run (the 503 dropped the
 * dialog to the classic view with no message, 2026-10-14), so it runs on the
 * worker (`design-draft`) and this returns `{ drafting: true }` until the
 * document exists. A failed draft is thrown as DesignUnsupportedError once —
 * its job is removed, so the next open tries again.
 */
export async function loadDesignEditorSession(args: {
  productionItemId: string;
  userId: string;
}): Promise<DesignEditorSession | DesignDraftPending> {
  const item = await loadItem(args.productionItemId);
  const template = item.format ? await loadFormatTemplate(item.brand, item.format) : null;
  if (!template) throw new DesignUnsupportedError("no_template");

  // Kick the filmstrip off first — it runs on the worker while the AI writes
  // the brief, so the first draft usually already has a real photo. A
  // roundup has no video of its own.
  if (!item.roundup) await requestAutoFrames(item.sourceItemId).catch((err) => console.error("design-frames enqueue failed:", err));

  let design = await selectDesign(item.id);
  if (!design) {
    const key = designDraftJobKey(item.id);
    const job = await draftJobState(key);
    // Graphile counts an attempt when it PICKS the job up, so a running draft
    // already reads attempts = max_attempts. Only a job the worker has let go
    // of (unlocked) with no tries left has failed — reading the running one
    // as failed showed "couldn't draft" 2s in while the draft went on to
    // succeed (2026-10-14).
    if (job && !job.locked_at && job.attempts >= job.max_attempts) {
      await db.execute(sql`SELECT graphile_worker.remove_job(${key})`);
      throw DesignUnsupportedError.draftFailed(job.last_error, job.attempts);
    }
    // unsafe_dedupe: every poll lands here while the draft runs; never start a second one.
    // 3 tries: a flaky AI call retries on its own (backoff ~3s, ~7s) before anyone sees an error.
    if (!job) await enqueue("design-draft", { productionItemId: item.id, userId: args.userId }, { jobKey: key, jobKeyMode: "unsafe_dedupe", maxAttempts: DESIGN_DRAFT_MAX_ATTEMPTS });
    return { drafting: true };
  } else {
    // A regenerate runs on the worker under the same key (it can web-search,
    // which outlasts the router): while it runs this answers 'drafting' —
    // the editor's Regenerate polls here — and a failed one is reported
    // once, like a failed first draft.
    const key = designDraftJobKey(item.id);
    const job = await draftJobState(key);
    if (job) {
      if (!job.locked_at && job.attempts >= job.max_attempts) {
        await db.execute(sql`SELECT graphile_worker.remove_job(${key})`);
        throw DesignUnsupportedError.draftFailed(job.last_error, job.attempts);
      }
      return { drafting: true };
    }
    // The pick landed after the draft was made (or the last editor closed
    // before it did): put it in the photo slots now, before anyone holds
    // the doc.
    const photo = await coverPhotoFor(item.sourceItemId);
    const frames = storyFrames((await listFrames(item.sourceItemId)).frames).map((f) => f.src);
    const cutout = photo ? cutoutContext(await cutoutFor(item.sourceItemId, photo)) : null;
    let next = photo || frames.length || cutout ? applyPhotoPick(design.doc, photo, frames, cutout)?.doc ?? null : null;
    // Founder photos uploaded after this draft (often on another post from
    // the same video) replace the automatic stand-ins — the frame pick or
    // the YouTube thumbnail — in its photo slots. A picture someone chose
    // stays.
    const founder = await founderPhotoFor(item.sourceItemId);
    if (founder) {
      const auto = [(await pickedFrame(item.sourceItemId))?.src, (await youtubeThumbnailFor(item.sourceItemId))?.src].filter((s): s is DesignImageSource => !!s);
      next = preferFounderPhoto(next ?? design.doc, founder, auto) ?? next;
    }
    // A keyword attached after the draft (content page) fills the CTA now.
    const slug = await currentDmKeyword(item.id);
    if (slug && JSON.stringify(next ?? design.doc).includes(DM_KEYWORD_TOKEN)) next = applyDmKeyword(next ?? design.doc, slug);
    if (next) {
      await db
        .update(designDocs)
        .set({ doc: next, revision: sql`${designDocs.revision} + 1`, updatedAt: new Date() })
        .where(and(eq(designDocs.id, design.id), eq(designDocs.revision, design.revision)));
      design = (await selectDesign(item.id)) ?? design;
    }
  }

  // The Post tab: the brief's caption becomes the post's draft now, not at
  // export, so the copy is there to edit while the design is being made. A
  // caption someone already wrote is left alone.
  const brief = design.brief as { caption?: unknown } | null;
  if (typeof brief?.caption === "string" && brief.caption.trim()) {
    await seedCaption(item.id, brief.caption, args.userId).catch((err) => console.error("[design-editor] seedCaption at open failed:", err));
  }
  return finishSession(item, design);
}

async function draftJobState(key: string) {
  type Row = { attempts: number; max_attempts: number; last_error: string | null; locked_at: Date | string | null };
  const rows = await db.execute<Row>(sql`SELECT attempts, max_attempts, last_error, locked_at FROM graphile_worker.jobs WHERE key = ${key}`);
  return (rows as unknown as Row[])[0] ?? null;
}

/** Worker side of the first open (`design-draft` task). A no-op once the
 *  item has a document, so a duplicate run costs nothing. */
export async function draftFirstDesign(args: { productionItemId: string; userId: string }): Promise<void> {
  const item = await loadItem(args.productionItemId);
  if (await selectDesign(item.id)) return;
  const template = item.format ? await loadFormatTemplate(item.brand, item.format) : null;
  if (!template) throw new DesignUnsupportedError("no_template");
  // A template with a DM-keyword CTA gets the post a keyword up front —
  // the best free one from the ManyChat pool, pointed at the post's
  // suggested destination — so the CTA never shows a placeholder.
  if (hasDmKeywordSlot(template.doc)) await ensureDmKeyword(item.id).catch((err) => console.error("[design-editor] ensureDmKeyword failed:", err));
  const draft = item.roundup
    ? await draftRoundupDoc(item.id, template.doc, item.angle, null)
    : await draftDoc(item.id, item.sourceItemId, template.doc, item.angle?.trim() || null);
  await db
    .insert(designDocs)
    .values({ productionItemId: item.id, doc: draft.doc, generatedDoc: draft.doc, brief: draft.fill as unknown as Record<string, unknown>, createdByUserId: args.userId })
    .onConflictDoNothing({ target: designDocs.productionItemId });
}

/** Request side of Regenerate: queue it on the worker (same key as the
 *  first draft, so one AI run per item at a time) and answer 'drafting' —
 *  the editor polls `GET …/design` until the new revision is there. The
 *  draft used to run in this request; with research it can take a minute. */
export async function requestDesignRegenerate(args: {
  productionItemId: string;
  instruction: string | null;
  userId: string;
}): Promise<DesignDraftPending> {
  const item = await loadItem(args.productionItemId);
  const template = item.format ? await loadFormatTemplate(item.brand, item.format) : null;
  if (!template) throw new DesignUnsupportedError("no_template");
  const key = designDraftJobKey(item.id);
  const job = await draftJobState(key);
  // A leftover failed job would make the open report an old failure: clear it.
  if (job && !job.locked_at && job.attempts >= job.max_attempts) await db.execute(sql`SELECT graphile_worker.remove_job(${key})`);
  else if (job) return { drafting: true };
  await enqueue("design-draft", { productionItemId: item.id, userId: args.userId, regenerate: true, instruction: args.instruction }, { jobKey: key, jobKeyMode: "unsafe_dedupe", maxAttempts: DESIGN_DRAFT_MAX_ATTEMPTS });
  return { drafting: true };
}

/** Worker side of Regenerate (`design-draft` task with `regenerate`):
 *  re-draft and replace the document as a new revision. */
export async function regenerateDesign(args: {
  productionItemId: string;
  instruction: string | null;
  userId: string;
}): Promise<void> {
  const item = await loadItem(args.productionItemId);
  const template = item.format ? await loadFormatTemplate(item.brand, item.format) : null;
  if (!template) throw new DesignUnsupportedError("no_template");
  if (hasDmKeywordSlot(template.doc)) await ensureDmKeyword(item.id).catch((err) => console.error("[design-editor] ensureDmKeyword failed:", err));
  const draft = item.roundup
    ? await draftRoundupDoc(item.id, template.doc, item.angle, args.instruction)
    : await draftDoc(item.id, item.sourceItemId, template.doc, args.instruction);
  await db
    .insert(designDocs)
    .values({ productionItemId: item.id, doc: draft.doc, generatedDoc: draft.doc, brief: draft.fill as unknown as Record<string, unknown>, briefInstruction: args.instruction, createdByUserId: args.userId })
    .onConflictDoUpdate({
      target: designDocs.productionItemId,
      set: {
        doc: draft.doc,
        generatedDoc: draft.doc,
        brief: draft.fill as unknown as Record<string, unknown>,
        briefInstruction: args.instruction,
        // A regeneration replaces the doc wholesale → new revision, so an
        // editor still holding the old one gets a conflict, not a clobber.
        revision: sql`${designDocs.revision} + 1`,
        updatedAt: new Date(),
      },
    });
}

async function draftDoc(itemId: string, sourceItemId: string, template: DesignDoc, instruction: string | null) {
  // Worker-only path (first draft + regenerate): research is on.
  const result = await generateDesignFill({ productionItemId: itemId, template, instruction, dmKeyword: await currentDmKeyword(itemId), research: true });
  if (!result.ok) {
    if (result.failure.reason === "no-transcript") throw new DesignUnsupportedError("no_transcript");
    throw new DesignUnsupportedError("ai_failed", describeFillFailure(result.failure));
  }
  const source = await loadSource(sourceItemId);
  const words = await loadWords(sourceItemId);
  const fill: DesignFill = {
    ...result.fill,
    values: result.fill.values.map((v) => (v.startSec !== undefined && v.endSec !== undefined ? { ...v, ...snapClipToWords({ startSec: v.startSec, endSec: v.endSec, label: "" }, words) } : v)),
  };
  // The cover photo: the AI's pick from the video's frames. If the frames
  // aren't in yet the photo slot keeps its placeholder — the editor fills it
  // the moment the pick lands (applyPhotoPick). Falling back to the platform
  // thumbnail is worse than nothing: it's usually a YouTube thumbnail with
  // its own text baked in. Only image-only sources use their pictures.
  const photo: DesignImageSource | null = (await coverPhotoFor(sourceItemId)) ?? (source ? null : (await sourceImageCandidates(sourceItemId))[0]?.src ?? null);
  const ctx = await designContext(itemId, sourceItemId, photo, source);
  return { fill, doc: fillTemplate(template, fill, ctx) };
}

/** A roundup's draft: the rows come from the brand's videos picked by topic
 *  (roundup-fill.ts). No source video, so no photo, frames or clips. */
async function draftRoundupDoc(itemId: string, template: DesignDoc, topic: string | null, instruction: string | null) {
  const result = await generateRoundupFill({ productionItemId: itemId, template, topic, instruction });
  if (!result.ok) throw new DesignUnsupportedError("ai_failed", describeFillFailure(result.failure));
  const ctx = await designContext(itemId, itemId, null, null);
  return { fill: result.fill, doc: fillTemplate(template, result.fill, ctx) };
}

/** Every fill failure in words Pat can act on — never just the reason code. */
export function describeFillFailure(failure: { reason: string; message?: string }): string {
  switch (failure.reason) {
    case "no-item":
      return "the post's production item is gone";
    case "no-slots":
      return "this format's design template has no AI text slots — add one on the format page";
    case "llm-error":
      return `the AI call errored (${failure.message ?? "no message"})`;
    case "llm-no-tool-call":
      return failure.message === "fill cut off at max_tokens"
        ? "the AI ran out of room before it finished filling the template"
        : failure.message === "fill incomplete"
          ? "the AI's fill didn't cover the template's slots, twice"
          : "the AI answered without filling the template, twice";
    default:
      return failure.message ? `${failure.reason}: ${failure.message}` : failure.reason;
  }
}

/** Everything a template fill needs from the item besides the AI's values. */
export async function designContext(itemId: string, sourceItemId: string, photo: DesignImageSource | null, source: Awaited<ReturnType<typeof loadSource>>): Promise<DesignContext> {
  const library = await listPhotos(sourceItemId);
  return {
    photo,
    frames: storyFrames((await listFrames(sourceItemId)).frames).map((f) => f.src),
    cutout: photo ? cutoutContext(await cutoutFor(sourceItemId, photo)) : null,
    screens: library.photos.filter((p) => p.kind === "screen").map((p) => p.src),
    source: source ? { bucket: source.bucket, key: source.key, title: source.title } : null,
    channel: await loadChannel(itemId),
    dmKeyword: await currentDmKeyword(itemId),
  };
}

export function cutoutContext(photo: DesignPhoto | null): DesignContext["cutout"] {
  return photo ? { src: photo.src, width: photo.width, height: photo.height } : null;
}

/** Move a clip's edges to word boundaries so it never starts mid-word, and
 *  keep it inside the transcript. Pure; exported for tests. */
export function snapClipToWords(clip: { startSec: number; endSec: number; label: string }, words: EditorWord[]) {
  if (words.length === 0) return clip;
  let start = clip.startSec;
  let end = clip.endSec;
  // First word starting at/after the requested start (or the last one before it).
  const firstAfter = words.find((w) => w.startSec >= start - 0.3);
  if (firstAfter && Math.abs(firstAfter.startSec - start) <= 3) start = Math.max(0, firstAfter.startSec - 0.15);
  // Last word ending at/before the requested end.
  let lastBefore: EditorWord | undefined;
  for (const w of words) {
    if (w.endSec <= end + 0.3) lastBefore = w;
    else break;
  }
  if (lastBefore && Math.abs(lastBefore.endSec - end) <= 3) end = lastBefore.endSec + 0.25;
  const lastWordEnd = words[words.length - 1].endSec;
  end = Math.min(end, lastWordEnd + 0.5);
  if (end - start < 3) return clip;
  return { ...clip, startSec: Math.round(start * 100) / 100, endSec: Math.round(end * 100) / 100 };
}

export async function loadSource(sourceItemId: string) {
  const [row] = await db
    .select({ key: productionItems.mediaS3Key, bucket: productionItems.mediaS3Bucket, title: productionItems.title })
    .from(productionItems)
    .where(eq(productionItems.id, sourceItemId))
    .limit(1);
  if (!row?.key || !/\.(mp4|mov|m4v|webm)$/i.test(row.key)) return null;
  return { key: row.key, bucket: row.bucket, title: row.title };
}

async function loadWords(sourceItemId: string): Promise<EditorWord[]> {
  const [t] = await db
    .select({ words: transcripts.words, segments: transcripts.segments })
    .from(transcripts)
    .where(eq(transcripts.productionItemId, sourceItemId))
    .limit(1);
  if (!t) return [];
  return resolveTranscriptWords({ words: t.words, segments: t.segments ?? [] }).words;
}

/**
 * The cover photo for a video: a founder photo the team uploaded (gold —
 * always first), else the AI's pick from its frames. When the
 * frames can't come (no filmstrip pending, none picked — the job failed or
 * the video has no archive), the YouTube thumbnail: text baked in, but a
 * real photo of the founder beats an empty slide. While the filmstrip is
 * still being made, null — the editor fills it the moment it lands.
 */
export async function coverPhotoFor(sourceItemId: string): Promise<DesignImageSource | null> {
  const founder = await founderPhotoFor(sourceItemId);
  if (founder) return founder;
  const pick = await pickedFrame(sourceItemId);
  if (pick?.src) return pick.src;
  const { pending } = await listFrames(sourceItemId);
  if (pending) return null;
  return (await youtubeThumbnailFor(sourceItemId))?.src ?? null;
}

export async function currentDmKeyword(itemId: string): Promise<string | null> {
  const [row] = await db.select({ slug: productionItems.shortLinkSlug, brand: productionItems.brand }).from(productionItems).where(eq(productionItems.id, itemId)).limit(1);
  // The word people comment ("ideavault"), not a Rebrandly slashtag ("mfm-ideavault").
  return commentKeywordFor(row?.brand, row?.slug);
}

/** The channel row on video slides: the brand's YouTube account. */
async function loadChannel(itemId: string): Promise<DesignContext["channel"]> {
  const fallback = { name: "Starter Story", subscribers: "" };
  const [item] = await db.select({ brand: productionItems.brand }).from(productionItems).where(eq(productionItems.id, itemId)).limit(1);
  if (!item?.brand) return fallback;
  const [acct] = await db
    .select({ displayName: accounts.displayName, handle: accounts.handle, followerCount: accounts.followerCount, label: brands.label })
    .from(accounts)
    .innerJoin(brands, eq(brands.id, accounts.brandId))
    .where(and(eq(brands.slug, item.brand), eq(accounts.platform, "youtube")))
    .orderBy(desc(accounts.followerCount))
    .limit(1);
  if (!acct) return fallback;
  const n = acct.followerCount ?? 0;
  const subs = n >= 1_000_000 ? `${(n / 1_000_000).toFixed(n % 1_000_000 < 50_000 ? 0 : 1)}M subscribers` : n >= 1000 ? `${Math.round(n / 1000)}K subscribers` : n > 0 ? `${n} subscribers` : "";
  return { name: acct.displayName ?? acct.label ?? acct.handle ?? fallback.name, subscribers: subs };
}

export async function loadItem(id: string) {
  const [row] = await db
    .select({
      id: productionItems.id,
      title: productionItems.title,
      brand: productionItems.brand,
      format: productionItems.format,
      status: productionItems.status,
      postType: productionItems.postType,
      pillarContentItemId: productionItems.pillarContentItemId,
      angle: productionItems.angle,
      createdVia: productionItems.createdVia,
    })
    .from(productionItems)
    .where(eq(productionItems.id, id))
    .limit(1);
  if (!row) throw new DesignItemNotFoundError();
  const sourceItemId = row.pillarContentItemId ?? row.id;
  const [source] = await db.select({ title: productionItems.title }).from(productionItems).where(eq(productionItems.id, sourceItemId)).limit(1);
  const [format] = row.format
    ? await db.select({ id: formats.id }).from(formats).where(and(eq(formats.brand, row.brand ?? "starter-story"), eq(formats.name, row.format))).limit(1)
    : [];
  return {
    id: row.id,
    title: row.title,
    brand: row.brand ?? "starter-story",
    format: row.format,
    formatId: format?.id ?? null,
    status: row.status,
    postType: row.postType,
    sourceItemId,
    sourceTitle: source?.title ?? null,
    /** The New menu's Angle: the first draft is steered by it. For a
     *  roundup it is the TOPIC the videos are picked by. */
    angle: row.angle,
    /** A roundup (New → Roundup): no pillar video; drafted from many. */
    roundup: row.createdVia === ROUNDUP_CREATED_VIA,
  };
}

async function selectDesign(productionItemId: string) {
  const [row] = await db
    .select({ id: designDocs.id, revision: designDocs.revision, doc: designDocs.doc, brief: designDocs.brief, briefInstruction: designDocs.briefInstruction })
    .from(designDocs)
    .where(eq(designDocs.productionItemId, productionItemId))
    .limit(1);
  if (!row) return null;
  const parsed = parseDesignDoc(row.doc);
  if (!parsed.ok) throw new Error(`Stored design ${row.id} is invalid: ${parsed.error}`);
  return { id: row.id, revision: row.revision, doc: parsed.doc, brief: (row.brief as unknown as DesignFill | null) ?? null, briefInstruction: row.briefInstruction };
}

async function finishSession(item: Awaited<ReturnType<typeof loadItem>>, design: NonNullable<Awaited<ReturnType<typeof selectDesign>>>): Promise<DesignEditorSession> {
  const imageUrls = await resolveImageUrls(design.doc);
  const [render] = await db.select().from(designRenders).where(eq(designRenders.designDocId, design.id)).orderBy(desc(designRenders.createdAt)).limit(1);
  const source = await loadSource(item.sourceItemId);
  const thumb = await youtubeThumbnailFor(item.sourceItemId);
  return {
    item,
    design,
    imageUrls,
    images: dedupeImages([...(await sourceImageCandidates(item.sourceItemId)), ...(thumb ? [thumb] : []), ...(await listBrandLogos(item.brand))]),
    frames: await listFrames(item.sourceItemId),
    photos: await listPhotos(item.sourceItemId),
    thumbnail: thumb,
    post: { productionItemId: item.id, postType: item.postType, state: "ready" },
    source: source ? { ...source, videoUrl: await getPresignedGetUrl(source.key, 4 * 3600, { bucket: source.bucket ?? undefined }) } : null,
    words: await loadWords(item.sourceItemId),
    channels: await loadBrandChannels(item.brand),
    dmKeyword: await currentDmKeyword(item.id),
    latestRender: render ? toDesignRenderStatus(render) : null,
  };
}

function dedupeImages(list: ImageCandidate[]): ImageCandidate[] {
  const seen = new Set<string>();
  return list.filter((c) => {
    const k = JSON.stringify(c.src);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export async function resolveImageUrls(doc: DesignDoc): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const page of doc.pages) {
    for (const el of page.elements) {
      if (el.type === "image") out[el.id] = await previewUrlFor(el.src);
    }
  }
  return out;
}
