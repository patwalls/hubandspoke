"use client";

import { useEffect, useRef, useState } from "react";
import { format } from "date-fns";
import type { DayPace } from "@/lib/day-pace/pace";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { trackUsage } from "@/lib/usage/track";
import { postTypeLabel } from "@/lib/badge-colors";

const REFRESH_MS = 5 * 60 * 1000;

/**
 * One quiet line under the Production tile: "Today 7 · usual by now 9"
 * (day-so-far M1, src/lib/day-pace/pace.ts). Hover for the past weekdays it
 * compares with and today vs usual per platform (M2). Renders nothing until it has an answer, on an error, or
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
        {pace.platforms && pace.platforms.length > 0 && (
          <table className="mb-2 w-full tabular-nums" data-testid="today-pace-platforms">
            <thead className="text-muted-foreground">
              <tr>
                <th className="pb-0.5 text-left font-normal" />
                <th className="pb-0.5 text-right font-normal">Today</th>
                <th className="pb-0.5 pl-3 text-right font-normal">Usual</th>
              </tr>
            </thead>
            <tbody>
              {pace.platforms.map((p) => (
                <tr key={p.postType}>
                  <td>{p.postType === "other" ? "Other" : postTypeLabel(p.postType)}</td>
                  <td
                    className={`text-right ${p.today < p.usualByNow ? "text-amber-600 dark:text-amber-400" : ""}`}
                  >
                    {p.today}
                  </td>
                  <td className="pl-3 text-right text-muted-foreground">{p.usualByNow}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="text-muted-foreground">
          Since midnight, against the middle of the last {pace.pastDays.length} {weekday}s up to
          this time of day ({pace.pastDays.join(", ")}).
        </p>
      </PopoverContent>
    </Popover>
  );
}
