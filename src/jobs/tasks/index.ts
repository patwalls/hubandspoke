// Central task registry. Each key here maps a task name (the string
// Graphile Worker stores in `graphile_worker.jobs.task_identifier`) to a
// `run(payload, helpers)` handler. Add a task by importing its module and
// adding a line here — the worker picks it up next boot.
//
// The `TaskPayloads` type lets `enqueue()` enforce a typed payload per task.

import type { Task } from "graphile-worker";
import { webhookDeliverTask, type WebhookDeliverPayload } from "./webhook-deliver";
import { webhookDispatchSweepTask } from "./webhook-dispatch-sweep";
import {
  descriptClipResolveTask,
  type DescriptClipResolvePayload,
} from "./descript-clip-resolve";
import {
  descriptPublishAndArchiveTask,
  type DescriptPublishAndArchivePayload,
} from "./descript-publish-and-archive";
import {
  clipIdeaPreciseCutTask,
  type ClipIdeaPreciseCutPayload,
} from "./clip-idea-precise-cut";
import { clipRenderTask, type ClipRenderPayload } from "./clip-render";
import { designRenderTask, type DesignRenderPayload } from "./design-render";
import { designFramesTask, type DesignFramesPayload } from "./design-frames";
import { designTemplateImportTask, type DesignTemplateImportPayload } from "./design-template-import";
import { designScreensTask, type DesignScreensPayload } from "./design-screens";
import { designEnhanceTask, type DesignEnhancePayload } from "./design-enhance";
import { designStyleExtractTask, type DesignStyleExtractPayload } from "./design-style-extract";
import { clipSectionStitchTask, type ClipSectionStitchPayload } from "./clip-section-stitch";
import { designDraftTask, type DesignDraftPayload } from "./design-draft";
import { newsletterDraftTask, type NewsletterDraftPayload } from "./newsletter-draft";
import { dmSuggestionWarmTask, type DmSuggestionWarmPayload } from "./dm-suggestion-warm";
import { commentTitleCheckTask, type CommentTitleCheckPayload } from "./comment-title-check";
import { formatSuggestBrandTask, type FormatSuggestBrandPayload } from "./format-suggest-brand";
import {
  newsletterSectionRegenerateTask,
  type NewsletterSectionRegeneratePayload,
} from "./newsletter-section-regenerate";
import { newsletterSlotsSweepTask } from "./newsletter-slots-sweep";
import { newsletterSendSweepTask, newsletterSendCheckTask, type NewsletterSendCheckPayload } from "./newsletter-send-sweep";
import { newsletterHistorySyncTask, type NewsletterHistorySyncPayload } from "./newsletter-history-sync";
import { newsletterTemplateLearnTask, type NewsletterTemplateLearnPayload } from "./newsletter-template-learn";
import { newsletterReviewTask, type NewsletterReviewPayload } from "./newsletter-review";
import { newsletterReviseTask, type NewsletterRevisePayload } from "./newsletter-revise";
import {
  hubspotNewsletterCreateDraftTask,
  type HubspotNewsletterCreateDraftPayload,
} from "./hubspot-newsletter-create-draft";
import { beehiivNewsletterCreateDraftTask, type BeehiivNewsletterCreateDraftPayload } from "./beehiiv-newsletter-create-draft";
import { beehiivNewsletterUpdateDraftTask, type BeehiivNewsletterUpdateDraftPayload } from "./beehiiv-newsletter-update-draft";
import { hubspotNewsletterUpdateDraftTask, type HubspotNewsletterUpdateDraftPayload } from "./hubspot-newsletter-update-draft";
import {
  diarizeTranscriptTask,
  type DiarizeTranscriptPayload,
} from "./diarize-transcript";
import {
  descriptDerivativeCreateTask,
  type DescriptDerivativeCreatePayload,
} from "./descript-derivative-create";
import {
  transcribeWhisperTask,
  type TranscribeWhisperPayload,
} from "./transcribe-whisper";
import {
  notificationSendTask,
  type NotificationSendPayload,
} from "./notification-send";
import { enrichItemTask, type EnrichItemPayload } from "./enrich-item";
import { extractHookTask, type ExtractHookPayload } from "./extract-hook";
import { hookFallbackTask, type HookFallbackPayload } from "./hook-fallback";
import { visionExtractTask, type VisionExtractPayload } from "./vision-extract";
import { extractPosterTask, type ExtractPosterPayload } from "./extract-poster";
import { hookDispatchTask, type HookDispatchPayload } from "./hook-dispatch";
import {
  youtubeDownloadTask,
  type YoutubeDownloadPayload,
} from "./youtube-download";
import { youtubeDownloadSweepTask } from "./youtube-download-sweep";
import {
  accountRefreshTask,
  type AccountRefreshPayload,
} from "./account-refresh";
import {
  accountContentSyncTask,
  type AccountContentSyncPayload,
} from "./account-content-sync";
import {
  performanceDecayTask,
  notionSyncTask,
  syncLinkMetricsTask,
  sproutMetricsSyncTask,
  enrichmentSweepTask,
  hookExtractSweepTask,
  hookFallbackSweepTask,
  visionExtractSweepTask,
  extractPosterSweepTask,
  hookDispatchSweepTask,
  evergreenScanTask,
  accountRefreshSweepTask,
  accountContentSyncSweepTask,
  scheduleReconcileSweepTask,
  scheduleNodateSweepTask,
  publishLiveSweepTask,
  dailyScorecardEmailTask,
  myWorkDigestTask,
  winnersEmailTask,
  scCreditsWatchTask,
  descriptCreditsWatchTask,
  ytArchiveWatchTask,
  clipIdeaDroughtWatchTask,
  ideaAutoCloseTask,
  formatEditorRulesTask,
  winnerNotesTask,
} from "./scheduled";
import { thresholdMonitorSweepTask } from "./threshold-monitor-sweep";
import {
  refreshItemMetricsTask,
  type RefreshItemMetricsPayload,
} from "./refresh-item-metrics";
import {
  captureVelocitySnapshotTask,
  type CaptureVelocitySnapshotPayload,
} from "./capture-velocity-snapshot";
import {
  generateClipIdeasTask,
  type GenerateClipIdeasPayload,
} from "./generate-clip-ideas";
import {
  typefullyCreateDraftTask,
  type TypefullyCreateDraftPayload,
} from "./typefully-create-draft";
import { typefullySweepTask } from "./typefully-sweep";
import {
  generateInstagramCaptionTask,
  type GenerateInstagramCaptionPayload,
} from "./generate-instagram-caption";
import {
  zernioCreateDraftTask,
  type ZernioCreateDraftPayload,
} from "./zernio-create-draft";
import {
  zernioPollPublishTask,
  type ZernioPollPublishPayload,
} from "./zernio-poll-publish";
import {
  draftAlgorithmRunTask,
  type DraftAlgorithmRunPayload,
} from "./draft-algorithm-run";
import {
  regenerateCtaForItemTask,
  type RegenerateCtaForItemPayload,
} from "./regenerate-cta-for-item";
import { workerHeartbeatTask } from "./worker-heartbeat";

export interface TaskPayloads {
  "hello": { message?: string };
  "descript-clip-resolve": DescriptClipResolvePayload;
  "descript-publish-and-archive": DescriptPublishAndArchivePayload;
  "clip-idea-precise-cut": ClipIdeaPreciseCutPayload;
  "clip-render": ClipRenderPayload;
  "design-render": DesignRenderPayload;
  "design-frames": DesignFramesPayload;
  "design-template-import": DesignTemplateImportPayload;
  "design-screens": DesignScreensPayload;
  "design-enhance": DesignEnhancePayload;
  "design-style-extract": DesignStyleExtractPayload;
  "clip-section-stitch": ClipSectionStitchPayload;
  "design-draft": DesignDraftPayload;
  "newsletter-draft": NewsletterDraftPayload;
  "dm-suggestion-warm": DmSuggestionWarmPayload;
  "comment-title-check": CommentTitleCheckPayload;
  "format-suggest-brand": FormatSuggestBrandPayload;
  "newsletter-section-regenerate": NewsletterSectionRegeneratePayload;
  "newsletter-slots-sweep": Record<string, never>;
  "newsletter-send-sweep": Record<string, never>;
  "newsletter-send-check": NewsletterSendCheckPayload;
  "newsletter-history-sync": NewsletterHistorySyncPayload;
  "newsletter-template-learn": NewsletterTemplateLearnPayload;
  "newsletter-review": NewsletterReviewPayload;
  "newsletter-revise": NewsletterRevisePayload;
  "hubspot-newsletter-create-draft": HubspotNewsletterCreateDraftPayload;
  "beehiiv-newsletter-create-draft": BeehiivNewsletterCreateDraftPayload;
  "beehiiv-newsletter-update-draft": BeehiivNewsletterUpdateDraftPayload;
  "hubspot-newsletter-update-draft": HubspotNewsletterUpdateDraftPayload;
  "diarize-transcript": DiarizeTranscriptPayload;
  "descript-derivative-create": DescriptDerivativeCreatePayload;
  "transcribe-whisper": TranscribeWhisperPayload;
  "notification-send": NotificationSendPayload;
  "enrich-item": EnrichItemPayload;
  "extract-hook": ExtractHookPayload;
  "hook-fallback": HookFallbackPayload;
  "vision-extract": VisionExtractPayload;
  "extract-poster": ExtractPosterPayload;
  "hook-dispatch": HookDispatchPayload;
  "youtube-download": YoutubeDownloadPayload;
  "account-refresh": AccountRefreshPayload;
  "account-content-sync": AccountContentSyncPayload;
  "refresh-item-metrics": RefreshItemMetricsPayload;
  "capture-velocity-snapshot": CaptureVelocitySnapshotPayload;
  "generate-clip-ideas": GenerateClipIdeasPayload;
  "typefully-create-draft": TypefullyCreateDraftPayload;
  "zernio-create-draft": ZernioCreateDraftPayload;
  "zernio-poll-publish": ZernioPollPublishPayload;
  "generate-instagram-caption": GenerateInstagramCaptionPayload;
  "draft-algorithm-run": DraftAlgorithmRunPayload;
  "regenerate-cta-for-item": RegenerateCtaForItemPayload;
  // Scheduled tasks — fired by the crontab in src/jobs/crontab.ts.
  "performance-decay": Record<string, never>;
  "notion-sync": Record<string, never>;
  "sync-link-metrics": Record<string, never>;
  "sprout-metrics-sync": Record<string, never>;
  "enrichment-sweep": Record<string, never>;
  "hook-extract-sweep": Record<string, never>;
  "hook-fallback-sweep": Record<string, never>;
  "vision-extract-sweep": Record<string, never>;
  "extract-poster-sweep": Record<string, never>;
  "hook-dispatch-sweep": Record<string, never>;
  "evergreen-scan": Record<string, never>;
  "youtube-download-sweep": Record<string, never>;
  "account-refresh-sweep": Record<string, never>;
  "account-content-sync-sweep": Record<string, never>;
  "schedule-reconcile-sweep": Record<string, never>;
  "schedule-nodate-sweep": Record<string, never>;
  "publish-live-sweep": Record<string, never>;
  "typefully-sweep": Record<string, never>;
  "threshold-monitor-sweep": Record<string, never>;
  "daily-scorecard-email": Record<string, never>;
  "my-work-digest": Record<string, never>;
  "winners-email": Record<string, never>;
  "sc-credits-watch": Record<string, never>;
  "descript-credits-watch": Record<string, never>;
  "yt-archive-watch": Record<string, never>;
  "clip-idea-drought-watch": Record<string, never>;
  "idea-auto-close": Record<string, never>;
  "format-editor-rules": Record<string, never>;
  "winner-notes": Record<string, never>;
  "worker-heartbeat": Record<string, never>;
  "webhook-deliver": WebhookDeliverPayload;
  "webhook-dispatch-sweep": Record<string, never>;
}

const helloTask: Task = async (payload, helpers) => {
  const { message = "hello" } = (payload ?? {}) as TaskPayloads["hello"];
  helpers.logger.info(`hello task: ${message}`);
};

export const taskList: Record<keyof TaskPayloads, Task> = {
  "hello": helloTask,
  "descript-clip-resolve": descriptClipResolveTask,
  "descript-publish-and-archive": descriptPublishAndArchiveTask,
  "clip-idea-precise-cut": clipIdeaPreciseCutTask,
  "clip-render": clipRenderTask,
  "design-render": designRenderTask,
  "design-frames": designFramesTask,
  "design-template-import": designTemplateImportTask,
  "design-screens": designScreensTask,
  "design-enhance": designEnhanceTask,
  "design-style-extract": designStyleExtractTask,
  "clip-section-stitch": clipSectionStitchTask,
  "design-draft": designDraftTask,
  "newsletter-draft": newsletterDraftTask,
  "dm-suggestion-warm": dmSuggestionWarmTask,
  "comment-title-check": commentTitleCheckTask,
  "format-suggest-brand": formatSuggestBrandTask,
  "newsletter-section-regenerate": newsletterSectionRegenerateTask,
  "newsletter-slots-sweep": newsletterSlotsSweepTask,
  "newsletter-send-sweep": newsletterSendSweepTask,
  "newsletter-send-check": newsletterSendCheckTask,
  "newsletter-history-sync": newsletterHistorySyncTask,
  "newsletter-template-learn": newsletterTemplateLearnTask,
  "newsletter-review": newsletterReviewTask,
  "newsletter-revise": newsletterReviseTask,
  "hubspot-newsletter-create-draft": hubspotNewsletterCreateDraftTask,
  "beehiiv-newsletter-create-draft": beehiivNewsletterCreateDraftTask,
  "beehiiv-newsletter-update-draft": beehiivNewsletterUpdateDraftTask,
  "hubspot-newsletter-update-draft": hubspotNewsletterUpdateDraftTask,
  "diarize-transcript": diarizeTranscriptTask,
  "descript-derivative-create": descriptDerivativeCreateTask,
  "transcribe-whisper": transcribeWhisperTask,
  "notification-send": notificationSendTask,
  "enrich-item": enrichItemTask,
  "extract-hook": extractHookTask,
  "hook-fallback": hookFallbackTask,
  "vision-extract": visionExtractTask,
  "extract-poster": extractPosterTask,
  "hook-dispatch": hookDispatchTask,
  "youtube-download": youtubeDownloadTask,
  "account-refresh": accountRefreshTask,
  "account-content-sync": accountContentSyncTask,
  "refresh-item-metrics": refreshItemMetricsTask,
  "capture-velocity-snapshot": captureVelocitySnapshotTask,
  "generate-clip-ideas": generateClipIdeasTask,
  "typefully-create-draft": typefullyCreateDraftTask,
  "zernio-create-draft": zernioCreateDraftTask,
  "zernio-poll-publish": zernioPollPublishTask,
  "generate-instagram-caption": generateInstagramCaptionTask,
  "draft-algorithm-run": draftAlgorithmRunTask,
  "regenerate-cta-for-item": regenerateCtaForItemTask,
  "performance-decay": performanceDecayTask,
  "notion-sync": notionSyncTask,
  "sync-link-metrics": syncLinkMetricsTask,
  "sprout-metrics-sync": sproutMetricsSyncTask,
  "enrichment-sweep": enrichmentSweepTask,
  "hook-extract-sweep": hookExtractSweepTask,
  "hook-fallback-sweep": hookFallbackSweepTask,
  "vision-extract-sweep": visionExtractSweepTask,
  "extract-poster-sweep": extractPosterSweepTask,
  "hook-dispatch-sweep": hookDispatchSweepTask,
  "evergreen-scan": evergreenScanTask,
  "youtube-download-sweep": youtubeDownloadSweepTask,
  "account-refresh-sweep": accountRefreshSweepTask,
  "account-content-sync-sweep": accountContentSyncSweepTask,
  "schedule-reconcile-sweep": scheduleReconcileSweepTask,
  "schedule-nodate-sweep": scheduleNodateSweepTask,
  "publish-live-sweep": publishLiveSweepTask,
  "typefully-sweep": typefullySweepTask,
  "threshold-monitor-sweep": thresholdMonitorSweepTask,
  "daily-scorecard-email": dailyScorecardEmailTask,
  "my-work-digest": myWorkDigestTask,
  "winners-email": winnersEmailTask,
  "sc-credits-watch": scCreditsWatchTask,
  "descript-credits-watch": descriptCreditsWatchTask,
  "yt-archive-watch": ytArchiveWatchTask,
  "clip-idea-drought-watch": clipIdeaDroughtWatchTask,
  "idea-auto-close": ideaAutoCloseTask,
  "format-editor-rules": formatEditorRulesTask,
  "winner-notes": winnerNotesTask,
  "worker-heartbeat": workerHeartbeatTask,
  "webhook-deliver": webhookDeliverTask,
  "webhook-dispatch-sweep": webhookDispatchSweepTask,
};
