/**
 * The all-brands setup grid (brand-setup project M2 + M4): one row per brand
 * on `/all/accounts`, showing what each setup section holds and whether the
 * brand's accounts are syncing — so whoever onboards brands sees every
 * brand's gaps on one screen instead of opening 14 Accounts pages.
 *
 * Pure: per-brand counts + its active accounts' last sync errors in, one row
 * of cells out. Sync health reuses `describeAccountError` (the same reading
 * the Accounts table shows): only `error`-tone failures count. "LinkedIn
 * personal profiles don't support content sync" (muted) and "3 duplicates
 * skipped" (warning) are not failures and never make a brand look broken.
 */
import { describeAccountError } from "@/lib/account-error";
import { brandSetupHints, type BrandSetupCounts, type BrandSetupHint } from "./hints";

export interface BrandSetupAccountSync {
  platform: string;
  handle: string;
  lastRefreshError: string | null;
  lastContentSyncError: string | null;
}

export interface BrandSetupSource {
  slug: string;
  label: string;
  counts: BrandSetupCounts;
  /** The brand's active, non-deleted accounts. */
  accounts: BrandSetupAccountSync[];
}

export interface SyncFailure {
  platform: string;
  handle: string;
  /** Short label from describeAccountError, e.g. "Auth failed". */
  label: string;
  hint: string;
}

export interface SyncHealth {
  /** What the cell says: "OK", "2 failing", or "no accounts". */
  text: string;
  tone: "ok" | "error" | "empty";
  failures: SyncFailure[];
}

export interface BrandSetupRow {
  slug: string;
  label: string;
  accounts: BrandSetupHint;
  brandAssets: BrandSetupHint;
  formats: BrandSetupHint;
  sync: SyncHealth;
  /** How many of the three setup sections are still empty. */
  emptySections: number;
}

/** One account's failures: a refresh error and a content-sync error are read separately. */
function accountFailures(a: BrandSetupAccountSync): SyncFailure[] {
  const out: SyncFailure[] = [];
  const seen = new Set<string>();
  for (const raw of [a.lastRefreshError, a.lastContentSyncError]) {
    if (!raw) continue;
    const view = describeAccountError(raw);
    if (view.tone !== "error" || seen.has(view.label)) continue;
    seen.add(view.label);
    out.push({ platform: a.platform, handle: a.handle, label: view.label, hint: view.hint });
  }
  return out;
}

export function syncHealth(accounts: BrandSetupAccountSync[]): SyncHealth {
  if (accounts.length === 0) return { text: "no accounts", tone: "empty", failures: [] };
  const failures = accounts.flatMap(accountFailures);
  const failingAccounts = new Set(failures.map((f) => `${f.platform}:${f.handle}`)).size;
  if (failingAccounts === 0) return { text: "OK", tone: "ok", failures };
  return { text: `${failingAccounts} failing`, tone: "error", failures };
}

export function brandSetupRow(src: BrandSetupSource): BrandSetupRow {
  const h = brandSetupHints(src.counts);
  return {
    slug: src.slug,
    label: src.label,
    accounts: h.accounts,
    brandAssets: h["brand-assets"],
    formats: h.formats,
    sync: syncHealth(src.accounts),
    emptySections: [h.accounts, h["brand-assets"], h.formats].filter((x) => x.empty).length,
  };
}
