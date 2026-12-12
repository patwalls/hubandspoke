/**
 * The reel's cover frame (clip-cover M1).
 *
 * Editors tell the reviewer in a comment which moment the cover should be
 * ("a couple seconds in, with the title card"), then pick it again by hand in
 * the platform's upload. The doc keeps the picked moment on the SOURCE
 * timeline (`doc.cover`), like everything else in the doc; the exporter asks
 * this file where that moment plays in the cut and grabs that frame of the
 * finished MP4 — title card, captions and logo included.
 */
import type { ClipEditDoc } from "./doc";
import { compileRenderPlan, outputToSource, sourceToOutput, type RenderPlan } from "./plan";

/** Never grab the very last frame: ffmpeg can seek past it and write nothing. */
const END_GUARD_SEC = 0.05;

/** The doc's cover for the frame playing at `outSec` in the cut, or null. */
export function coverAt(plan: RenderPlan, outSec: number): NonNullable<ClipEditDoc["cover"]> | null {
  const at = outputToSource(plan, outSec);
  const seg = at ? plan.segments[at.segmentIndex] : undefined;
  if (!at || !seg) return null;
  return { sectionId: seg.sectionId, sourceSec: Math.round(at.sourceSec * 1000) / 1000 };
}

/**
 * Where the cover plays in the cut (output seconds), or null when there is no
 * cover. A cover whose moment was since cut out lands where playback resumes;
 * one whose scene was deleted falls back to the first frame, so a picked
 * cover always yields a file.
 */
export function coverOutputSec(doc: ClipEditDoc, plan: RenderPlan): number | null {
  if (!doc.cover || plan.durationSec <= 0) return null;
  const out = sourceToOutput(plan, doc.cover.sourceSec, doc.cover.sectionId) ?? 0;
  return Math.min(Math.max(out, 0), Math.max(plan.durationSec - END_GUARD_SEC, 0));
}

/** ffmpeg args that write one JPEG of `input` at `atSec`. */
export function coverFrameArgs(input: string, atSec: number, output: string): string[] {
  return ["-y", "-ss", atSec.toFixed(3), "-i", input, "-frames:v", "1", "-q:v", "2", output];
}

/**
 * "0:02" — where the picked cover plays in the exported clip, for the
 * hand-in note (clip-cover M2: editors typed "will use the screen grab at
 * around :02 for the cover" by hand). Null when no cover was picked. Captions
 * don't move frames, so the plan is compiled without words.
 */
export function coverTimecode(doc: ClipEditDoc): string | null {
  if (!doc.cover) return null;
  const sec = coverOutputSec(doc, compileRenderPlan(doc, []));
  if (sec === null) return null;
  const s = Math.floor(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
