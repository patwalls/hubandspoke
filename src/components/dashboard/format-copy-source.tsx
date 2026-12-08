"use client";

// format-copy M3: on a copied format's page, "Copied from <brand> · <format>"
// (a link to the source), and when the source's Skill / clip look / design
// template / newsletter sections changed since the copy or the last pull,
// "Source updated" with Pull / Keep mine per part. Server side:
// /api/formats/[id]/copy-source + src/lib/formats/format-copy-source.ts.

import { useEffect, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { trackUsage } from "@/lib/usage/track";

type CopyPart = "skill" | "look" | "design" | "newsletter";

interface PartStatus {
  part: CopyPart;
  label: string;
  sourceChanged: boolean;
  localChanged: boolean;
}

interface CopySourceResponse {
  source: { id: string; name: string; brand: string; brandLabel: string } | null;
  parts: PartStatus[];
}

function cap(s: string) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function FormatCopySource({
  brand,
  formatId,
  canEdit,
  onPulled,
}: {
  brand: string;
  formatId: string;
  canEdit: boolean;
  /** Called after a pull wrote new values onto this format. */
  onPulled: () => void;
}) {
  const [data, setData] = useState<CopySourceResponse | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void fetch(`/api/formats/${formatId}/copy-source`)
      .then((r) => (r.ok ? (r.json() as Promise<CopySourceResponse>) : null))
      .then((json) => {
        if (cancelled || !json) return;
        setData(json);
        if (json.parts.some((p) => p.sourceChanged)) trackUsage("formats:copy:source-updated:view", brand);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [brand, formatId]);

  const changed = data?.parts.filter((p) => p.sourceChanged) ?? [];
  if (!data?.source) return null;
  const src = data.source;

  async function act(parts: CopyPart[], mode: "pull" | "keep", key: string) {
    setBusy(key);
    setError(null);
    try {
      const res = await fetch(`/api/formats/${formatId}/copy-source`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ parts, mode }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error ?? `HTTP ${res.status}`);
      trackUsage(mode === "pull" ? "formats:copy:pull" : "formats:copy:keep", brand);
      setData((d) => (d ? { ...d, parts: json.parts ?? d.parts } : d));
      if (mode === "pull") onPulled();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-2 px-2" data-testid="format-copy-source">
      <p className="text-sm text-muted-foreground">
        Copied from{" "}
        <Link
          href={`/${src.brand}/formats/${src.id}`}
          className="text-foreground hover:underline"
          data-testid="format-copy-source-link"
        >
          {src.brandLabel} · {src.name}
        </Link>
      </p>
      {changed.length > 0 && (
        <div
          className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950"
          data-testid="format-copy-source-updated"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              <span className="font-medium">Source updated.</span> {src.brandLabel}&apos;s {src.name} changed
              since this copy was made.
            </span>
            {canEdit && changed.length > 1 && (
              <Button
                size="sm"
                variant="outline"
                disabled={busy !== null}
                onClick={() => void act(changed.map((p) => p.part), "pull", "all")}
                data-testid="format-copy-pull-all"
              >
                {busy === "all" ? "Pulling…" : "Pull all"}
              </Button>
            )}
          </div>
          <ul className="mt-2 space-y-1.5">
            {changed.map((p) => (
              <li key={p.part} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="min-w-28 font-medium">{cap(p.label)}</span>
                {p.localChanged && (
                  <span className="text-xs text-amber-800">this copy changed its {p.label} too — pulling replaces it</span>
                )}
                {canEdit && (
                  <span className="ml-auto flex gap-1">
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy !== null}
                      onClick={() => void act([p.part], "keep", `keep:${p.part}`)}
                      title="Leave this copy as it is and stop showing this change"
                    >
                      {busy === `keep:${p.part}` ? "…" : "Keep mine"}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy !== null}
                      onClick={() => void act([p.part], "pull", `pull:${p.part}`)}
                      data-testid={`format-copy-pull-${p.part}`}
                    >
                      {busy === `pull:${p.part}` ? "Pulling…" : `Pull ${p.label}`}
                    </Button>
                  </span>
                )}
              </li>
            ))}
          </ul>
          {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
        </div>
      )}
    </div>
  );
}
