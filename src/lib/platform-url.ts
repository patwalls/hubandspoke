/**
 * URL ↔ platform-content-id helpers. The single source of truth for:
 *   - turning a published URL into a platform-native content id
 *   - producing one canonical URL shape per (platform, code)
 *   - producing a "loose key" to dedup URLs that differ only in query
 *     string, trailing slash, www, or threads.com vs threads.net
 *
 * Why it exists: dedup of `productionItems` was breaking when the same
 * post arrived twice via different paths — manual "Add from link" stored a
 * URL with `?utm_source=...`, auto-sync stored the canonical form, and
 * exact-string equality treated them as different rows. Centralizing
 * extraction here means every write path agrees on the dedup key.
 */

export type PlatformKey =
  | "youtube"
  | "instagram"
  | "threads"
  | "x"
  | "tiktok"
  | "linkedin"
  | "facebook";

/**
 * Coerce a fine-grained postType (`instagram_reel`, `youtube_shorts`) or a
 * coarse platform (`instagram`, `youtube`) into the coarse key used for URL
 * parsing. `twitter` collapses to `x`. Returns null for newsletters / other
 * non-social platforms whose URLs we don't try to parse.
 */
export function platformOf(
  postTypeOrPlatform: string | null | undefined
): PlatformKey | null {
  if (!postTypeOrPlatform) return null;
  const k = postTypeOrPlatform.toLowerCase();
  if (k.startsWith("youtube")) return "youtube";
  if (k.startsWith("instagram")) return "instagram";
  if (k === "threads") return "threads";
  if (k === "x" || k === "twitter") return "x";
  if (k === "tiktok") return "tiktok";
  if (k === "linkedin") return "linkedin";
  if (k === "facebook" || k.startsWith("facebook_")) return "facebook";
  return null;
}

/**
 * Extract the platform-native content id from a published URL. Returns null
 * when the URL doesn't match a known shape — caller should leave the column
 * NULL rather than guess.
 *
 *   YouTube  → 11-char video id from `?v=`, `/shorts/`, `/embed/`, `youtu.be/`;
 *              community post id (`Ugkx…`) from `/post/` or `?lb=`
 *   IG       → shortcode after `/p/`, `/reel/`, `/reels/`, or `/tv/`
 *   Threads  → code after `/post/`
 *   X        → numeric id after `/status/`
 *   TikTok   → numeric id after `/video/`
 *   LinkedIn → activity id from `activity-:id`, `activity::id`, or `urn:li:…`
 */
export function extractContentId(
  postTypeOrPlatform: string | null | undefined,
  url: string | null | undefined
): string | null {
  if (!url) return null;
  const platform = platformOf(postTypeOrPlatform);
  if (!platform) return null;
  switch (platform) {
    case "youtube": {
      // Community posts: `/post/<id>` or `/community?lb=<id>`. Their ids
      // (`Ugkx…`, `Ugz…`) are longer than a video id, so check them first.
      const post = url.match(/(?:\/post\/|[?&]lb=)(Ug[\w-]+)/);
      if (post) return post[1];
      const m = url.match(/(?:v=|\/shorts\/|\/embed\/|youtu\.be\/)([\w-]{11})/);
      return m?.[1] ?? null;
    }
    case "instagram": {
      const m = url.match(/\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/);
      return m?.[1] ?? null;
    }
    case "threads": {
      const m = url.match(/\/post\/([A-Za-z0-9_-]+)/);
      return m?.[1] ?? null;
    }
    case "x": {
      const m = url.match(/\/status\/(\d+)/);
      return m?.[1] ?? null;
    }
    case "tiktok": {
      // Videos are /video/<id>; photo carousels are /photo/<id>, same id space.
      const m = url.match(/\/(?:video|photo)\/(\d+)/);
      return m?.[1] ?? null;
    }
    case "linkedin": {
      const activity = url.match(/activity[:-](\d+)/);
      if (activity) return activity[1];
      const urn = url.match(/urn:li:(?:activity|share):(\d+)/);
      return urn?.[1] ?? null;
    }
    case "facebook": {
      // /posts/<id> or /videos/<id>
      const m = url.match(/\/(?:posts|videos)\/(\d+)/);
      return m?.[1] ?? null;
    }
  }
}

/**
 * One canonical URL shape per (platform, code). Used when writing fresh rows
 * and when the cleanup script normalizes legacy `published_link` values so
 * the dashboard never shows two rows that differ only in domain or query
 * string.
 */
export function canonicalPostUrl(
  postTypeOrPlatform: string | null | undefined,
  args: { code: string; handle?: string | null }
): string | null {
  const platform = platformOf(postTypeOrPlatform);
  if (!platform) return null;
  const handle = args.handle?.replace(/^@/, "") ?? null;
  switch (platform) {
    case "instagram":
      return `https://www.instagram.com/p/${args.code}/`;
    case "threads":
      return handle
        ? `https://www.threads.net/@${handle}/post/${args.code}`
        : `https://www.threads.net/post/${args.code}`;
    case "x":
      return handle
        ? `https://x.com/${handle}/status/${args.code}`
        : `https://x.com/i/status/${args.code}`;
    case "tiktok":
      return handle
        ? `https://www.tiktok.com/@${handle}/video/${args.code}`
        : `https://www.tiktok.com/video/${args.code}`;
    case "youtube":
      return `https://www.youtube.com/watch?v=${args.code}`;
    case "linkedin":
      return `https://www.linkedin.com/feed/update/urn:li:activity:${args.code}/`;
    case "facebook":
      return handle
        ? `https://www.facebook.com/${handle}/posts/${args.code}`
        : `https://www.facebook.com/permalink.php?story_fbid=${args.code}`;
  }
}

/**
 * Detect the platform from a URL's hostname. Used when a user pastes a link
 * without telling us what kind of post it is (e.g. global search).
 */
export function inferPlatformFromUrl(
  url: string | null | undefined
): PlatformKey | null {
  if (!url) return null;
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
  if (host === "youtube.com" || host === "m.youtube.com" || host === "youtu.be")
    return "youtube";
  if (host === "instagram.com") return "instagram";
  if (host === "threads.net" || host === "threads.com") return "threads";
  if (host === "x.com" || host === "twitter.com") return "x";
  if (host === "tiktok.com" || host === "vm.tiktok.com") return "tiktok";
  if (host === "linkedin.com") return "linkedin";
  if (host === "facebook.com" || host === "fb.com" || host === "m.facebook.com") return "facebook";
  return null;
}

/**
 * Convenience: extract the platform-native content id from a bare URL by
 * first inferring the platform from the hostname.
 */
export function extractContentIdFromUrl(
  url: string | null | undefined
): { platform: PlatformKey; contentId: string } | null {
  const platform = inferPlatformFromUrl(url);
  if (!platform) return null;
  const contentId = extractContentId(platform, url);
  if (!contentId) return null;
  return { platform, contentId };
}

/**
 * The dedup key (`production_items.platform_content_id`) for a published
 * link: the post type's shape first, then whatever the host says, so a row
 * whose post type isn't set yet still gets one. Every route that writes
 * `published_link` must store this alongside it: a null key bypasses both
 * unique indexes, and the next account sync adds the same post as a second
 * row (the publish route skipped it until 2026-10-29).
 */
export function derivePlatformContentId(
  postTypeOrPlatform: string | null | undefined,
  url: string | null | undefined
): string | null {
  if (!url) return null;
  return (
    extractContentId(postTypeOrPlatform, url) ??
    extractContentIdFromUrl(url)?.contentId ??
    null
  );
}

/**
 * Normalize whatever a user pastes into the "Handle" field for a LinkedIn
 * account into a stored `(handle, url)` pair.
 *
 * Why this exists: LinkedIn is the one platform where the account *kind*
 * (company page vs personal profile) is load-bearing and lives in the URL —
 * content-sync only works for company pages (`/v1/linkedin/company/posts`)
 * and refuses anything whose stored `url` doesn't contain `/company/`. The
 * create form only collects a single free-text field, so we parse the kind
 * out of it here and persist a canonical `url` the sync paths can rely on.
 *
 * Crucially, Scrape Creators (our data provider) **rejects numeric company
 * IDs** — `linkedin.com/company/27061078` 400s with "use the company's URL
 * slug instead". The admin dashboard URL is exactly that numeric form, so we
 * catch it and return a help message instead of silently storing an account
 * that will fail every sync and get auto-deactivated.
 *
 * Accepts: full profile/company/school URLs, admin URLs (slug is taken from the
 * `/company/<slug>/admin/...` prefix), bare `company/<slug>` / `in/<slug>`,
 * and a bare handle (left as-is, url null — refresh probes both kinds).
 */
export type LinkedInAccountInput =
  | { ok: true; handle: string; url: string; kind: "company" | "personal" }
  | { ok: true; handle: string; url: null; kind: "bare" }
  | { ok: false; error: string };

export function parseLinkedInAccountInput(raw: string): LinkedInAccountInput {
  const input = (raw ?? "").trim();
  if (!input) return { ok: false, error: "handle cannot be empty" };

  const company =
    // `[\/\s]+`: a hand-typed "linkedin.com/company hubspot" (space for the
    // slash) is the same company page — prod 2026-12-08 saved one verbatim.
    // `school`: an academy / university page is an organisation page too;
    // LinkedIn serves it at /company/<slug> as well, so it is stored there
    // (the company endpoints and the sync's "/company/" check read that).
    input.match(/linkedin\.com\/(?:company|school)[\/\s]+([^/?#\s]+)/i) ??
    input.match(/^(?:company|school)\/([^/?#\s]+)/i);
  if (company) {
    const slug = company[1];
    if (/^\d+$/.test(slug)) {
      return {
        ok: false,
        error:
          "LinkedIn numeric company IDs aren't supported by our data provider. " +
          "Open the company's public page (not the admin dashboard) and use its " +
          "vanity URL, e.g. linkedin.com/company/hubspot.",
      };
    }
    return {
      ok: true,
      handle: slug,
      url: `https://www.linkedin.com/company/${slug}`,
      kind: "company",
    };
  }

  const personal =
    input.match(/linkedin\.com\/in[\/\s]+([^/?#\s]+)/i) ??
    input.match(/^in\/([^/?#\s]+)/i);
  if (personal) {
    const slug = personal[1];
    return {
      ok: true,
      handle: slug,
      url: `https://www.linkedin.com/in/${slug}`,
      kind: "personal",
    };
  }

  return { ok: true, handle: input.replace(/^@/, ""), url: null, kind: "bare" };
}

/**
 * Normalize whatever a user pastes into the Handle field for a Facebook
 * account into a stored `(handle, url)` pair.
 *
 * SC's Facebook endpoints require a full page URL (not just a handle), so
 * we store the canonical URL in `accounts.url` and extract the slug as the
 * handle for display. Accepts full URLs or bare page slugs.
 */
export type FacebookAccountInput =
  | { ok: true; handle: string; url: string }
  | { ok: false; error: string };

export function parseFacebookAccountInput(raw: string): FacebookAccountInput {
  const input = (raw ?? "").trim();
  if (!input) return { ok: false, error: "handle cannot be empty" };

  // Full URL — extract the first path segment as the slug.
  const urlMatch = input.match(/facebook\.com\/([^/?#\s]+)/i);
  if (urlMatch) {
    const slug = urlMatch[1];
    // Skip generic Facebook paths
    if (["pages", "groups", "events", "marketplace", "watch", "profile.php"].includes(slug.toLowerCase())) {
      return {
        ok: false,
        error: "Enter the Facebook page URL (e.g. facebook.com/starterstory), not a generic Facebook path.",
      };
    }
    return {
      ok: true,
      handle: slug,
      url: `https://www.facebook.com/${slug}`,
    };
  }

  // Bare slug — treat as a page name directly.
  const slug = input.replace(/^@/, "");
  return {
    ok: true,
    handle: slug,
    url: `https://www.facebook.com/${slug}`,
  };
}

const FACEBOOK_HOSTS = new Set([
  "facebook.com",
  "www.facebook.com",
  "m.facebook.com",
  "web.facebook.com",
]);

/** Facebook pages where the query string, not the path, says which post it is. */
const FACEBOOK_QUERY_PAGES = /^\/(photo\.php|permalink\.php|story\.php|photo|watch)\/?$/;

function parseFacebookUrl(url: string | null | undefined): URL | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return FACEBOOK_HOSTS.has(u.hostname.toLowerCase()) ? u : null;
  } catch {
    return null;
  }
}

/**
 * The `key=value` that names the post on a query-style Facebook page
 * (`/photo.php?fbid=…`). Null everywhere else: on those pages the path is the
 * identity, and stripping the query is right.
 */
export function facebookPostParam(u: URL): string | null {
  if (!FACEBOOK_HOSTS.has(u.hostname.toLowerCase())) return null;
  if (!FACEBOOK_QUERY_PAGES.test(u.pathname)) return null;
  for (const key of ["story_fbid", "fbid", "v"]) {
    const value = u.searchParams.get(key);
    if (value) return `${key}=${value}`;
  }
  return null;
}

/**
 * A `facebook.com/share/…` link: the short form Facebook's Share button hands
 * out. It names no post on its own; `resolveFacebookShareLink` follows it.
 */
export function isFacebookShareLink(url: string | null | undefined): boolean {
  return parseFacebookUrl(url)?.pathname.startsWith("/share/") ?? false;
}

/**
 * The link the account sync stores for a post, given any URL for it. Null when
 * the URL isn't a post (a login wall, a checkpoint, another share link), so a
 * bad redirect can never replace a saved link.
 */
export function canonicalFacebookPostUrl(
  url: string | null | undefined
): string | null {
  const u = parseFacebookUrl(url);
  if (!u) return null;
  const path = u.pathname;
  if (FACEBOOK_QUERY_PAGES.test(path)) {
    const param = facebookPostParam(u);
    return param ? `https://www.facebook.com${path}?${param}` : null;
  }
  const isPost =
    /^\/reel\/\d+\/?$/.test(path) ||
    /^\/[^/]+\/(posts|videos)\/[^/]+(\/[^/]+)?\/?$/.test(path) ||
    /^\/[^/]+\/photos\/.+/.test(path);
  return isPost ? `https://www.facebook.com${path}` : null;
}

/**
 * Loose URL key for fallback dedup when neither side has a `platform_content_id`
 * we can extract (rare — short links, custom domains). Strips query string,
 * fragment, trailing slash, leading `www.`, and folds `threads.com` →
 * `threads.net`, keeping only the param that names a Facebook post on
 * `/photo.php`-style pages. Returns null for inputs that don't parse as URLs.
 */
export function looseUrlKey(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    const host = u.hostname
      .toLowerCase()
      .replace(/^www\./, "")
      .replace(/^threads\.com$/, "threads.net");
    const path = u.pathname.replace(/\/+$/, "");
    const fbParam = facebookPostParam(u);
    return `${host}${path}${fbParam ? `?${fbParam}` : ""}`;
  } catch {
    return url.toLowerCase().split(/[?#]/)[0].replace(/\/+$/, "") || null;
  }
}

/**
 * A short link a person pastes from a share sheet: TikTok `tiktok.com/t/…`,
 * `vm.tiktok.com/…`, `vt.tiktok.com/…`, and LinkedIn `lnkd.in/…`. It names no
 * post on its own, so the account sync can't match it to the post it fetched;
 * `resolveShortPostLink` follows it.
 */
export function isShortPostLink(url: string | null | undefined): boolean {
  if (!url) return false;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  if (host === "vm.tiktok.com" || host === "vt.tiktok.com") return u.pathname.length > 1;
  if (host === "tiktok.com") return /^\/t\/[^/]+/.test(u.pathname);
  if (host === "lnkd.in") return u.pathname.length > 1;
  return false;
}

/**
 * The link to store for a post a short link redirected to, or null when the
 * redirect didn't land on a post (a login wall, the home page, an article off
 * LinkedIn), so a bad redirect never replaces a saved link. Drops the share
 * tracking query; the path names the post.
 *
 *   TikTok   → https://www.tiktok.com/@<handle>/(video|photo)/<id>
 *              (`/video/<id>` when the redirect had no handle)
 *   LinkedIn → https://www.linkedin.com/posts/<slug>/  or  /feed/update/urn:li:…/
 */
export function canonicalShortLinkTarget(url: string | null | undefined): string | null {
  if (!url) return null;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  if (host === "tiktok.com" || host === "www.tiktok.com" || host === "m.tiktok.com") {
    // Older share links land on `/@/video/<id>` (no handle); the id still names it.
    const m = u.pathname.match(/^\/@([^/]*)\/(video|photo)\/(\d+)\/?$/);
    if (!m) return null;
    return m[1]
      ? `https://www.tiktok.com/@${m[1]}/${m[2]}/${m[3]}`
      : `https://www.tiktok.com/${m[2]}/${m[3]}`;
  }
  if (host === "linkedin.com" || host === "www.linkedin.com") {
    const posts = u.pathname.match(/^\/posts\/[^/]+\/?$/);
    if (posts) return `https://www.linkedin.com${u.pathname.replace(/\/?$/, "/")}`;
    const urn = u.pathname.match(/^\/feed\/update\/(urn:li:(?:activity|share|ugcPost):\d+)\/?$/);
    return urn ? `https://www.linkedin.com/feed/update/${urn[1]}/` : null;
  }
  return null;
}

/**
 * An account handle that was pasted as a profile URL
 * (`https://www.instagram.com/someone/`) → the bare handle (`someone`).
 * ScrapeCreators' Instagram/TikTok/X/Threads/YouTube endpoints reject a URL
 * with a 400 ("You must provide a handle, not a url"), so the content sync
 * normalizes at read time — that heals rows already stored as URLs, whichever
 * route saved them. Anything not on one of those hosts (a bare handle, a
 * LinkedIn slug, a Facebook page URL) comes back trimmed and otherwise as-is.
 */
const PROFILE_URL =
  /^(?:https?:\/\/)?(?:www\.|m\.)?(?:instagram\.com|tiktok\.com|x\.com|twitter\.com|threads\.net|threads\.com|youtube\.com)\/([^?#]*)/i;

export function handleFromProfileUrl(raw: string): string {
  const input = (raw ?? "").trim();
  const m = input.match(PROFILE_URL);
  if (!m) return input;
  const segments = m[1].split("/").filter(Boolean);
  // youtube.com/c/<name> and /user/<name> carry the name one segment later.
  const seg = /^(c|user)$/i.test(segments[0] ?? "") ? segments[1] : segments[0];
  return seg ? seg.replace(/^@/, "") : input;
}

/** Platforms whose handle goes to Scrape Creators as one word. */
const ONE_WORD_HANDLE = new Set(["youtube", "instagram", "x", "tiktok", "threads", "linkedin"]);

export type AccountInput =
  | { ok: true; handle: string; url: string | null }
  | { ok: false; error: string };

/**
 * Whatever someone types or pastes into an account's Handle field (add OR
 * edit) → the stored `(handle, url)` pair. One path for both, so a pasted
 * profile link and the bare handle land on the same row: the unique index
 * is `(platform, lower(handle))`, and a URL-shaped handle slipped past it
 * (prod 2026-12-08: a new brand got its Instagram and LinkedIn accounts
 * twice — once as a link, once as the handle — and the link copies synced
 * nothing). LinkedIn / Facebook keep their own parsers (their URL is
 * load-bearing); the rest take the handle out of a profile link. `url` is
 * null when the input carries none — callers keep whatever they had.
 */
export function normalizeAccountInput(platform: string, raw: string): AccountInput {
  const input = (raw ?? "").trim();
  if (!input) return { ok: false, error: "handle cannot be empty" };
  if (platform === "linkedin") {
    const r = parseLinkedInAccountInput(input);
    if (!r.ok) return r;
    if (/\s/.test(r.handle)) return { ok: false, error: oneWordError(platform) };
    return { ok: true, handle: r.handle, url: r.url };
  }
  if (platform === "facebook") {
    const r = parseFacebookAccountInput(input);
    return r.ok ? { ok: true, handle: r.handle, url: r.url } : r;
  }
  if (!ONE_WORD_HANDLE.has(platform)) {
    return { ok: true, handle: input.replace(/^@/, ""), url: null };
  }
  if (platform === "youtube" && /youtube\.com\/channel\//i.test(input)) {
    return {
      ok: false,
      error:
        "That's a channel-id link. Use the channel's @handle instead (it's under the channel name on YouTube).",
    };
  }
  const handle = handleFromProfileUrl(input).replace(/^@/, "").replace(/\/+$/, "");
  if (!handle || /[\s/]/.test(handle)) {
    return { ok: false, error: oneWordError(platform) };
  }
  return { ok: true, handle, url: null };
}

function oneWordError(platform: string): string {
  return `A ${platform} handle is one word. Paste the profile link or just the name (e.g. @someone).`;
}
