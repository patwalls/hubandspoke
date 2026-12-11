/**
 * Test fixture factories for integration tests. Insert rows into the dev
 * Postgres (DATABASE_URL from .env.local — typically `hubandspoke_development`)
 * and auto-clean them in `afterEach` so suites don't leak state.
 *
 * Usage:
 *   ```ts
 *   import { describe, it, expect } from "vitest";
 *   import { createTestFormat, createTestProductionItem } from "@/test/factories";
 *
 *   describe("my feature", () => {
 *     it("does the thing", async () => {
 *       const format = await createTestFormat({ labelsAsOriginal: true });
 *       const item = await createTestProductionItem({ format: format.name });
 *       // ... assertions
 *       // No cleanup needed — `afterEach` deletes both rows.
 *     });
 *   });
 *   ```
 *
 * Importing this module registers an `afterEach` hook automatically. That
 * works because vitest's lifecycle hooks are scoped to the importing test
 * file; importing the factory in two files installs two independent hooks
 * (each cleaning only what THAT file created). No global state collision.
 *
 * Cleanup is LIFO with best-effort deletes — a failing teardown logs but
 * never blocks subsequent cleanup. FK relationships are handled by the
 * schema's `ON DELETE SET NULL` defaults (pillarContentItemId,
 * parentFormatId) so order rarely matters.
 *
 * For tests that need a unique user/account FK, this module dynamically
 * pulls the first admin user + an active starter-story X account at
 * suite-start time and caches the IDs. Override by passing
 * `editorUserId` / `accountId` directly when the test cares.
 */
import { afterEach } from "vitest";
import { and, asc, eq, isNotNull, isNull } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { createDefaultDoc, type ClipEditDoc } from "@/lib/clip-editor/doc";
import { DESIGN_DOC_VERSION, type DesignDoc } from "@/lib/design-editor/doc";
import {
  accounts,
  brandWatermarks,
  apiKeys,
  apiRequests,
  brands,
  clipEdits,
  clipIdeaRuns,
  clipIdeas,
  clipRenders,
  clipSections,
  contentComments,
  contentDrafts,
  contentEvents,
  descriptLayoutPacks,
  designDocs,
  designFrames,
  designPhotos,
  designRenders,
  formats,
  formatChannels,
  formatTriggerSources,
  productionItems,
  productionItemMedia,
  users,
  type ContentDraftContent,
  transcripts,
} from "@/lib/db/schema";

type CleanupTable =
  | "productionItems"
  | "formats"
  | "descriptLayoutPacks"
  | "formatChannels"
  | "formatTriggerSources"
  | "clipIdeas"
  | "accounts"
  | "brandWatermarks"
  | "productionItemMedia"
  | "contentDrafts"
  | "apiKeys"
  | "users";
const created: Array<{ table: CleanupTable; id: string }> = [];

afterEach(async () => {
  // LIFO so children are deleted before parents. ON DELETE SET NULL on the
  // self-referential FKs covers stray references; this loop just keeps the
  // test DB tidy.
  while (created.length > 0) {
    const row = created.pop()!;
    try {
      if (row.table === "productionItems") {
        await db
          .delete(productionItems)
          .where(eq(productionItems.id, row.id));
      } else if (row.table === "formats") {
        await db.delete(formats).where(eq(formats.id, row.id));
      } else if (row.table === "descriptLayoutPacks") {
        await db
          .delete(descriptLayoutPacks)
          .where(eq(descriptLayoutPacks.id, row.id));
      } else if (row.table === "formatChannels") {
        await db.delete(formatChannels).where(eq(formatChannels.id, row.id));
      } else if (row.table === "formatTriggerSources") {
        await db
          .delete(formatTriggerSources)
          .where(eq(formatTriggerSources.id, row.id));
      } else if (row.table === "clipIdeas") {
        await db.delete(clipIdeas).where(eq(clipIdeas.id, row.id));
      } else if (row.table === "accounts") {
        await db.delete(accounts).where(eq(accounts.id, row.id));
      } else if (row.table === "brandWatermarks") {
        await db.delete(brandWatermarks).where(eq(brandWatermarks.id, row.id));
      } else if (row.table === "productionItemMedia") {
        await db
          .delete(productionItemMedia)
          .where(eq(productionItemMedia.id, row.id));
      } else if (row.table === "contentDrafts") {
        await db.delete(contentDrafts).where(eq(contentDrafts.id, row.id));
      } else if (row.table === "apiKeys") {
        await db.delete(apiRequests).where(eq(apiRequests.apiKeyId, row.id));
        await db.delete(apiKeys).where(eq(apiKeys.id, row.id));
      } else if (row.table === "users") {
        await db.delete(apiRequests).where(eq(apiRequests.userId, row.id));
        await db.delete(users).where(eq(users.id, row.id));
      }
    } catch (err) {
      console.error(
        `[test:cleanup] failed to delete ${row.table}/${row.id}:`,
        err,
      );
    }
  }
});

function trackCleanup(table: CleanupTable, id: string): void {
  created.push({ table, id });
}

function randomSuffix(): string {
  return `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
}

let cachedTestUserId: string | null = null;
let cachedTestAccountId: string | null = null;

/**
 * Returns the user id every test should attach as editor when it doesn't
 * care about user identity. Caches across the whole suite. Falls back to
 * the oldest user in the DB; throws if the table is empty.
 */
export async function getTestUserId(): Promise<string> {
  if (cachedTestUserId) return cachedTestUserId;
  const [row] = await db
    .select({ id: users.id })
    .from(users)
    .orderBy(asc(users.createdAt))
    .limit(1);
  if (!row) {
    throw new Error(
      "No users in DB — seed one with `node --env-file=.env.local scripts/seed-user.mjs e2e@local.test change-me-locally 'E2E Test'`",
    );
  }
  cachedTestUserId = row.id;
  return row.id;
}

/**
 * Returns an account id that satisfies the production_items.account_id FK
 * for the given (brand, platform). Caches the first match per call combo.
 * If no matching account exists in dev, throws with a clear message — the
 * test author should either seed one or pass `accountId` explicitly.
 */
export async function getTestAccountId(opts: {
  brand?: string;
  platform?: string;
} = {}): Promise<string> {
  const brandSlug = opts.brand ?? "starter-story";
  const platform = opts.platform ?? "x";
  if (cachedTestAccountId && brandSlug === "starter-story" && platform === "x") {
    return cachedTestAccountId;
  }
  const [row] = await db
    .select({ id: accounts.id })
    .from(accounts)
    .innerJoin(brands, eq(brands.id, accounts.brandId))
    .where(
      and(
        eq(brands.slug, brandSlug),
        eq(accounts.platform, platform),
        isNull(accounts.deletedAt),
      ),
    )
    .orderBy(asc(accounts.createdAt))
    .limit(1);
  if (!row) {
    throw new Error(
      `No ${brandSlug}/${platform} account in DB — seed one or pass accountId directly`,
    );
  }
  if (brandSlug === "starter-story" && platform === "x") {
    cachedTestAccountId = row.id;
  }
  return row.id;
}

export interface CreateTestUserOptions {
  role?: "admin" | "creator";
  /** Brand slugs (resolved to `brand_ids` UUIDs) this user can edit. */
  brands?: string[];
  /** Create the user already deactivated. */
  deactivated?: boolean;
  /** Any non-null value marks an invited user (notifications email them). */
  passwordHash?: string | null;
}

/**
 * Insert a throwaway `users` row (no password — can't sign in). Defaults to a
 * creator with no brands. Auto-cleans in afterEach.
 */
export async function createTestUser(
  opts: CreateTestUserOptions = {},
): Promise<typeof users.$inferSelect> {
  const slugs = opts.brands ?? [];
  const brandRows = slugs.length
    ? await db.select({ id: brands.id, slug: brands.slug }).from(brands)
    : [];
  const brandIds = slugs.map((slug) => {
    const row = brandRows.find((b) => b.slug === slug);
    if (!row) throw new Error(`No brand '${slug}' in DB — seed it or pick another`);
    return row.id;
  });
  const [row] = await db
    .insert(users)
    .values({
      email: `test-${randomSuffix()}@local.test`,
      role: opts.role ?? "creator",
      brandIds,
      deactivatedAt: opts.deactivated ? new Date() : null,
      passwordHash: opts.passwordHash ?? null,
    })
    .returning();
  trackCleanup("users", row.id);
  return row;
}

export interface CreateTestAccountOptions {
  /** Page URL; the Facebook sync requires one. */
  url?: string | null;
  brand?: string;
  platform?: string;
  handle?: string;
  /** Zernio ConnectedAccount id — set for tests that need a TikTok account
   *  "connected" for draft posting. */
  zernioAccountId?: string | null;
  /** Sprout Social customer_profile_id — set for sprout-metrics-sync tests. */
  sproutCustomerProfileId?: string | null;
  isActive?: boolean;
  /** Set to simulate an account deleted from the brand's account list. */
  deletedAt?: Date | null;
  typefullySocialSetId?: number | null;
  lastRefreshError?: string | null;
  lastContentSyncError?: string | null;
}

/**
 * Insert a disposable `accounts` row so a test owns a fully-controlled set of
 * production items (the shared starter-story/x account from getTestAccountId
 * carries real data that would pollute candidate-gate assertions). Auto-cleans
 * in afterEach — delete the items it owns first (LIFO handles this when items
 * are created after the account).
 */
export async function createTestAccount(
  opts: CreateTestAccountOptions = {},
): Promise<typeof accounts.$inferSelect> {
  const brandSlug = opts.brand ?? "starter-story";
  const [brand] = await db
    .select({ id: brands.id })
    .from(brands)
    .where(eq(brands.slug, brandSlug))
    .limit(1);
  if (!brand) {
    throw new Error(`No brand '${brandSlug}' in DB — seed brands first`);
  }
  const [row] = await db
    .insert(accounts)
    .values({
      url: opts.url ?? null,
      brandId: brand.id,
      platform: opts.platform ?? "x",
      handle: opts.handle ?? `vitest-acct-${randomSuffix()}`,
      zernioAccountId: opts.zernioAccountId ?? null,
      sproutCustomerProfileId: opts.sproutCustomerProfileId ?? null,
      typefullySocialSetId: opts.typefullySocialSetId ?? null,
      isActive: opts.isActive ?? true,
      deletedAt: opts.deletedAt ?? null,
      lastRefreshError: opts.lastRefreshError ?? null,
      lastContentSyncError: opts.lastContentSyncError ?? null,
    })
    .returning();
  trackCleanup("accounts", row.id);
  return row;
}

/** A Brand assets watermark row (no S3 object is made). Auto-cleaned. */
export async function createTestWatermark(opts: {
  brand?: string;
  fileName?: string;
  s3Key?: string;
  sizeBytes?: number | null;
} = {}): Promise<typeof brandWatermarks.$inferSelect> {
  const [brand] = await db
    .select({ id: brands.id })
    .from(brands)
    .where(eq(brands.slug, opts.brand ?? "starter-story"))
    .limit(1);
  if (!brand) throw new Error(`No brand '${opts.brand}' in DB — seed brands first`);
  const [row] = await db
    .insert(brandWatermarks)
    .values({
      brandId: brand.id,
      fileName: opts.fileName ?? `vitest-${randomSuffix()}.zip`,
      s3Key: opts.s3Key ?? `vitest/brand-watermarks/${randomSuffix()}.zip`,
      sizeBytes: opts.sizeBytes ?? 1234,
    })
    .returning();
  trackCleanup("brandWatermarks", row.id);
  return row;
}

/** Register a row this test made some other way (e.g. by the code under test) for cleanup. */
export function cleanupWatermarkLater(id: string): void {
  trackCleanup("brandWatermarks", id);
}

export interface CreateTestMediaOptions {
  productionItemId: string;
  index?: number;
  kind?: string;
  s3Bucket?: string;
  s3Key?: string;
  contentType?: string;
  sizeBytes?: number | null;
  posterS3Key?: string | null;
  /** Origin marker — null = manual upload, a Descript prefix = clean export,
   *  a tiktokcdn URL = watermarked download. Drives clean-media classification. */
  sourceUrl?: string | null;
}

/**
 * Insert a `production_item_media` row (one carousel slide). Auto-cleans in
 * afterEach (and the FK cascade from the owning item covers it too). Defaults
 * to a single video slide at index 0.
 */
export async function createTestMedia(
  opts: CreateTestMediaOptions,
): Promise<typeof productionItemMedia.$inferSelect> {
  const [row] = await db
    .insert(productionItemMedia)
    .values({
      productionItemId: opts.productionItemId,
      index: opts.index ?? 0,
      kind: opts.kind ?? "video",
      s3Bucket: opts.s3Bucket ?? "vitest-bucket",
      s3Key: opts.s3Key ?? `vitest/${randomSuffix()}.mp4`,
      contentType: opts.contentType ?? "video/mp4",
      sizeBytes: opts.sizeBytes ?? 1024 * 1024,
      posterS3Key: opts.posterS3Key ?? null,
      sourceUrl: opts.sourceUrl ?? null,
    })
    .returning();
  trackCleanup("productionItemMedia", row.id);
  return row;
}

/**
 * Insert a `transcripts` row for an item from timed lines. Cleaned up by
 * the FK cascade when the owning item is deleted — no tracking needed.
 */
export async function createTestTranscript(opts: {
  productionItemId: string;
  segments: Array<{ startSec: number; endSec: number; text: string }>;
  /** Word timings (a Whisper row). Omit for a caption-scrape-shaped row. */
  words?: Array<{ word: string; startSec: number; endSec: number }>;
  source?: string;
}): Promise<typeof transcripts.$inferSelect> {
  const [row] = await db
    .insert(transcripts)
    .values({
      productionItemId: opts.productionItemId,
      ...(opts.source ? { source: opts.source } : {}),
      segments: opts.segments,
      words: opts.words ?? null,
      fullText: opts.segments.map((s) => s.text).join(" "),
      durationSec: String(opts.segments.at(-1)?.endSec ?? 0),
    })
    .returning();
  return row;
}

export interface CreateTestContentDraftOptions {
  productionItemId: string;
  content?: ContentDraftContent;
  version?: number;
  isCurrent?: boolean;
  /** "draft-algo:…" for an AI draft, "user:edit" for an editor's save. */
  generatedBy?: string;
}

/**
 * Insert a `content_drafts` row (the current draft by default). Auto-cleans in
 * afterEach. Pass `content: { caption: "…" }` for TikTok tests.
 */
export async function createTestContentDraft(
  opts: CreateTestContentDraftOptions,
): Promise<typeof contentDrafts.$inferSelect> {
  const [row] = await db
    .insert(contentDrafts)
    .values({
      productionItemId: opts.productionItemId,
      version: opts.version ?? 1,
      isCurrent: opts.isCurrent ?? true,
      content: opts.content ?? {},
      fieldSchemaSnapshot: { version: 1, fields: [] },
      generatedBy: opts.generatedBy ?? "vitest",
    })
    .returning();
  trackCleanup("contentDrafts", row.id);
  return row;
}

export interface CreateTestFormatOptions {
  brand?: string;
  name?: string;
  isClippableFormat?: boolean;
  labelsAsOriginal?: boolean;
  parentFormatId?: string | null;
  instructions?: string | null;
  viewThreshold?: number | null;
  descriptLayoutPackId?: string | null;
  ctaStrategy?: string | null;
  ctaFixedUrl?: string | null;
  /** A stored design template — the design editor can draft this format. */
  designTemplate?: (typeof formats.$inferInsert)["designTemplate"];
  /** Stored "what editors keep changing" rules (format-editor-rules job). */
  editorRules?: (typeof formats.$inferInsert)["editorRules"];
  clipPostSkillCheck?: (typeof formats.$inferInsert)["clipPostSkillCheck"];
  createdAt?: Date;
}

/**
 * Insert a `clip_idea_runs` row (one pass-2 run of the hook writer for a
 * pillar + format). Cascade-deleted with its pillar or format, so no cleanup
 * entry. Pass `agentErrorReasons` for sections the writer gave up on;
 * `cleanSkips` for honest eligible:false judgments.
 */
export async function createTestClipIdeaRun(opts: {
  pillarId: string;
  formatId: string;
  formatName: string;
  ideasCreated?: number;
  cleanSkips?: number;
  agentErrorReasons?: string[];
  createdAt?: Date;
}): Promise<typeof clipIdeaRuns.$inferSelect> {
  const errors = opts.agentErrorReasons ?? [];
  const skips = [
    ...Array.from({ length: opts.cleanSkips ?? 0 }, (_, i) => ({
      sectionId: randomUUID(),
      topic: `vitest clean skip ${i}`,
      reason: "No tools or working practices are named in this section.",
      agentError: false,
    })),
    ...errors.map((reason, i) => ({
      sectionId: randomUUID(),
      topic: `vitest agent error ${i}`,
      reason,
      agentError: true,
    })),
  ];
  const [row] = await db
    .insert(clipIdeaRuns)
    .values({
      pillarId: opts.pillarId,
      formatId: opts.formatId,
      formatName: opts.formatName,
      sectionsConsidered: skips.length + (opts.ideasCreated ?? 0),
      ideasCreated: opts.ideasCreated ?? 0,
      agentErrors: errors.length,
      skips,
      ...(opts.createdAt ? { createdAt: opts.createdAt } : {}),
    })
    .returning();
  return row;
}

/**
 * Insert a `formats` row with sensible defaults. Auto-cleans in afterEach.
 * Names are randomized so re-running the same test doesn't trip the
 * brand+lower(name) unique index.
 */
export async function createTestFormat(
  opts: CreateTestFormatOptions = {},
): Promise<typeof formats.$inferSelect> {
  const name = opts.name ?? `vitest-format-${randomSuffix()}`;
  const [row] = await db
    .insert(formats)
    .values({
      name,
      brand: opts.brand ?? "starter-story",
      isClippableFormat: opts.isClippableFormat ?? false,
      labelsAsOriginal: opts.labelsAsOriginal ?? false,
      parentFormatId: opts.parentFormatId ?? null,
      instructions: opts.instructions ?? null,
      viewThreshold: opts.viewThreshold ?? null,
      descriptLayoutPackId: opts.descriptLayoutPackId ?? null,
      ctaStrategy: opts.ctaStrategy ?? null,
      ctaFixedUrl: opts.ctaFixedUrl ?? null,
      designTemplate: opts.designTemplate ?? null,
      editorRules: opts.editorRules ?? null,
      clipPostSkillCheck: opts.clipPostSkillCheck ?? null,
      ...(opts.createdAt ? { createdAt: opts.createdAt } : {}),
    })
    .returning();
  trackCleanup("formats", row.id);
  return row;
}

/**
 * Insert a `descript_layout_packs` registry row. Auto-cleans in afterEach.
 * descriptId is randomized — registry uniqueness is on descript_id.
 */
export async function createTestLayoutPack(
  opts: { name?: string; pageUrl?: string | null } = {},
): Promise<typeof descriptLayoutPacks.$inferSelect> {
  const [row] = await db
    .insert(descriptLayoutPacks)
    .values({
      name: opts.name ?? `vitest-pack-${randomSuffix()}`,
      descriptId: randomUUID(),
      pageUrl: opts.pageUrl ?? null,
      descriptAccount: "hubspot",
    })
    .returning();
  trackCleanup("descriptLayoutPacks", row.id);
  return row;
}

/**
 * Attach a publishing/source channel to a format. Both auto-creation paths
 * (threshold sweep + clip-idea routing) treat a derivative format's DIRECT
 * PARENT's channels as the set of eligible source (account, post_type) pairs,
 * so tests that exercise account-aware routing add the channel to the PARENT.
 */
export async function createTestFormatChannel(opts: {
  formatId: string;
  accountId: string;
  postType?: string | null;
  /** When the wire was made. Routing checks (drought watch) compare it to
   *  the writer's run, so a wire "made now" postdates any past run. */
  createdAt?: Date;
}): Promise<typeof formatChannels.$inferSelect> {
  const [row] = await db
    .insert(formatChannels)
    .values({
      formatId: opts.formatId,
      accountId: opts.accountId,
      postType: opts.postType ?? null,
      ...(opts.createdAt ? { createdAt: opts.createdAt } : {}),
    })
    .returning();
  trackCleanup("formatChannels", row.id);
  return row;
}

/**
 * Register a source account as a trigger source for a ROOT format. Root
 * (no-parent) formats route via `format_trigger_sources` in both the
 * threshold sweep and clip-idea routing.
 */
export async function createTestFormatTriggerSource(opts: {
  formatId: string;
  sourceAccountId: string;
}): Promise<typeof formatTriggerSources.$inferSelect> {
  const [row] = await db
    .insert(formatTriggerSources)
    .values({
      formatId: opts.formatId,
      sourceAccountId: opts.sourceAccountId,
    })
    .returning();
  trackCleanup("formatTriggerSources", row.id);
  return row;
}

export interface CreateTestProductionItemOptions {
  /** e.g. "sync:account-content" for a row the account sync discovered. */
  createdVia?: string | null;
  /** "Why it won" note (whats-working M2). */
  winNote?: typeof productionItems.$inferInsert["winNote"];
  brand?: string;
  title?: string;
  status?: string;
  format?: string | null;
  sourceType?: "original" | "repost" | "cross_post" | "repurposed";
  pillarContentItemId?: string | null;
  sourceClipIdeaId?: string | null;
  repostedFromItemId?: string | null;
  postType?: string | null;
  accountId?: string | null;
  platform?: string[];
  /** null = unassigned. Omitted = the default test user. */
  editorUserId?: string | null;
  publishedAt?: Date | null;
  /** date-only column; defaults to the calendar date of publishedAt. */
  publishedDate?: string | null;
  publishedLink?: string | null;
  platformContentId?: string | null;
  thumbnail?: string | null;
  hook?: string | null;
  /** Scheduled-status reconciliation fields. */
  scheduledAt?: Date | null;
  expectedPublishAt?: Date | null;
  scheduleNeedsAttentionAt?: Date | null;
  scheduledNoDate?: boolean | null;
  views?: number;
  likes?: number | null;
  viewsEstimated?: boolean;
  viewsSource?: string | null;
  descriptProjectId?: string | null;
  descriptProjectUrl?: string | null;
  descriptCompositionId?: string | null;
  descriptSeedCompositionId?: string | null;
  mediaS3Bucket?: string | null;
  mediaS3Key?: string | null;
  mediaContentType?: string | null;
  contentBody?: string | null;
  /** Byline (e.g. a newsletter issue's author, "Kevin at Futurepedia"). */
  authorDisplayName?: string | null;
  description?: string | null;
  youtubeUrl?: string | null;
  utmCampaign?: string | null;
  /** youtube_id has a unique index — factories randomize when set to "auto". */
  youtubeId?: string | null;
  youtubeDownloadAttempts?: number;
  /** Soft-delete marker — set to prove deleted rows are excluded. */
  deletedAt?: Date | null;
  /** Backdate the row (e.g. an Idea older than the queue's 30-day window). */
  createdAt?: Date;
  typefullyDraftId?: number | null;
  typefullyError?: string | null;
}

/**
 * Insert a `production_items` row with sensible defaults. Auto-cleans in
 * afterEach. Defaults to a Published x-post `original` row on
 * @starter_story; override anything the test cares about.
 *
 * Titles are randomized so concurrent tests don't trip dedup on
 * platformContentId (which we leave null; unique index is partial).
 */
export async function createTestProductionItem(
  opts: CreateTestProductionItemOptions = {},
): Promise<typeof productionItems.$inferSelect> {
  const userId =
    opts.editorUserId === undefined ? await getTestUserId() : opts.editorUserId;
  const accountId =
    opts.accountId === undefined
      ? await getTestAccountId({ brand: opts.brand ?? "starter-story" })
      : opts.accountId;
  const publishedAt =
    opts.publishedAt === undefined ? new Date() : opts.publishedAt;
  const publishedDate =
    opts.publishedDate !== undefined
      ? opts.publishedDate
      : publishedAt
        ? publishedAt.toISOString().slice(0, 10)
        : null;
  const [row] = await db
    .insert(productionItems)
    .values({
      title: opts.title ?? `vitest-item-${randomSuffix()}`,
      brand: opts.brand ?? "starter-story",
      status: opts.status ?? "Published",
      sourceType: opts.sourceType ?? "original",
      format: opts.format ?? null,
      pillarContentItemId: opts.pillarContentItemId ?? null,
      sourceClipIdeaId: opts.sourceClipIdeaId ?? null,
      repostedFromItemId: opts.repostedFromItemId ?? null,
      postType: opts.postType ?? "x",
      accountId,
      platform: opts.platform ?? ["X"],
      publishedAt,
      publishedDate,
      publishedLink: opts.publishedLink ?? null,
      platformContentId: opts.platformContentId ?? null,
      thumbnail: opts.thumbnail ?? null,
      hook: opts.hook ?? null,
      scheduledAt: opts.scheduledAt ?? null,
      expectedPublishAt: opts.expectedPublishAt ?? null,
      scheduleNeedsAttentionAt: opts.scheduleNeedsAttentionAt ?? null,
      scheduledNoDate: opts.scheduledNoDate ?? false,
      editorUserId: userId,
      views: opts.views ?? 0,
      likes: opts.likes ?? null,
      viewsEstimated: opts.viewsEstimated ?? false,
      viewsSource: opts.viewsSource ?? null,
      descriptProjectId: opts.descriptProjectId ?? null,
      descriptProjectUrl: opts.descriptProjectUrl ?? null,
      descriptCompositionId: opts.descriptCompositionId ?? null,
      descriptSeedCompositionId: opts.descriptSeedCompositionId ?? null,
      mediaS3Bucket: opts.mediaS3Bucket ?? null,
      mediaS3Key: opts.mediaS3Key ?? null,
      mediaContentType: opts.mediaContentType ?? null,
      contentBody: opts.contentBody ?? null,
      authorDisplayName: opts.authorDisplayName ?? null,
      description: opts.description ?? null,
      youtubeUrl: opts.youtubeUrl ?? null,
      utmCampaign: opts.utmCampaign ?? null,
      youtubeId:
        opts.youtubeId === "auto" ? `vitest-${randomSuffix()}` : (opts.youtubeId ?? null),
      youtubeDownloadAttempts: opts.youtubeDownloadAttempts ?? 0,
      deletedAt: opts.deletedAt ?? null,
      createdVia: opts.createdVia ?? null,
      winNote: opts.winNote ?? null,
      typefullyDraftId: opts.typefullyDraftId ?? null,
      typefullyError: opts.typefullyError ?? null,
      ...(opts.createdAt ? { createdAt: opts.createdAt } : {}),
    })
    .returning();
  trackCleanup("productionItems", row.id);
  return row;
}

export interface CreateTestClipIdeaOptions {
  sourceProductionItemId: string;
  hook?: string;
  angle?: string;
  rationale?: string;
  startSec?: number;
  endSec?: number;
  status?: string;
  estimatedViews?: number;
  /** Name-string link to a format (brand derived via the source item). */
  targetFormat?: string | null;
  acceptedTargetFormat?: string | null;
  /** The pass-1 section the idea was written from. */
  clipSectionId?: string | null;
  /** Generation run; ideas sharing one form a batch. Default: a fresh one. */
  batchId?: string;
  createdAt?: Date;
}

/**
 * Insert a `clip_ideas` row tied to an existing production item. Auto-
 * cleans in afterEach. Used by tests that need to exercise the clip-
 * triage flow without firing the LLM.
 */
export async function createTestClipIdea(
  opts: CreateTestClipIdeaOptions,
): Promise<typeof clipIdeas.$inferSelect> {
  const [row] = await db
    .insert(clipIdeas)
    .values({
      sourceProductionItemId: opts.sourceProductionItemId,
      batchId: opts.batchId ?? randomUUID(),
      ...(opts.createdAt ? { createdAt: opts.createdAt } : {}),
      startSec: String(opts.startSec ?? 0),
      endSec: String(opts.endSec ?? 30),
      hook: opts.hook ?? "vitest clip hook",
      angle: opts.angle ?? "vitest angle",
      rationale: opts.rationale ?? "vitest rationale",
      generatedBy: "vitest",
      promptVersion: 1,
      modelUsage: {},
      status: opts.status ?? "suggested",
      estimatedViews: opts.estimatedViews ?? null,
      targetFormat: opts.targetFormat ?? null,
      acceptedTargetFormat: opts.acceptedTargetFormat ?? null,
      clipSectionId: opts.clipSectionId ?? null,
    })
    .returning();
  trackCleanup("clipIdeas", row.id);
  return row;
}

/**
 * Insert a live `clip_sections` row (pass-1 output). No cleanup tracking —
 * it cascade-deletes with its pillar.
 */
export async function createTestClipSection(opts: {
  pillarId: string;
  createdAt?: Date;
  supportingMoments?: (typeof clipSections.$inferInsert)["supportingMoments"];
  killedAt?: Date;
  /** Section-picker version; the column default (1) is pre-stitching. */
  promptVersion?: number;
  startSec?: number;
  endSec?: number;
}): Promise<typeof clipSections.$inferSelect> {
  const [row] = await db
    .insert(clipSections)
    .values({
      pillarId: opts.pillarId,
      batchId: randomUUID(),
      startSec: String(opts.startSec ?? 0),
      endSec: String(opts.endSec ?? 60),
      transcriptAnchorQuote: "vitest anchor quote with at least eight words in it",
      topic: "vitest topic",
      summary: "vitest summary",
      generatedBy: "vitest",
      supportingMoments: opts.supportingMoments ?? null,
      killedAt: opts.killedAt ?? null,
      ...(opts.promptVersion != null ? { promptVersion: opts.promptVersion } : {}),
      ...(opts.createdAt ? { createdAt: opts.createdAt } : {}),
    })
    .returning();
  return row;
}

/**
 * Test-only helper: returns true if any of the suite's fixtures are still
 * tracked (i.e. afterEach hasn't fired yet, or cleanup failed mid-loop).
 * Mostly useful for sanity-checking that cleanup actually ran.
 */
export function pendingCleanupCount(): number {
  return created.length;
}

// Re-export the table types so test files don't need a second drizzle
// import when they want to assert on column shapes.
export { formats, productionItems, clipIdeas, isNotNull };

export interface CreateTestClipEditOptions {
  clipIdeaId: string;
  doc?: ClipEditDoc;
  createdByUserId?: string | null;
  /** >1 = someone saved edits after the first draft. */
  revision?: number;
}

/**
 * Insert a `clip_edits` row (the in-app clip editor's document for one clip
 * idea). Not tracked for cleanup on its own: it cascades from its clip idea,
 * which IS tracked — and `clip_renders` cascade from it in turn.
 */
export async function createTestClipEdit(
  opts: CreateTestClipEditOptions,
): Promise<typeof clipEdits.$inferSelect> {
  const [row] = await db
    .insert(clipEdits)
    .values({
      clipIdeaId: opts.clipIdeaId,
      doc:
        opts.doc ??
        createDefaultDoc({ startSec: 0, endSec: 30, hook: "vitest clip hook" }),
      createdByUserId: opts.createdByUserId ?? null,
      ...(opts.revision != null ? { revision: opts.revision } : {}),
    })
    .returning();
  return row;
}

export interface CreateTestClipRenderOptions {
  clipEditId: string;
  productionItemId: string;
  doc?: ClipEditDoc;
  status?: string;
  outputS3Bucket?: string | null;
  outputS3Key?: string | null;
  durationSec?: string | null;
  requestedByUserId?: string | null;
  createdAt?: Date;
}

/**
 * Insert a `clip_renders` row (one export of a clip edit). Not tracked for
 * cleanup on its own — it cascades from its clip edit → clip idea (which IS
 * tracked). Defaults to a finished (`done`) render.
 */
export async function createTestClipRender(
  opts: CreateTestClipRenderOptions,
): Promise<typeof clipRenders.$inferSelect> {
  const [row] = await db
    .insert(clipRenders)
    .values({
      clipEditId: opts.clipEditId,
      productionItemId: opts.productionItemId,
      doc:
        opts.doc ??
        createDefaultDoc({ startSec: 0, endSec: 30, hook: "vitest clip hook" }),
      status: opts.status ?? "done",
      progress: 100,
      outputS3Bucket: opts.outputS3Bucket ?? "vitest-bucket",
      outputS3Key: opts.outputS3Key ?? `vitest/${randomSuffix()}.mp4`,
      durationSec: opts.durationSec ?? "30",
      requestedByUserId: opts.requestedByUserId ?? null,
      finishedAt: new Date(),
      ...(opts.createdAt ? { createdAt: opts.createdAt } : {}),
    })
    .returning();
  return row;
}

export interface CreateTestCommentOptions {
  contentItemId: string;
  body?: string;
  userId?: string | null;
  atSeconds?: number | null;
  createdAt?: Date;
}

/**
 * Insert a `content_comments` row (a comment, or a review note when
 * `atSeconds` is set). Not tracked for cleanup on its own — it cascades from
 * its production item.
 */
export async function createTestComment(
  opts: CreateTestCommentOptions,
): Promise<typeof contentComments.$inferSelect> {
  const [row] = await db
    .insert(contentComments)
    .values({
      contentItemId: opts.contentItemId,
      body: opts.body ?? "vitest note",
      userId: opts.userId ?? null,
      atSeconds: opts.atSeconds ?? null,
      ...(opts.createdAt ? { createdAt: opts.createdAt } : {}),
    })
    .returning();
  return row;
}

/** A minimal, schema-valid single-page design document for tests. */
export function minimalDesignDoc(): DesignDoc {
  return {
    version: DESIGN_DOC_VERSION,
    canvas: { width: 1080, height: 1080 },
    pages: [{ id: "p1", background: "#ffffff", elements: [] }],
    template: "vitest",
  };
}

export interface CreateTestDesignDocOptions {
  productionItemId: string;
  doc?: DesignDoc;
  /** The AI's untouched draft (design_docs.generated_doc). */
  generatedDoc?: DesignDoc | null;
  brief?: Record<string, unknown> | null;
  briefInstruction?: string | null;
  createdByUserId?: string | null;
}

/**
 * Insert a `design_docs` row (the in-app design editor's document for one
 * production item). Not tracked for cleanup on its own — it cascades from its
 * production item (which IS tracked), and `design_renders` cascade from it.
 */
export async function createTestDesignDoc(
  opts: CreateTestDesignDocOptions,
): Promise<typeof designDocs.$inferSelect> {
  const [row] = await db
    .insert(designDocs)
    .values({
      productionItemId: opts.productionItemId,
      doc: opts.doc ?? minimalDesignDoc(),
      generatedDoc: opts.generatedDoc ?? null,
      brief: opts.brief ?? null,
      briefInstruction: opts.briefInstruction ?? null,
      createdByUserId: opts.createdByUserId ?? null,
    })
    .returning();
  return row;
}

export interface CreateTestDesignRenderOptions {
  designDocId: string;
  productionItemId: string;
  doc?: DesignDoc;
  status?: string;
  outputKeys?: string[] | null;
}

/**
 * Insert a `design_renders` row (one export of a design). Not tracked for
 * cleanup on its own — it cascades from its design doc / production item.
 * Defaults to a finished (`done`) render with a couple of slide keys.
 */
export async function createTestDesignRender(
  opts: CreateTestDesignRenderOptions,
): Promise<typeof designRenders.$inferSelect> {
  const [row] = await db
    .insert(designRenders)
    .values({
      designDocId: opts.designDocId,
      productionItemId: opts.productionItemId,
      doc: opts.doc ?? minimalDesignDoc(),
      status: opts.status ?? "done",
      progress: 100,
      outputKeys:
        opts.outputKeys ?? [`vitest/${randomSuffix()}-1.png`, `vitest/${randomSuffix()}-2.png`],
      finishedAt: new Date(),
    })
    .returning();
  return row;
}

/**
 * A picture in a source video's design library (`design_photos`). Cleaned
 * up by the FK cascade from the owning item.
 */
export async function createTestDesignPhoto(opts: { productionItemId: string; kind?: "upload" | "cutout" | "screen" | "enhanced"; sourceKey?: string | null; s3Key?: string; createdAt?: Date }): Promise<typeof designPhotos.$inferSelect> {
  const [row] = await db
    .insert(designPhotos)
    .values({
      productionItemId: opts.productionItemId,
      kind: opts.kind ?? "upload",
      label: "vitest photo",
      s3Bucket: "vitest-bucket",
      s3Key: opts.s3Key ?? `vitest/photo-${randomSuffix()}.jpg`,
      sourceKey: opts.sourceKey ?? null,
      ...(opts.createdAt ? { createdAt: opts.createdAt } : {}),
    })
    .returning();
  return row;
}

/**
 * A still of a source video (`design_frames`), done by default. Cleaned up
 * by the FK cascade from the owning item.
 */
export async function createTestDesignFrame(opts: { productionItemId: string; sec?: number; isPick?: boolean; s3Key?: string }): Promise<typeof designFrames.$inferSelect> {
  const [row] = await db
    .insert(designFrames)
    .values({
      productionItemId: opts.productionItemId,
      sec: String(opts.sec ?? 10),
      status: "done",
      s3Bucket: "vitest-bucket",
      s3Key: opts.s3Key ?? `vitest/frame-${randomSuffix()}.jpg`,
      isPick: opts.isPick ?? false,
    })
    .returning();
  return row;
}

/**
 * Insert an `api_keys` row for a user and return the plaintext key alongside
 * it (the only time it exists in clear). Auto-cleans the key and the
 * `api_requests` rows it produced.
 */
export async function createTestApiKey(opts: {
  userId: string;
  name?: string;
  revokedAt?: Date | null;
  expiresAt?: Date | null;
}): Promise<{ key: string; row: typeof apiKeys.$inferSelect }> {
  const { generateApiKeySecret, hashApiKey, displayPrefix } = await import("@/lib/api/keys");
  const key = generateApiKeySecret();
  const [row] = await db
    .insert(apiKeys)
    .values({
      userId: opts.userId,
      name: opts.name ?? `test-key-${randomSuffix()}`,
      keyPrefix: displayPrefix(key),
      keyHash: hashApiKey(key),
      revokedAt: opts.revokedAt ?? null,
      expiresAt: opts.expiresAt ?? null,
    })
    .returning();
  trackCleanup("apiKeys", row.id);
  return { key, row };
}

/**
 * A content_events row on a test item (cascade-deleted with the item, so no
 * cleanup tracking). Defaults to a `content_changed` edit made now.
 */
export async function createTestContentEvent(opts: {
  contentItemId: string;
  eventType?: string;
  payload?: Record<string, unknown>;
  createdAt?: Date;
  /** The person who made the change; omit for a system/algorithm event. */
  userId?: string | null;
}) {
  const [row] = await db
    .insert(contentEvents)
    .values({
      contentItemId: opts.contentItemId,
      userId: opts.userId ?? null,
      eventType: opts.eventType ?? "content_changed",
      payload: (opts.payload ?? { type: "content_changed", field: "title" }) as never,
      ...(opts.createdAt ? { createdAt: opts.createdAt } : {}),
    })
    .returning();
  return row;
}
