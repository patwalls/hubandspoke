import { describe, it, expect } from "vitest";
import {
  createTestAccount,
  createTestContentEvent,
  createTestFormat,
  createTestProductionItem,
  getTestUserId,
} from "@/test/factories";
import { getFormatSuggestion } from "./format-suggestion";

function daysAgo(n: number): string {
  return new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
}

describe("getFormatSuggestion", () => {
  it("offers the format a same-title copy on another platform already has", async () => {
    const fmt = await createTestFormat({ name: `Sheets ${Date.now()}` });
    const title = `we interviewed founders all year ${Date.now()}`;
    await createTestProductionItem({
      title,
      format: fmt.name,
      postType: "linkedin",
      publishedDate: daysAgo(1),
    });
    const bare = await createTestProductionItem({
      title: `  ${title.toUpperCase()} `,
      format: null,
      postType: "threads",
      publishedDate: daysAgo(0),
    });
    const got = await getFormatSuggestion(
      { ...bare, brand: bare.brand },
      [fmt.name],
    );
    expect(got).toEqual({ name: fmt.name, reason: "copy" });
  });

  it("offers the format people always set by hand on the account, and ignores formats posts were born with", async () => {
    const userId = await getTestUserId();
    const fmt = await createTestFormat({ name: `Breakdown ${Date.now()}` });
    const other = await createTestFormat({ name: `Clip ${Date.now()}` });
    const account = await createTestAccount({ platform: "youtube" });
    for (let i = 0; i < 3; i++) {
      const p = await createTestProductionItem({
        accountId: account.id,
        postType: "youtube_long",
        format: fmt.name,
        title: `long video ${i} ${Date.now()}`,
        publishedDate: daysAgo(10 + i),
      });
      await createTestContentEvent({
        contentItemId: p.id,
        userId,
        payload: {
          type: "content_changed",
          from: null,
          to: fmt.name,
          target: { kind: "production_item_field", field: "format" },
        },
      });
    }
    // A post born with another format (no hand edit) doesn't break the run.
    await createTestProductionItem({
      accountId: account.id,
      postType: "youtube_long",
      format: other.name,
      title: `born formatted ${Date.now()}`,
      publishedDate: daysAgo(2),
    });
    const bare = await createTestProductionItem({
      accountId: account.id,
      postType: "youtube_long",
      format: null,
      title: `fresh synced video ${Date.now()}`,
      publishedDate: daysAgo(0),
    });
    expect(await getFormatSuggestion(bare, [fmt.name, other.name])).toEqual({
      name: fmt.name,
      reason: "usual",
    });
    // No account → no "usual" to read.
    expect(
      await getFormatSuggestion({ ...bare, accountId: null }, [fmt.name]),
    ).toBeNull();
  });

  it("offers nothing on a post that already has a format", async () => {
    const fmt = await createTestFormat({ name: `Has ${Date.now()}` });
    const p = await createTestProductionItem({ format: fmt.name });
    expect(await getFormatSuggestion(p, [fmt.name])).toBeNull();
  });
});
