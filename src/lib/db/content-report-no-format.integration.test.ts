import { describe, it, expect } from "vitest";
import { getContentReport } from "@/lib/db/queries";
import { NO_FORMAT } from "@/lib/multi-filter";
import { createTestAccount, createTestFormat, createTestProductionItem } from "@/test/factories";

/**
 * The Content list / dashboard Format filter's "No format" option
 * (posts-find-their-format M1). `production_items.format` is a free-text
 * name, so "(No Format)" must mean SQL NULL — a plain IN matched the literal
 * text and returned nothing, which is why the dashboard's "(No Format)" row
 * could never be drilled into.
 */
describe("getContentReport Format filter: No format", () => {
  const base = {
    startDate: "2026-01-01",
    endDate: "2026-12-31",
    viewType: "weekly" as const,
    platform: "all",
    platformKey: "all",
    postType: "all",
    source: "all",
    origin: "all",
    brand: "starter-story",
  };

  async function seed() {
    const account = await createTestAccount({
      brand: "starter-story",
      platform: "x",
      handle: `vitest-nofmt-${Math.random().toString(36).slice(2, 8)}`,
    });
    const fmt = await createTestFormat({ brand: "starter-story" });
    const posted = { brand: "starter-story", accountId: account.id, postType: "x", publishedDate: "2026-03-15" } as const;
    const bare = await createTestProductionItem({ ...posted });
    const named = await createTestProductionItem({ ...posted, format: fmt.name });
    return { account, fmt, bare, named };
  }

  const ids = (r: Awaited<ReturnType<typeof getContentReport>>) => new Set(r.items.map((i) => i.id));

  it("include: only the posts with no format", async () => {
    const { account, bare, named } = await seed();
    const r = await getContentReport({ ...base, accountId: account.id, format: NO_FORMAT });
    expect(ids(r).has(bare.id)).toBe(true);
    expect(ids(r).has(named.id)).toBe(false);
  });

  it("include with a name: that format's posts plus the ones with none", async () => {
    const { account, fmt, bare, named } = await seed();
    const r = await getContentReport({ ...base, accountId: account.id, format: `${fmt.name},${NO_FORMAT}` });
    expect(ids(r).has(bare.id)).toBe(true);
    expect(ids(r).has(named.id)).toBe(true);
  });

  it("exclude: every post that has a format", async () => {
    const { account, bare, named } = await seed();
    const r = await getContentReport({ ...base, accountId: account.id, format: `!${NO_FORMAT}` });
    expect(ids(r).has(bare.id)).toBe(false);
    expect(ids(r).has(named.id)).toBe(true);
  });
});
