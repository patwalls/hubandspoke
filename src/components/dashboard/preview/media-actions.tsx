"use client";

import { createContext, useContext, useRef, useState } from "react";
import {
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  ImageDownIcon,
  Loader2Icon,
  PencilIcon,
  RefreshCwIcon,
} from "lucide-react";
import { toast } from "sonner";
import { Button, buttonVariants } from "@/components/ui/button";
import { useCanEditBrand } from "@/components/brand-access";
import { trackUsage } from "@/lib/usage/track";

/**
 * Hover overlay with download / copy / (optional) resync buttons for an
 * image OR video. Same buttons + styling as `CommentImage` in
 * `content-activity.tsx`. The parent must be `relative` and have a `group`
 * class so `group-hover` reveals the overlay.
 *
 * Slide URLs are presigned S3 (cross-origin to the app), so we fetch +
 * blob the download instead of leaning on the `<a download>` attribute or
 * `?download=1` — neither works against S3.
 *
 * For images, Copy writes the bitmap to the clipboard. For videos the
 * Clipboard API doesn't support video bytes, so Copy writes the presigned
 * URL as text instead — useful for pasting into Slack / a Notion comment.
 *
 * Download fetches the whole file before the browser saves it — seconds
 * for a video — so the button spins, keeps the overlay showing, and ignores
 * clicks until the file is saved (2026-12-08: the same person's downloads
 * landed 0–2 s apart, the second click on a download that looked dead).
 *
 * The Resync button is optional and shown when `onResync` is provided —
 * the IG Reel simulator passes it for Descript-derived clips so editors
 * can re-render the MP4 after edits in Descript without leaving the page.
 */
export function MediaActions({
  src,
  filename,
  kind = "image",
  onResync,
  editUrl,
  after,
}: {
  src: string;
  filename?: string;
  /** "image" → bitmap copy + image.<ext> default filename. "video" → URL
   *  copy + video.mp4 default filename. */
  kind?: "image" | "video";
  /** When set, render a small "Resync" button alongside Download/Copy. The
   *  callback is async and should return when the resync request has been
   *  acknowledged by the server (we toast on entry/exit). */
  onResync?: () => Promise<void>;
  /** When set, render an "Edit" button (leftmost) that opens the source
   *  composition for this media in a new tab. Used for Descript-derived
   *  videos so editors can jump to the project from the simulator. */
  editUrl?: string | null;
  /** Extra buttons after Copy, in the same hover overlay. A carousel puts
   *  its "All N" here, beside the per-slide Download people already reach
   *  for (2026-11-28: the curator kept saving 4-slide carousels one slide at
   *  a time while "All N" sat unseen in the opposite corner). */
  after?: React.ReactNode;
}) {
  const [copied, setCopied] = useState(false);
  const [resyncing, setResyncing] = useState(false);
  const [downloading, setDownloading] = useState(false);
  // A ref, not the state: a double-click lands before the re-render.
  const downloadingRef = useRef(false);
  // Re-sync pulls a new render into S3 — a change, so view-only users don't get it.
  const canEdit = useCanEditBrand();
  const [error, setError] = useState<string | null>(null);

  const fetchBlob = () => fetchMediaBlob(src);
  const base = useContext(MediaFilenameBase);

  const onDownload = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (downloadingRef.current) return;
    downloadingRef.current = true;
    setDownloading(true);
    setError(null);
    try {
      const blob = await fetchBlob();
      saveBlob(blob, filename || mediaFilename(blob.type, kind, undefined, base));
      trackUsage("media:download");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Download failed");
      setTimeout(() => setError(null), 2500);
    } finally {
      downloadingRef.current = false;
      setDownloading(false);
    }
  };

  const onCopy = async (e: React.MouseEvent) => {
    e.stopPropagation();
    setError(null);
    try {
      if (kind === "video") {
        // Browsers don't allow clipboard.write() with video MIME types.
        // Copy the presigned URL as text — useful for pasting into Slack
        // / Descript / a draft so an editor can grab the file elsewhere.
        await navigator.clipboard.writeText(src);
      } else {
        const blob = await fetchBlob();
        try {
          await navigator.clipboard.write([
            new ClipboardItem({ [blob.type]: blob }),
          ]);
        } catch {
          const png = await blobToPng(blob);
          await navigator.clipboard.write([
            new ClipboardItem({ "image/png": png }),
          ]);
        }
      }
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
      trackUsage("media:copy");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Copy failed");
      setTimeout(() => setError(null), 2500);
    }
  };

  const handleResync = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!onResync || resyncing) return;
    setResyncing(true);
    try {
      await onResync();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Resync failed");
    } finally {
      setResyncing(false);
    }
  };

  return (
    <div
      className={`absolute left-1.5 top-1.5 z-10 flex items-center gap-1 transition-opacity group-hover:opacity-100 ${
        downloading ? "opacity-100" : "opacity-0"
      }`}
    >
      {editUrl && (
        <a
          href={editUrl}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          title="Edit in Descript"
          aria-label="Edit in Descript"
          className={buttonVariants({ variant: "outline", size: "icon-xs" })}
        >
          <PencilIcon />
        </a>
      )}
      {onResync && canEdit && (
        <Button
          type="button"
          variant="outline"
          size="icon-xs"
          onClick={handleResync}
          disabled={resyncing}
          title={resyncing ? "Resyncing…" : "Re-sync from Descript"}
          aria-label="Re-sync from Descript"
        >
          <RefreshCwIcon className={resyncing ? "animate-spin" : undefined} />
        </Button>
      )}
      <Button
        type="button"
        variant="outline"
        size="icon-xs"
        onClick={onDownload}
        title={downloading ? "Downloading…" : "Download"}
        aria-label={kind === "video" ? "Download video" : "Download image"}
        aria-busy={downloading || undefined}
      >
        {downloading ? <Loader2Icon className="animate-spin" /> : <DownloadIcon />}
      </Button>
      <Button
        type="button"
        variant="outline"
        size="icon-xs"
        onClick={onCopy}
        title={
          copied
            ? "Copied"
            : kind === "video"
              ? "Copy video URL"
              : "Copy image"
        }
        aria-label={
          kind === "video"
            ? "Copy video URL to clipboard"
            : "Copy image to clipboard"
        }
      >
        {copied ? <CheckIcon /> : <CopyIcon />}
      </Button>
      {after}
      {error && (
        <span className="absolute -bottom-7 left-0 whitespace-nowrap rounded bg-red-600 px-1.5 py-0.5 text-[10px] text-white">
          {error}
        </span>
      )}
    </div>
  );
}

/**
 * Fetch a media URL's bytes. Tries the direct presigned S3 URL first; if
 * the browser's fetch fails (CORS mismatch on the bucket, or networks that
 * block direct s3.amazonaws.com — hotel/airport WiFi, some corp proxies),
 * falls back to /api/media-proxy, which streams the bytes through the
 * app's own origin (guaranteed-reachable wherever the rest of the UI works).
 */
export async function fetchMediaBlob(src: string): Promise<Blob> {
  try {
    const res = await fetch(src);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.blob();
  } catch (directErr) {
    const key = extractS3Key(src);
    if (!key) throw directErr;
    const proxyUrl = `/api/media-proxy?key=${encodeURIComponent(key)}`;
    const res = await fetch(proxyUrl);
    if (!res.ok) {
      throw new Error(
        `Proxy fallback failed: HTTP ${res.status}${
          directErr instanceof Error ? ` (direct: ${directErr.message})` : ""
        }`,
      );
    }
    return res.blob();
  }
}

/** Save a blob as a file download (the `<a download>` attribute only works
 *  same-origin, so we blob first). */
export function saveBlob(blob: Blob, filename: string) {
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = objectUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoke on the next tick: some browsers start the download async and a
  // synchronous revoke cancels it when several downloads fire in a row.
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

/**
 * Filename for a downloaded slide. Extension comes from the blob's MIME
 * type (`image/jpeg` → `jpeg`, `video/mp4; codecs=…` → `mp4`), falling back
 * to png / mp4 by kind. With `slide` set (1-based) the name is numbered
 * and zero-padded to the carousel's size so the files sort in post order
 * in a file picker (`slide-01.png` … `slide-10.png`). Exported for tests.
 */
export function mediaFilename(
  mimeType: string,
  kind: "image" | "video",
  slide?: { n: number; total: number },
  base?: string | null,
): string {
  const fallbackExt = kind === "video" ? "mp4" : "png";
  const sub = (mimeType.split("/")[1] ?? "").split(";")[0].trim();
  const ext = sub && /^[a-z0-9.+-]+$/i.test(sub) ? sub : fallbackExt;
  if (!slide) return `${base || kind}.${ext}`;
  const width = Math.max(2, String(slide.total).length);
  const n = `slide-${String(slide.n).padStart(width, "0")}`;
  return `${base ? `${base}-` : ""}${n}.${ext}`;
}

/**
 * The file-name stem downloads from one post's preview share, so a day of
 * native publishing doesn't leave ~/Downloads full of `video (7).mp4`:
 * `<post-title>-<platform>` → `how-we-hit-10k-instagram-reel.mp4`,
 * `…-slide-01.png`. Lowercase letters/digits (any script) joined by single
 * hyphens, cut at a word boundary to stay under ~60 characters. Null when
 * the post has no usable title — callers fall back to `video.mp4`.
 * Exported for unit testing.
 */
export function mediaFilenameBase(
  title: string | null | undefined,
  platform?: string | null,
): string | null {
  const slug = (s: string) =>
    s
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-+|-+$/g, "");
  let stem = slug(title ?? "");
  if (!stem) return null;
  if (stem.length > 60) {
    const cut = stem.slice(0, 60);
    const lastHyphen = cut.lastIndexOf("-");
    stem = lastHyphen >= 20 ? cut.slice(0, lastHyphen) : cut;
  }
  const tail = platform ? slug(platform) : "";
  return tail ? `${stem}-${tail}` : stem;
}

/** Set by `ContentPreview` around a post's simulator so every
 *  `MediaActions` / "Download all" inside names its files after the post. */
export const MediaFilenameBase = createContext<string | null>(null);

/** Parse the bucket-relative S3 key out of a presigned GetObject URL. Used
 *  by the proxy fallback so MediaActions can route around CORS / blocked-
 *  S3 networks without each call site needing to thread the key as a
 *  separate prop. Returns null when the URL isn't a recognized S3 shape
 *  (in which case the caller surfaces the original error). Exported for
 *  unit testing. */
export function extractS3Key(presignedUrl: string): string | null {
  try {
    const u = new URL(presignedUrl);
    if (!u.hostname.endsWith("amazonaws.com")) return null;
    const path = u.pathname.replace(/^\/+/, "");
    if (!path) return null;
    // Two URL styles to handle:
    //   - Path-style:        s3.<region>.amazonaws.com/<bucket>/<key...>
    //   - Virtual-hosted:    <bucket>.s3.<region>.amazonaws.com/<key...>
    // Path-style starts with `s3.` (or just `s3-`); virtual-hosted has
    // the bucket as the leftmost host label.
    const isPathStyle = u.hostname.startsWith("s3.") || u.hostname.startsWith("s3-");
    if (isPathStyle) {
      const slash = path.indexOf("/");
      if (slash === -1) return null;
      return path.slice(slash + 1);
    }
    return path;
  } catch {
    return null;
  }
}

async function blobToPng(blob: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D not supported");
  ctx.drawImage(bitmap, 0, 0);
  return await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error("toBlob failed"))),
      "image/png",
    );
  });
}

/**
 * The video's cover picture when it has its own (not the video file itself —
 * older rows mirror the MP4 key into the poster column). Exported for tests.
 */
export function coverPictureSrc(slide: { url?: string | null; posterUrl?: string | null }): string | null {
  const poster = slide.posterUrl;
  if (!poster) return null;
  const path = (u: string) => {
    try {
      return new URL(u, "http://x").pathname;
    } catch {
      return u.split("?")[0];
    }
  };
  if (slide.url && path(slide.url) === path(poster)) return null;
  if (/\.(mp4|mov|m4v|webm)$/i.test(path(poster))) return null;
  return poster;
}

/**
 * Download a video's cover picture (clip-cover M1): the frame the editor
 * picked in the clip editor, title card included, saved next to the MP4 as
 * `<post>-cover.jpg` for the platform's "edit cover" upload. Goes in a
 * video's `MediaActions` `after` slot. Mark: `media:download-cover`.
 */
export function CoverDownloadButton({ src }: { src: string }) {
  const [busy, setBusy] = useState(false);
  const base = useContext(MediaFilenameBase);
  const onClick = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (busy) return;
    setBusy(true);
    try {
      const blob = await fetchMediaBlob(src);
      const name = mediaFilename(blob.type, "image", undefined, base);
      saveBlob(blob, name.replace(/\.([a-z0-9]+)$/i, "-cover.$1"));
      trackUsage("media:download-cover");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Download failed");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button
      type="button"
      variant="outline"
      size="icon-xs"
      onClick={onClick}
      title={busy ? "Downloading…" : "Download the cover picture"}
      aria-label="Download cover"
      aria-busy={busy || undefined}
    >
      {busy ? <Loader2Icon className="animate-spin" /> : <ImageDownIcon />}
    </Button>
  );
}
