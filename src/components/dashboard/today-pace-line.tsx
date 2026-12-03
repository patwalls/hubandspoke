"use client";

import { useEffect, useRef, useState } from "react";
import { format } from "date-fns";
import type { DayPace } from "@/lib/day-pace/pace";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { trackUsage } from "@/lib/usage/track";

const REFRESH_MS = 5 * 60 * 1000;

/**
 * One quiet line under the Production tile: "Today 7 · usual by now 9"
 * (day-so-far M1, src/lib/day-pace/pace.ts). Hover for the past weekdays it
 * compares with. Renders nothing until it has an answer, on an error, or
 * for a brand with no posts today and none on a usual day by now.
 */
export function TodayPaceLine({ brand }: { brand: string }) {
  const [pace, setPace] = useState<DayPace | null>(null);
  const hovered = useRef(false);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const tz = new Date().getTimezoneOffset();
        const res = await fetch(`/api/reports/day-pace?brand=${encodeURIComponent(brand)}&tz=${tz}`);
        if (!res.ok) return;
        const json = (await res.json()) as DayPace;
        if (!cancelled) setPace(json);
      } catch {
        // The line is a nicety — no answer, no line.
      }
    };
    void load();
    const id = setInterval(load, REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [brand]);

  if (!pace || (pace.today === 0 && pace.usualByNow === 0)) return null;
  const weekday = format(new Date(), "EEEE");

  return (
    <Popover
      onOpenChange={(open) => {
        if (open && !hovered.current) {
          hovered.current = true;
          trackUsage("dashboard:today-line:hover", brand);
        }
      }}
    >
      <PopoverTrigger
        openOnHover
        delay={150}
        data-testid="today-pace-line"
        className="mt-1.5 block text-left text-xs text-muted-foreground tabular-nums hover:text-foreground focus:outline-none focus-visible:text-foreground"
      >
        Today {pace.today} · usual by now {pace.usualByNow}
      </PopoverTrigger>
      <PopoverContent className="w-64 text-xs leading-relaxed" side="top">
        <p>
          Posts published since midnight, against the middle of the last {pace.pastDays.length}{" "}
          {weekday}s up to this time of day.
        </p>
        <p className="mt-1 tabular-nums text-muted-foreground">
          Past {weekday}s by now: {pace.pastDays.join(", ")}
        </p>
      </PopoverContent>
    </Popover>
  );
}
