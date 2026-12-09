import { describe, it, expect } from "vitest";
import {
  canonicalFacebookPostUrl,
  canonicalShortLinkTarget,
  derivePlatformContentId,
  handleFromProfileUrl,
  isShortPostLink,
  isFacebookShareLink,
  looseUrlKey,
  normalizeAccountInput,
  parseLinkedInAccountInput,
} from "./platform-url";

describe("parseLinkedInAccountInput", () => {
  it("parses a full company URL into slug + canonical company url", () => {
    const r = parseLinkedInAccountInput(
      "https://www.linkedin.com/company/hubspot/"
    );
    expect(r).toEqual({
      ok: true,
      handle: "hubspot",
      url: "https://www.linkedin.com/company/hubspot",
      kind: "company",
    });
  });

  it("takes the slug from an admin dashboard URL", () => {
    const r = parseLinkedInAccountInput(
      "https://www.linkedin.com/company/starter-story/admin/dashboard/"
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.handle).toBe("starter-story");
      expect(r.url).toBe("https://www.linkedin.com/company/starter-story");
      expect(r.kind).toBe("company");
    }
  });

  it("rejects numeric company IDs with a slug hint", () => {
    const r = parseLinkedInAccountInput(
      "https://www.linkedin.com/company/27061078/admin/dashboard/"
    );
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toMatch(/numeric company IDs/i);
      expect(r.error).toMatch(/vanity URL/i);
    }
  });

  it("rejects a bare numeric company path too", () => {
    const r = parseLinkedInAccountInput("company/27061078");
    expect(r.ok).toBe(false);
  });

  it("parses a personal profile URL", () => {
    const r = parseLinkedInAccountInput(
      "https://www.linkedin.com/in/patrickwalls"
    );
    expect(r).toEqual({
      ok: true,
      handle: "patrickwalls",
      url: "https://www.linkedin.com/in/patrickwalls",
      kind: "personal",
    });
  });

  it("strips query strings and trailing path from the slug", () => {
    const r = parseLinkedInAccountInput(
      "https://www.linkedin.com/company/hubspot/posts/?feedView=all"
    );
    expect(r.ok && r.handle).toBe("hubspot");
  });

  it("leaves a bare handle as-is with a null url", () => {
    const r = parseLinkedInAccountInput("@some-handle");
    expect(r).toEqual({
      ok: true,
      handle: "some-handle",
      url: null,
      kind: "bare",
    });
  });

  // Prod 2026-12-02: an academy's page pasted as linkedin.com/school/<slug>
  // was stored verbatim with no url, so sync called it a personal profile
  // ("Not supported") and it never synced. School pages are organisation
  // pages: LinkedIn serves them at /company/<slug> too, which is what the
  // company endpoints and the sync's "/company/" check read.
  it("reads a LinkedIn school page as an organisation page", () => {
    expect(
      parseLinkedInAccountInput("https://www.linkedin.com/school/acme-academy/")
    ).toEqual({
      ok: true,
      handle: "acme-academy",
      url: "https://www.linkedin.com/company/acme-academy",
      kind: "company",
    });
    expect(parseLinkedInAccountInput("school/acme-academy")).toMatchObject({
      kind: "company",
      url: "https://www.linkedin.com/company/acme-academy",
    });
    expect(
      parseLinkedInAccountInput("linkedin.com/school/acme-academy/posts/?feedView=all")
    ).toMatchObject({ handle: "acme-academy", kind: "company" });
  });

  it("errors on empty input", () => {
    expect(parseLinkedInAccountInput("   ").ok).toBe(false);
  });
});

describe("derivePlatformContentId", () => {
  it("reads the id with the post type's shape", () => {
    expect(
      derivePlatformContentId("instagram_reel", "https://www.instagram.com/reel/ABC123/?igsh=x"),
    ).toBe("ABC123");
  });

  // Community links had no id before 2026-11-09, so the community sync pass
  // could only match the 196 Starter Story rows by loose URL — and the `?si=`
  // share links editors paste would never have matched the sync's clean URL.
  it("reads a YouTube community post id from both link shapes", () => {
    const id = "Ugkx-TbUFdDHy_8khcakLQSGo2zbJxGZOUfX";
    expect(
      derivePlatformContentId("youtube_community", `http://youtube.com/post/${id}?si=WwD8pkA6IzT72FCw`),
    ).toBe(id);
    expect(
      derivePlatformContentId(
        "youtube_community",
        `https://www.youtube.com/channel/UCabc/community?lb=${id}`,
      ),
    ).toBe(id);
  });

  it("still reads a video id from a youtube_community row that holds a Shorts link", () => {
    expect(
      derivePlatformContentId("youtube_community", "https://youtube.com/shorts/Ar8yKK2liUw"),
    ).toBe("Ar8yKK2liUw");
  });

  // TikTok photo carousels are pasted as /photo/<id>. Until 2026-11-30 only
  // /video/ was read, so the pasted row had no key and the account sync added
  // the same post a second time (19 of them in 30 days).
  it("reads a TikTok photo post id, same as a video id", () => {
    expect(
      derivePlatformContentId(
        "tiktok",
        "https://www.tiktok.com/@starterstory/photo/7713691877270211870?_r=1&u_code=x",
      ),
    ).toBe("7713691877270211870");
    expect(
      derivePlatformContentId("tiktok", "https://www.tiktok.com/@starterstory/video/7713291251721800974"),
    ).toBe("7713291251721800974");
  });

  it("falls back to the host when the post type isn't set", () => {
    expect(derivePlatformContentId(null, "https://x.com/someone/status/1234567890")).toBe(
      "1234567890",
    );
  });

  it("is null for a link it can't read, or no link", () => {
    expect(derivePlatformContentId("newsletter", "https://example.com/issue-12")).toBeNull();
    expect(derivePlatformContentId("instagram_reel", null)).toBeNull();
  });
});

describe("Facebook share links", () => {
  it("recognizes a share link on any Facebook host, and nothing else", () => {
    expect(isFacebookShareLink("https://www.facebook.com/share/p/19igfL5kHn/")).toBe(true);
    expect(isFacebookShareLink("https://m.facebook.com/share/v/1CC7ehNLZx/")).toBe(true);
    expect(isFacebookShareLink("https://www.facebook.com/reel/123/")).toBe(false);
    expect(isFacebookShareLink("https://evil.example/share/p/abc/")).toBe(false);
    expect(isFacebookShareLink(null)).toBe(false);
  });

  it("reduces a redirect target to the exact link the account sync stores", () => {
    expect(
      canonicalFacebookPostUrl(
        "https://www.facebook.com/starterstoryofficial/posts/pfbid02LQ?rdid=abc&share_url=https%3A%2F%2Fx"
      )
    ).toBe("https://www.facebook.com/starterstoryofficial/posts/pfbid02LQ");
    expect(
      canonicalFacebookPostUrl("https://m.facebook.com/reel/2059793341393233/?rdid=abc")
    ).toBe("https://www.facebook.com/reel/2059793341393233/");
  });

  it("keeps the query param that names the post on php-style pages", () => {
    expect(
      canonicalFacebookPostUrl("https://www.facebook.com/photo.php?fbid=42&set=a.1&type=3")
    ).toBe("https://www.facebook.com/photo.php?fbid=42");
  });

  it("refuses anything that isn't a post, so a login wall never overwrites a link", () => {
    expect(canonicalFacebookPostUrl("https://www.facebook.com/login/?next=x")).toBeNull();
    expect(canonicalFacebookPostUrl("https://www.facebook.com/checkpoint/1501092823525282/")).toBeNull();
    expect(canonicalFacebookPostUrl("https://www.facebook.com/share/p/abc/")).toBeNull();
    expect(canonicalFacebookPostUrl("https://www.facebook.com/photo.php")).toBeNull();
    expect(canonicalFacebookPostUrl("https://evil.example/a/posts/1")).toBeNull();
  });

  it("looseUrlKey doesn't fold every Facebook photo into one key", () => {
    const a = looseUrlKey("https://www.facebook.com/photo.php?fbid=1&set=a.9");
    const b = looseUrlKey("https://www.facebook.com/photo.php?fbid=2&set=a.9");
    expect(a).not.toBe(b);
    expect(a).toBe(looseUrlKey("https://www.facebook.com/photo.php?fbid=1"));
  });
});

// Real prod shapes, 2026-11-30: 65 Starter Story TikToks pasted as /t/ links,
// 8 LinkedIn posts as lnkd.in/p/, none carrying a post id.
describe("isShortPostLink", () => {
  it.each([
    ["https://www.tiktok.com/t/ZTP3REfae/", true],
    ["https://vm.tiktok.com/ZMabc123/", true],
    ["https://vt.tiktok.com/ZSabc123/", true],
    ["https://lnkd.in/p/gFMzWTm8", true],
    ["https://lnkd.in/eQx-7abc", true],
    ["https://www.tiktok.com/@starterstory/video/7711796285216492814", false],
    ["https://www.tiktok.com/@starterstory", false],
    ["https://lnkd.in/", false],
    ["https://www.linkedin.com/feed/update/urn:li:activity:7473161549969321985/", false],
    ["not a url", false],
    [null, false],
  ])("%s → %s", (url, expected) => {
    expect(isShortPostLink(url)).toBe(expected);
  });
});

describe("canonicalShortLinkTarget", () => {
  it("keeps a TikTok photo post's path and drops the share query", () => {
    const url = canonicalShortLinkTarget(
      "https://www.tiktok.com/@starterstory/photo/7713683834235145485?_r=1&_t=ZT-9BokxQRqbGA"
    );
    expect(url).toBe("https://www.tiktok.com/@starterstory/photo/7713683834235145485");
    expect(derivePlatformContentId("tiktok", url)).toBe("7713683834235145485");
  });

  it("keeps a TikTok video post", () => {
    expect(
      canonicalShortLinkTarget("https://m.tiktok.com/@starterstory/video/7711796285216492814/?is_from_webapp=1")
    ).toBe("https://www.tiktok.com/@starterstory/video/7711796285216492814");
  });

  // Prod, 2026-11-30: 8 July /t/ links land on /@/video/<id>, no handle.
  it("keeps the post id when TikTok's redirect has an empty handle", () => {
    const url = canonicalShortLinkTarget(
      "https://www.tiktok.com/@/video/7644356914666622222?_r=1&utm_source=short_fallback&share_app_id=1233"
    );
    expect(url).toBe("https://www.tiktok.com/video/7644356914666622222");
    expect(derivePlatformContentId("tiktok", url)).toBe("7644356914666622222");
  });

  it("drops LinkedIn's share tracking and keeps the post slug", () => {
    expect(
      canonicalShortLinkTarget(
        "https://www.linkedin.com/posts/sajadib_most-people-use-gemini-notebook-like-a-fancy-ugcPost-7501322096766177280-zfhU/?utm_source=share&utm_medium=member_desktop&rcm=ACoAAA"
      )
    ).toBe(
      "https://www.linkedin.com/posts/sajadib_most-people-use-gemini-notebook-like-a-fancy-ugcPost-7501322096766177280-zfhU/"
    );
  });

  it("a LinkedIn activity slug yields the id the sync uses", () => {
    const url = canonicalShortLinkTarget(
      "https://www.linkedin.com/posts/starter-story_foo-activity-7401234567890123456-AbCd?utm_source=share"
    );
    expect(derivePlatformContentId("linkedin", url)).toBe("7401234567890123456");
  });

  it.each([
    "https://www.tiktok.com/",
    "https://www.tiktok.com/login?redirect=x",
    "https://www.tiktok.com/@starterstory",
    "https://www.linkedin.com/authwall?trk=x",
    "https://www.linkedin.com/safety/go?url=https%3A%2F%2Fexample.com",
    "https://example.com/some-article",
    "https://www.tiktok.com/t/ZTP3REfae/",
  ])("a redirect that isn't a post (%s) gives null", (url) => {
    expect(canonicalShortLinkTarget(url)).toBeNull();
  });
});

describe("handleFromProfileUrl", () => {
  // Prod 2026-12-08: an Instagram account saved as a full URL failed every
  // sync with SC 400 "You must provide a handle, not a url".
  it("turns a pasted Instagram profile URL into the handle", () => {
    expect(handleFromProfileUrl("https://www.instagram.com/someone/")).toBe("someone");
    expect(handleFromProfileUrl("instagram.com/someone?igsh=abc")).toBe("someone");
  });
  it("handles the other handle-keyed platforms", () => {
    expect(handleFromProfileUrl("https://www.tiktok.com/@maker")).toBe("maker");
    expect(handleFromProfileUrl("https://x.com/founder/status/1")).toBe("founder");
    expect(handleFromProfileUrl("https://www.threads.net/@poster")).toBe("poster");
    expect(handleFromProfileUrl("https://www.youtube.com/@channel/videos")).toBe("channel");
    expect(handleFromProfileUrl("https://youtube.com/c/legacy")).toBe("legacy");
  });
  it("leaves bare handles and other platforms' inputs alone", () => {
    expect(handleFromProfileUrl("  someone ")).toBe("someone");
    expect(handleFromProfileUrl("https://www.facebook.com/page")).toBe("https://www.facebook.com/page");
    expect(handleFromProfileUrl("acme-inc")).toBe("acme-inc");
  });
});

describe("normalizeAccountInput", () => {
  // Prod 2026-12-08: a new brand's Instagram account was added once as
  // "https://www.instagram.com/<name>/" and once as "<name>" — the unique
  // index (platform, lower(handle)) saw two different handles, so the brand
  // got the account twice. Both inputs must store the same handle.
  it("stores a pasted profile link and the bare handle as the same handle", () => {
    const link = normalizeAccountInput("instagram", "https://www.instagram.com/someone/");
    const bare = normalizeAccountInput("instagram", "@someone");
    expect(link).toEqual({ ok: true, handle: "someone", url: null });
    expect(bare).toEqual(link);
  });

  it("does the same for the other handle-keyed platforms", () => {
    expect(normalizeAccountInput("youtube", "https://www.youtube.com/@SomeChannel")).toEqual({
      ok: true,
      handle: "SomeChannel",
      url: null,
    });
    expect(normalizeAccountInput("tiktok", "tiktok.com/@someone?lang=en")).toMatchObject({ handle: "someone" });
    expect(normalizeAccountInput("x", "https://x.com/someone")).toMatchObject({ handle: "someone" });
    expect(normalizeAccountInput("threads", "https://www.threads.net/@someone")).toMatchObject({ handle: "someone" });
  });

  // Prod 2026-12-08: "linkedin.com/company <slug>" (space for the slash) was
  // stored verbatim as the handle, with no company url, and synced nothing.
  it("reads a LinkedIn company page typed with a space for the slash", () => {
    expect(normalizeAccountInput("linkedin", "linkedin.com/company the-acme-channel")).toEqual({
      ok: true,
      handle: "the-acme-channel",
      url: "https://www.linkedin.com/company/the-acme-channel",
    });
  });

  it("keeps the LinkedIn company url (the sync reads company vs personal from it)", () => {
    expect(normalizeAccountInput("linkedin", "https://www.linkedin.com/company/acme/")).toEqual({
      ok: true,
      handle: "acme",
      url: "https://www.linkedin.com/company/acme",
    });
    expect(normalizeAccountInput("linkedin", "linkedin.com/company/12345").ok).toBe(false);
  });

  it("refuses a handle with spaces on a synced platform, with a plain reason", () => {
    const r = normalizeAccountInput("instagram", "some one");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/one word/);
    expect(normalizeAccountInput("linkedin", "acme marketing").ok).toBe(false);
  });

  it("refuses a YouTube channel-id link (it has no handle in it)", () => {
    const r = normalizeAccountInput("youtube", "https://www.youtube.com/channel/UCabc123");
    expect(r.ok).toBe(false);
  });

  it("leaves newsletter / other accounts as typed (minus a leading @)", () => {
    expect(normalizeAccountInput("newsletter", "Weekly Digest")).toEqual({
      ok: true,
      handle: "Weekly Digest",
      url: null,
    });
  });

  it("gives Facebook its canonical page url", () => {
    expect(normalizeAccountInput("facebook", "https://www.facebook.com/acme")).toEqual({
      ok: true,
      handle: "acme",
      url: "https://www.facebook.com/acme",
    });
  });

  it("refuses an empty handle", () => {
    expect(normalizeAccountInput("instagram", "  ").ok).toBe(false);
  });
});
