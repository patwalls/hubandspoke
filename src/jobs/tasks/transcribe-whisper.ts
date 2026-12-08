import type { JobHelpers, Task } from "graphile-worker";
import { maybeEnqueueDiarize } from "@/lib/services/diarization/enqueue";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { productionItems, transcripts } from "@/lib/db/schema";
import { isUploadedClip } from "@/lib/new-post-kinds";
import { selectAutoClipIdeaJobs } from "@/lib/services/clip-ideas-auto";
import {
  extractAudioToS3,
  transcribeFromS3Audio,
  isPermanentWhisperError,
  type AudioChunk,
} from "./whisper-pipeline";

export interface TranscribeWhisperPayload {
  productionItemId: string;
  /** Set after phase 1 uploads the extracted audio chunks to S3. */
  audioS3Key?: string;
  audioS3Bucket?: string;
  /** Ordered chunk manifest produced by phase 1. For short audio (<10 min)
   *  this is a single-element array; for podcast-length content it's the
   *  set of ~10-min splits that fit under Whisper's 25 MB cap. */
  audioChunks?: AudioChunk[];
  /** Re-transcribe even when a text-only transcript (an Instagram/TikTok
   *  caption scrape) already exists — the caller needs word timings. Only
   *  a transcript that already has words counts as done. Carried through
   *  to phase 2, which re-checks the same skip. */
  needWords?: boolean;
}

/**
 * Whisper-based transcription. Two phases split across graphile-worker
 * invocations so a dyno SIGTERM mid-work lets the second half retry cheaply:
 *
 *   Phase 1 (no audioS3Key): download the archived video from S3, extract
 *      mono 16kHz opus audio with ffmpeg's segment muxer (10-min chunks),
 *      upload each chunk to S3. Re-enqueue self with the chunk manifest
 *      carried on the payload.
 *   Phase 2 (audioS3Key set): iterate chunks, call OpenAI Whisper per
 *      chunk (with an item-aware prompt to bias proper nouns), offset
 *      chunk-local timestamps, merge, upsert the `transcripts` row.
 *
 * Idempotent at the top: if a row with non-empty fullText exists for this
 * item, exit — don't burn another API call. With `needWords`, only a row
 * that already has word timings counts (a caption scrape has text, no words).
 */
export const transcribeWhisperTask: Task = async (rawPayload, helpers) => {
  const payload = rawPayload as TranscribeWhisperPayload;
  const { productionItemId, needWords } = payload;

  const [existing] = await db
    .select({
      source: transcripts.source,
      fullText: transcripts.fullText,
      words: transcripts.words,
    })
    .from(transcripts)
    .where(eq(transcripts.productionItemId, productionItemId))
    .limit(1);
  if (transcriptIsDone(existing, needWords)) {
    helpers.logger.info(
      `transcribe-whisper skip item=${productionItemId} — transcript already exists (source=${existing.source})`,
    );
    return;
  }

  try {
    // Phase 2: audio already in S3 — run Whisper per chunk.
    if (payload.audioS3Key && payload.audioS3Bucket) {
      await transcribeFromS3Audio(
        productionItemId,
        payload.audioS3Key,
        payload.audioS3Bucket,
        payload.audioChunks ?? null,
        helpers.logger,
      );
      await maybeAutoEnqueueClipIdeas(productionItemId, helpers);
      await maybeDraftUploadedClip(productionItemId, helpers);
      // Speaker detection runs AFTER, on its own queue: it takes minutes per
      // 10-min chunk and nothing downstream should wait on it. `force`
      // because these words are brand new — any earlier labels are stale.
      // Never allowed to fail the transcription that just succeeded.
      try {
        const result = await maybeEnqueueDiarize(productionItemId, { force: true });
        helpers.logger.info(
          `transcribe-whisper item=${productionItemId} diarize ${result.enqueued ? "enqueued" : `skipped (${result.reason})`}`,
        );
      } catch (err) {
        helpers.logger.warn(
          `transcribe-whisper item=${productionItemId} diarize enqueue failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      return;
    }

    // Phase 1: extract audio, split into chunks, re-enqueue.
    const { audioS3Bucket, audioS3Key, chunks } = await extractAudioToS3(
      productionItemId,
      helpers.logger,
    );
    await helpers.addJob(
      "transcribe-whisper",
      { productionItemId, audioS3Key, audioS3Bucket, audioChunks: chunks, needWords },
      { runAt: new Date(Date.now() + 1000) },
    );
  } catch (err) {
    // Unprocessable media (no decodable stream, not audio/video, missing, or
    // too large even chunked) can never transcribe — swallow so the job
    // doesn't exhaust graphile retries and page Sentry every time
    // (HUBANDSPOKE-24: "ffmpeg exited 1: Output file #0 does not contain any
    // stream"). Transient failures (ffmpeg timeout, Whisper/OpenAI blip) still
    // throw and retry with backoff.
    if (isPermanentWhisperError(err)) {
      helpers.logger.warn(
        `transcribe-whisper skip item=${productionItemId} — unprocessable media (${err.kind}): ${err.message.slice(0, 200)}`,
      );
      // An uploaded clip still gets a caption — from its pillar instead.
      await maybeDraftUploadedClip(productionItemId, helpers);
      return;
    }
    throw err;
  }
};

/** Whether an existing transcript row means there's nothing to do. */
export function transcriptIsDone(
  existing: { fullText: string | null; words: unknown[] | null } | undefined,
  needWords = false,
): boolean {
  if (!existing) return false;
  if (needWords) return (existing.words?.length ?? 0) > 0;
  return !!existing.fullText && existing.fullText.length > 0;
}

/**
 * Auto clip-idea generation for NEW Starter Story long-form (2026-06-09).
 * Fires once, right after the transcript lands — the only moment the full
 * (media + transcript) precondition is freshly true. All cost gates live in
 * `clip-ideas-auto.ts` (brand allowlist, Published + original + youtube_long,
 * ≤7-day recency so whisper backfills over old videos never fan out).
 *
 * Best-effort by design: the transcript row is already committed, and a
 * worker retry of this task would hit the transcript-exists skip at the top
 * and never reach this point again — so a throw here would lose the enqueue
 * AND fail a task that actually succeeded. Log and move on instead; the
 * manual Generate button remains the fallback.
 */
async function maybeAutoEnqueueClipIdeas(
  productionItemId: string,
  helpers: JobHelpers,
): Promise<void> {
  try {
    const result = await selectAutoClipIdeaJobs(productionItemId);
    if (!result.eligible) {
      helpers.logger.info(
        `transcribe-whisper auto-clip-ideas skip item=${productionItemId} reason=${result.reason}`,
      );
      return;
    }
    for (const job of result.jobs) {
      await helpers.addJob(
        "generate-clip-ideas",
        { productionItemId, targetFormatId: job.targetFormatId },
        { jobKey: `auto-clip-ideas-${productionItemId}-${job.targetFormatId}` },
      );
    }
    helpers.logger.info(
      `transcribe-whisper auto-clip-ideas enqueued item=${productionItemId} formats=${result.jobs
        .map((j) => j.formatName)
        .join(",")}`,
    );
  } catch (err) {
    helpers.logger.error(
      `transcribe-whisper auto-clip-ideas failed item=${productionItemId}: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }
}

/**
 * A post made from an uploaded finished clip (New → a post → Finished clip)
 * gets its caption now that the clip is transcribed: the Draft Algorithm
 * writes it from the clip's own words (loadDraftSubstrate). Skipped at
 * creation on purpose — the transcript didn't exist yet. The algorithm's
 * `already_filled` guard keeps a caption someone wrote in the meantime.
 * Best-effort, like the clip-idea enqueue above.
 */
async function maybeDraftUploadedClip(
  productionItemId: string,
  helpers: JobHelpers,
): Promise<void> {
  try {
    const [item] = await db
      .select({ createdVia: productionItems.createdVia })
      .from(productionItems)
      .where(eq(productionItems.id, productionItemId))
      .limit(1);
    if (!item || !isUploadedClip(item)) return;
    await helpers.addJob(
      "draft-algorithm-run",
      { productionItemId },
      { jobKey: `draft-algorithm-run:${productionItemId}` },
    );
    helpers.logger.info(`transcribe-whisper item=${productionItemId} uploaded clip → draft-algorithm-run enqueued`);
  } catch (err) {
    helpers.logger.error(
      `transcribe-whisper uploaded-clip draft enqueue failed item=${productionItemId}: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }
}
