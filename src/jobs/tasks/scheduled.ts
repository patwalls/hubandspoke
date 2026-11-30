// Thin wrappers around the existing service functions, turned into
// graphile-worker tasks so they can be driven by the crontab in
// `src/jobs/crontab.ts`. Zero logic change — the point of Phase 2 is to move
// scheduling off Heroku Scheduler and onto the worker dyno we already run.

import { notNewsletter } from "@/lib/services/schedule-reconcile/scope";
import type { Task } from "graphile-worker";
import { syncFromNotion } from "@/lib/services/notion-sync";
import { syncPerformanceData } from "@/lib/services/performance-decay";
import { syncLinkMetrics } from "@/lib/services/link-metrics-sync";
import { runSproutMetricsSync } from "@/lib/services/sprout-metrics-sync";
import { sproutMetricsEnabled } from "@/lib/services/sprout-client";
import { runEvergreenScan } from "@/lib/services/evergreen-scan";
import { selectEnrichmentCandidates } from "@/lib/services/enrichment/orchestrator";
import { selectHookCandidates } from "@/lib/services/hook-extract/orchestrator";
import { selectHookFallbackCandidates } from "@/lib/services/hook-extract/fallback";
import { selectVisionCandidates } from "@/lib/services/hook-extract/vision";
import { selectDispatcherCandidates } from "@/lib/services/hook-extract/dispatcher";
import { selectExtractPosterCandidates } from "./extract-poster";
import type { ExtractPosterPayload } from "./extract-poster";
import { maybeAlertScCreditsExhausted } from "@/lib/services/sc-credits-watch";
import { maybeAlertDescriptCreditsExhausted } from "@/lib/services/descript-credits-watch";
import { maybeAlertYtArchiveBehind } from "@/lib/services/yt-archive-watch";
import { maybeAlertClipIdeaDrought } from "@/lib/services/clip-idea-drought-watch";
import { autoCloseDisabled, autoCloseUntouchedIdeas } from "@/lib/services/idea-auto-close";
import { refreshEditorRules } from "@/lib/services/draft-algorithm/editor-rules";
import { refreshWinNotes } from "@/lib/services/winners/why-it-won";
import { platformSupportsLatest } from "@/lib/services/account-content-sync";
import { getScorecardData } from "@/lib/services/scorecard";
import { getAiSpendSpikes, type AiSpendSpike } from "@/lib/services/ai-spend";
import { sendDailyScorecardEmail, sendMyWorkDigestEmail, sendWinnersEmail } from "@/lib/email";
import { buildWinnersEmail } from "@/lib/winners/email";
import { firstNameOf, loadWinnersEmailBrands, loadWinnersEmailRecipients } from "@/lib/services/winners/weekly-email";
import { appBaseUrl, loadMyWorkDigest } from "@/lib/my-work/queries";
import { isFeatureEnabled } from "@/lib/feature-flags";
import { db } from "@/lib/db";
import { accounts, productionItems, users } from "@/lib/db/schema";
import { and, eq, gte, inArray, isNotNull, isNull } from "drizzle-orm";
import {
  runScheduleReconcile,
  runScheduleNodateReconcile,
  runReadyToPublishReconcile,
  selectAccountsForScheduleSync,
  NODATE_ABANDON_HOURS,
} from "@/lib/services/schedule-reconcile/reconcile";
import type { EnrichItemPayload } from "./enrich-item";
import type { ExtractHookPayload } from "./extract-hook";
import type { HookFallbackPayload } from "./hook-fallback";
import type { VisionExtractPayload } from "./vision-extract";
import type { HookDispatchPayload } from "./hook-dispatch";
import type { AccountRefreshPayload } from "./account-refresh";
import type { AccountContentSyncPayload } from "./account-content-sync";

function timed(name: string, fn: () => Promise<unknown>): Task {
  return async (_payload, helpers) => {
    const start = Date.now();
    helpers.logger.info(`${name} start`);
    try {
      await fn();
      helpers.logger.info(`${name} ok (${Date.now() - start}ms)`);
    } catch (err) {
      helpers.logger.error(
        `${name} failed (${Date.now() - start}ms): ${
          err instanceof Error ? err.message : String(err)
        }`
      );
      throw err;
    }
  };
}

export const performanceDecayTask: Task = timed("performance-decay", () =>
  syncPerformanceData()
);
export const notionSyncTask: Task = timed("notion-sync", () => syncFromNotion());
export const syncLinkMetricsTask: Task = timed("sync-link-metrics", () =>
  syncLinkMetrics()
);
/** Sprout Social → real views/reach/shares. Dark until SPROUT_METRICS_ENABLED. */
export const sproutMetricsSyncTask: Task = async (_payload, helpers) => {
  if (!sproutMetricsEnabled()) {
    helpers.logger.info("sprout-metrics-sync skipped (SPROUT_METRICS_ENABLED off)");
    return;
  }
  const start = Date.now();
  const r = await runSproutMetricsSync();
  helpers.logger.info(`sprout-metrics-sync ok (${Date.now() - start}ms) ${JSON.stringify(r)}`);
};
/**
 * Cron parent task: select pending items and enqueue one `enrich-item` child
 * per item. Returns immediately; children run in parallel up to the worker's
 * concurrency. Replaces the old in-series `runEnrichmentSweep()` loop —
 * per-item failures no longer starve the rest of the batch.
 */
export const enrichmentSweepTask: Task = async (_payload, helpers) => {
  const start = Date.now();
  helpers.logger.info("enrichment-sweep start");
  const candidates = await selectEnrichmentCandidates();
  for (const productionItemId of candidates) {
    const payload: EnrichItemPayload = { productionItemId };
    await helpers.addJob("enrich-item", payload as never, {
      // Coalesce duplicate enqueues across overlapping sweeps: if item A is
      // still pending from last tick, don't double-queue.
      jobKey: `enrich-${productionItemId}`,
      jobKeyMode: "unsafe_dedupe",
    });
  }
  helpers.logger.info(
    `enrichment-sweep fanned out ${candidates.length} items (${Date.now() - start}ms)`
  );
};
/**
 * Cron parent task: select published short-form items missing a hook and
 * enqueue one `extract-hook` child per item. Separate from `enrichment-sweep`
 * because hook extraction is LLM-gated (Haiku), not SC-gated — mixing the
 * two would confuse retry semantics and error columns.
 */
export const hookExtractSweepTask: Task = async (_payload, helpers) => {
  const start = Date.now();
  helpers.logger.info("hook-extract-sweep start");
  const candidates = await selectHookCandidates();
  for (const productionItemId of candidates) {
    const payload: ExtractHookPayload = { productionItemId };
    await helpers.addJob("extract-hook", payload as never, {
      jobKey: `extract-hook-${productionItemId}`,
      jobKeyMode: "unsafe_dedupe",
    });
  }
  helpers.logger.info(
    `hook-extract-sweep fanned out ${candidates.length} items (${Date.now() - start}ms)`
  );
};
/**
 * Cron parent task: fill `hook` on published items the LLM sweep doesn't
 * cover — long-form YouTube, tweets, LinkedIn, IG posts, newsletters, etc.
 * Also rescues short-form rows with no transcript. Pure DB work (no LLM),
 * so the per-sweep batch is large and cheap. Gated on hookExtractedAt IS
 * NULL so it never overrides an LLM/manual/clip-idea hook.
 */
export const hookFallbackSweepTask: Task = async (_payload, helpers) => {
  const start = Date.now();
  helpers.logger.info("hook-fallback-sweep start");
  const candidates = await selectHookFallbackCandidates();
  for (const productionItemId of candidates) {
    const payload: HookFallbackPayload = { productionItemId };
    await helpers.addJob("hook-fallback", payload as never, {
      jobKey: `hook-fallback-${productionItemId}`,
      jobKeyMode: "unsafe_dedupe",
    });
  }
  helpers.logger.info(
    `hook-fallback-sweep fanned out ${candidates.length} items (${Date.now() - start}ms)`
  );
};
/**
 * Cron parent task: run Haiku 4.5 vision on the poster image of every
 * short-form / video post to read the on-screen hook and build a one-line
 * cover description. Gated on vision_extracted_at IS NULL so it runs once
 * per item. Cost ~$0.001/item — small batch per sweep.
 */
export const visionExtractSweepTask: Task = async (_payload, helpers) => {
  const start = Date.now();
  helpers.logger.info("vision-extract-sweep start");
  const candidates = await selectVisionCandidates();
  for (const productionItemId of candidates) {
    const payload: VisionExtractPayload = { productionItemId };
    await helpers.addJob("vision-extract", payload as never, {
      jobKey: `vision-extract-${productionItemId}`,
      jobKeyMode: "unsafe_dedupe",
    });
  }
  helpers.logger.info(
    `vision-extract-sweep fanned out ${candidates.length} items (${Date.now() - start}ms)`
  );
};

/**
 * Cron parent task: ffmpeg poster fallback. For published short-form items
 * where enrichment archived the .mp4 but didn't get a `display_url`-derived
 * cover, this fans out per-item `extract-poster` jobs that grab frame 0 of
 * the video and upload it as a poster. Idempotent on `posterS3Key`.
 *
 * Sequenced after `enrichment-sweep` (`:20`) and before `vision-extract-sweep`
 * (`:55`) so vision finds a poster on the same hour the .mp4 lands.
 */
export const extractPosterSweepTask: Task = async (_payload, helpers) => {
  const start = Date.now();
  helpers.logger.info("extract-poster-sweep start");
  const candidates = await selectExtractPosterCandidates();
  for (const productionItemId of candidates) {
    const payload: ExtractPosterPayload = { productionItemId };
    await helpers.addJob("extract-poster", payload as never, {
      jobKey: `extract-poster-${productionItemId}`,
      jobKeyMode: "unsafe_dedupe",
    });
  }
  helpers.logger.info(
    `extract-poster-sweep fanned out ${candidates.length} items (${Date.now() - start}ms)`
  );
};
/**
 * Cron parent task: unified hook dispatcher. One Haiku call per item sees
 * every signal (title, caption, transcript opener, poster image) and picks
 * the best hook with source reasoning. Replaces the old three-sweep setup
 * (`hook-extract-sweep`, `hook-fallback-sweep`, `vision-extract-sweep`).
 * Gated on `hook_extracted_at IS NULL` and never overwrites clip_idea /
 * manual sources. Cost ~$0.001/item.
 */
export const hookDispatchSweepTask: Task = async (_payload, helpers) => {
  const start = Date.now();
  helpers.logger.info("hook-dispatch-sweep start");
  const candidates = await selectDispatcherCandidates();
  for (const productionItemId of candidates) {
    const payload: HookDispatchPayload = { productionItemId };
    await helpers.addJob("hook-dispatch", payload as never, {
      jobKey: `hook-dispatch-${productionItemId}`,
      jobKeyMode: "unsafe_dedupe",
    });
  }
  helpers.logger.info(
    `hook-dispatch-sweep fanned out ${candidates.length} items (${Date.now() - start}ms)`
  );
};
export const evergreenScanTask: Task = timed("evergreen-scan", () =>
  runEvergreenScan()
);

/**
 * Daily fan-out: enqueue one `account-content-sync` per active account on a
 * platform that SC supports. Always runs in `latest` mode (1 page). Historical
 * backfill is only triggered on account create or via the manual button.
 * Replaces the old MATG-only sync — MATG handles are just regular accounts
 * now.
 */
export const accountContentSyncSweepTask: Task = async (_payload, helpers) => {
  const start = Date.now();
  helpers.logger.info("account-content-sync-sweep start");
  const rows = await db
    .select({
      id: accounts.id,
      platform: accounts.platform,
      handle: accounts.handle,
    })
    .from(accounts)
    .where(and(eq(accounts.isActive, true), isNull(accounts.deletedAt)));
  let enqueued = 0;
  for (const row of rows) {
    if (!platformSupportsLatest(row.platform)) continue;
    const payload: AccountContentSyncPayload = {
      accountId: row.id,
      mode: "latest",
    };
    await helpers.addJob("account-content-sync", payload as never, {
      jobKey: `account-content-sync-${row.id}-latest`,
      jobKeyMode: "unsafe_dedupe",
    });
    enqueued++;
  }
  helpers.logger.info(
    `account-content-sync-sweep fanned out ${enqueued}/${rows.length} accounts (${Date.now() - start}ms)`
  );
};

/**
 * Schedule-reconcile sweep (every 10 min). Two jobs in one tick:
 *   1. Targeted freshness: enqueue `account-content-sync` (latest) for only
 *      the accounts that currently own a pending, due Scheduled item — see
 *      `selectAccountsForScheduleSync` for the due/throttle rules. Near-zero
 *      SC spend when nothing is scheduled (or not due yet).
 *   2. Match pass: run the reconciler over current data — it ties newly-
 *      synced Published posts back to their waiting Scheduled item
 *      (auto-merge ≥85, suggestion 55–84), and flags items aged past their
 *      per-post-type window as needs-attention.
 *
 * The matcher runs against whatever Published rows exist now, so a post
 * synced this tick is matched on the next tick — acceptable 10-min latency.
 */
export const scheduleReconcileSweepTask: Task = async (_payload, helpers) => {
  const start = Date.now();
  helpers.logger.info("schedule-reconcile-sweep start");

  const accountIds = await selectAccountsForScheduleSync();

  let enqueued = 0;
  for (const accountId of accountIds) {
    const payload: AccountContentSyncPayload = {
      accountId,
      mode: "latest",
    };
    await helpers.addJob("account-content-sync", payload as never, {
      jobKey: `account-content-sync-${accountId}-latest`,
      jobKeyMode: "unsafe_dedupe",
    });
    enqueued++;
  }

  const summary = await runScheduleReconcile();
  helpers.logger.info(
    `schedule-reconcile-sweep synced=${enqueued} considered=${summary.considered} ` +
      `merged=${summary.autoMerged} suggested=${summary.suggested} ` +
      `gaveUp=${summary.gaveUp} llmErrors=${summary.llmErrors} ` +
      `skipped=${summary.skipped} (${Date.now() - start}ms)`,
  );
};

/**
 * No-date schedule reconcile sweep (every 60 min). Same two-phase structure as
 * scheduleReconcileSweepTask, but restricted to items marked scheduledNoDate=true.
 * These items have no known publish date so a 60-min detection window is
 * acceptable, and checking hourly keeps Social Curator API usage low over the
 * 14-day eligibility window.
 */
export const scheduleNodateSweepTask: Task = async (_payload, helpers) => {
  const start = Date.now();
  helpers.logger.info("schedule-nodate-sweep start");

  // Keep re-syncing flagged ("needs attention") no-date items too — they
  // surface after 5 days but must stay matchable until the 14-day abandon
  // horizon, so a late go-live still auto-picks-up.
  const nodateAbandonCutoff = new Date(
    Date.now() - NODATE_ABANDON_HOURS * 60 * 60 * 1000,
  );
  const accountRows = await db
    .selectDistinct({ accountId: productionItems.accountId })
    .from(productionItems)
    .where(
      and(
        eq(productionItems.status, "Scheduled"),
        notNewsletter,
        eq(productionItems.scheduledNoDate, true),
        isNotNull(productionItems.accountId),
        isNull(productionItems.deletedAt),
        isNotNull(productionItems.scheduledAt),
        gte(productionItems.scheduledAt, nodateAbandonCutoff),
      ),
    );

  let enqueued = 0;
  for (const row of accountRows) {
    if (!row.accountId) continue;
    const payload: AccountContentSyncPayload = {
      accountId: row.accountId,
      mode: "latest",
    };
    await helpers.addJob("account-content-sync", payload as never, {
      jobKey: `account-content-sync-${row.accountId}-latest`,
      jobKeyMode: "unsafe_dedupe",
    });
    enqueued++;
  }

  const summary = await runScheduleNodateReconcile();
  helpers.logger.info(
    `schedule-nodate-sweep synced=${enqueued} considered=${summary.considered} ` +
      `merged=${summary.autoMerged} suggested=${summary.suggested} ` +
      `gaveUp=${summary.gaveUp} llmErrors=${summary.llmErrors} ` +
      `skipped=${summary.skipped} (${Date.now() - start}ms)`,
  );
};

/**
 * Hourly: spot Ready To Publish posts that already went live. No syncing of
 * its own — runs at :25, after account-content-sync-sweep (:05) has pulled in
 * every account's latest posts, so it costs Haiku calls only (and none for an
 * item whose account has nothing new since it went ready).
 */
export const publishLiveSweepTask: Task = async (_payload, helpers) => {
  const start = Date.now();
  const summary = await runReadyToPublishReconcile();
  helpers.logger.info(
    `publish-live-sweep considered=${summary.considered} ` +
      `merged=${summary.autoMerged} suggested=${summary.suggested} ` +
      `llmErrors=${summary.llmErrors} skipped=${summary.skipped} (${Date.now() - start}ms)`,
  );
};

/**
 * Daily scorecard email. Computes the rolling-7-day publish counts once,
 * then sends one email per opted-in user. Recipients are gated on
 * `users.daily_scorecard_email_enabled = true` — a column flipped via the
 * settings UI. Sends inline (no fan-out) since the recipient list is tiny;
 * each send is wrapped so a single email-send failure doesn't starve the rest.
 */
export const dailyScorecardEmailTask: Task = async (_payload, helpers) => {
  const start = Date.now();
  helpers.logger.info("daily-scorecard-email start");
  const recipients = await db
    .select({ id: users.id, email: users.email, role: users.role })
    .from(users)
    .where(and(eq(users.dailyScorecardEmailEnabled, true), isNull(users.deactivatedAt)));
  if (recipients.length === 0) {
    helpers.logger.info(
      `daily-scorecard-email no recipients (${Date.now() - start}ms)`
    );
    return;
  }
  const data = await getScorecardData();
  // AI-spend spike line (ai-spend M4) — admins only. Fail-soft: a read error
  // drops the line, never the scorecard.
  let aiSpikes: AiSpendSpike[] = [];
  if (recipients.some((r) => r.role === "admin")) {
    try {
      aiSpikes = await getAiSpendSpikes();
    } catch (err) {
      helpers.logger.error(
        `daily-scorecard-email ai-spend spikes failed: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }
  let sent = 0;
  let failed = 0;
  for (const r of recipients) {
    try {
      await sendDailyScorecardEmail({ to: r.email, data, aiSpikes: r.role === "admin" ? aiSpikes : [] });
      sent++;
    } catch (err) {
      failed++;
      helpers.logger.error(
        `daily-scorecard-email send failed for ${r.email}: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }
  helpers.logger.info(
    `daily-scorecard-email sent=${sent} failed=${failed} of ${recipients.length} aiSpikes=${aiSpikes.length} (${Date.now() - start}ms)`
  );
};

/**
 * My Work morning email (my-day M4), weekdays. One email per person who has
 * the `myWorkDigest` flag, hasn't turned it off (`users.my_work_digest_enabled`)
 * and has something on their turn or to review — nothing waiting, no email.
 * Sends inline like the scorecard (the list is a dozen people); each send is
 * wrapped so one failure doesn't stop the rest, and the task never throws
 * after sending, so a retry can't email anyone twice.
 */
export const myWorkDigestTask: Task = async (_payload, helpers) => {
  const start = Date.now();
  const people = (
    await db
      .select({ id: users.id, email: users.email, name: users.name })
      .from(users)
      .where(and(eq(users.myWorkDigestEnabled, true), isNull(users.deactivatedAt)))
  ).filter((u) => isFeatureEnabled("myWorkDigest", u));
  let sent = 0;
  let empty = 0;
  let failed = 0;
  for (const p of people) {
    try {
      const digest = await loadMyWorkDigest(p.id, p.name);
      if (!digest) {
        empty++;
        continue;
      }
      await sendMyWorkDigestEmail({ to: p.email, subject: digest.subject, text: digest.text, html: digest.html });
      sent++;
    } catch (err) {
      failed++;
      helpers.logger.error(
        `my-work-digest failed for user=${p.id}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }
  helpers.logger.info(
    `my-work-digest sent=${sent} nothing-waiting=${empty} failed=${failed} of ${people.length} (${Date.now() - start}ms)`
  );
};

/**
 * Monday winners email ("what's working" M4). Reads every brand's winners and
 * format scoreboard once, then one email per person with the `winnersEmail`
 * flag who hasn't turned it off (`loadWinnersEmailRecipients`). No winner anywhere → no email. Each send is wrapped
 * and the task never throws after the reads, so a retry can't double-send.
 */
export const winnersEmailTask: Task = async (_payload, helpers) => {
  const start = Date.now();
  const people = await loadWinnersEmailRecipients();
  if (people.length === 0) {
    helpers.logger.info("winners-email no recipients");
    return;
  }
  const brandData = await loadWinnersEmailBrands();
  const baseUrl = appBaseUrl();
  let sent = 0;
  let failed = 0;
  let empty = 0;
  for (const p of people) {
    try {
      const email = buildWinnersEmail({ firstName: firstNameOf(p.name), brands: brandData, baseUrl });
      if (!email) {
        empty++;
        continue;
      }
      await sendWinnersEmail({ to: p.email, ...email });
      sent++;
    } catch (err) {
      failed++;
      helpers.logger.error(
        `winners-email failed for user=${p.id}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  helpers.logger.info(
    `winners-email sent=${sent} nothing-won=${empty} failed=${failed} of ${people.length} (${Date.now() - start}ms)`,
  );
};

/**
 * Watchdog for Scrape Creators credit exhaustion. Looks at the last hour
 * of `sc_call_log` rows; if any returned a 402 / "out of credits" error,
 * sends an alert email to opted-in users and writes a `sync_logs` row
 * for dedupe so the next 4h of ticks stay quiet. Cheap query (single
 * COUNT + 1 SELECT). Drives the dashboard banner indirectly via the
 * shared detection helper.
 */
export const scCreditsWatchTask: Task = async (_payload, helpers) => {
  const start = Date.now();
  helpers.logger.info("sc-credits-watch start");
  try {
    const result = await maybeAlertScCreditsExhausted();
    helpers.logger.info(
      `sc-credits-watch ${result.reason} sent=${result.sent} failedCount=${result.state.failedCount} (${Date.now() - start}ms)`,
    );
  } catch (err) {
    helpers.logger.error(
      `sc-credits-watch failed (${Date.now() - start}ms): ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    throw err;
  }
};

/**
 * Watchdog for Descript AI-credit exhaustion. Mirrors the SC watcher
 * but scans `graphile_worker.jobs.last_error` for "Insufficient AI
 * credits" on the descript-* task family. Same 4h email dedupe via
 * `sync_logs.sync_type='descript-credits-alert'`. Drives the dashboard
 * banner indirectly via the shared detection helper.
 */
export const descriptCreditsWatchTask: Task = async (_payload, helpers) => {
  const start = Date.now();
  helpers.logger.info("descript-credits-watch start");
  try {
    const result = await maybeAlertDescriptCreditsExhausted();
    helpers.logger.info(
      `descript-credits-watch ${result.reason} sent=${result.sent} failedCount=${result.state.failedCount} (${Date.now() - start}ms)`,
    );
  } catch (err) {
    helpers.logger.error(
      `descript-credits-watch failed (${Date.now() - start}ms): ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    throw err;
  }
};

/**
 * Watchdog for the home-machine YouTube archiver (home-machine/yt-archive/).
 * The in-dyno youtube-download-sweep is a deliberate production noop
 * (YouTube bot-blocks datacenter IPs), so if the home cron stops — machine
 * off, wrapper broken, repo checkout wedged — archives silently stop landing.
 * Detects Published YouTube items stuck at zero download attempts past the
 * grace window, captures a grouped Sentry issue every tick while broken, and
 * emails ALERT_RECIPIENTS (6h dedupe via `sync_logs.sync_type=
 * 'yt-archive-alert'`). Cheap query (one indexed SELECT, limit 50).
 */
export const ytArchiveWatchTask: Task = async (_payload, helpers) => {
  const start = Date.now();
  helpers.logger.info("yt-archive-watch start");
  try {
    const result = await maybeAlertYtArchiveBehind();
    helpers.logger.info(
      `yt-archive-watch ${result.reason} sent=${result.sent} staleCount=${result.state.staleCount} (${Date.now() - start}ms)`,
    );
  } catch (err) {
    helpers.logger.error(
      `yt-archive-watch failed (${Date.now() - start}ms): ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    throw err;
  }
};

/**
 * Watchdog for silent clip-idea generation failures. A freshly-published
 * pillar that the pipeline fully processed (transcript + detected sections)
 * yet produced ZERO clip ideas for a format it routes to is the fingerprint of
 * a broken generator — exactly the reference-library punctuation bug that
 * silently zeroed out futurepedia / hubspot-brasil for ~2 weeks in Sep 2026.
 * Emails ALERT_RECIPIENTS once per (pillar, format) gap (de-duped via the
 * `clip_idea_drought_alerts` table — never a daily repeat) and captures a
 * grouped Sentry event. Cheap: one routing query, read-only, no LLM calls.
 */
export const clipIdeaDroughtWatchTask: Task = async (_payload, helpers) => {
  const start = Date.now();
  helpers.logger.info("clip-idea-drought-watch start");
  try {
    const result = await maybeAlertClipIdeaDrought();
    helpers.logger.info(
      `clip-idea-drought-watch ${result.reason} sent=${result.sent} gapCount=${result.gapCount} (${Date.now() - start}ms)`,
    );
  } catch (err) {
    helpers.logger.error(
      `clip-idea-drought-watch failed (${Date.now() - start}ms): ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    throw err;
  }
};

/**
 * Mondays 11:00 UTC: close clip ideas nobody touched in 60 days (one
 * transaction per brand, undoable from the queue's History tab). Off with
 * IDEA_AUTO_CLOSE=off. See services/idea-auto-close.ts.
 */
export const ideaAutoCloseTask: Task = async (_payload, helpers) => {
  if (autoCloseDisabled()) {
    helpers.logger.info("idea-auto-close skipped (IDEA_AUTO_CLOSE=off)");
    return;
  }
  const start = Date.now();
  const result = await autoCloseUntouchedIdeas();
  helpers.logger.info(
    `idea-auto-close run=${result.run} total=${result.total} byBrand=${JSON.stringify(result.byBrand)} (${Date.now() - start}ms)`,
  );
};

/**
 * Daily 14:00 UTC, weekly per format: re-derive each format's "what editors
 * keep changing" rules from its recent draft → published rewrites (one Haiku
 * call per format with stale rules and ≥ 4 rewrites in 60 days; ~10 formats
 * today, so ~10 calls a week). Writes
 * `formats.editor_rules` only; a person adds a rule to the Skill from the
 * format page. Idempotent — a rerun just rewrites the same rows.
 */
export const formatEditorRulesTask: Task = async (_payload, helpers) => {
  const start = Date.now();
  helpers.logger.info("format-editor-rules start");
  const s = await refreshEditorRules({ log: (msg) => helpers.logger.warn(msg) });
  helpers.logger.info(
    `format-editor-rules ok formats=${s.formats} updated=${s.updated} skipped=${s.skipped} failed=${s.failed} (${Date.now() - start}ms)`,
  );
};

/**
 * Every 3 h at :40: write a one-line "why it won" note for each of the week's
 * posts that beat their usual and have none yet (one Haiku call per new
 * winner — at most WIN_NOTES_PER_BRAND per brand, a handful a day once caught
 * up). Shown on the dashboard strip and the post page.
 * Writes `production_items.win_note` only. Idempotent — noted winners are
 * skipped, so a rerun is free.
 */
export const winnerNotesTask: Task = async (_payload, helpers) => {
  const start = Date.now();
  helpers.logger.info("winner-notes start");
  const s = await refreshWinNotes({ log: (msg) => helpers.logger.warn(msg) });
  helpers.logger.info(
    `winner-notes ok brands=${s.brands} winners=${s.winners} written=${s.written} notified=${s.notified} skipped=${s.skipped} failed=${s.failed} (${Date.now() - start}ms)`,
  );
};

/**
 * Weekly fan-out: enqueue one `account-refresh` per active account with an
 * SC-supported platform. Skipped platforms (newsletter, "other") don't get
 * refreshed — the service stamps them as "no coverage" on a manual refresh
 * but we don't waste cron ticks on them.
 */
export const accountRefreshSweepTask: Task = async (_payload, helpers) => {
  const start = Date.now();
  helpers.logger.info("account-refresh-sweep start");
  const rows = await db
    .select({ id: accounts.id, platform: accounts.platform, handle: accounts.handle })
    .from(accounts)
    .where(
      and(
        eq(accounts.isActive, true),
        isNull(accounts.deletedAt),
        inArray(accounts.platform, ["youtube", "instagram", "x", "tiktok", "linkedin", "threads"])
      )
    );
  for (const row of rows) {
    const payload: AccountRefreshPayload = { accountId: row.id };
    await helpers.addJob("account-refresh", payload as never, {
      jobKey: `account-refresh-${row.id}`,
      jobKeyMode: "unsafe_dedupe",
    });
  }
  helpers.logger.info(
    `account-refresh-sweep fanned out ${rows.length} accounts (${Date.now() - start}ms)`
  );
};
