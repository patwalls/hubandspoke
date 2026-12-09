"use client";

import Link from "next/link";
import { formatQueueTabHref } from "@/lib/queue-tabs";
import { trackUsage } from "@/lib/usage/track";
import type { FormatQueueLink } from "@/lib/formats/format-queue";

/** "12 waiting" / "40 older" / "" — what the link shows on arrival. */
export function waitingLabel(link: Pick<FormatQueueLink, "waiting" | "older">): string {
  if (link.waiting > 0) return `${link.waiting} waiting`;
  if (link.older > 0) return `${link.older} older`;
  return "";
}

const TITLES: Record<FormatQueueLink["kind"], string> = {
  clip: "This format's clip ideas, in its own Queue tab",
  triggered: "This format's ideas made at a view goal, in the Queue's Triggered tab",
  newsletters: "This format's issues to draft, in the Queue's Newsletters tab",
};

/**
 * The format page's line beside "← Formats": where this format's ideas wait
 * in the Queue, with how many (format-opens-its-queue M1–M3). `links` comes
 * from GET /api/formats/[id] (lib/formats/format-queue.ts); the clip tab's
 * link follows the page's live Clippable toggle so it appears or goes the
 * moment the toggle flips.
 */
export function FormatQueueLinks({
  brand,
  name,
  isClippableFormat,
  links,
}: {
  brand: string;
  name: string;
  isClippableFormat: boolean;
  links: FormatQueueLink[] | undefined;
}) {
  let shown = (links ?? []).filter((l) => l.kind !== "clip" || isClippableFormat);
  if (isClippableFormat && !shown.some((l) => l.kind === "clip")) {
    const href = formatQueueTabHref(brand, { name, isClippableFormat });
    if (href) shown = [{ kind: "clip", label: "Its Queue tab", href, waiting: 0, older: 0 }, ...shown];
  }
  if (shown.length === 0) return null;
  return (
    <>
      {shown.map((l) => {
        const count = waitingLabel(l);
        return (
          <Link
            key={l.kind}
            href={l.href}
            onClick={() =>
              trackUsage(l.kind === "clip" ? "formats:open-queue-tab" : `formats:open-queue:${l.kind}`, brand)
            }
            className="text-sm text-muted-foreground hover:text-foreground hover:underline"
            title={TITLES[l.kind]}
            data-testid={l.kind === "clip" ? "format-queue-tab-link" : `format-queue-link-${l.kind}`}
          >
            {l.label}
            {count && <span className="tabular-nums"> · {count}</span>} →
          </Link>
        );
      })}
    </>
  );
}
