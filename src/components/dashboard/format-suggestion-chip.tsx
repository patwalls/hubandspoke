"use client";

import { useEffect, useRef } from "react";
import { PlusIcon } from "lucide-react";
import type { FormatSuggestion } from "@/lib/format-suggestion";
import { trackUsage } from "@/lib/usage/track";

const WHY: Record<FormatSuggestion["reason"], string> = {
  copy: "The same post on another platform has this format",
  usual: "The format people always set on this account's posts like this one",
  ai: "AI read the post and picked this format",
};

/**
 * Beside an empty Format chip: the format people would pick, set in one click
 * ("+ Business Breakdown"). Renders only when the post has no format and a
 * suggestion exists — see `@/lib/format-suggestion` for where it comes from.
 */
export function FormatSuggestionChip({
  suggestion,
  brand,
  onApply,
}: {
  suggestion: FormatSuggestion;
  brand: string;
  onApply: (name: string) => void;
}) {
  const marked = useRef(false);
  useEffect(() => {
    if (marked.current) return;
    marked.current = true;
    trackUsage(`content:format-suggest:shown:${suggestion.reason}`, brand);
  }, [suggestion.reason, brand]);

  return (
    <button
      type="button"
      data-testid="format-suggestion"
      title={`${suggestion.reason === "ai" && suggestion.why ? `AI: ${suggestion.why.replace(/\.$/, "")}` : WHY[suggestion.reason]}. Click to set it.`}
      className="inline-flex h-7 max-w-[260px] items-center gap-1 rounded-md border border-dashed border-border px-2 text-xs text-muted-foreground hover:border-solid hover:bg-muted/50 hover:text-foreground transition-colors cursor-pointer"
      onClick={() => {
        trackUsage(`content:format-suggest:apply:${suggestion.reason}`, brand);
        onApply(suggestion.name);
      }}
    >
      <PlusIcon className="size-3 shrink-0" />
      <span className="truncate">{suggestion.name}</span>
    </button>
  );
}
