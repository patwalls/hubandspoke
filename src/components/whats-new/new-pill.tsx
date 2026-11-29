"use client";

import { useEffect, useState } from "react";
import { WHATS_NEW } from "@/lib/whats-new/entries";
import {
  HINT_STORAGE_KEY,
  parseHints,
  recordSighting,
  recordUse,
  shouldShowHint,
} from "@/lib/whats-new/new-hint";
import { trackUsage } from "@/lib/usage/track";
import { cn } from "@/lib/utils";

const USED_EVENT = "whats-new:hint-used";

// One pill per card per page: a control repeated on every row (Quick review)
// marks only the first one that mounts.
const claimed = new Set<string>();

/**
 * A small "New" next to the control a What's new card (`id`) is about —
 * see src/lib/whats-new/new-hint.ts for when it shows and steps away. Call
 * `markHintUsed(id)` from the control's click so it goes for good.
 */
export function NewPill({ id, className }: { id: string; className?: string }) {
  const [show, setShow] = useState(false);

  useEffect(() => {
    if (claimed.has(id)) return;
    const shippedAt = WHATS_NEW.find((e) => e.id === id)?.shippedAt;
    try {
      const now = Date.now();
      const state = parseHints(localStorage.getItem(HINT_STORAGE_KEY));
      if (!shouldShowHint(state, id, shippedAt, now)) return;
      claimed.add(id);
      const { state: next, newVisit } = recordSighting(state, id, now);
      localStorage.setItem(HINT_STORAGE_KEY, JSON.stringify(next));
      if (newVisit) trackUsage(`whats-new:pill:${id}`);
      setShow(true);
    } catch {
      return; // storage blocked → no pill
    }
    const onUsed = (e: Event) => {
      if ((e as CustomEvent<string>).detail === id) setShow(false);
    };
    window.addEventListener(USED_EVENT, onUsed);
    return () => {
      claimed.delete(id);
      window.removeEventListener(USED_EVENT, onUsed);
    };
  }, [id]);

  if (!show) return null;
  return (
    <span
      data-testid="new-pill"
      // Decoration: the control keeps its own accessible name ("Quick review").
      aria-hidden
      title="New since you were last here"
      className={cn(
        "shrink-0 rounded-full bg-primary/10 px-1.5 py-px text-[10px] font-medium leading-tight text-primary",
        className,
      )}
    >
      New
    </span>
  );
}

/** The control was used: its pill is gone for good in this browser. */
export function markHintUsed(id: string) {
  try {
    const state = parseHints(localStorage.getItem(HINT_STORAGE_KEY));
    localStorage.setItem(HINT_STORAGE_KEY, JSON.stringify(recordUse(state, id, Date.now())));
  } catch {
    // storage blocked → nothing to remember
  }
  window.dispatchEvent(new CustomEvent(USED_EVENT, { detail: id }));
}
