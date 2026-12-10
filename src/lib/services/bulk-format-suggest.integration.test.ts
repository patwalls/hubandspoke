import { describe, it, expect, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { contentEvents, formatSuggestions, productionItems } from "@/lib/db/schema";
import {
  createTestFormat,
  createTestProductionItem,
  getTestAccountId,
  getTestUserId,
} from "@/test/factories";
import {
  acceptFormatSuggestions,
  dismissFormatSuggestions,
  listFormatSuggestions,
  storedAiSuggestion,
  suggestFormatsForBrand,
} from "./bulk-format-suggest";
import type { classifyPostFormats } from "./classify-post-formats";

function daysAgo(n: number): string {
  return new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
}

/** A brand of its own, so the sort only ever sees this test's posts. */
async function brandWith(formatNames: string[]) {
  const brand = `vitest-fs-${randomUUID().slice(0, 8)}`;
  const accountId = await getTestAccountId({});
  for (const name of formatNames) await createTestFormat({ brand, name });
  const post = (o: { title: string; format?: string | null; postType?: string; publishedDate?: string }) =>
    createTestProductionItem({
      brand,
      accountId,
      title: o.title,
      format: o.format ?? null,
      postType: o.postType ?? "youtube_long",
      publishedDate: o.publishedDate ?? daysAgo(2),
    });
  return { brand, post };
}

type Classify = typeof classifyPostFormats;

describe("suggestFormatsForBrand", () => {
  it("uses the rules first, asks the model for the rest, stores 'none fits', and does nothing on a second run", async () => {
    const { brand, post } = await brandWith(["Episode", "Clip"]);
    const title = `the same post on two platforms ${Date.now()}`;
    await post({ title, format: "Clip", postType: "linkedin", publishedDate: daysAgo(3) });
    const copy = await post({ title, postType: "x" });
    const episode = await post({ title: "Full episode about pricing" });
    const textPost = await post({ title: "a thread about nothing", postType: "threads" });

    const classify = vi.fn<Classify>(async ({ posts }) => ({
      ok: true,
      picks: posts.map((p, index) => ({
        index,
        formatName: p.postType === "youtube_long" ? "Episode" : null,
        why: p.postType === "youtube_long" ? "A full episode." : null,
      })),
    }));
    const r = await suggestFormatsForBrand(brand, { classify });
    expect(r).toMatchObject({ sorted: 3, structural: 1, ai: 1, noFit: 1, failedBatches: 0 });
    // The copy never reached the model; the model saw the brand's formats.
    const sent = classify.mock.calls[0][0];
    expect(sent.posts.map((p) => p.title).sort()).toEqual([episode.title, textPost.title].sort());
    expect(sent.formats.find((f) => f.name === "Clip")?.examples).toHaveLength(1);

    const view = await listFormatSuggestions(brand);
    expect(view).toMatchObject({ unformatted: 3, unsorted: 0, noFit: 1, skipped: 0 });
    expect(view.suggestions.map((s) => [s.id, s.formatName, s.reason]).sort()).toEqual(
      [
        [copy.id, "Clip", "copy"],
        [episode.id, "Episode", "ai"],
      ].sort(),
    );

    const again = await suggestFormatsForBrand(brand, { classify });
    expect(again.sorted).toBe(0);
    expect(classify).toHaveBeenCalledTimes(1);
  });

  it("re-sorts every post when the brand's format list changes", async () => {
    const { brand, post } = await brandWith(["Episode"]);
    const p = await post({ title: "a long one" });
    const none: Classify = async ({ posts }) => ({
      ok: true,
      picks: posts.map((_, index) => ({ index, formatName: null, why: null })),
    });
    await suggestFormatsForBrand(brand, { classify: none });
    expect((await listFormatSuggestions(brand)).noFit).toBe(1);

    await createTestFormat({ brand, name: "Deep Dive" });
    expect((await listFormatSuggestions(brand)).unsorted).toBe(1);
    const pick: Classify = async ({ posts }) => ({
      ok: true,
      picks: posts.map((_, index) => ({ index, formatName: "Deep Dive", why: "Long." })),
    });
    await suggestFormatsForBrand(brand, { classify: pick });
    const view = await listFormatSuggestions(brand);
    expect(view.suggestions).toEqual([expect.objectContaining({ id: p.id, formatName: "Deep Dive" })]);
    expect(await storedAiSuggestion(p.id, ["Episode", "Deep Dive"])).toEqual({ name: "Deep Dive", why: "Long." });
    // Against another format list the stored pick is stale.
    expect(await storedAiSuggestion(p.id, ["Episode"])).toBeNull();
  });

  it("asks once more for posts the model skipped, then leaves the rest unsorted for the next run", async () => {
    const { brand, post } = await brandWith(["Episode"]);
    await post({ title: "a long one" });
    await post({ title: "another long one" });
    // First answer covers only post 0; the retry fails.
    const classify = vi
      .fn<Classify>()
      .mockResolvedValueOnce({ ok: true, picks: [{ index: 0, formatName: "Episode", why: "x" }] })
      .mockResolvedValueOnce({ ok: false, failure: "boom" });
    const r = await suggestFormatsForBrand(brand, { classify });
    expect(classify).toHaveBeenCalledTimes(2);
    expect(classify.mock.calls[1][0].posts).toHaveLength(1);
    expect(r).toMatchObject({ sorted: 1, failedBatches: 1 });
    expect((await listFormatSuggestions(brand)).unsorted).toBe(1);
  });
});

describe("acceptFormatSuggestions / dismissFormatSuggestions", () => {
  it("sets accepted formats as a person's edit, and leaves posts set meanwhile, other brands' posts and unknown formats alone", async () => {
    const userId = await getTestUserId();
    const { brand, post } = await brandWith(["Episode"]);
    const a = await post({ title: "one" });
    const b = await post({ title: "two" });
    const setMeanwhile = await post({ title: "three", format: "Episode" });
    const other = await createTestProductionItem({ format: null, title: "other brand" });
    await suggestFormatsForBrand(brand, {
      classify: async ({ posts }) => ({
        ok: true,
        picks: posts.map((_, index) => ({ index, formatName: "Episode", why: "x" })),
      }),
    });

    const r = await acceptFormatSuggestions({
      brand,
      userId,
      picks: [
        { id: a.id, formatName: "Episode" },
        { id: b.id, formatName: "Not A Format" },
        { id: setMeanwhile.id, formatName: "Episode" },
        { id: other.id, formatName: "Episode" },
      ],
    });
    expect(r.accepted).toBe(1);
    const formatOf = async (id: string) =>
      (await db.select({ f: productionItems.format }).from(productionItems).where(eq(productionItems.id, id)))[0].f;
    expect(await formatOf(a.id)).toBe("Episode");
    expect(await formatOf(b.id)).toBeNull();
    expect(await formatOf(other.id)).toBeNull();

    const [ev] = await db
      .select({ userId: contentEvents.userId, payload: contentEvents.payload })
      .from(contentEvents)
      .where(and(eq(contentEvents.contentItemId, a.id), eq(contentEvents.eventType, "content_changed")));
    expect(ev.userId).toBe(userId);
    expect(ev.payload).toMatchObject({ to: "Episode", target: { field: "format" }, source: { kind: "user" } });
    expect(await db.select().from(formatSuggestions).where(eq(formatSuggestions.productionItemId, a.id))).toEqual([]);

    expect(await dismissFormatSuggestions(brand, [b.id])).toBe(1);
    const view = await listFormatSuggestions(brand);
    expect(view.suggestions).toEqual([]);
    expect(view.skipped).toBe(1);
  });
});
