import { describe, it, expect } from "vitest";
import {
  changedFields,
  linkedinIdTimeMs,
  matchLinkedInByTime,
  sproutMatchKey,
  sproutPatchFor,
} from "./sprout-metrics-sync";

const post = (guid: string, permaLink: string | null, createdTime = "2026-10-22T14:58:52Z") => ({ guid, permaLink, createdTime });

describe("sproutMatchKey", () => {
  it("keys Instagram on the URL shortcode, not Sprout's numeric media id", () => {
    expect(sproutMatchKey(post("igmed:17871326088660291", "https://www.instagram.com/reel/DfqLcKgvb3f/"), "instagram")).toEqual({ kind: "content-id", id: "DfqLcKgvb3f" });
    expect(sproutMatchKey(post("igmed:1", "https://www.instagram.com/p/De9cnfoD5DQ/"), "instagram")).toEqual({ kind: "content-id", id: "De9cnfoD5DQ" });
  });

  it("takes TikTok and YouTube ids from the guid (TikTok links carry utm params)", () => {
    expect(
      sproutMatchKey(post("tktvid:7707423312497986830", "https://www.tiktok.com/@futurepediaio/video/7707423312497986830?utm_campaign=tt4d_open_api"), "tiktok"),
    ).toEqual({ kind: "content-id", id: "7707423312497986830" });
    expect(sproutMatchKey(post("ytvid:P_I98bc9uHg", "https://www.youtube.com/watch?v=P_I98bc9uHg"), "youtube")).toEqual({ kind: "content-id", id: "P_I98bc9uHg" });
  });

  it("takes the post half of a Facebook page_post guid, reels included", () => {
    expect(sproutMatchKey(post("p:1421259307993947_1896411021698678", "https://www.facebook.com/1061673421839113/posts/1896411021698678"), "facebook")).toEqual({
      kind: "content-id",
      id: "1896411021698678",
    });
    expect(sproutMatchKey(post("p:1421259307993947_1896664435006670", "https://www.facebook.com/reel/1635254531430802/"), "facebook")).toEqual({
      kind: "content-id",
      id: "1896664435006670",
    });
  });

  it("matches LinkedIn by publish time because Sprout's share URN ≠ H&S's activity id", () => {
    expect(sproutMatchKey(post("lu:urn:li:share:7519049643641491457", null, "2026-10-22T14:58:52Z"), "linkedin")).toEqual({
      kind: "linkedin-time",
      ms: Date.parse("2026-10-22T14:58:52Z"),
    });
  });

  it("returns null for unparseable posts and unsupported networks", () => {
    expect(sproutMatchKey(post("igmed:1", "https://www.instagram.com/futurepedia_io/"), "instagram")).toBeNull();
    expect(sproutMatchKey(post("p:nounderscore", null), "facebook")).toBeNull();
    expect(sproutMatchKey(post("tw:1", null), "x")).toBeNull();
  });
});

describe("LinkedIn time matching", () => {
  // Real pair from Futurepedia, 2026-10-22: Sprout share URN vs H&S activity id.
  const activity = "7519049646699110400";

  it("decodes the snowflake timestamp", () => {
    expect(new Date(linkedinIdTimeMs(activity)!).toISOString().slice(0, 16)).toBe("2026-10-22T14:58");
    expect(linkedinIdTimeMs("not-a-number")).toBeNull();
  });

  it("picks the single activity within ±2s and refuses ambiguity", () => {
    const ms = linkedinIdTimeMs(activity)!;
    const hit = { platformContentId: activity };
    const far = { platformContentId: "7518311445416136705" };
    expect(matchLinkedInByTime(ms + 1500, [far, hit])).toBe(hit);
    expect(matchLinkedInByTime(ms + 5000, [far, hit])).toBeNull();
    const twin = { platformContentId: String((BigInt(ms + 500) << BigInt(22)) | BigInt(1)) };
    expect(matchLinkedInByTime(ms, [hit, twin])).toBeNull();
  });
});

describe("sproutPatchFor", () => {
  const metrics = {
    "lifetime.impressions": 327,
    "lifetime.impressions_unique": 250,
    "lifetime.video_views": 90,
    "lifetime.likes": 1,
    "lifetime.comments_count": 0,
    "lifetime.shares_count": 2,
  };

  it("owns views (as impressions), likes and comments on estimated post types", () => {
    expect(sproutPatchFor("linkedin", metrics)).toEqual({
      views: 327,
      viewsEstimated: false,
      viewsSource: "sprout",
      likes: 1,
      comments: 0,
      reach: 250,
      shares: 2,
    });
  });

  it("only adds reach and shares where SC already has real views", () => {
    expect(sproutPatchFor("instagram_reel", metrics)).toEqual({ reach: 250, shares: 2 });
    expect(sproutPatchFor("tiktok", metrics)).toEqual({ reach: 250, shares: 2 });
  });

  it("falls back to video views and skips missing metrics", () => {
    expect(sproutPatchFor("facebook_post", { "lifetime.video_views": 36 })).toEqual({ views: 36, viewsEstimated: false, viewsSource: "sprout" });
    expect(sproutPatchFor("youtube_shorts", { "lifetime.likes": 5 })).toEqual({});
  });
});

describe("changedFields", () => {
  it("returns only fields whose value differs", () => {
    const row = { id: "x", postType: "linkedin", platformContentId: "1", views: 327, viewsEstimated: false, viewsSource: "sprout", likes: 1, comments: 0, reach: null, shares: 2 };
    expect(changedFields(row, { views: 327, viewsEstimated: false, viewsSource: "sprout", likes: 1, shares: 2 })).toEqual({});
    expect(changedFields(row, { views: 400, reach: 300 })).toEqual({ views: 400, reach: 300 });
  });
});
