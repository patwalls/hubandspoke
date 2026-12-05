"use client";

import { CheckIcon, ClockIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { copyChips, type CopyInput, type CopyState } from "@/lib/copies-line";
import { trackUsage } from "@/lib/usage/track";

const MAX_SHOWN = 6;

const STATE_WORD: Record<CopyState, string> = {
  live: "live",
  scheduled: "scheduled",
  killed: "killed",
  "in-progress": "not live yet",
};

/**
 * One quiet chip in a source post's state row: where each cross-post of it
 * stands ("Copies  LinkedIn · Threads ✓ · X ✓"). Click → the Derivatives tab
 * with the full table. Renders nothing when the post has no copies.
 */
export function CopiesLine({
  copies,
  brand,
  onOpen,
}: {
  copies: CopyInput[];
  brand: string;
  onOpen: () => void;
}) {
  const chips = copyChips(copies);
  if (chips.length === 0) return null;
  const shown = chips.slice(0, MAX_SHOWN);
  const more = chips.length - shown.length;
  const title = chips
    .map((c) => `${c.label}: ${STATE_WORD[c.state]} (${c.status})`)
    .join("\n");

  return (
    <button
      type="button"
      data-testid="copies-line"
      className="inline-flex h-6 items-center gap-1.5 px-1.5 text-xs text-muted-foreground hover:bg-muted/40 rounded-md cursor-pointer transition-colors"
      title={`${title}\n\nOpen the Derivatives tab`}
      onClick={() => {
        trackUsage("content:copies-line:click", brand);
        onOpen();
      }}
    >
      <span>Copies</span>
      {shown.map((c, i) => (
        <span key={c.id} className="inline-flex items-center gap-0.5">
          {i > 0 && <span aria-hidden className="mr-1 text-muted-foreground/50">·</span>}
          <span
            className={cn(
              c.state === "live" && "text-foreground/80",
              c.state === "in-progress" && "text-amber-700 dark:text-amber-400",
              c.state === "killed" && "line-through text-muted-foreground/60",
            )}
          >
            {c.label}
          </span>
          {c.state === "live" && (
            <CheckIcon className="size-3 text-emerald-600" aria-label="live" />
          )}
          {c.state === "scheduled" && (
            <ClockIcon className="size-3" aria-label="scheduled" />
          )}
        </span>
      ))}
      {more > 0 && <span className="text-muted-foreground/70">+{more}</span>}
    </button>
  );
}
