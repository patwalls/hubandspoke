import { auth } from "@/lib/auth";
import { NextResponse } from "next/server";
import { isCrossSiteWrite } from "@/lib/api/cross-site";

const PUBLIC_PAGES = new Set([
  "/login",
  "/forgot-password",
  "/reset-password",
  "/accept-invite",
]);

export default auth((req) => {
  const { pathname } = req.nextUrl;
  const isAuthApi = pathname.startsWith("/api/auth");
  const isCronApi = pathname.startsWith("/api/cron");
  // Inbound webhooks (Typefully today; future ones will live under the
  // same prefix). Auth is handled per-route via signature verification —
  // gating on session here would 401 every external delivery before it
  // reaches the verifier (which is exactly what disabled the Typefully
  // webhook twice now).
  const isWebhookApi = pathname.startsWith("/api/webhooks");
  const isInviteApi =
    pathname === "/api/invites/validate" ||
    pathname === "/api/invites/accept";
  // Public health/liveness routes — UptimeRobot et al. need to hit these
  // without a session cookie. Returns 200/503 based on observed state;
  // there's no sensitive data in the response.
  const isHealthApi = pathname.startsWith("/api/health");
  // Boot-time cache warmer (scripts/boot-web.sh). Auth is per-route via
  // Bearer CRON_SECRET — same contract as /api/cron/tick.
  const isWarmApi = pathname === "/api/warm";
  // Public API + MCP endpoint. Auth is per-route (Bearer API key, with the
  // session cookie as a fallback for the docs page) in src/lib/api/auth.ts —
  // gating on the session here would 401 every key-authenticated call.
  const isPublicApi = pathname.startsWith("/api/v1");
  if (isAuthApi || isCronApi || isWebhookApi || isInviteApi || isHealthApi || isWarmApi || isPublicApi)
    return NextResponse.next();

  // The app's own API runs on the session cookie, which a browser attaches
  // to a request another site makes. Refuse writes from another site
  // (S-252); everything that legitimately takes cross-site POSTs (webhooks,
  // cron, auth, /api/v1 keys) returned above.
  if (pathname.startsWith("/api") && isCrossSiteWrite(req)) {
    return NextResponse.json({ error: "Cross-site request refused" }, { status: 403 });
  }

  const isPublic = PUBLIC_PAGES.has(pathname);
  const loggedIn = !!req.auth;

  if (loggedIn) {
    if (isPublic) {
      const url = req.nextUrl.clone();
      url.pathname = "/";
      return NextResponse.redirect(url);
    }
    return NextResponse.next();
  }

  if (isPublic) return NextResponse.next();
  if (pathname.startsWith("/api")) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  // Remember the page so the login lands back on it (src/lib/safe-next.ts).
  const url = req.nextUrl.clone();
  url.pathname = "/login";
  url.search = "";
  if (pathname !== "/") url.searchParams.set("next", pathname + req.nextUrl.search);
  return NextResponse.redirect(url);
});

export const config = {
  matcher: [
    // Pages: skip static files so public/ images load on the login screen.
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
    // API: always — the image-extension skip above must never let
    // /api/whatever.png past the session check (S-169).
    "/api/:path*",
  ],
};
