"use client";

import { useEffect, useRef } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { viewKey } from "@/lib/usage/screen";

/**
 * Records one `usage_events` row per screen the user lands on (route +
 * allowlisted params; the server normalizes it with screenFor). Mounted once
 * in the dashboard layout. Skips repeats of the same SCREEN (viewKey): a
 * re-render, or a URL change only in params the server drops — a dashboard
 * filter, the remembered view restored on arrival, a list's sort or search.
 * Until 2026-12-07 it compared raw URLs, so each of those logged another open.
 */
export function UsageTracker() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const search = searchParams.toString();
  const last = useRef<string | null>(null);

  useEffect(() => {
    const key = viewKey(pathname, search ? `?${search}` : "");
    if (last.current === key) return;
    last.current = key;
    void fetch("/api/usage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: pathname, search: search ? `?${search}` : "" }),
      keepalive: true,
    }).catch(() => {});
  }, [pathname, search]);

  return null;
}
