"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import { trackUsage } from "@/lib/usage/track";
import type { BrandSetupHint, BrandSetupSection } from "@/lib/brand-setup/hints";

interface Props {
  brand: string;
  /** How much of each setup section this brand has (brand-setup M1). */
  hints?: Record<BrandSetupSection, BrandSetupHint>;
}

export function AccountsSidebarNav({ brand, hints }: Props) {
  const pathname = usePathname();
  const base = `/${brand}/accounts`;

  const items: { href: string; label: string; section?: BrandSetupSection }[] = [
    { href: base, label: "Accounts", section: "accounts" },
    { href: `${base}/goals`, label: "Goals" },
    { href: `${base}/boundaries`, label: "Boundaries" },
    { href: `${base}/cross-posting`, label: "Cross posting", section: "cross-posting" },
    { href: `${base}/statuses`, label: "Statuses" },
    { href: `${base}/brand-assets`, label: "Brand assets", section: "brand-assets" },
    // Formats live on their own page; listed last so the brand's whole
    // setup reads in one column. Added at the end — nothing above moved.
    { href: `/${brand}/formats`, label: "Formats", section: "formats" },
  ];

  return (
    // On phones this renders as a horizontal pill row — it must scroll within
    // itself (overflow-x-auto) instead of widening the page.
    <nav
      className="flex md:flex-col gap-1 overflow-x-auto no-scrollbar"
      aria-label="Brand setup"
    >
      {items.map((s) => {
        const active = pathname === s.href;
        const hint = s.section ? hints?.[s.section] : undefined;
        return (
          <Link
            key={s.href}
            href={s.href}
            onClick={() => {
              if (hint) trackUsage(`accounts:setup:${s.section}:${hint.empty ? "empty" : "set"}`, brand);
            }}
            className={cn(
              "px-2 py-1.5 rounded-md text-sm transition-colors whitespace-nowrap shrink-0 flex items-center justify-between gap-3",
              active
                ? "bg-accent text-foreground font-medium"
                : "text-muted-foreground hover:text-foreground hover:bg-accent"
            )}
          >
            <span>{s.label}</span>
            {hint && (
              <span
                data-testid={`setup-hint-${s.section}`}
                className={cn(
                  "text-xs tabular-nums font-normal",
                  hint.empty ? "text-muted-foreground/60 italic" : "text-muted-foreground",
                )}
              >
                {hint.text}
              </span>
            )}
          </Link>
        );
      })}
    </nav>
  );
}
