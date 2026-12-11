import { describe, it, expect } from "vitest";
import { brandSetupRow, syncHealth } from "./grid";

const acct = (handle: string, refresh: string | null, content: string | null) => ({
  platform: "instagram",
  handle,
  lastRefreshError: refresh,
  lastContentSyncError: content,
});

describe("syncHealth", () => {
  it("does not count notes that need no fixing (unsupported LinkedIn, skipped duplicates)", () => {
    // Real prod shapes, 2026-12-10.
    const h = syncHealth([
      acct("a", null, "LinkedIn personal profiles don't support content sync — account available for roster only"),
      acct("b", null, "12 cross-account duplicates skipped — see logs"),
      acct("c", null, null),
    ]);
    expect(h).toEqual({ text: "OK", tone: "ok", failures: [] });
  });

  it("counts each failing account once, listing what failed", () => {
    const h = syncHealth([
      acct("a", "Scrape Creators returned no data", "Scrape Creators returned no data"),
      acct("b", null, 'Klaviyo GET /campaigns 401: {"message":"bad key"}'),
      acct("c", null, null),
    ]);
    expect(h.text).toBe("2 failing");
    expect(h.tone).toBe("error");
    expect(h.failures.map((f) => `${f.handle}:${f.label}`)).toEqual(["a:No data", "b:Auth failed"]);
  });

  it("says when a brand has no accounts to sync", () => {
    expect(syncHealth([]).tone).toBe("empty");
  });
});

describe("brandSetupRow", () => {
  it("counts the setup sections still empty", () => {
    const row = brandSetupRow({
      slug: "hubspot-brasil",
      label: "HubSpot Brasil",
      counts: { accounts: 0, brandAssets: 0, formats: 3 },
      accounts: [],
    });
    expect(row.emptySections).toBe(2);
    expect(row.formats.text).toBe("3");
    expect(row.accounts.text).toBe("none yet");
  });
});
