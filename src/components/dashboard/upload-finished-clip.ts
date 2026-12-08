// New → a post → "Finished clip": put the clip the editor already cut onto
// the post the dialog just made. Same browser → storage multipart path as
// the post page's media drop zone (draft-media-dropzone.tsx), then:
//   - POST /api/production-items/[id]/media — the clip is the post's media
//     slide (skipped for a Short, whose media rule takes no manual uploads);
//   - POST /api/uploads/confirm — the clip is the item's own video
//     (media_s3_key), which queues its Whisper transcript; the transcript
//     then queues the caption (transcribe-whisper → draft-algorithm-run).
import { runMultipartUpload } from "@/lib/client-multipart-upload";
import { clipIsPostMedia } from "@/lib/new-post-kinds";

/** What the post's media takes (ALLOWED_CONTENT_TYPES in draft-media.ts). */
export const FINISHED_CLIP_ACCEPT = "video/mp4,video/quicktime";

export function isFinishedClipFile(file: File): boolean {
  return FINISHED_CLIP_ACCEPT.split(",").includes(file.type);
}

async function postJson<T>(url: string, body: unknown, fallback: string): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(json.error || fallback);
  return json;
}

export async function uploadFinishedClip(args: {
  itemId: string;
  postType: string;
  file: File;
  onProgress: (percent: number) => void;
}): Promise<void> {
  const { itemId, postType, file } = args;
  const { uploadId, key, bucket } = await postJson<{ uploadId: string; key: string; bucket: string }>(
    "/api/uploads/multipart/create",
    { itemId, fileName: file.name, contentType: file.type, fileSize: file.size },
    "Couldn't start the upload",
  );
  let parts: Awaited<ReturnType<typeof runMultipartUpload>>;
  try {
    parts = await runMultipartUpload({ file, uploadId, key, bucket, onProgress: args.onProgress });
  } catch (err) {
    void fetch("/api/uploads/multipart/abort", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key, uploadId, bucket }),
    });
    throw err;
  }
  await postJson("/api/uploads/multipart/complete", { key, uploadId, parts, bucket }, "Couldn't finish the upload");
  if (clipIsPostMedia(postType)) {
    await postJson(
      `/api/production-items/${itemId}/media`,
      { uploads: [{ key, bucket, contentType: file.type, sizeBytes: file.size, kind: "video" }] },
      "Couldn't add the clip to the post",
    );
  }
  await postJson(
    "/api/uploads/confirm",
    { itemId, key, bucket, contentType: file.type, fileSize: file.size },
    "Couldn't save the clip",
  );
}
