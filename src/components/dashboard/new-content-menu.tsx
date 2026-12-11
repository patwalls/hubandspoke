"use client";

// The nav's "New" button (flag `newsletterDrafter`): start a piece of content
// from anywhere in the app. The menu lists every kind we make; each kind's
// dialog asks for what it needs — above all the PILLAR content it is made
// from, and the ANGLE (what it's about; the drafts steer by it) — and then
// opens the right editor. Newsletter: brand, newsletter format, its pillar
// content (a video for one-video formats; for roundups, the brand's videos
// and case studies from the last N days, picked by the drafter), angle, send
// date → the newsletter editor. Posts (NEW_POST_KINDS): brand, format,
// pillar video, angle → the design editor (an IG post with a template), the
// clip editor (reels, Shorts, video posts on X) or the post's page, where
// the Draft Algorithm writes the copy (src/lib/services/new-post.ts). An
// editor opens on the Repurposed queue with the post in the URL, like the
// queue's own, so a reload comes back to it. A post can instead be made from
// a FINISHED CLIP the editor already cut (the box under the angle): the post
// is made, still linked to its pillar, the clip is uploaded onto it, and its
// page opens — the caption is written from the clip once it's transcribed.
// "Upload mp4" (the menu's last item) is that, without picking a kind first:
// pillar → format → the file, and the format's channel says which platform
// the post is for (UploadClipDialog, listUploadClipFormats).

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, ChevronDown, FileVideo, Loader2, Mail, Plus, Sparkles, UploadCloud, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { PlatformIcon } from "@/components/ui/platform-icon";
import { BrandAvatar } from "@/components/ui/brand-avatar";
import { useFeatureFlags } from "@/components/clip-editor/use-feature-flags";
import { cn } from "@/lib/utils";
import { NEW_POST_KINDS, takesUploadedClip, type NewPostKind } from "@/lib/new-post-kinds";
import { FINISHED_CLIP_ACCEPT, isFinishedClipFile, uploadFinishedClip } from "@/components/dashboard/upload-finished-clip";
import { PillarVideoPicker, type PillarVideo } from "@/components/dashboard/pillar-video-picker";
import { CLIP_PARAM } from "@/components/clip-editor/drafts";
import { announceRestoredEditor } from "@/components/dashboard/use-dialog-url";
import { useCanEditBrand, useEditableBrands } from "@/components/brand-access";

interface BrandOption {
  slug: string;
  label: string;
  disabled?: boolean;
  parent?: string | null;
  avatar?: string | null;
  color?: string | null;
}

interface FormatOption {
  id: string;
  name: string;
  hasSkill: boolean;
  kind: "roundup" | "single_video";
}

interface VideoOption extends PillarVideo {
  usedBySlot?: string | null;
  hasTranscript?: boolean;
}

/** Every kind of content the menu offers, in order — the newsletter, then the
 *  posts — split by a divider; `platform` draws its logo. */
const KIND_GROUPS: { key: "newsletter" | NewPostKind; label: string; platform: string }[][] = [
  [{ key: "newsletter", label: "Newsletter", platform: "newsletter" }],
  NEW_POST_KINDS.map((k) => ({ key: k.key, label: k.label, platform: k.platform })),
];

export function NewContentMenu({
  brands,
  currentBrand,
}: {
  brands: BrandOption[];
  currentBrand: string | null;
}) {
  const flags = useFeatureFlags();
  const editable = useEditableBrands();
  const [open, setOpen] = useState<"newsletter" | "upload" | NewPostKind | null>(null);
  // Only brands the user can edit can get new content; no such brand → no menu.
  const creatable = brands.filter(
    (b) => b.slug !== "all" && !b.disabled && (editable === "all" || editable.includes(b.slug)),
  );
  if (!flags?.newsletterDrafter || creatable.length === 0) return null;
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label="Create new content"
          data-testid="new-content"
          className="flex h-7 items-center gap-1 rounded-md bg-primary pl-2 pr-1.5 text-xs font-medium text-primary-foreground shadow-sm transition-colors hover:bg-primary/90 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Plus className="size-3.5" />
          <span className="hidden sm:inline">New</span>
          <ChevronDown className="size-3.5 opacity-70" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-44">
          {KIND_GROUPS.map((group, i) => (
            <DropdownMenuGroup key={i}>
              {i > 0 && <DropdownMenuSeparator />}
              {group.map((k) => (
                <DropdownMenuItem
                  key={k.key}
                  onClick={() => setOpen(k.key)}
                  className="cursor-pointer gap-2 whitespace-nowrap"
                  data-testid={`new-content-${k.key}`}
                >
                  <PlatformIcon
                    platform={k.platform}
                    size={15}
                    inheritColor
                    className="text-muted-foreground"
                  />
                  <span className="flex-1">{k.label}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onClick={() => setOpen("upload")}
            className="cursor-pointer gap-2 whitespace-nowrap"
            data-testid="new-content-upload"
          >
            <UploadCloud className="size-[15px] text-muted-foreground" />
            <span className="flex-1">Upload mp4</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {open === "newsletter" && (
        <NewNewsletterDialog
          brands={creatable}
          initialBrand={currentBrand}
          onClose={() => setOpen(null)}
        />
      )}
      {open === "upload" && (
        <UploadClipDialog
          brands={creatable}
          initialBrand={currentBrand}
          onClose={() => setOpen(null)}
        />
      )}
      {open && open !== "newsletter" && open !== "upload" && (
        <NewPostFlow
          key={open}
          kind={open}
          brands={creatable}
          initialBrand={currentBrand}
          onClose={() => setOpen(null)}
        />
      )}
    </>
  );
}

/** An undrafted scheduled edition (a queue newsletter): its brand, format and
 *  send date are set; the dialog asks for the pillar and angle, then drafts it. */
export interface NewsletterSlot {
  draftId: string;
  brand: string;
  formatId: string;
  sendDate: string | null;
  /** A video the edition is already pinned to (a How-To's), else null. */
  sourceItemId: string | null;
  notes: string | null;
}

/** Brand → format → pillar content → send date → the newsletter editor. With
 *  `slot`, starts that existing edition instead (brand, format, date fixed)
 *  and calls `onStarted` rather than navigating. */
export function NewNewsletterDialog({
  brands,
  initialBrand,
  onClose,
  slot,
  onStarted,
}: {
  brands: BrandOption[];
  initialBrand: string | null;
  onClose: () => void;
  slot?: NewsletterSlot;
  onStarted?: () => void;
}) {
  const router = useRouter();
  const [brand, setBrand] = useState(
    slot
      ? slot.brand
      : brands.some((b) => b.slug === initialBrand)
        ? initialBrand!
        : (brands[0]?.slug ?? ""),
  );
  // Loaded per brand / per format: a list for another brand or format means "loading".
  const [formatsFor, setFormatsFor] = useState<{
    brand: string;
    list: FormatOption[];
  } | null>(null);
  const [formatId, setFormatId] = useState("");
  const [videosFor, setVideosFor] = useState<{
    formatId: string;
    list: VideoOption[];
  } | null>(null);
  const [sourceItemId, setSourceItemId] = useState(slot?.sourceItemId ?? "");
  /** Roundup formats: the issue is about one piece of pillar content, or a roundup the drafter assembles.
   *  Starts on one piece, the common case (Pat, 2026-10-27); a queue slot leaves the pillar unpicked. */
  const [mode, setMode] = useState<"one" | "roundup">("one");
  const [brandVideosFor, setBrandVideosFor] = useState<{
    brand: string;
    list: VideoOption[];
  } | null>(null);
  const [days, setDays] = useState(7);
  const [notes, setNotes] = useState(slot?.notes ?? "");
  const [sendDate, setSendDate] = useState(slot?.sendDate ?? "");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!brand) return;
    let cancelled = false;
    void fetch(`/api/newsletter-drafts?brand=${encodeURIComponent(brand)}`)
      .then((r) => (r.ok ? r.json() : { formats: [] }))
      .then((j: { formats: FormatOption[] }) => {
        if (cancelled) return;
        setFormatsFor({ brand, list: j.formats });
        setFormatId(
          slot?.formatId ??
            j.formats.find((f) => f.hasSkill)?.id ??
            j.formats[0]?.id ??
            "",
        );
      });
    return () => {
      cancelled = true;
    };
  }, [brand, slot?.formatId]);

  const formats = formatsFor?.brand === brand ? formatsFor.list : null;
  const format = formats?.find((f) => f.id === formatId) ?? null;
  useEffect(() => {
    if (format?.kind !== "single_video") return;
    let cancelled = false;
    void fetch(
      `/api/newsletter-drafts/videos?formatId=${encodeURIComponent(format.id)}`,
    )
      .then((r) => (r.ok ? r.json() : { videos: [] }))
      .then((j: { videos: VideoOption[] }) => {
        if (cancelled) return;
        setVideosFor({ formatId: format.id, list: j.videos });
        if (!slot)
          setSourceItemId(
            j.videos.find((v) => !v.usedBySlot)?.id ?? j.videos[0]?.id ?? "",
          );
      });
    return () => {
      cancelled = true;
    };
  }, [format?.id, format?.kind, slot]);
  const videos = format && videosFor?.formatId === format.id ? videosFor.list : null;
  // One piece for a roundup format: the brand's recent videos (any channel).
  useEffect(() => {
    if (!brand || format?.kind !== "roundup" || mode !== "one") return;
    let cancelled = false;
    void fetch(`/api/newsletter-drafts/videos?brand=${encodeURIComponent(brand)}`)
      .then((r) => (r.ok ? r.json() : { videos: [] }))
      .then((j: { videos: VideoOption[] }) => {
        if (cancelled) return;
        setBrandVideosFor({ brand, list: j.videos });
        setSourceItemId((cur) =>
          j.videos.some((v) => v.id === cur && v.hasTranscript !== false)
            ? cur
            : slot
              ? ""
              : (j.videos.find((v) => v.hasTranscript !== false)?.id ?? ""),
        );
      });
    return () => {
      cancelled = true;
    };
  }, [brand, format?.kind, mode, slot]);
  const brandVideos = brandVideosFor?.brand === brand ? brandVideosFor.list : null;
  const onePiece = format?.kind === "single_video" || mode === "one";
  const pickList = format?.kind === "single_video" ? videos : brandVideos;

  const canEdit = useCanEditBrand(brand || null);
  const ready = canEdit && !!formatId && (!onePiece || (!!pickList && !!sourceItemId)) && !creating;

  async function create() {
    if (!ready) return;
    setCreating(true);
    setError(null);
    try {
      const res = slot
        ? await fetch(`/api/newsletter-drafts/${slot.draftId}/draft`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              notes: notes.trim() || null,
              sourceItemId: onePiece ? sourceItemId : null,
            }),
          })
        : await fetch("/api/newsletter-drafts", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              formatId,
              sendDate: sendDate || null,
              notes: notes.trim() || null,
              ...(onePiece ? { sourceItemId } : { days }),
            }),
          });
      const json = (await res.json().catch(() => ({}))) as {
        id?: string;
        error?: string;
      };
      if (slot) {
        if (!res.ok) throw new Error(json.error ?? "Couldn't start the draft");
        onStarted?.();
        return;
      }
      if (!res.ok || !json.id)
        throw new Error(json.error ?? "Couldn't start the draft");
      onClose();
      router.push(`/${brand}/newsletters?open=${json.id}`);
    } catch (e) {
      setError((e as Error).message);
      setCreating(false);
    }
  }

  const field =
    "h-9 w-full rounded-lg border border-input bg-background px-2.5 text-sm";
  return (
    <Dialog open onOpenChange={(o) => !o && !creating && onClose()}>
      <DialogContent className="flex max-h-[92vh] flex-col gap-0 p-0 sm:max-w-lg">
        <div className="flex items-center gap-3 border-b px-5 py-4">
          <span className="flex size-9 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <Mail className="size-4" />
          </span>
          <div className="flex flex-col">
            <DialogTitle className="text-base font-semibold">
              {slot ? "Start newsletter" : "New newsletter"}
            </DialogTitle>
            <span className="text-xs text-muted-foreground">
              Pick what it&apos;s made from; the draft writes itself into the
              format&apos;s template.
            </span>
          </div>
        </div>
        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 py-4">
          {brands.length > 1 && !slot && (
            <label className="flex flex-col gap-1.5 text-sm">
              <span className="text-xs font-medium text-muted-foreground">
                Brand
              </span>
              <select
                className={field}
                value={brand}
                onChange={(e) => setBrand(e.target.value)}
              >
                {brands.map((b) => (
                  <option key={b.slug} value={b.slug}>
                    {b.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="flex flex-col gap-1.5 text-sm">
            <span className="text-xs font-medium text-muted-foreground">
              Newsletter
            </span>
            {formats === null ? (
              <span className="flex h-9 items-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="size-3.5 animate-spin" /> Loading formats…
              </span>
            ) : formats.length === 0 ? (
              <span className="flex h-9 items-center text-xs text-muted-foreground">
                No newsletter formats for this brand yet.
              </span>
            ) : (
              <select
                className={field}
                value={formatId}
                onChange={(e) => setFormatId(e.target.value)}
                disabled={!!slot}
              >
                {formats.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                    {f.hasSkill ? "" : " (no Skill yet)"}
                  </option>
                ))}
              </select>
            )}
          </label>

          <div className="flex flex-col gap-1.5 text-sm">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">
                Pillar content
              </span>
              {format?.kind === "roundup" && (
                <div
                  className="flex items-center rounded-lg border bg-muted/50 p-0.5 text-xs"
                  role="radiogroup"
                  aria-label="What the issue is about"
                >
                  {(
                    [
                      ["one", "One piece"],
                      ["roundup", "Roundup"],
                    ] as const
                  ).map(([m, label]) => (
                    <button
                      key={m}
                      type="button"
                      role="radio"
                      aria-checked={mode === m}
                      onClick={() => setMode(m)}
                      className={cn(
                        "rounded-md px-2.5 py-1 font-medium transition-colors",
                        mode === m
                          ? "bg-background text-foreground shadow-sm"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}
            </div>
            {onePiece ? (
              pickList === null ? (
                <span className="flex h-9 items-center gap-2 text-xs text-muted-foreground">
                  <Loader2 className="size-3.5 animate-spin" /> Loading videos…
                </span>
              ) : (
                <>
                  <PillarVideoPicker
                    videos={pickList}
                    value={sourceItemId}
                    onChange={setSourceItemId}
                    noteFor={(v) => {
                      const o = v as VideoOption;
                      return o.usedBySlot
                        ? { text: "already used", blocks: false }
                        : o.hasTranscript === false
                          ? { text: "no transcript yet", blocks: true }
                          : null;
                    }}
                    emptyText={
                      format?.kind === "single_video"
                        ? "No recent videos on this format's channels"
                        : "No recent videos for this brand"
                    }
                    testId="newsletter-pillar"
                    previewTestId="newsletter-pillar-preview"
                  />
                  {format?.kind === "roundup" && (
                    <span className="text-xs text-muted-foreground">
                      The whole issue is about this video: every story section takes a different angle on it.
                    </span>
                  )}
                </>
              )
            ) : (
              <div className="flex items-start gap-2 rounded-lg border bg-muted/40 px-3 py-2.5 text-xs text-muted-foreground">
                <Sparkles className="mt-0.5 size-3.5 shrink-0 text-pink-500" />
                <span>
                  The drafter picks the stories itself: this brand&apos;s videos
                  and case studies published in the last{" "}
                  <select
                    className="mx-0.5 h-6 rounded border border-input bg-background px-1 text-xs text-foreground"
                    value={days}
                    onChange={(e) => setDays(Number(e.target.value))}
                  >
                    {[7, 14, 30].map((d) => (
                      <option key={d} value={d}>
                        {d} days
                      </option>
                    ))}
                  </select>
                  , one per section of the template. You can swap any of them in
                  the editor.
                </span>
              </div>
            )}
          </div>

          <AngleField
            value={notes}
            onChange={setNotes}
            placeholder="e.g. Open on how I can't stop thinking about this business, then the why: automated marketing and SEO"
            hint="What this issue is about: a topic, a point to make, a part of the video. The drafter builds the issue around it; leave it blank and it picks."
          />

          <label className="flex w-44 flex-col gap-1.5 text-sm">
            <span className="text-xs font-medium text-muted-foreground">
              Send date
            </span>
            <Input
              type="date"
              className="h-9"
              value={sendDate}
              onChange={(e) => setSendDate(e.target.value)}
              disabled={!!slot}
            />
          </label>
          {error && <p className="text-xs text-destructive">{error}</p>}
        </div>
        <div className="flex items-center justify-between gap-3 border-t px-5 py-3">
          <span className="text-xs text-muted-foreground">
            One Claude run, usually a few minutes.
          </span>
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={onClose}
              disabled={creating}
            >
              Cancel
            </Button>
            <Button
              size="sm"
              onClick={create}
              disabled={!ready}
              data-testid="new-newsletter-create"
            >
              {creating ? <Loader2 className="animate-spin" /> : <Sparkles />}
              Create &amp; draft
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** The ANGLE: what the piece is about, in the editor's words. Its own full
 *  row — the drafts treat it as the brief. */
function AngleField({
  value,
  onChange,
  placeholder,
  hint,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  hint: string;
}) {
  return (
    <label className="flex flex-col gap-1.5 text-sm">
      <span className="text-xs font-medium text-muted-foreground">
        Angle <span className="font-normal">(optional)</span>
      </span>
      <Textarea
        className="min-h-20 text-sm"
        rows={3}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        data-testid="new-content-angle"
      />
      <span className="text-xs text-muted-foreground">{hint}</span>
    </label>
  );
}

/** "Finished clip": a short / clip the editor already cut, posted as-is. */
function FinishedClipField({
  file,
  onChange,
  onInvalid,
  disabled,
  required = false,
}: {
  file: File | null;
  onChange: (f: File | null) => void;
  onInvalid: () => void;
  disabled: boolean;
  /** Upload mp4: the clip is the whole point, so no "(optional)" or alternative. */
  required?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const take = (f: File | undefined) => {
    if (!f) return;
    if (isFinishedClipFile(f)) onChange(f);
    else onInvalid();
  };
  return (
    <div className="flex flex-col gap-1.5 text-sm">
      <span className="text-xs font-medium text-muted-foreground">
        Finished clip {!required && <span className="font-normal">(optional)</span>}
      </span>
      <input
        ref={inputRef}
        type="file"
        accept={FINISHED_CLIP_ACCEPT}
        className="hidden"
        data-testid="new-post-clip-input"
        onChange={(e) => {
          take(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      {file ? (
        <div
          className="flex items-center gap-2.5 rounded-lg border bg-muted/40 px-3 py-2.5"
          data-testid="new-post-clip-file"
        >
          <FileVideo className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate text-sm">{file.name}</span>
          <span className="shrink-0 text-xs text-muted-foreground">
            {(file.size / (1024 * 1024)).toFixed(1)} MB
          </span>
          {!disabled && (
            <button
              type="button"
              onClick={() => onChange(null)}
              aria-label="Remove the clip"
              className="rounded p-0.5 text-muted-foreground hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>
      ) : (
        <button
          type="button"
          disabled={disabled}
          onClick={() => inputRef.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            take(e.dataTransfer.files?.[0]);
          }}
          className={cn(
            "flex items-center justify-center gap-2 rounded-lg border border-dashed px-3 py-3 text-xs text-muted-foreground transition-colors hover:border-foreground/40 hover:text-foreground",
            dragging && "border-foreground/60 bg-muted/50 text-foreground",
          )}
          data-testid="new-post-clip-drop"
        >
          <UploadCloud className="size-4" />
          Already cut it? Drop the .mp4 here, or click to choose
        </button>
      )}
      <span className="text-xs text-muted-foreground">
        {required ? "Posted as-is." : "Posts your clip as-is instead of drafting one from the video."} The caption is written from what&apos;s said in it.
      </span>
    </div>
  );
}

interface PostFormatOption {
  id: string;
  name: string;
  editor: "design" | "clip" | "post";
}

interface PillarOption extends PillarVideo {
  hasTranscript: boolean;
  hasVideo: boolean;
}

const EDITOR_LINE: Record<PostFormatOption["editor"], string> = {
  design: "Opens in the design editor, drafted from the video.",
  clip: "Opens in the clip editor on the moment AI picks.",
  post: "Opens the post with its copy drafted.",
};

/** A new post: the dialog, then the editor it opens in. */
function NewPostFlow({
  kind,
  brands,
  initialBrand,
  onClose,
}: {
  kind: NewPostKind;
  brands: BrandOption[];
  initialBrand: string | null;
  onClose: () => void;
}) {
  const router = useRouter();
  const toPost = (brand: string, id: string) => {
    onClose();
    router.push(`/${brand}/content/${id}`);
  };
  // An editor opens where the queue opens it — the Repurposed queue with the
  // post in the URL (`?item=` design, `?clip=` clip), so a reload or a sent
  // link comes back to the same draft (RestoredDesignEditor /
  // RestoredClipEditor), never a lost one.
  const toEditor = (brand: string, param: string, id: string) => {
    onClose();
    router.push(`/${brand}/queue/repurposed?${param}=${encodeURIComponent(id)}`);
    // Already on that queue: no remount, so tell its editor (no-op elsewhere).
    announceRestoredEditor(param, id);
  };
  return (
    <NewPostDialog
      kind={kind}
      brands={brands}
      initialBrand={initialBrand}
      onClose={onClose}
      onCreated={(brand, r) => {
        if (r.editor === "design") return toEditor(brand, "item", r.productionItemId);
        if (r.editor === "clip" && r.clipIdeaId) return toEditor(brand, CLIP_PARAM, r.clipIdeaId);
        toPost(brand, r.productionItemId);
      }}
    />
  );
}

/** The brand is the title ("New Starter Story Instagram post", with its
 *  avatar and a Change brand link) → pillar video, previewed inline so you
 *  can watch it → format → angle → create. */
function NewPostDialog({
  kind,
  brands,
  initialBrand,
  onClose,
  onCreated,
}: {
  kind: NewPostKind;
  brands: BrandOption[];
  initialBrand: string | null;
  onClose: () => void;
  onCreated: (
    brand: string,
    r: { editor: PostFormatOption["editor"]; productionItemId: string; clipIdeaId?: string },
  ) => void;
}) {
  const meta = NEW_POST_KINDS.find((k) => k.key === kind)!;
  const [brand, setBrand] = useState(
    brands.some((b) => b.slug === initialBrand)
      ? initialBrand!
      : (brands[0]?.slug ?? ""),
  );
  // Loaded per brand: options for another brand mean "loading".
  const [optionsFor, setOptionsFor] = useState<{
    brand: string;
    formats: PostFormatOption[];
    pillars: PillarOption[];
  } | null>(null);
  const [formatId, setFormatId] = useState("");
  const [pickedPillarId, setPillarId] = useState("");
  /** Design formats: one pillar video, or a roundup of businesses from the
   *  brand's videos, picked by the angle (the topic). */
  const [mode, setMode] = useState<"one" | "roundup">("one");
  const [angle, setAngle] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** A finished clip to post as-is (any kind whose platform posts video). */
  const [clipFile, setClipFile] = useState<File | null>(null);
  /** 0–100 while the clip uploads. */
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  /** The post, once made — a failed upload retries onto it, never a second post. */
  const [madeItemId, setMadeItemId] = useState<string | null>(null);
  const canUploadClip = takesUploadedClip(meta.postType);

  useEffect(() => {
    if (!brand) return;
    let cancelled = false;
    void fetch(
      `/api/new-post?brand=${encodeURIComponent(brand)}&kind=${encodeURIComponent(kind)}`,
    )
      .then((r) => (r.ok ? r.json() : { formats: [], pillars: [] }))
      .then((j: { formats: PostFormatOption[]; pillars: PillarOption[] }) => {
        if (cancelled) return;
        setOptionsFor({ brand, formats: j.formats, pillars: j.pillars });
        setFormatId(j.formats[0]?.id ?? "");
      });
    return () => {
      cancelled = true;
    };
  }, [brand, kind]);

  const options = optionsFor?.brand === brand ? optionsFor : null;
  const format = options?.formats.find((f) => f.id === formatId) ?? null;
  // No format: reels and Shorts still go to the clip editor (the server
  // decides; this only shapes the hint and which videos are pickable).
  const short = meta.postType === "instagram_reel" || meta.postType === "youtube_shorts";
  // A finished clip opens the post's page whatever the format's editor.
  const uploading = !!clipFile && mode !== "roundup";
  const editor: PostFormatOption["editor"] = uploading ? "post" : (format?.editor ?? (short ? "clip" : "post"));
  // An uploaded clip is captioned from its own words: any pillar will do.
  const usable = (p: PillarOption) =>
    uploading || (p.hasTranscript && (editor !== "clip" || p.hasVideo));
  // The pick, unless the format change made it unusable: then the newest usable video.
  const pillarId =
    options?.pillars.some((p) => p.id === pickedPillarId && usable(p))
      ? pickedPillarId
      : (options?.pillars.find(usable)?.id ?? "");
  const brandRow = brands.find((b) => b.slug === brand) ?? null;

  const roundup = mode === "roundup" && (format?.editor ?? "post") === "design";

  const canEdit = useCanEditBrand(brand || null);
  const ready = canEdit && !!options && (roundup ? !!formatId : !!pillarId) && !creating;

  async function create() {
    if (!ready) return;
    setCreating(true);
    setError(null);
    if (uploading && clipFile) return createFromClip(clipFile);
    try {
      const res = await fetch("/api/new-post", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind,
          brand,
          formatId: formatId || null,
          ...(roundup ? { roundup: true } : { pillarId }),
          angle: angle.trim() || null,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        editor?: PostFormatOption["editor"];
        productionItemId?: string;
        clipIdeaId?: string;
        error?: string;
      };
      if (!res.ok || !json.productionItemId || !json.editor)
        throw new Error(json.error ?? "Couldn't create the post");
      onCreated(brand, {
        editor: json.editor,
        productionItemId: json.productionItemId,
        clipIdeaId: json.clipIdeaId,
      });
    } catch (e) {
      setError((e as Error).message);
      setCreating(false);
    }
  }

  /** Make the post (once), upload the clip onto it, open its page. */
  async function createFromClip(file: File) {
    let itemId = madeItemId;
    try {
      if (!itemId) {
        const res = await fetch("/api/new-post", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            kind,
            brand,
            formatId: formatId || null,
            pillarId,
            angle: angle.trim() || null,
            uploadedClip: true,
          }),
        });
        const json = (await res.json().catch(() => ({}))) as { productionItemId?: string; error?: string };
        if (!res.ok || !json.productionItemId) throw new Error(json.error ?? "Couldn't create the post");
        itemId = json.productionItemId;
        setMadeItemId(itemId);
      }
      setUploadPct(0);
      await uploadFinishedClip({ itemId, postType: meta.postType, file, onProgress: setUploadPct });
      onCreated(brand, { editor: "post", productionItemId: itemId });
    } catch (e) {
      setError(
        itemId
          ? `The post was made, but the clip didn't upload: ${(e as Error).message}`
          : (e as Error).message,
      );
      setUploadPct(null);
      setCreating(false);
    }
  }

  const field =
    "h-9 w-full rounded-lg border border-input bg-background px-2.5 text-sm";
  return (
    <Dialog open onOpenChange={(o) => !o && !creating && onClose()}>
      <DialogContent className="flex max-h-[92vh] flex-col gap-0 p-0 sm:max-w-lg">
        <div className="flex items-center gap-3 border-b px-5 py-4 pr-12">
          {brandRow && (
            <BrandAvatar
              label={brandRow.label}
              avatarUrl={brandRow.avatar ?? null}
              color={brandRow.color ?? null}
              size={36}
            />
          )}
          <div className="flex min-w-0 flex-col">
            <DialogTitle className="flex items-center gap-1.5 text-base font-semibold leading-snug">
              <span>
                New {brandRow ? `${brandRow.label} ` : ""}
                {meta.label}
              </span>
              <PlatformIcon
                platform={meta.platform}
                size={14}
                inheritColor
                className="shrink-0 text-muted-foreground"
              />
            </DialogTitle>
            {brands.length > 1 && (
              <DropdownMenu>
                <DropdownMenuTrigger
                  className="self-start rounded text-xs text-muted-foreground hover:text-foreground hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  data-testid="new-post-change-brand"
                  disabled={creating}
                >
                  Change brand
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="min-w-44">
                  {brands.map((b) => (
                    <DropdownMenuItem
                      key={b.slug}
                      onClick={() => setBrand(b.slug)}
                      className="cursor-pointer gap-2"
                    >
                      <BrandAvatar
                        label={b.label}
                        avatarUrl={b.avatar ?? null}
                        color={b.color ?? null}
                        size={18}
                      />
                      <span className="flex-1">{b.label}</span>
                      {b.slug === brand && (
                        <Check className="size-3.5 text-muted-foreground" />
                      )}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </div>
        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 py-4">
          <div className="flex flex-col gap-1.5 text-sm">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">
                Pillar content
              </span>
              {editor === "design" && !uploading && (
                <div
                  className="flex items-center rounded-lg border bg-muted/50 p-0.5 text-xs"
                  role="radiogroup"
                  aria-label="What the post is made from"
                  data-testid="new-post-mode"
                >
                  {(
                    [
                      ["one", "One video"],
                      ["roundup", "Roundup"],
                    ] as const
                  ).map(([m, label]) => (
                    <button
                      key={m}
                      type="button"
                      role="radio"
                      aria-checked={mode === m}
                      onClick={() => setMode(m)}
                      disabled={creating}
                      className={cn(
                        "rounded-md px-2.5 py-1 font-medium transition-colors",
                        mode === m
                          ? "bg-background text-foreground shadow-sm"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}
            </div>
            {roundup ? (
              <div
                className="flex items-start gap-2 rounded-lg border bg-muted/40 px-3 py-2.5 text-xs text-muted-foreground"
                data-testid="new-post-roundup-note"
              >
                <Sparkles className="mt-0.5 size-3.5 shrink-0 text-pink-500" />
                <span>
                  The AI picks the videos itself: it searches all of this
                  brand&apos;s videos for businesses that fit the angle below,
                  one per row of the format&apos;s template. You can edit any
                  of them in the editor.
                </span>
              </div>
            ) : options === null ? (
              <span className="flex h-9 items-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="size-3.5 animate-spin" /> Loading videos…
              </span>
            ) : (
              <PillarVideoPicker
                videos={options.pillars}
                value={pillarId}
                onChange={setPillarId}
                noteFor={(v) => {
                  const p = v as PillarOption;
                  return !p.hasTranscript
                    ? { text: "no transcript yet", blocks: true }
                    : editor === "clip" && !p.hasVideo
                      ? { text: "not archived yet", blocks: true }
                      : null;
                }}
                emptyText="No recent videos for this brand"
                testId="new-post-pillar"
                previewTestId="new-post-pillar-preview"
              />
            )}
          </div>

          <label className="flex flex-col gap-1.5 text-sm">
            <span className="text-xs font-medium text-muted-foreground">
              Format
            </span>
            {options === null ? (
              <span className="flex h-9 items-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="size-3.5 animate-spin" /> Loading formats…
              </span>
            ) : (
              <select
                className={field}
                value={formatId}
                onChange={(e) => setFormatId(e.target.value)}
                data-testid="new-post-format"
              >
                {options.formats.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
                <option value="">
                  {options.formats.length === 0
                    ? `No ${meta.label} format for this brand yet — platform defaults`
                    : "No format — platform defaults"}
                </option>
              </select>
            )}
          </label>

          <AngleField
            value={angle}
            onChange={setAngle}
            placeholder={
              uploading
                ? "e.g. Lead with the $18K/month number, then the automated marketing behind it"
                : roundup
                ? "e.g. Boring software businesses, with their MRR at the time of the episode"
                : editor === "clip"
                ? "e.g. The part where he explains how SEO got him his first 1,000 users"
                : "e.g. Lead with the $18K/month number, then the automated marketing behind it"
            }
            hint={
              uploading
                ? "What the caption should lead with. Leave it blank and it's written from what's said in your clip."
                : roundup
                ? "What the roundup is about: the AI picks the businesses that fit it. Leave it blank and it picks a theme."
                : editor === "clip"
                ? "Which part of the video, or what the clip should be about. The clip is picked and the post written around it; leave it blank and AI picks the strongest moment."
                : "What the post is about: a topic, a point to make, a part of the video. The draft is built around it; leave it blank and it picks."
            }
          />
          {canUploadClip && !roundup && (
            <FinishedClipField
              file={clipFile}
              onChange={(f) => {
                setClipFile(f);
                setError(null);
              }}
              onInvalid={() => setError("Pick an .mp4 or .mov video")}
              disabled={creating || !!madeItemId}
            />
          )}
          {error && <p className="text-xs text-destructive" data-testid="new-post-error">{error}</p>}
        </div>
        <div className="flex items-center justify-between gap-3 border-t px-5 py-3">
          <span className="text-xs text-muted-foreground">
            {uploadPct !== null
              ? `Uploading your clip… ${uploadPct}%`
              : uploading
                ? "Opens the post; the caption is written from your clip."
                : roundup
                  ? "Opens in the design editor. Finding the videos takes a few minutes."
                  : EDITOR_LINE[editor]}
          </span>
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={onClose}
              disabled={creating}
            >
              Cancel
            </Button>
            <Button
              size="sm"
              onClick={create}
              disabled={!ready}
              data-testid="new-post-create"
            >
              {creating ? <Loader2 className="animate-spin" /> : uploading ? <UploadCloud /> : <Sparkles />}
              {uploading ? (madeItemId ? "Retry upload" : "Create & upload") : "Create"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

interface UploadFormatOption {
  formatId: string;
  name: string;
  kind: NewPostKind;
  kindLabel: string;
  platform: string;
}

/** New → Upload mp4: a clip the editor already cut. Pillar → format → the
 *  file; the format's channel says what kind of post (so which platform) it
 *  is, so there's no platform to pick. Makes the post with `uploadedClip`,
 *  uploads the clip onto it and opens its page, like a kind dialog's
 *  "Finished clip". */
function UploadClipDialog({
  brands,
  initialBrand,
  onClose,
}: {
  brands: BrandOption[];
  initialBrand: string | null;
  onClose: () => void;
}) {
  const router = useRouter();
  const [brand, setBrand] = useState(
    brands.some((b) => b.slug === initialBrand) ? initialBrand! : (brands[0]?.slug ?? ""),
  );
  const [optionsFor, setOptionsFor] = useState<{
    brand: string;
    formats: UploadFormatOption[];
    pillars: PillarOption[];
  } | null>(null);
  const [choice, setChoice] = useState("");
  const [pickedPillarId, setPillarId] = useState("");
  const [angle, setAngle] = useState("");
  const [clipFile, setClipFile] = useState<File | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  /** The post, once made — a failed upload retries onto it, never a second post. */
  const [madeItemId, setMadeItemId] = useState<string | null>(null);

  useEffect(() => {
    if (!brand) return;
    let cancelled = false;
    void fetch(`/api/new-post?brand=${encodeURIComponent(brand)}&upload=1`)
      .then((r) => (r.ok ? r.json() : { formats: [], pillars: [] }))
      .then((j: { formats: UploadFormatOption[]; pillars: PillarOption[] }) => {
        if (cancelled) return;
        setOptionsFor({ brand, formats: j.formats, pillars: j.pillars });
        setChoice("");
      });
    return () => {
      cancelled = true;
    };
  }, [brand]);

  const options = optionsFor?.brand === brand ? optionsFor : null;
  const picked = options?.formats.find((f) => f.formatId === choice) ?? null;
  // The clip is captioned from its own words: any pillar will do.
  const pillarId = options?.pillars.some((p) => p.id === pickedPillarId)
    ? pickedPillarId
    : (options?.pillars[0]?.id ?? "");
  const brandRow = brands.find((b) => b.slug === brand) ?? null;
  const canEdit = useCanEditBrand(brand || null);
  const ready = canEdit && !!picked && !!pillarId && !!clipFile && !creating;

  // Grouped by platform, in the menu's order (the server sorts them).
  const groups: { label: string; items: UploadFormatOption[] }[] = [];
  for (const f of options?.formats ?? []) {
    const last = groups[groups.length - 1];
    if (last?.label === f.kindLabel) last.items.push(f);
    else groups.push({ label: f.kindLabel, items: [f] });
  }

  async function create() {
    if (!ready || !picked || !clipFile) return;
    setCreating(true);
    setError(null);
    let itemId = madeItemId;
    try {
      if (!itemId) {
        const res = await fetch("/api/new-post", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            kind: picked.kind,
            brand,
            formatId: picked.formatId,
            pillarId,
            angle: angle.trim() || null,
            uploadedClip: true,
          }),
        });
        const json = (await res.json().catch(() => ({}))) as { productionItemId?: string; error?: string };
        if (!res.ok || !json.productionItemId) throw new Error(json.error ?? "Couldn't create the post");
        itemId = json.productionItemId;
        setMadeItemId(itemId);
      }
      const postType = NEW_POST_KINDS.find((k) => k.key === picked.kind)!.postType;
      setUploadPct(0);
      await uploadFinishedClip({ itemId, postType, file: clipFile, onProgress: setUploadPct });
      onClose();
      router.push(`/${brand}/content/${itemId}`);
    } catch (e) {
      setError(
        itemId
          ? `The post was made, but the clip didn't upload: ${(e as Error).message}`
          : (e as Error).message,
      );
      setUploadPct(null);
      setCreating(false);
    }
  }

  const field = "h-9 w-full rounded-lg border border-input bg-background px-2.5 text-sm";
  const locked = creating || !!madeItemId;
  return (
    <Dialog open onOpenChange={(o) => !o && !creating && onClose()}>
      <DialogContent className="flex max-h-[92vh] flex-col gap-0 p-0 sm:max-w-lg" data-testid="upload-clip-dialog">
        <div className="flex items-center gap-3 border-b px-5 py-4 pr-12">
          {brandRow && (
            <BrandAvatar label={brandRow.label} avatarUrl={brandRow.avatar ?? null} color={brandRow.color ?? null} size={36} />
          )}
          <div className="flex min-w-0 flex-col">
            <DialogTitle className="flex items-center gap-1.5 text-base font-semibold leading-snug">
              <span>Upload a {brandRow ? `${brandRow.label} ` : ""}clip</span>
              <UploadCloud className="size-3.5 shrink-0 text-muted-foreground" />
            </DialogTitle>
            {brands.length > 1 && (
              <DropdownMenu>
                <DropdownMenuTrigger
                  className="self-start rounded text-xs text-muted-foreground hover:text-foreground hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  data-testid="upload-clip-change-brand"
                  disabled={locked}
                >
                  Change brand
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="min-w-44">
                  {brands.map((b) => (
                    <DropdownMenuItem key={b.slug} onClick={() => setBrand(b.slug)} className="cursor-pointer gap-2">
                      <BrandAvatar label={b.label} avatarUrl={b.avatar ?? null} color={b.color ?? null} size={18} />
                      <span className="flex-1">{b.label}</span>
                      {b.slug === brand && <Check className="size-3.5 text-muted-foreground" />}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </div>
        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 py-4">
          <div className="flex flex-col gap-1.5 text-sm">
            <span className="text-xs font-medium text-muted-foreground">Pillar content</span>
            {options === null ? (
              <span className="flex h-9 items-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="size-3.5 animate-spin" /> Loading videos…
              </span>
            ) : (
              <PillarVideoPicker
                videos={options.pillars}
                value={pillarId}
                onChange={setPillarId}
                emptyText="No recent videos for this brand"
                testId="upload-clip-pillar"
                previewTestId="upload-clip-pillar-preview"
              />
            )}
          </div>

          <label className="flex flex-col gap-1.5 text-sm">
            <span className="text-xs font-medium text-muted-foreground">Format</span>
            {options === null ? (
              <span className="flex h-9 items-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="size-3.5 animate-spin" /> Loading formats…
              </span>
            ) : options.formats.length === 0 ? (
              <span className="text-xs text-muted-foreground">
                No format for this brand posts video yet — add a channel to one in Settings → Formats.
              </span>
            ) : (
              <select
                className={field}
                value={choice}
                onChange={(e) => setChoice(e.target.value)}
                disabled={locked}
                data-testid="upload-clip-format"
              >
                <option value="" disabled>
                  Pick a format…
                </option>
                {groups.map((g) => (
                  <optgroup key={g.label} label={g.label}>
                    {g.items.map((f) => (
                      <option key={f.formatId} value={f.formatId}>
                        {f.name}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            )}
            {picked && (
              <span className="flex items-center gap-1.5 text-xs text-muted-foreground" data-testid="upload-clip-platform">
                <PlatformIcon platform={picked.platform} size={12} inheritColor />
                Posts as: {picked.kindLabel}
              </span>
            )}
          </label>

          <FinishedClipField
            file={clipFile}
            onChange={(f) => {
              setClipFile(f);
              setError(null);
            }}
            onInvalid={() => setError("Pick an .mp4 or .mov video")}
            disabled={locked}
            required
          />

          <AngleField
            value={angle}
            onChange={setAngle}
            placeholder="e.g. Lead with the $18K/month number, then the automated marketing behind it"
            hint="What the caption should lead with. Leave it blank and it's written from what's said in your clip."
          />
          {error && <p className="text-xs text-destructive" data-testid="upload-clip-error">{error}</p>}
        </div>
        <div className="flex items-center justify-between gap-3 border-t px-5 py-3">
          <span className="text-xs text-muted-foreground">
            {uploadPct !== null ? `Uploading your clip… ${uploadPct}%` : "Opens the post; the caption is written from your clip."}
          </span>
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={onClose} disabled={creating}>
              Cancel
            </Button>
            <Button size="sm" onClick={create} disabled={!ready} data-testid="upload-clip-create">
              {creating ? <Loader2 className="animate-spin" /> : <UploadCloud />}
              {madeItemId ? "Retry upload" : "Create & upload"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
