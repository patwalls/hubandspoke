"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { trackUsage } from "@/lib/usage/track";
import { statusAge } from "@/lib/production/status-age";
import type { StatusHolder } from "@/lib/production/status-holder";

/** When the post entered a status (server-read for the status it loaded in). */
export interface StatusSinceProp {
  status: string;
  at: string;
  by: string | null;
}

export const STATUS_AGE_WAITING_MARK = "content:status-age:waiting";
/** The reader holds the next step ("· with you"). */
export const STATUS_HOLDER_YOU_MARK = "content:status-holder:you";

/**
 * "3d" beside the status chip on a post page — how long the post has sat in
 * its status; amber "waiting 5d" once a hand-off is stuck (same rule as the
 * In Production list). Hover for since-when and who moved it. A status
 * changed on this page restarts the clock locally. "· with Kate" names who
 * holds the next step when one person is clear (M2; server-read for the
 * loaded status, so a move made here drops it). Renders nothing when neither
 * is known.
 */
export function StatusAge({
  brand,
  status,
  since,
  holder = null,
}: {
  brand: string;
  status: string;
  since: StatusSinceProp | null;
  holder?: StatusHolder | null;
}) {
  // Rendered after mount only: the label depends on "now", which differs
  // between the server render and hydration.
  const [now, setNow] = useState<number | null>(null);
  const [local, setLocal] = useState<StatusSinceProp | null>(null);
  const prev = useRef(status);
  const marked = useRef(false);
  const markedYou = useRef(false);

  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);

  // A move made here (status chip, hand-off button) starts a new wait. The
  // first "" → loaded status is the page filling in, not a move.
  useEffect(() => {
    if (prev.current && status && prev.current !== status) {
      setLocal({ status, at: new Date().toISOString(), by: null });
    }
    prev.current = status;
  }, [status]);

  const start = local?.status === status ? local : since?.status === status ? since : null;
  const age = now !== null && start ? statusAge(status, start.at, start.by, now) : null;

  useEffect(() => {
    if (age?.waiting && !marked.current) {
      marked.current = true;
      trackUsage(STATUS_AGE_WAITING_MARK, brand);
    }
  }, [age?.waiting, brand]);

  // Who holds it was read for the status the page loaded in; after a move
  // here it no longer applies.
  const holds = now !== null && holder?.status === status && !local ? holder : null;

  useEffect(() => {
    if (holds?.isYou && !markedYou.current) {
      markedYou.current = true;
      trackUsage(STATUS_HOLDER_YOU_MARK, brand);
    }
  }, [holds?.isYou, brand]);

  if (!age && !holds) return null;
  const label = [age?.label, holds ? `with ${holds.label}` : null].filter(Boolean).join(" · ");
  const title = [age?.title, holds?.title].filter(Boolean).join("\n");
  return (
    <span
      data-testid="post-status-age"
      title={title}
      className={cn(
        // Same quiet amber text as the list's "waiting Nd" line.
        "inline-flex items-center px-0.5 text-[11px] tabular-nums",
        age?.waiting ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground",
      )}
    >
      {label}
    </span>
  );
}
