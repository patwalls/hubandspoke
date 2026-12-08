"use client";

import { useEffect, useRef } from "react";
import { useLinkStatus } from "next/link";
import { cn } from "@/lib/utils";
import { trackUsage } from "@/lib/usage/track";
import { waitBucket } from "@/lib/usage/wait-bucket";

/**
 * Rendered INSIDE a nav tab's <Link>: while the page that tab opens is still
 * loading, a thin bar pulses under the tab, so a click on a slow page (the
 * Queue's All tab waits on the production report, up to ~2 s) visibly took.
 * The bar fades in only after 200 ms, so fast navigations never flash it.
 * It is absolutely positioned (the Link is `relative`) — no layout shift.
 *
 * Mark: nav:wait:<under-1s|1-3s|3s-plus> per completed tab navigation, so the
 * felt wait behind a nav click can be read (usage_events has no value column).
 */
export function NavLinkPending({ brand }: { brand?: string | null }) {
  const { pending } = useLinkStatus();
  const startedAt = useRef<number | null>(null);

  useEffect(() => {
    if (pending) {
      startedAt.current = performance.now();
      return;
    }
    if (startedAt.current === null) return;
    const ms = performance.now() - startedAt.current;
    startedAt.current = null;
    trackUsage(`nav:wait:${waitBucket(ms)}`, brand);
  }, [pending, brand]);

  return (
    <span
      aria-hidden
      data-testid="nav-link-pending"
      data-pending={pending ? "true" : undefined}
      className={cn(
        "pointer-events-none absolute inset-x-2 bottom-0.5 h-0.5 rounded-full bg-primary/60 opacity-0",
        pending && "animate-pulse opacity-100 transition-opacity delay-200 duration-200",
      )}
    />
  );
}
