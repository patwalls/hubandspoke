"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { BackLink } from "@/components/dashboard/back-link";
import { cn } from "@/lib/utils";
import { trackUsage } from "@/lib/usage/track";
import { isTypingTarget } from "@/lib/production/run";
import {
  positionInFormatRun,
  readFormatRun,
  type FormatRunPosition,
  type FormatRunRow,
} from "@/lib/formats/format-run";

/**
 * The format page's "← Formats" link. Opened from the Formats list, it also
 * steps through that list as filtered and sorted: "3 of 18 ‹ ›", or j / k —
 * people opened a format, went back to the list and opened the next one, a
 * dozen formats a sitting (src/lib/formats/format-run.ts). Opened from
 * anywhere else it is the plain back link it always was.
 */
export function FormatBackNav({
  brand,
  formatId,
  className,
}: {
  brand: string;
  formatId: string;
  className?: string;
}) {
  const router = useRouter();
  const [pos, setPos] = useState<FormatRunPosition | null>(null);

  useEffect(() => {
    const p = positionInFormatRun(readFormatRun(brand), formatId);
    setPos(p);
    if (p) trackUsage("formats:run", brand);
  }, [brand, formatId]);

  useEffect(() => {
    if (!pos) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.repeat) return;
      if (isTypingTarget(document.activeElement as HTMLElement | null)) return;
      // An open dialog (Edit format, fork) owns the keyboard.
      if (document.querySelector('[role="dialog"]')) return;
      const target = e.key === "j" ? pos.next : e.key === "k" ? pos.prev : null;
      if (!target) return;
      e.preventDefault();
      trackUsage("formats:run:step", brand);
      router.push(`/${brand}/formats/${target.id}`);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pos, brand, router]);

  const back = (
    <BackLink brand={brand} listKey="formats" fallbackHref={`/${brand}/formats`} className={className}>
      ← Formats
    </BackLink>
  );
  if (!pos) return back;

  return (
    <div className="flex shrink-0 items-center gap-2" data-testid="format-run">
      {back}
      <div className="inline-flex items-center gap-0.5 rounded-md border border-border/60 pl-2 text-xs text-muted-foreground">
        <span className="tabular-nums" data-testid="format-run-position">
          {pos.index} of {pos.total}
        </span>
        <StepLink brand={brand} row={pos.prev} label="Previous format" hint="k">
          <ChevronLeft className="size-3.5" />
        </StepLink>
        <StepLink brand={brand} row={pos.next} label="Next format" hint="j">
          <ChevronRight className="size-3.5" />
        </StepLink>
      </div>
    </div>
  );
}

function StepLink({
  brand,
  row,
  label,
  hint,
  children,
}: {
  brand: string;
  row: FormatRunRow | null;
  label: string;
  hint: string;
  children: React.ReactNode;
}) {
  const cls = "inline-flex size-6 items-center justify-center rounded";
  if (!row) {
    return (
      <span aria-disabled="true" aria-label={label} className={cn(cls, "opacity-30")}>
        {children}
      </span>
    );
  }
  return (
    <Link
      href={`/${brand}/formats/${row.id}`}
      aria-label={label}
      title={`${label}: ${row.name} (${hint})`}
      onClick={() => trackUsage("formats:run:step", brand)}
      className={cn(cls, "transition-colors hover:bg-accent hover:text-foreground")}
    >
      {children}
    </Link>
  );
}
