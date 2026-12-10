import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DM_SUGGESTION_TTL_MS,
  clearDmSuggestionCache,
  getDmSuggestion,
  warmDmSuggestion,
} from "./dm-suggestion-cache";

describe("getDmSuggestion", () => {
  beforeEach(() => clearDmSuggestionCache());

  it("asks once while a request for the same post is in flight", async () => {
    let resolve!: (v: string | null) => void;
    const fetcher = vi.fn(
      () => new Promise<string | null>((r) => { resolve = r; }),
    );
    const a = getDmSuggestion("p1", { fetcher });
    const b = getDmSuggestion("p1", { fetcher });
    resolve("https://example.com/a");
    expect(await a).toBe("https://example.com/a");
    expect(await b).toBe("https://example.com/a");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("reuses a fresh answer and asks again once it is stale", async () => {
    let t = 0;
    const now = () => t;
    const fetcher = vi.fn(async () => "https://example.com/a");
    await getDmSuggestion("p1", { fetcher, now });
    t = DM_SUGGESTION_TTL_MS - 1;
    await getDmSuggestion("p1", { fetcher, now });
    expect(fetcher).toHaveBeenCalledTimes(1);
    t = DM_SUGGESTION_TTL_MS;
    await getDmSuggestion("p1", { fetcher, now });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("keeps posts apart", async () => {
    const fetcher = vi.fn(async (id: string) => `https://example.com/${id}`);
    expect(await getDmSuggestion("p1", { fetcher })).toBe("https://example.com/p1");
    expect(await getDmSuggestion("p2", { fetcher })).toBe("https://example.com/p2");
  });

  it("does not keep a miss or a failure, and never throws", async () => {
    const miss = vi.fn(async () => null);
    expect(await getDmSuggestion("p1", { fetcher: miss })).toBeNull();
    const boom = vi.fn(async (): Promise<string | null> => { throw new Error("down"); });
    expect(await getDmSuggestion("p1", { fetcher: boom })).toBeNull();
    const hit = vi.fn(async () => "https://example.com/a");
    expect(await getDmSuggestion("p1", { fetcher: hit })).toBe("https://example.com/a");
    expect(miss).toHaveBeenCalledTimes(1);
    expect(boom).toHaveBeenCalledTimes(1);
    expect(hit).toHaveBeenCalledTimes(1);
  });
});

describe("warmDmSuggestion", () => {
  beforeEach(() => clearDmSuggestionCache());

  it("asks the server once per post, however often the page re-renders", async () => {
    const post = vi.fn(async () => ({}));
    warmDmSuggestion("p1", { post });
    warmDmSuggestion("p1", { post });
    warmDmSuggestion("p2", { post });
    expect(post).toHaveBeenCalledTimes(2);
    expect(post).toHaveBeenCalledWith("/api/production-items/p1/suggested-dm-destination/warm");
  });

  it("tries again after a failed ask", async () => {
    const post = vi.fn(async () => { throw new Error("offline"); });
    warmDmSuggestion("p1", { post });
    await new Promise((r) => setTimeout(r, 0));
    warmDmSuggestion("p1", { post });
    expect(post).toHaveBeenCalledTimes(2);
  });
});
