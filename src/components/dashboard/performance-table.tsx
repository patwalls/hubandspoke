"use client";

import { useState, useMemo, useDeferredValue, useEffect, useRef } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import type { ProductionItem } from "@/types";
import { opensInThisTab } from "@/lib/content-list/return-spot";
import { rememberRun } from "@/lib/production/run";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { todayLocalISO } from "@/lib/utils/dates";
import { cn } from "@/lib/utils";
import { UploadRecordingDialog } from "./upload-recording-dialog";
import { UploadExternalLinkDialog } from "./upload-external-link-dialog";
import { coverImageUrl } from "@/lib/cover-image";
import { CoverImg } from "./cover-img";
import { AccountBadge } from "@/components/ui/account-badge";
import { SourceBadge } from "@/components/ui/source-badge";
import {
  AccountPostTypePicker,
  type PickerAccount,
} from "@/components/ui/account-post-type-picker";
import type { PostType } from "@/lib/platform-field-schemas";
import type { FormatViewBar } from "@/types";
import { useCanEditBrand } from "@/components/brand-access";
import { ViewsCount } from "@/components/dashboard/views-count";
import { trackUsage } from "@/lib/usage/track";
import { DEFAULT_SORT, nextListSort, type ListSort, type SortKey } from "@/lib/content-list/sort-state";

interface PerformanceTableProps {
  items: ProductionItem[];
  brand: string;
  formats?: string[];
  /** Accounts the create-item dialog can pick from. When absent the
   *  dialog falls back to the legacy string picker (older callers that
   *  haven't been updated yet still render). */
  accounts?: PickerAccount[];
  /** Per-format P75 view bar over the last 90 days, keyed by format name.
   *  Drives the "vs P75" column. Formats with cohort < 10 are absent. */
  /** Outer key: format name. Inner key: post_type. Scoped per
   *  (format, post_type) so a tweet isn't compared against a YT short. */
  formatBars?: Record<string, Record<string, FormatViewBar>>;
  onPostCreated?: () => void;
  /** Coming back from a post opened off this list: scroll to where you were
   *  and flash that row once (content-list-fast M3). */
  returnSpot?: { id: string; y: number } | null;
  /** A row's title was plain-clicked (opens the post in this tab). */
  onOpenRow?: (id: string) => void;
  /** Sort + search owned by the page (kept in the URL so they survive a
   *  trip to a post and back). Absent → the table keeps its own. */
  sort?: ListSort;
  onSortChange?: (sort: ListSort) => void;
  search?: string;
  onSearchChange?: (search: string) => void;
}


function publishedSortMs(item: ProductionItem): number | null {
  if (item.publishedAt) {
    const t = new Date(item.publishedAt).getTime();
    if (!isNaN(t)) return t;
  }
  if (item.publishedDate) {
    // Parse as UTC midnight so ordering is stable regardless of viewer TZ.
    const t = new Date(`${item.publishedDate}T00:00:00Z`).getTime();
    if (!isNaN(t)) return t;
  }
  return null;
}

// LEADS split: `leads` is the total from the post's tracking link; `hubspotLeads`
// is the subset captured via the HubSpot lead form. SS (native) = total - HS.
// Both return null when the post has no leads at all (no tracking link / unsynced)
// so the column renders "-" and null-sorts last.
export function hsLeadsOf(
  item: Pick<ProductionItem, "leads" | "hubspotLeads">,
): number | null {
  if (item.leads == null) return null;
  return item.hubspotLeads ?? 0;
}
export function ssLeadsOf(
  item: Pick<ProductionItem, "leads" | "hubspotLeads">,
): number | null {
  if (item.leads == null) return null;
  return Math.max(0, item.leads - (item.hubspotLeads ?? 0));
}

function getFreshness(item: ProductionItem): {
  color: string;
  label: string;
  dotClass: string;
} {
  if (!item.lastPerformanceSyncAt) {
    return { color: "text-red-500", label: "Never", dotClass: "bg-red-400" };
  }
  const elapsed = Date.now() - new Date(item.lastPerformanceSyncAt).getTime();
  const hours = elapsed / (1000 * 60 * 60);
  const days = hours / 24;

  if (hours < 1) return { color: "text-green-600", label: "Just now", dotClass: "bg-green-400" };
  if (hours < 6) return { color: "text-green-600", label: `${Math.floor(hours)}h ago`, dotClass: "bg-green-400" };
  if (hours < 24) return { color: "text-green-600", label: `${Math.floor(hours)}h ago`, dotClass: "bg-green-400" };
  if (days < 3) return { color: "text-yellow-600", label: `${Math.floor(days)}d ago`, dotClass: "bg-yellow-400" };
  if (days < 7) return { color: "text-yellow-600", label: `${Math.floor(days)}d ago`, dotClass: "bg-yellow-400" };
  return { color: "text-muted-foreground", label: `${Math.floor(days)}d ago`, dotClass: "bg-gray-400" };
}

export function PerformanceTable({ items: itemsProp, brand, formats, accounts, formatBars, onPostCreated, returnSpot, onOpenRow, sort: sortProp, onSortChange, search: searchProp, onSearchChange }: PerformanceTableProps) {
  const router = useRouter();
  const canEdit = useCanEditBrand(brand === "all" ? null : brand);
  // Defensive: when the report API errors, callers can end up passing
  // undefined — without this the whole dashboard client-crashes into a
  // redbox ("Cannot read properties of undefined (reading 'some')",
  // observed 2026-08-09) instead of rendering an empty table.
  const items = itemsProp ?? [];
  const hasThumbnails = items.some((item) => coverImageUrl(item));
  const hasPerformanceSync = items.some((item) => item.lastPerformanceSyncAt);
  const [ownSort, setOwnSort] = useState<ListSort>(DEFAULT_SORT);
  const [ownSearch, setOwnSearch] = useState("");
  const { key: sortKey, dir: sortDir } = sortProp ?? ownSort;
  const search = searchProp ?? ownSearch;
  const setSearch = onSearchChange ?? setOwnSearch;

  // Dialog state — shared for add and edit
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<ProductionItem | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // Inline format-cell editing: which row's picker is open, which row is
  // mid-save, and an optimistic override map so the cell flips immediately
  // without waiting for the parent's refetch.
  const [openFormatPickerId, setOpenFormatPickerId] = useState<string | null>(null);
  const [savingFormatId, setSavingFormatId] = useState<string | null>(null);
  const [formatOverrides, setFormatOverrides] = useState<Record<string, string | null>>({});
  const [uploadDialogOpen, setUploadDialogOpen] = useState(false);
  const [externalLinkDialogOpen, setExternalLinkDialogOpen] = useState(false);

  // "new"       = blank manual-entry dialog (today's behavior)
  // "from-link" = shows a paste-URL + Fetch row at the top that auto-fills
  //               all fields from the preview-link API. Edit mode leaves
  //               this null so the fetch row doesn't render.
  const [addMode, setAddMode] = useState<"new" | "from-link" | null>(null);
  const [fetchingPreview, setFetchingPreview] = useState(false);
  const [previewWarning, setPreviewWarning] = useState<string | null>(null);

  // Form fields
  const [formTitle, setFormTitle] = useState("");
  const [formPlatforms, setFormPlatforms] = useState<string[]>([]);
  // Account + post_type for new items (new-world fields). Kept alongside
  // formPlatforms so we can still populate the legacy jsonb column for
  // backward compat until the finalize migration drops it.
  const [formAccountId, setFormAccountId] = useState<string | null>(null);
  const [formPostType, setFormPostType] = useState<PostType | null>(null);
  const [formFormat, setFormFormat] = useState("");
  const [formatPopoverOpen, setFormatPopoverOpen] = useState(false);
  const [formLink, setFormLink] = useState("");
  const [formDate, setFormDate] = useState(todayLocalISO());
  // CTA UTM is normally generated server-side at insert time, but the create
  // dialog exposes it here so operators can copy it into the published link
  // before saving. Empty string = let the server generate as today.
  const [formUtmCampaign, setFormUtmCampaign] = useState("");
  const [generatingUtm, setGeneratingUtm] = useState(false);
  const [utmCopied, setUtmCopied] = useState(false);
  // Set by "Add from link" fetch; sent through to POST so the new row
  // carries a real thumbnail + author without a second SC call on save.
  // The dialog doesn't expose inputs for these — they're pass-through.
  const [previewThumbnail, setPreviewThumbnail] = useState<string | null>(null);
  const [previewAuthorHandle, setPreviewAuthorHandle] = useState<string | null>(null);
  // Precise publish timestamp captured from preview-link (ISO string).
  // Forwarded to POST so same-day sort puts this row in the right spot.
  const [previewPublishedAt, setPreviewPublishedAt] = useState<string | null>(null);
  const [saveResult, setSaveResult] = useState<{ success: boolean; autoFetched?: boolean; message: string } | null>(null);

  const isYouTubeLink =
    formLink.includes("youtube.com") || formLink.includes("youtu.be");

  const isEditing = editingItem !== null;

  function openAddDialog(mode: "new" | "from-link" = "new") {
    setEditingItem(null);
    setAddMode(mode);
    setFormTitle("");
    setFormPlatforms([]);
    setFormAccountId(null);
    setFormPostType(null);
    setFormFormat("");
    setFormLink("");
    setFormDate(todayLocalISO());
    setFormUtmCampaign("");
    setUtmCopied(false);
    setPreviewThumbnail(null);
    setPreviewAuthorHandle(null);
    setPreviewPublishedAt(null);
    setPreviewWarning(null);
    setSaveResult(null);
    setDialogOpen(true);
  }

  async function generateUtm(titleForUtm: string) {
    setGeneratingUtm(true);
    setUtmCopied(false);
    try {
      const res = await fetch("/api/production-items/generate-utm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: titleForUtm }),
      });
      if (!res.ok) return;
      const data = await res.json();
      if (typeof data.utmCampaign === "string") {
        setFormUtmCampaign(data.utmCampaign);
      }
    } catch {
      // best-effort; user can retry via the Generate button
    } finally {
      setGeneratingUtm(false);
    }
  }

  async function handleCopyUtm() {
    if (!formUtmCampaign) return;
    try {
      await navigator.clipboard.writeText(formUtmCampaign);
      setUtmCopied(true);
      setTimeout(() => setUtmCopied(false), 1500);
    } catch {
      // clipboard may be blocked; ignore
    }
  }

  async function handleFetchFromLink() {
    const url = formLink.trim();
    if (!url) return;
    setFetchingPreview(true);
    setPreviewWarning(null);
    try {
      const res = await fetch("/api/production-items/preview-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url, brand }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        setPreviewWarning(err.error || `Fetch failed (${res.status}).`);
        return;
      }
      const data = await res.json();
      if (data.title) setFormTitle(data.title);
      if (data.publishedDate) setFormDate(data.publishedDate);
      if (data.publishedLink) setFormLink(data.publishedLink);
      if (data.thumbnail) setPreviewThumbnail(data.thumbnail);
      if (data.authorHandle) setPreviewAuthorHandle(data.authorHandle);
      if (data.publishedAt) setPreviewPublishedAt(data.publishedAt);

      // Set account + post type, and derive the legacy platform label the
      // same way the AccountPostTypePicker's onChange does so handleSave's
      // `!formPlatforms.length` gate passes without a second user click.
      if (data.accountId) {
        setFormAccountId(data.accountId);
        setFormPostType(data.postType ?? null);
        const a = accounts?.find((x) => x.id === data.accountId);
        if (a) {
          const legacyLabel = `${a.platform}:@${a.handle}${data.postType ? `:${data.postType}` : ""}`;
          setFormPlatforms([legacyLabel]);
        }
      }

      if (data.warning) setPreviewWarning(data.warning);

      // Auto-fill the UTM now so the user can copy it into the published
      // link before saving — that's the whole point of exposing it here.
      if (data.title && !formUtmCampaign) {
        void generateUtm(data.title);
      }
    } catch (err) {
      setPreviewWarning(err instanceof Error ? err.message : String(err));
    } finally {
      setFetchingPreview(false);
    }
  }

  async function handleInlineFormatChange(itemId: string, newFormat: string | null) {
    setOpenFormatPickerId(null);
    setSavingFormatId(itemId);
    setFormatOverrides((prev) => ({ ...prev, [itemId]: newFormat }));
    try {
      const res = await fetch("/api/production-items", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: itemId, format: newFormat }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        toast.error(err.error || "Failed to update format");
        setFormatOverrides((prev) => {
          const next = { ...prev };
          delete next[itemId];
          return next;
        });
        return;
      }
      toast.success(newFormat ? `Format set to ${newFormat}` : "Format cleared");
      onPostCreated?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
      setFormatOverrides((prev) => {
        const next = { ...prev };
        delete next[itemId];
        return next;
      });
    } finally {
      setSavingFormatId(null);
    }
  }

  function togglePlatform(p: string) {
    setFormPlatforms((prev) =>
      prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p]
    );
  }

  async function handleSave() {
    setSaving(true);
    setSaveResult(null);
    try {
      if (isEditing) {
        // Update existing item
        const res = await fetch("/api/production-items", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: editingItem!.id,
            title: formTitle,
            platform: formPlatforms,
            accountId: formAccountId,
            postType: formPostType,
            format: formFormat || null,
            publishedLink: formLink || null,
            publishedDate: formDate,
          }),
        });
        if (!res.ok) {
          const err = await res.json();
          setSaveResult({ success: false, message: err.error || "Failed to update post" });
          return;
        }
        setSaveResult({ success: true, message: "Post updated successfully." });
      } else {
        // Create new item. Metrics + thumbnail + authorHandle may come from
        // the Add-from-link preview; pass them through so the row lands with
        // correct data and no extra SC call on the server.
        const res = await fetch("/api/production-items", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: formTitle,
            platform: formPlatforms,
            accountId: formAccountId,
            postType: formPostType,
            format: formFormat || null,
            publishedLink: formLink || null,
            publishedDate: formDate,
            publishedAt: previewPublishedAt,
            brand,
            thumbnail: previewThumbnail,
            authorHandle: previewAuthorHandle,
            utmCampaign: formUtmCampaign.trim() || undefined,
          }),
        });
        if (!res.ok) {
          const err = await res.json();
          setSaveResult({ success: false, message: err.error || "Failed to create post" });
          return;
        }
        const data = await res.json();
        const newItemHref = data.id ? `/${brand}/content/${data.id}` : null;
        setSaveResult({
          success: true,
          autoFetched: data.autoFetched,
          message: data.autoFetched
            ? "Post created! Metrics auto-fetched from YouTube (1 credit)."
            : "Post created successfully.",
        });
        onPostCreated?.();
        setDialogOpen(false);
        if (newItemHref) {
          toast.success("Post created", {
            action: {
              label: "View post",
              onClick: () => router.push(newItemHref),
            },
          });
          router.push(newItemHref);
        }
        return;
      }
      onPostCreated?.();
      setTimeout(() => setDialogOpen(false), 1200);
    } catch (err) {
      setSaveResult({ success: false, message: String(err) });
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!editingItem) return;
    if (!confirm("Delete this post? This cannot be undone.")) return;
    setDeleting(true);
    try {
      const res = await fetch("/api/production-items", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: editingItem.id }),
      });
      if (!res.ok) {
        const err = await res.json();
        setSaveResult({ success: false, message: err.error || "Failed to delete post" });
        return;
      }
      setSaveResult({ success: true, message: "Post deleted." });
      onPostCreated?.();
      setTimeout(() => setDialogOpen(false), 800);
    } catch (err) {
      setSaveResult({ success: false, message: String(err) });
    } finally {
      setDeleting(false);
    }
  }

  function handleSort(key: SortKey) {
    const next = nextListSort({ key: sortKey, dir: sortDir }, key);
    if (next.key !== sortKey) trackUsage(`content:list-sort:${next.key}`, brand);
    (onSortChange ?? setOwnSort)(next);
  }

  // useDeferredValue: keystrokes update the input immediately; the 1,200-row
  // filter+sort+render trails behind instead of blocking each keypress.
  const deferredSearch = useDeferredValue(search);
  const query = deferredSearch.trim().toLowerCase();
  const filtered = useMemo(() => query
    ? items.filter((item) => {
        const title = item.title?.toLowerCase() ?? "";
        const format = item.format?.toLowerCase() ?? "";
        const platforms = item.platform?.join(" ").toLowerCase() ?? "";
        return (
          title.includes(query) ||
          format.includes(query) ||
          platforms.includes(query)
        );
      })
    : items, [items, query]);

  function vsP75For(item: ProductionItem): number | null {
    if (!item.format || !item.postType || item.views == null) return null;
    const bar = formatBars?.[item.format]?.[item.postType];
    if (!bar || bar.p <= 0) return null;
    return item.views / bar.p;
  }

  // Memoized: re-sorting 1,200 rows on every unrelated re-render (dialog
  // opens, poll ticks) was the main interaction cost on this page.
  const sorted = useMemo(() => [...filtered].sort((a, b) => {
    // Sorting by "Published" uses publishedAt when we have it (precise
    // platform timestamp or in-app publish moment) and falls back to
    // midnight of publishedDate for historic rows. The visible column
    // still renders as YYYY-MM-DD — this only affects sort order.
    if (sortKey === "publishedDate") {
      const aT = publishedSortMs(a);
      const bT = publishedSortMs(b);
      if (aT == null && bT == null) return 0;
      if (aT == null) return 1;
      if (bT == null) return -1;
      return sortDir === "asc" ? aT - bT : bT - aT;
    }
    if (sortKey === "vsP75") {
      const aR = vsP75For(a);
      const bR = vsP75For(b);
      if (aR == null && bR == null) return 0;
      if (aR == null) return 1;
      if (bR == null) return -1;
      return sortDir === "asc" ? aR - bR : bR - aR;
    }
    if (sortKey === "ssLeads" || sortKey === "hsLeads") {
      const pick = sortKey === "ssLeads" ? ssLeadsOf : hsLeadsOf;
      const aL = pick(a);
      const bL = pick(b);
      if (aL == null && bL == null) return 0;
      if (aL == null) return 1;
      if (bL == null) return -1;
      return sortDir === "asc" ? aL - bL : bL - aL;
    }
    const aVal = a[sortKey];
    const bVal = b[sortKey];
    if (aVal == null && bVal == null) return 0;
    if (aVal == null) return 1;
    if (bVal == null) return -1;
    if (typeof aVal === "string" && typeof bVal === "string") {
      return sortDir === "asc" ? aVal.localeCompare(bVal) : bVal.localeCompare(aVal);
    }
    return sortDir === "asc"
      ? (aVal as number) - (bVal as number)
      : (bVal as number) - (aVal as number);
  }), [filtered, sortKey, sortDir, formatBars]);

  // Initial render cap: painting all ~1,200 rows (~12k DOM nodes) took the
  // page past the 1s content-visible budget. First paint shows the top 150;
  // "Show all" renders the rest on demand. Search/sort/export always operate
  // on the FULL dataset — only what's painted is capped.
  const RENDER_CAP = 150;
  const [showAllRows, setShowAllRows] = useState(false);
  const visibleRows = showAllRows ? sorted : sorted.slice(0, RENDER_CAP);
  const hiddenCount = sorted.length - visibleRows.length;

  // Back from a post: put the list where it was and flash the row once. If
  // the row sat past the render cap (you had pressed "Show all"), paint all
  // rows first and come back on the next render.
  const [flashId, setFlashId] = useState<string | null>(null);
  const returnedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!returnSpot || returnedFor.current === returnSpot.id) return;
    if (!sorted.some((i) => i.id === returnSpot.id)) return;
    if (!visibleRows.some((i) => i.id === returnSpot.id)) {
      setShowAllRows(true);
      return;
    }
    returnedFor.current = returnSpot.id;
    window.scrollTo({ top: returnSpot.y });
    const row = document.querySelector<HTMLElement>(
      `tr[data-row-id="${CSS.escape(returnSpot.id)}"]`,
    );
    if (row) {
      const r = row.getBoundingClientRect();
      // Rows above it moved (new posts, a refreshed report): find the row.
      if (r.top < 0 || r.bottom > window.innerHeight) {
        row.scrollIntoView({ block: "center" });
      }
    }
    setFlashId(returnSpot.id);
  }, [returnSpot, sorted, visibleRows]);
  useEffect(() => {
    if (!flashId) return;
    const t = setTimeout(() => setFlashId(null), 2000);
    return () => clearTimeout(t);
  }, [flashId]);

  function SortHeader({
    label,
    sortKeyName,
    title,
  }: {
    label: string;
    sortKeyName: SortKey;
    title?: string;
  }) {
    const isActive = sortKey === sortKeyName;
    return (
      <th
        className="px-3 py-2.5 text-left font-mono uppercase tracking-wider text-[10px] text-muted-foreground cursor-pointer hover:text-foreground select-none whitespace-nowrap transition-colors"
        onClick={() => handleSort(sortKeyName)}
        title={title}
      >
        <span className="inline-flex items-center gap-1">
          {label}
          {isActive && (
            <span className="text-foreground">{sortDir === "asc" ? "\u2191" : "\u2193"}</span>
          )}
        </span>
      </th>
    );
  }

  return (
    <div className="rounded-lg border border-border bg-card overflow-hidden">
      {/* Stacks on phones: title/desc squeezing beside the search box left it
          ~100px wide with the description wrapping through it. */}
      <div className="px-4 sm:px-5 py-3 sm:py-4 border-b border-border flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-foreground">Content Performance</h3>
          <p className="text-xs text-muted-foreground mt-0.5">
            Individual content items with detailed metrics
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <Input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search title, format, platform…"
            className="h-8 w-full min-w-0 flex-1 sm:flex-none sm:w-64 text-xs"
          />
          {/*
            Cross-brand /all view: hide the create-item entry point. New
            items must be created against a real brand slug — POST
            /api/production-items would happily store `brand="all"` and
            corrupt filtering. Switch to a brand to add a post. Also hidden
            for view-only users (no edit access to this brand).
          */}
          {brand !== "all" && canEdit && (
            <DropdownMenu>
              <DropdownMenuTrigger
                className={buttonVariants({ variant: "outline", size: "sm" })}
              >
                + Add Post
                <svg
                  className="ml-1 h-3 w-3 shrink-0 opacity-60"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="m6 9 6 6 6-6" />
                </svg>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => openAddDialog("new")}>
                  Create new
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => openAddDialog("from-link")}>
                  Add from link
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setUploadDialogOpen(true)}>
                  Custom MP4 upload
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setExternalLinkDialogOpen(true)}>
                  Upload external link
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>

      {/* Add / Edit Post Dialog */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {isEditing
                ? "Edit Post"
                : addMode === "from-link"
                  ? "Add Post From Link"
                  : "Add New Post"}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            {addMode === "from-link" && !isEditing && (
              <div className="space-y-2 rounded-lg border border-dashed border-blue-300 bg-blue-50/50 p-3">
                <Label className="text-xs font-medium">
                  Paste published post URL
                </Label>
                <div className="flex gap-2">
                  <Input
                    value={formLink}
                    onChange={(e) => setFormLink(e.target.value)}
                    placeholder="https://instagram.com/p/… or https://x.com/…/status/…"
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !fetchingPreview && formLink.trim()) {
                        e.preventDefault();
                        handleFetchFromLink();
                      }
                    }}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleFetchFromLink}
                    disabled={fetchingPreview || !formLink.trim()}
                  >
                    {fetchingPreview ? "Fetching…" : "Fetch"}
                  </Button>
                </div>
                {previewWarning && (
                  <p className="text-xs text-amber-700">{previewWarning}</p>
                )}
                {previewThumbnail && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={previewThumbnail}
                    alt="Preview"
                    className="h-20 w-auto rounded border border-border object-cover"
                  />
                )}
              </div>
            )}
            <div className="space-y-2">
              <Label>Title</Label>
              <Input
                value={formTitle}
                onChange={(e) => setFormTitle(e.target.value)}
                placeholder="Post title"
              />
            </div>
            <div className="space-y-2">
              <Label>Account</Label>
              {accounts && accounts.length > 0 ? (
                <AccountPostTypePicker
                  accounts={accounts}
                  accountId={formAccountId}
                  postType={formPostType}
                  publishedLink={formLink || null}
                  brandSlug={brand}
                  onChange={({ accountId: id, postType: type }) => {
                    setFormAccountId(id);
                    setFormPostType(type);
                    // Derive a legacy platform-string for backward compat
                    // with the jsonb column — picks the account's handle
                    // plus the post type so it's unique per (account,type).
                    const a = accounts.find((x) => x.id === id);
                    if (a) {
                      const legacyLabel = `${a.platform}:@${a.handle}${type ? `:${type}` : ""}`;
                      setFormPlatforms([legacyLabel]);
                    } else {
                      setFormPlatforms([]);
                    }
                  }}
                />
              ) : (
                <p className="text-xs text-muted-foreground">
                  No accounts available — add one in Settings → Accounts.
                </p>
              )}
            </div>
            {formats && formats.length > 0 && (
              <div className="space-y-2">
                <Label>Format</Label>
                <Popover open={formatPopoverOpen} onOpenChange={setFormatPopoverOpen}>
                  <PopoverTrigger
                    className="flex h-9 w-full items-center justify-between rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-xs hover:bg-accent cursor-pointer"
                  >
                    <span className={cn(!formFormat && "text-muted-foreground")}>
                      {formFormat || "Select format..."}
                    </span>
                    <svg
                      className="ml-2 h-4 w-4 shrink-0 opacity-50"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="m6 9 6 6 6-6" />
                    </svg>
                  </PopoverTrigger>
                  <PopoverContent className="w-[var(--radix-popover-trigger-width)] p-0" align="start">
                    <Command>
                      <CommandInput placeholder="Search formats…" />
                      <CommandList>
                        <CommandEmpty>No formats found.</CommandEmpty>
                        <CommandGroup>
                          {formats.map((f) => (
                            <CommandItem
                              key={f}
                              value={f}
                              onSelect={() => {
                                setFormFormat(f);
                                setFormatPopoverOpen(false);
                              }}
                            >
                              {f}
                            </CommandItem>
                          ))}
                        </CommandGroup>
                      </CommandList>
                    </Command>
                  </PopoverContent>
                </Popover>
              </div>
            )}
            {addMode !== "from-link" && (
              <div className="space-y-2">
                <Label>Published Link</Label>
                <Input
                  value={formLink}
                  onChange={(e) => setFormLink(e.target.value)}
                  placeholder="https://..."
                />
                {!isEditing && isYouTubeLink && (
                  <p className="text-xs text-blue-600">
                    YouTube link detected — views, likes, and comments will be auto-fetched.
                  </p>
                )}
              </div>
            )}
            <div className="space-y-2">
              <Label>Published Date</Label>
              <Input
                type="date"
                value={formDate}
                onChange={(e) => setFormDate(e.target.value)}
              />
            </div>

            {!isEditing && (
              <div className="space-y-2">
                <Label>CTA UTM</Label>
                <div className="flex gap-2">
                  <Input
                    value={formUtmCampaign}
                    onChange={(e) => {
                      setFormUtmCampaign(e.target.value);
                      setUtmCopied(false);
                    }}
                    placeholder="e.g. angus-warner-42"
                    className="font-mono"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => generateUtm(formTitle)}
                    disabled={generatingUtm}
                  >
                    {generatingUtm
                      ? "Generating…"
                      : formUtmCampaign
                        ? "Regenerate"
                        : "Generate"}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleCopyUtm}
                    disabled={!formUtmCampaign}
                  >
                    {utmCopied ? "Copied" : "Copy"}
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  Paste this into the published link before posting. Leave blank to auto-generate on save.
                </p>
              </div>
            )}

            {/* Clicks + leads are sourced automatically from the post's
                go.starterstory.com tracking link (the sync-link-metrics job) —
                no manual attribution entry. Sales was removed entirely. */}

            {saveResult && (
              <div
                className={`text-sm rounded-lg px-3 py-2 ${
                  saveResult.success
                    ? "bg-green-50 text-green-700 border border-green-200"
                    : "bg-red-50 text-red-700 border border-red-200"
                }`}
              >
                {saveResult.message}
              </div>
            )}

            <div className="flex gap-2">
              {isEditing && (
                <Button
                  variant="destructive"
                  size="sm"
                  onClick={handleDelete}
                  disabled={saving || deleting}
                  className="mr-auto"
                >
                  {deleting ? "Deleting..." : "Delete"}
                </Button>
              )}
              <Button
                onClick={handleSave}
                className={isEditing ? "flex-1" : "w-full"}
                disabled={saving || deleting || !formTitle || !formPlatforms.length || !formDate}
              >
                {saving
                  ? (isEditing ? "Saving..." : "Creating...")
                  : isEditing
                    ? "Save Changes"
                    : addMode !== "from-link" && isYouTubeLink
                      ? "Create & Fetch Metrics"
                      : "Create Post"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-border bg-accent/50">
              <SortHeader label="Title" sortKeyName="title" />
              <th className="px-3 py-2.5 text-left font-mono uppercase tracking-wider text-[10px] text-muted-foreground">
                Platform
              </th>
              <th className="px-3 py-2.5 text-left font-mono uppercase tracking-wider text-[10px] text-muted-foreground">
                Format
              </th>
              <th className="px-3 py-2.5 text-left font-mono uppercase tracking-wider text-[10px] text-muted-foreground">
                Source
              </th>
              <SortHeader label="Published" sortKeyName="publishedDate" />
              {hasPerformanceSync && (
                <th className="px-3 py-2.5 text-left font-mono uppercase tracking-wider text-[10px] text-muted-foreground">
                  Synced
                </th>
              )}
              <SortHeader label="Views" sortKeyName="views" />
              <SortHeader
                label="vs P75"
                sortKeyName="vsP75"
                title={
                  "How this post stacks up against its format.\n\n" +
                  "P75 = 75th-percentile views among every Published post in the same format over the last 90 days. " +
                  "It's the bar that separates the top 25% from the rest.\n\n" +
                  "The number shown is this post's views ÷ that bar:\n" +
                  "  · 1.0× = exactly at the bar (top quartile entry)\n" +
                  "  · 2.0× = double the bar\n" +
                  "  · below 1.0× = below the top quartile\n\n" +
                  "Formats with fewer than 10 recent posts are skipped (cohort too small to trust)."
                }
              />
              <SortHeader label="Likes" sortKeyName="likes" />
              <SortHeader label="Comments" sortKeyName="comments" />
              <SortHeader label="Clicks" sortKeyName="clicks" />
              <SortHeader
                label="SS Leads"
                sortKeyName="ssLeads"
                title={
                  "Native Starter Story leads from this post's tracking link — " +
                  "signups, pricing/checkout intent, opt-ins. " +
                  "Total leads minus the HubSpot-form subset."
                }
              />
              <SortHeader
                label="HS Leads"
                sortKeyName="hsLeads"
                title="Leads from this post's tracking link captured via the HubSpot lead form."
              />
            </tr>
          </thead>
          <tbody>
            {visibleRows.map((item) => (
              <tr
                key={item.id}
                data-row-id={item.id}
                data-returned={flashId === item.id ? "true" : undefined}
                className={`border-b border-border/50 hover:bg-accent/30 ${
                  // On at once, fades out when the flash ends.
                  flashId === item.id ? "bg-primary/15" : "transition-colors duration-700"
                }`}
              >
                <td className="px-3 py-2 max-w-[200px] sm:max-w-[360px]">
                  <div className="flex items-center gap-3">
                    {hasThumbnails && (
                      <CoverImg
                        src={coverImageUrl(item)}
                        className="h-12 w-auto rounded shrink-0"
                      />
                    )}
                    <div className="flex flex-col gap-0.5 min-w-0">
                      <span className="text-sm font-medium text-foreground truncate inline-flex items-center gap-1.5">
                        <Link
                          href={`/${brand}/content/${item.id}`}
                          onClick={onOpenRow ? (e) => {
                            if (!opensInThisTab(e)) return;
                            onOpenRow(item.id);
                            // The post steps through this list as it is on screen (content-list-fast M4).
                            rememberRun({
                              brand,
                              source: "content",
                              group: "Content",
                              rows: sorted.map((r) => ({ id: r.id, title: r.title || "(Untitled)" })),
                            });
                          } : undefined}
                          className="hover:text-primary hover:underline transition-colors truncate"
                        >
                          {item.title || "(Untitled)"}
                        </Link>
                        {item.publishedLink && (
                          <a
                            href={item.publishedLink}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-muted-foreground hover:text-foreground shrink-0"
                            title="Open published post"
                            aria-label="Open published post"
                          >
                            ↗
                          </a>
                        )}
                      </span>
                      {item.utmCampaign && (
                        <span className="text-[10px] text-muted-foreground font-mono">
                          {item.utmCampaign}
                        </span>
                      )}
                    </div>
                  </div>
                </td>
                <td className="px-3 py-2">
                  <div className="flex flex-wrap gap-1">
                    <AccountBadge
                      account={item.account}
                      postType={item.postType}
                      variant="avatar"
                      avatarSize={28}
                    />
                  </div>
                </td>
                <td className="px-3 py-2 text-sm">
                  {(() => {
                    const currentFormat =
                      item.id in formatOverrides ? formatOverrides[item.id] : item.format;
                    const isSaving = savingFormatId === item.id;
                    if (!formats || formats.length === 0) {
                      return (
                        <span className="text-muted-foreground">{currentFormat || "-"}</span>
                      );
                    }
                    return (
                      <Popover
                        open={openFormatPickerId === item.id}
                        onOpenChange={(open) =>
                          setOpenFormatPickerId(open ? item.id : null)
                        }
                      >
                        <PopoverTrigger
                          className={cn(
                            "inline-flex items-center gap-1 -mx-1.5 rounded px-1.5 py-0.5 text-sm cursor-pointer hover:bg-accent hover:text-foreground transition-colors",
                            currentFormat ? "text-foreground" : "text-muted-foreground",
                            isSaving && "opacity-50 pointer-events-none",
                          )}
                          disabled={isSaving}
                        >
                          <span>{currentFormat || "—"}</span>
                          <svg
                            className="h-3 w-3 shrink-0 opacity-40"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          >
                            <path d="m6 9 6 6 6-6" />
                          </svg>
                        </PopoverTrigger>
                        <PopoverContent className="w-56 p-0" align="start">
                          <Command>
                            <CommandInput placeholder="Search formats…" />
                            <CommandList>
                              <CommandEmpty>No formats found.</CommandEmpty>
                              <CommandGroup>
                                {currentFormat && (
                                  <CommandItem
                                    value="__clear__"
                                    onSelect={() => handleInlineFormatChange(item.id, null)}
                                  >
                                    <span className="text-muted-foreground italic">
                                      Clear format
                                    </span>
                                  </CommandItem>
                                )}
                                {formats.map((f) => (
                                  <CommandItem
                                    key={f}
                                    value={f}
                                    onSelect={() => handleInlineFormatChange(item.id, f)}
                                  >
                                    {f}
                                    {f === currentFormat && (
                                      <span className="ml-auto text-xs text-muted-foreground">
                                        ✓
                                      </span>
                                    )}
                                  </CommandItem>
                                ))}
                              </CommandGroup>
                            </CommandList>
                          </Command>
                        </PopoverContent>
                      </Popover>
                    );
                  })()}
                </td>
                <td className="px-3 py-2">
                  <SourceBadge sourceType={item.sourceType} />
                </td>
                <td className="px-3 py-2 text-sm text-muted-foreground whitespace-nowrap">
                  {item.publishedDate || "-"}
                </td>
                {hasPerformanceSync && (() => {
                  const freshness = getFreshness(item);
                  return (
                    <td className="px-3 py-2 whitespace-nowrap">
                      <span className={`inline-flex items-center gap-1.5 text-[11px] ${freshness.color}`}>
                        <span className={`w-1.5 h-1.5 rounded-full ${freshness.dotClass}`} />
                        {freshness.label}
                      </span>
                    </td>
                  );
                })()}
                <td className="px-3 py-2 text-left tabular-nums text-sm text-foreground">
                  <ViewsCount views={item.views} postType={item.postType} viewsEstimated={item.viewsEstimated} viewsSource={item.viewsSource} align="left" />
                </td>
                <td className="px-3 py-2 text-right">
                  {(() => {
                    const ratio = vsP75For(item);
                    if (ratio == null) {
                      return (
                        <span className="text-muted-foreground text-xs">—</span>
                      );
                    }
                    const bar = formatBars?.[item.format!]?.[item.postType!];
                    const badgeClass =
                      ratio >= 3
                        ? "bg-emerald-100 text-emerald-900 border-emerald-200"
                        : ratio >= 1.5
                        ? "bg-amber-100 text-amber-900 border-amber-200"
                        : ratio >= 1
                        ? "bg-amber-50 text-amber-800 border-amber-100"
                        : "bg-muted text-muted-foreground border-border";
                    const tooltip = bar
                      ? [
                          `This post: ${(item.views ?? 0).toLocaleString()} views`,
                          `${item.format} (${item.postType}) P75: ${bar.p.toLocaleString()} views`,
                          `Ratio: ${ratio.toFixed(2)}× the P75 bar`,
                          "",
                          "P75 = 75th-percentile views across every Published",
                          `post in this format on the same post type over`,
                          `the last 90 days (cohort: ${bar.cohortSize} posts).`,
                          "It's the line that separates the top 25% from the",
                          "rest, so 1.0× means this post just edges into the",
                          "top quartile.",
                        ].join("\n")
                      : undefined;
                    return (
                      <span
                        className={cn(
                          "inline-flex items-center rounded px-1.5 py-0.5 text-[11px] tabular-nums border",
                          badgeClass
                        )}
                        title={tooltip}
                      >
                        {ratio.toFixed(1)}×
                      </span>
                    );
                  })()}
                </td>
                <td className="px-3 py-2 text-right tabular-nums text-sm text-foreground">
                  {item.likes?.toLocaleString() || "-"}
                </td>
                <td className="px-3 py-2 text-right tabular-nums text-sm text-foreground">
                  {item.comments?.toLocaleString() || "-"}
                </td>
                <td className="px-3 py-2 text-right tabular-nums text-sm text-foreground">
                  {item.clicks?.toLocaleString() || "-"}
                </td>
                <td className="px-3 py-2 text-right tabular-nums text-sm text-foreground">
                  {(() => {
                    const ss = ssLeadsOf(item);
                    return ss ? ss.toLocaleString() : "-";
                  })()}
                </td>
                <td className="px-3 py-2 text-right tabular-nums text-sm text-foreground">
                  {(() => {
                    const hs = hsLeadsOf(item);
                    return hs ? hs.toLocaleString() : "-";
                  })()}
                </td>
              </tr>
            ))}
            {hiddenCount > 0 && (
              <tr>
                <td colSpan={hasPerformanceSync ? 13 : 12} className="px-4 py-3 text-center">
                  <button
                    type="button"
                    onClick={() => setShowAllRows(true)}
                    className="text-sm text-primary hover:underline"
                  >
                    Show all {sorted.length.toLocaleString()} rows ({hiddenCount.toLocaleString()} more)
                  </button>
                </td>
              </tr>
            )}
            {sorted.length === 0 && (
              <tr>
                <td colSpan={hasPerformanceSync ? 13 : 12} className="px-4 py-12 text-center text-muted-foreground text-sm">
                  {query
                    ? `No content items match “${search}”.`
                    : "No content items found for the selected filters."}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <UploadRecordingDialog
        open={uploadDialogOpen}
        onOpenChange={setUploadDialogOpen}
        brand={brand}
        formats={formats}
        accounts={accounts}
      />
      <UploadExternalLinkDialog
        open={externalLinkDialogOpen}
        onOpenChange={setExternalLinkDialogOpen}
        brand={brand}
        formats={formats}
        accounts={accounts}
      />
    </div>
  );
}
