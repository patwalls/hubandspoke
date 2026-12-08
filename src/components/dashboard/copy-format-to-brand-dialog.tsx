"use client";

// Format page → Actions → "Copy to another brand…" (format-copy M2).
//
// People set up a newer brand's formats by reading an existing brand's
// format pages and rebuilding each one by hand. From the page they are
// already reading, this makes the copy in one step: same name, Skill, clip
// settings, and (via the API's copyFromFormatId) the clip look, design
// template, newsletter sections and view threshold. Brand-bound settings —
// accounts, the pillar, the CTA link, the Descript layout pack — stay
// behind and are picked on the copy's own page, where we land them.

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useEditableBrands } from "@/components/brand-access";
import { trackUsage } from "@/lib/usage/track";
import { copyTargetBrands, type BrandOption } from "@/lib/formats/format-copy";

export interface CopyableFormat {
  id: string;
  name: string;
  instructions: string | null;
  isClippableFormat: boolean;
  labelsAsOriginal: boolean;
  clipTargetPlatform: string[] | null;
  clipTargetPostType: string | null;
  clipAspectRatio: string | null;
}

export function CopyFormatToBrandDialog({
  format,
  fromBrand,
  onClose,
}: {
  format: CopyableFormat;
  fromBrand: string;
  onClose: () => void;
}) {
  const router = useRouter();
  const editable = useEditableBrands();
  const [brands, setBrands] = useState<BrandOption[] | null>(null);
  const [target, setTarget] = useState("");
  const [name, setName] = useState(format.name);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    trackUsage("formats:copy:page-open", fromBrand);
    let cancelled = false;
    void fetch("/api/brands")
      .then((r) => (r.ok ? r.json() : { brands: [] }))
      .then((j: { brands?: BrandOption[] }) => {
        if (!cancelled) setBrands(j.brands ?? []);
      })
      .catch(() => !cancelled && setBrands([]));
    return () => {
      cancelled = true;
    };
  }, [fromBrand]);

  const targets = useMemo(
    () => (brands ? copyTargetBrands(brands, fromBrand, editable) : []),
    [brands, fromBrand, editable],
  );
  useEffect(() => {
    if (!target && targets.length > 0) setTarget(targets[0].slug);
  }, [targets, target]);

  const ready = !!target && !!name.trim() && !saving;

  async function copy() {
    if (!ready) return;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/formats", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          brand: target,
          instructions: format.instructions,
          isClippableFormat: format.isClippableFormat,
          labelsAsOriginal: format.labelsAsOriginal,
          clipTargetPlatform: format.clipTargetPlatform,
          clipTargetPostType: format.clipTargetPostType,
          clipAspectRatio: format.clipAspectRatio,
          copyFromFormatId: format.id,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.id) throw new Error(json?.error ?? `HTTP ${res.status}`);
      trackUsage("formats:copy:create:page", target);
      onClose();
      router.push(`/${target}/formats/${json.id}`);
    } catch (e) {
      setError((e as Error).message);
      setSaving(false);
    }
  }

  const field = "h-9 w-full rounded-lg border border-input bg-background px-2.5 text-sm";

  return (
    <Dialog open onOpenChange={(o) => !o && !saving && onClose()}>
      <DialogContent className="sm:max-w-md" data-testid="copy-format-dialog">
        <DialogTitle>Copy to another brand</DialogTitle>
        <DialogDescription>
          Brings its Skill and clip settings, plus its clip look, design template and view threshold
          when it has them. You pick the accounts and pillar on the copy.
        </DialogDescription>
        <div className="flex flex-col gap-3 pt-1">
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">Brand</span>
            {brands === null ? (
              <span className="text-sm text-muted-foreground">Loading…</span>
            ) : targets.length === 0 ? (
              <span className="text-sm text-muted-foreground">No other brand you can edit.</span>
            ) : (
              <select
                className={field}
                value={target}
                onChange={(e) => setTarget(e.target.value)}
                data-testid="copy-format-brand"
              >
                {targets.map((b) => (
                  <option key={b.slug} value={b.slug}>
                    {b.label}
                  </option>
                ))}
              </select>
            )}
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">Name</span>
            <input
              className={field}
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && void copy()}
              data-testid="copy-format-name"
            />
          </label>
          {error && <p className="text-sm text-red-600">{error}</p>}
          <div className="flex justify-end gap-2 pt-1">
            <Button variant="ghost" size="sm" onClick={onClose} disabled={saving}>
              Cancel
            </Button>
            <Button size="sm" onClick={() => void copy()} disabled={!ready} data-testid="copy-format-submit">
              {saving ? "Copying…" : "Copy"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
