"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { trackUsage } from "@/lib/usage/track";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

type TabLink = { label: string; href: string };

/**
 * The small chevron beside the nav's Queue tab: a menu of the brand's Queue
 * tabs (Cross-post, each clip format, Repost…), so going straight to one
 * doesn't mean loading the All tab first. The Queue link itself is
 * unchanged. Tabs load on first open (GET /api/queue/tabs), never per page.
 * Marks: nav:queue-menu:open, nav:queue-menu:pick.
 */
export function QueueTabMenu({ brand, pathname }: { brand: string; pathname: string }) {
  const router = useRouter();
  const [tabs, setTabs] = useState<{ brand: string; list: TabLink[] } | null>(null);
  const [failed, setFailed] = useState(false);
  const list = tabs?.brand === brand ? tabs.list : null;

  const onOpenChange = (open: boolean) => {
    if (!open) return;
    trackUsage("nav:queue-menu:open", brand);
    if (list) return;
    setFailed(false);
    fetch(`/api/queue/tabs?brand=${encodeURIComponent(brand)}`)
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
      .then((json: { tabs?: TabLink[] }) => setTabs({ brand, list: json.tabs ?? [] }))
      .catch(() => setFailed(true));
  };

  return (
    <DropdownMenu onOpenChange={onOpenChange}>
      <DropdownMenuTrigger
        aria-label="Queue tabs"
        title="Go straight to a Queue tab"
        data-testid="queue-tab-menu"
        className="-ml-1 shrink-0 rounded-md px-1 py-1.5 text-muted-foreground transition-colors hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <ChevronDown className="size-3.5 opacity-70" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-48">
        {list === null ? (
          <div className="px-2 py-1.5 text-sm text-muted-foreground">
            {failed ? "Couldn't load the tabs" : "Loading…"}
          </div>
        ) : (
          list.map((t) => (
            <DropdownMenuItem
              key={t.href}
              onClick={() => {
                trackUsage("nav:queue-menu:pick", brand);
                router.push(t.href);
              }}
              className={cn(
                "cursor-pointer",
                pathname === t.href && "font-medium text-foreground",
              )}
            >
              {t.label}
            </DropdownMenuItem>
          ))
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
