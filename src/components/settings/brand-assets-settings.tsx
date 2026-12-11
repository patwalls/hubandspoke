"use client";

import { useLocalDate } from "@/lib/hooks/use-local-date";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { usesCtaOffer } from "@/lib/cta-offer-brands";
import { useCanEditBrand } from "@/components/brand-access";
import { trackUsage } from "@/lib/usage/track";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  DownloadIcon,
  UploadIcon,
  Loader2Icon,
  Trash2Icon,
  FileIcon,
  CopyIcon,
} from "lucide-react";

export interface WatermarkFile {
  id: string;
  fileName: string;
  sizeBytes: number | null;
  createdAt: string;
}

/** Another brand whose watermark files can be copied in (brand-setup M3). */
export interface CopySource {
  slug: string;
  label: string;
  fileCount: number;
}

interface Props {
  brand: string;
  copySources?: CopySource[];
  brandLabel: string;
  initialWatermarks: WatermarkFile[];
  initialGuidelines: string | null;
  initialCtaFallbackUrl: string | null;
}

const VIEW_ONLY_TITLE = "View only — you don't have edit access to this brand";

function formatBytes(bytes: number | null) {
  if (!bytes) return null;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function BrandAssetsSettings({
  brand,
  brandLabel,
  initialWatermarks,
  initialGuidelines,
  initialCtaFallbackUrl,
  copySources = [],
}: Props) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const canEdit = useCanEditBrand(brand);
  const viewOnlyTitle = canEdit ? undefined : VIEW_ONLY_TITLE;
  const formatDate = useLocalDate();
  const [watermarks, setWatermarks] = useState<WatermarkFile[]>(initialWatermarks);
  const [uploadState, setUploadState] = useState<"idle" | "uploading" | "error">("idle");
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [copyState, setCopyState] = useState<
    { kind: "idle" } | { kind: "copying"; from: string } | { kind: "done" | "error"; text: string }
  >({ kind: "idle" });

  async function handleCopyFrom(src: CopySource) {
    setCopyState({ kind: "copying", from: src.label });
    trackUsage(`brand-assets:copy-from:${watermarks.length === 0 ? "empty" : "set"}`, brand);
    try {
      const res = await fetch("/api/brand-assets/watermark/copy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ brand, fromBrand: src.slug }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Copy failed");
      const copied = (json.copied ?? []) as WatermarkFile[];
      const skipped = Number(json.skipped ?? 0);
      setWatermarks((prev) => [...copied, ...prev]);
      const n = copied.length;
      setCopyState({
        kind: "done",
        text:
          n === 0
            ? `${brandLabel} already has every file from ${src.label}.`
            : `Copied ${n} file${n === 1 ? "" : "s"} from ${src.label}` +
              (skipped > 0 ? ` (${skipped} already here)` : "") +
              ".",
      });
    } catch (err) {
      setCopyState({ kind: "error", text: err instanceof Error ? err.message : "Copy failed" });
    }
  }

  const [guidelines, setGuidelines] = useState(initialGuidelines ?? "");
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");

  const [ctaFallbackUrl, setCtaFallbackUrl] = useState(initialCtaFallbackUrl ?? "");
  const [ctaSaveState, setCtaSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [ctaError, setCtaError] = useState<string | null>(null);

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;

    setUploadState("uploading");
    setUploadError(null);

    try {
      const presignRes = await fetch("/api/brand-assets/watermark/presign", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          brand,
          fileName: file.name,
          contentType: file.type || "application/octet-stream",
          fileSize: file.size,
        }),
      });
      if (!presignRes.ok) {
        const { error } = await presignRes.json();
        throw new Error(error ?? "Failed to get upload URL");
      }
      const { uploadUrl, key } = await presignRes.json();

      const putRes = await fetch(uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": file.type || "application/octet-stream" },
        body: file,
      });
      if (!putRes.ok) throw new Error("Upload to S3 failed");

      const confirmRes = await fetch("/api/brand-assets/watermark/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          brand,
          key,
          fileName: file.name,
          fileSize: file.size,
        }),
      });
      if (!confirmRes.ok) {
        const { error } = await confirmRes.json();
        throw new Error(error ?? "Failed to confirm upload");
      }
      const { id } = await confirmRes.json();

      setWatermarks((prev) => [
        {
          id,
          fileName: file.name,
          sizeBytes: file.size,
          createdAt: new Date().toISOString(),
        },
        ...prev,
      ]);
      setUploadState("idle");
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : "Upload failed");
      setUploadState("error");
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  async function handleDelete(id: string) {
    setDeletingId(id);
    try {
      const res = await fetch(`/api/brand-assets/watermark/${id}`, {
        method: "DELETE",
      });
      if (!res.ok) throw new Error("Delete failed");
      setWatermarks((prev) => prev.filter((w) => w.id !== id));
    } catch {
      // leave item in list on failure — user can retry
    } finally {
      setDeletingId(null);
    }
  }

  async function handleSaveGuidelines() {
    setSaveState("saving");
    try {
      const res = await fetch("/api/brand-settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ brand, brandGuidelines: guidelines || null }),
      });
      if (!res.ok) throw new Error("Save failed");
      setSaveState("saved");
      setTimeout(() => setSaveState("idle"), 2000);
    } catch {
      setSaveState("error");
      setTimeout(() => setSaveState("idle"), 3000);
    }
  }

  async function handleSaveCtaFallback() {
    setCtaSaveState("saving");
    setCtaError(null);
    try {
      const res = await fetch("/api/brand-settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ brand, ctaFallbackUrl: ctaFallbackUrl.trim() || null }),
      });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        throw new Error(json.error || "Save failed");
      }
      setCtaSaveState("saved");
      setTimeout(() => setCtaSaveState("idle"), 2000);
    } catch (err) {
      setCtaError(err instanceof Error ? err.message : "Failed to save.");
      setCtaSaveState("error");
      setTimeout(() => setCtaSaveState("idle"), 3000);
    }
  }

  return (
    <div className="space-y-8 max-w-2xl">
      <div>
        <h2 className="text-lg font-semibold">{brandLabel} — Brand Assets</h2>
        <p className="text-sm text-muted-foreground mt-1">
          Upload brand assets that editors can download when producing content.
        </p>
      </div>

      {/* Watermarks */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-sm font-medium">Watermarks</h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              ZIP or image files editors download from the Actions menu on any content item.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {copySources.length > 0 && (
              <DropdownMenu>
                <DropdownMenuTrigger
                  disabled={copyState.kind === "copying" || !canEdit}
                  title={viewOnlyTitle ?? "Copy another brand's watermark files into this brand"}
                  render={
                    <Button variant="outline" size="sm">
                      {copyState.kind === "copying" ? (
                        <Loader2Icon className="size-3.5 animate-spin mr-1.5" />
                      ) : (
                        <CopyIcon className="size-3.5 mr-1.5" />
                      )}
                      Copy from…
                    </Button>
                  }
                />
                <DropdownMenuContent align="end" className="min-w-72">
                  <DropdownMenuGroup>
                    <DropdownMenuLabel>Copy watermark files from</DropdownMenuLabel>
                    {copySources.map((src) => (
                      <DropdownMenuItem key={src.slug} onClick={() => handleCopyFrom(src)}>
                        <span className="flex-1 whitespace-nowrap">{src.label}</span>
                        <span className="text-xs text-muted-foreground tabular-nums">
                          {src.fileCount} file{src.fileCount === 1 ? "" : "s"}
                        </span>
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={() => fileInputRef.current?.click()}
              disabled={uploadState === "uploading" || !canEdit}
              title={viewOnlyTitle}
            >
              {uploadState === "uploading" ? (
                <Loader2Icon className="size-3.5 animate-spin mr-1.5" />
              ) : (
                <UploadIcon className="size-3.5 mr-1.5" />
              )}
              Upload file
            </Button>
          </div>
        </div>

        {watermarks.length > 0 ? (
          <div className="rounded-md border divide-y">
            {watermarks.map((wm) => (
              <div key={wm.id} className="flex items-center gap-3 px-3 py-2.5">
                <FileIcon className="size-4 text-muted-foreground shrink-0" />
                <div className="flex-1 min-w-0">
                  <p className="text-sm truncate">{wm.fileName}</p>
                  <p className="text-xs text-muted-foreground">
                    {[
                      formatBytes(wm.sizeBytes),
                      formatDate(wm.createdAt),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    (window.location.href = `/api/brand-assets/watermark/download?id=${wm.id}`)
                  }
                >
                  <DownloadIcon className="size-3.5" />
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-destructive hover:text-destructive"
                  onClick={() => handleDelete(wm.id)}
                  disabled={deletingId === wm.id || !canEdit}
                  title={viewOnlyTitle}
                >
                  {deletingId === wm.id ? (
                    <Loader2Icon className="size-3.5 animate-spin" />
                  ) : (
                    <Trash2Icon className="size-3.5" />
                  )}
                </Button>
              </div>
            ))}
          </div>
        ) : (
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={uploadState === "uploading" || !canEdit}
            title={viewOnlyTitle}
            className="w-full flex flex-col items-center gap-2 p-8 rounded-md border-2 border-dashed text-muted-foreground hover:text-foreground hover:border-foreground/30 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {uploadState === "uploading" ? (
              <>
                <Loader2Icon className="size-5 animate-spin" />
                <span className="text-sm">Uploading…</span>
              </>
            ) : (
              <>
                <UploadIcon className="size-5" />
                <span className="text-sm font-medium">No watermarks uploaded yet</span>
                <span className="text-xs">ZIP or image files, up to 200 MB each</span>
              </>
            )}
          </button>
        )}

        {uploadError && (
          <p className="text-xs text-destructive">{uploadError}</p>
        )}
        {copyState.kind === "copying" && (
          <p className="text-xs text-muted-foreground">Copying files from {copyState.from}…</p>
        )}
        {copyState.kind === "done" && (
          <p className="text-xs text-muted-foreground" role="status">{copyState.text}</p>
        )}
        {copyState.kind === "error" && (
          <p className="text-xs text-destructive">{copyState.text}</p>
        )}

        <input
          ref={fileInputRef}
          type="file"
          accept=".zip,.png,.jpg,.jpeg,.gif,.webp,.svg,application/zip,application/x-zip-compressed,image/*"
          className="hidden"
          onChange={handleFileChange}
          disabled={!canEdit}
        />
      </section>

      {/* Brand Guidelines */}
      <section className="space-y-3">
        <div>
          <h3 className="text-sm font-medium">Brand Guidelines</h3>
          <p className="text-xs text-muted-foreground mt-0.5">
            Links, notes, and references for this brand — media kit, fonts,
            style guides, etc.
          </p>
        </div>

        <Textarea
          value={guidelines}
          onChange={(e) => setGuidelines(e.target.value)}
          placeholder="Paste links and notes here, e.g.&#10;Brand media kit: https://…&#10;Preferred font: Inter&#10;Color palette: #1a1a1a / #ffffff"
          className="min-h-40 font-mono text-sm resize-y"
          disabled={!canEdit}
        />

        <div className="flex items-center gap-3">
          <Button
            size="sm"
            onClick={handleSaveGuidelines}
            disabled={saveState === "saving" || !canEdit}
            title={viewOnlyTitle}
          >
            {saveState === "saving" && (
              <Loader2Icon className="size-3.5 animate-spin mr-1.5" />
            )}
            {saveState === "saved" ? "Saved" : "Save"}
          </Button>
          {saveState === "saved" && (
            <span className="text-xs text-muted-foreground">Changes saved.</span>
          )}
          {saveState === "error" && (
            <span className="text-xs text-destructive">Failed to save.</span>
          )}
        </div>
      </section>

      {usesCtaOffer(brand) && (
        <section className="space-y-3">
          <div>
            <h3 className="text-sm font-medium">Fallback CTA offer</h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              Where posts send people when their format has no CTA offer rule,
              or the rule can&apos;t find a link. Each post&apos;s UTMs are added
              automatically. Paste the real offer page, not a clickhubspot
              short link.
            </p>
          </div>

          <Input
            type="url"
            value={ctaFallbackUrl}
            onChange={(e) => setCtaFallbackUrl(e.target.value)}
            placeholder="https://offers.hubspot.com/…"
            className="text-sm"
            disabled={!canEdit}
          />

          <div className="flex items-center gap-3">
            <Button
              size="sm"
              onClick={handleSaveCtaFallback}
              disabled={ctaSaveState === "saving" || !canEdit}
              title={viewOnlyTitle}
            >
              {ctaSaveState === "saving" && (
                <Loader2Icon className="size-3.5 animate-spin mr-1.5" />
              )}
              {ctaSaveState === "saved" ? "Saved" : "Save"}
            </Button>
            {ctaSaveState === "error" && (
              <span className="text-xs text-destructive">{ctaError ?? "Failed to save."}</span>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
