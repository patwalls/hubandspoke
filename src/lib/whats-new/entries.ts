import type { FeatureFlag } from "@/lib/feature-flags";

/**
 * The "What's new" cards, NEWEST FIRST. Each one pops up once for every user
 * it applies to, on their next page load after it ships (see `unseenFor`; at most one pop-up every 20 hours — `popupFor`).
 *
 * The product loop (`.claude/commands/build.md`) appends one per shipped
 * feature; humans can too. Rules for a card:
 * - `title` + `body` in plain words for the people using the app (editors,
 *   producers) — what they can do now and where. No jargon, no PR talk.
 * - `href` is where to try it; `[brand]` is filled with the viewer's default
 *   brand. `screen` is the `usage_events.screen` it lives on, so the loop can
 *   read whether it landed.
 * - `audience` narrows who sees it: a feature behind a flag must name the
 *   flag, an admin-only screen must say `adminOnly`.
 * - `audience.usersOf` = the screens the feature is FOR. The pop-up shows the
 *   card only to people who opened one of them in the last 30 days (an
 *   editor who never opens In Production doesn't hear about its shortcuts);
 *   it stays in the full list for everyone. Set it whenever a card is about
 *   one screen — leave it off only for news everyone needs. Matching rules:
 *   `usesAnyScreen` in ./index.ts.
 * - A new control on a screen people already use can also wear a "New" pill
 *   in place: add the card's id to `HINT_CARDS` (./hint-ids.ts) and render
 *   `<NewPill>` by the control (docs/conventions.md → What's new + usage).
 *   Such a card skips the pop-up while its pill can show (`pillGreets`).
 * - `id` is unique and never reused: `<YYYY-MM-DD>-<slug>`.
 * - `shippedAt` is the real time it ships (now, UTC), never a guess ahead:
 *   dismissing the pop-up stores the newest stamp as "seen up to", so a card
 *   stamped at noon hides every card shipped before noon (a test guards it).
 */
export interface WhatsNewEntry {
  id: string;
  /** ISO timestamp it shipped; users who dismissed the pop-up after this don't see it. */
  shippedAt: string;
  kind: "feature" | "fix";
  title: string;
  body: string;
  href?: string;
  screen?: string;
  audience?: {
    flag?: FeatureFlag;
    adminOnly?: boolean;
    /** `usage_events.screen` values this card is for (see the rules above). */
    usersOf?: string[];
  };
}

export const WHATS_NEW: WhatsNewEntry[] = [
  {
    id: "2026-12-12-clip-cover",
    shippedAt: "2026-12-12T10:49:21Z",
    kind: "feature",
    title: "Pick a clip's cover frame in the clip editor",
    body: "Move the playhead to the frame you want and click Set cover on the timeline. The export saves that frame, title card included, as the post's cover: it shows on the reel preview, and the video's hover buttons can download it for the cover upload.",
    href: "/[brand]/queue",
    screen: "clip-editor:cover:set",
    audience: {
      flag: "clipEditor",
      usersOf: ["/[brand]/queue", "/[brand]/content/[id]"],
    },
  },
  {
    id: "2026-12-11-clip-other-titles",
    shippedAt: "2026-12-11T14:20:08Z",
    kind: "feature",
    title: "Pick from other titles in the clip editor",
    body: "On clips that open with a short title, the right-hand panel now lists Other titles: the AI's title plus 3 more written for the same part of the video. Click one to put it on screen, then export as usual.",
    href: "/[brand]/queue",
    screen: "/[brand]/queue",
    audience: {
      flag: "clipEditor",
      usersOf: ["/[brand]/queue", "/[brand]/content/[id]"],
    },
  },
  {
    id: "2026-12-11-use-requested-title",
    shippedAt: "2026-12-11T13:56:47Z",
    kind: "feature",
    title: "Use a title someone asked for in one click",
    body: "When a comment on a clip asks for a new title (\"Could we update the title to this: …\"), the title now shows under the comment with a Use this title button. Click it to put the title on the clip and open the editor, then export.",
    href: "/[brand]/production",
    screen: "/[brand]/content/[id]",
    audience: {
      flag: "clipEditor",
      usersOf: ["/[brand]/content/[id]"],
    },
  },
  {
    id: "2026-12-10-brand-setup-grid",
    shippedAt: "2026-12-11T01:29:48Z",
    kind: "feature",
    title: "See every brand's setup on one page",
    body: "Pick All, then Accounts. Each brand gets one row showing how many accounts, brand assets and formats it has, and which accounts are failing to sync. Click any number to go to that section. Setting up a new brand? On its Brand assets page, Copy from\u2026 copies another brand's watermark files over.",
    href: "/all/accounts",
    screen: "/[brand]/accounts",
    audience: {
      usersOf: ["/[brand]/accounts", "/[brand]/accounts/brand-assets", "/[brand]/formats"],
    },
  },
  {
    id: "2026-12-10-suggest-formats",
    shippedAt: "2026-12-10T15:49:31Z",
    kind: "feature",
    title: "Give your posts a format in bulk",
    body: "Most synced posts have no format, so they're missing from per-format numbers. On Formats, click Suggest formats. AI sorts the last 90 days of posts into your formats and says why for each one. Untick any that are wrong, then set them all in one click. Posts that don't fit a format stay as they are.",
    href: "/[brand]/formats",
    screen: "formats:suggest:open",
    audience: {
      usersOf: ["/[brand]/formats", "/[brand]/formats/[id]", "/[brand]/content"],
    },
  },
  {
    id: "2026-12-09-skill-from-past-posts",
    shippedAt: "2026-12-09T21:38:45Z",
    kind: "feature",
    title: "Write a format's Skill from the brand's own past posts",
    body: "Setting up a new brand? On a format's Skill, click Build with AI \u2192 From past posts. It shows the brand's most-viewed posts on that channel, then writes the Skill in that brand's voice. If the Skill came from another brand, it keeps those rules and changes the voice to match.",
    href: "/[brand]/formats",
    screen: "formats:skill:from-posts",
    audience: {
      usersOf: ["/[brand]/formats", "/[brand]/formats/[id]"],
    },
  },
  {
    id: "2026-12-09-format-queue-waiting",
    shippedAt: "2026-12-09T21:26:35Z",
    kind: "feature",
    title: "A format's page shows its ideas waiting in the Queue",
    body: "Beside \u201c\u2190 Formats\u201d at the top of a format's page you now see where its ideas wait and how many: \u201cIts Queue tab \u00b7 12 waiting\u201d for clip formats, \u201cTriggered \u00b7 4 waiting\u201d or \u201cNewsletters \u00b7 2 waiting\u201d for the rest. Click one to land on that tab, already filtered to this format.",
    href: "/[brand]/formats",
    screen: "/[brand]/formats/[id]",
    audience: {
      usersOf: ["/[brand]/formats", "/[brand]/formats/[id]", "/[brand]/queue/*"],
    },
  },
  {
    id: "2026-12-09-chart-names-posts",
    shippedAt: "2026-12-09T14:49:11Z",
    kind: "feature",
    title: "The dashboard chart names each week's top post",
    body: "Point at a week on the dashboard chart (Lines or Stacked) and it now names that week's most-viewed post. On Stacked, click one colour in a bar to see just those posts, say only YouTube's that week; on Per platform, click a week on any tile.",
    href: "/[brand]",
    screen: "dashboard:chart:open:stacked-series",
    audience: {
      usersOf: ["/[brand]"],
    },
  },
  {
    id: "2026-12-09-chart-opens-posts",
    shippedAt: "2026-12-09T12:08:46Z",
    kind: "feature",
    title: "Click a week on the dashboard chart to see its posts",
    body: "On the dashboard's Content Production card, switch to Lines or Stacked and click any week (or day): it opens the Content list for just those dates, so a spike or a dip is one click from the posts behind it.",
    href: "/[brand]",
    screen: "dashboard:chart:open:stacked",
    audience: {
      usersOf: ["/[brand]"],
    },
  },
  {
    id: "2026-12-08-format-copy-pull-source",
    shippedAt: "2026-12-08T14:19:11Z",
    kind: "feature",
    title: "A copied format tells you when its source gets better",
    body: "A format copied from another brand now says where it came from. When that brand improves the original's Skill, clip look or design, the copy's page shows \"Source updated\" — pull the change in one click, or keep yours.",
    href: "/[brand]/formats",
    screen: "/[brand]/formats/[id]",
    audience: {
      usersOf: ["/[brand]/formats", "/[brand]/formats/[id]"],
    },
  },
  {
    id: "2026-12-08-format-copy-whole-setup",
    shippedAt: "2026-12-08T05:46:26Z",
    kind: "feature",
    title: "Copying a format from another brand brings its whole setup",
    body: "Add format → Copy a proven one now copies the format's clip look, design template and view threshold along with its Skill, so a new brand's format is ready to use without rebuilding them by hand. The format you pick says what comes with it.",
    href: "/[brand]/formats",
    screen: "formats:copy:open",
    audience: {
      usersOf: ["/[brand]/formats", "/[brand]/formats/[id]"],
    },
  },
  {
    id: "2026-12-06-mention-lands-on-comment",
    shippedAt: "2026-12-06T23:01:37Z",
    kind: "feature",
    title: "A mention opens on the comment that mentioned you",
    body: "Click a mention or comment from the bell, the Notifications page or the email, and the post now scrolls straight to that comment and highlights it, instead of opening at the top.",
    href: "/notifications",
    screen: "content:comment-link:landed",
    audience: {
      usersOf: ["/[brand]/content/[id]"],
    },
  },
  {
    id: "2026-12-06-derivatives-open-first",
    shippedAt: "2026-12-06T05:47:13Z",
    kind: "feature",
    title: "A video's Derivatives tab shows what's still moving first",
    body: "On a video with lots of clips and cross-posts, the ones not yet published now sit at the top, and the published and killed ones fold behind one line like \"23 published · 2 killed\". Click it to see them; the tab remembers your choice.",
    href: "/[brand]/content",
    screen: "/[brand]/content/[id]?tab=derivatives",
    audience: {
      usersOf: ["/[brand]/content/[id]?tab=derivatives"],
    },
  },
  {
    id: "2026-12-05-copies-line",
    shippedAt: "2026-12-05T16:46:40Z",
    kind: "feature",
    title: "See where a post's cross-posts stand",
    body: "A post that has cross-posts now lists them under its title: Copies LinkedIn · Threads ✓ · X ✓. A check means it is live; ones still to publish come first. Click it for the Derivatives tab.",
    href: "/[brand]/content",
    screen: "content:copies-line:click",
    audience: {
      usersOf: [
        "/[brand]/content/[id]?tab=cross-post",
        "/[brand]/content/[id]?tab=derivatives",
        "/[brand]/queue/cross-post",
      ],
    },
  },
  {
    id: "2026-12-05-queue-tab-menu",
    shippedAt: "2026-12-05T03:42:34Z",
    kind: "feature",
    title: "Go straight to any Queue tab",
    body: "The small arrow beside Queue in the top tabs lists that brand's Queue tabs — Cross-post, each clip format, Repost and the rest. Pick one to go straight there without opening the All tab first.",
    href: "/[brand]/queue",
    screen: "nav:queue-menu:pick",
    audience: { usersOf: ["/[brand]/queue", "/[brand]/queue/*"] },
  },
  {
    id: "2026-12-04-hand-in-mention",
    shippedAt: "2026-12-04T09:50:11Z",
    kind: "feature",
    title: "Moving a post to Review starts your note",
    body: "When you move a post to Review from its status menu, the comment box below already @mentions the person you named the last time you handed in a post for this brand. Type the rest and press ⌘/Ctrl + Enter, or clear it if this one is different.",
    href: "/[brand]/production",
    screen: "handoff:mention-prefilled",
    audience: { usersOf: ["/[brand]/content/[id]"] },
  },
  {
    id: "2026-12-04-format-setup",
    shippedAt: "2026-12-04T05:23:00Z",
    kind: "feature",
    title: "Check every format's setup from the Formats list",
    body: "The Formats list has a Setup column: each format shows what it has (Skill, Clips, Design, Layout pack) and says \"No skill\" where one is missing. Open a format and step to the next with ‹ › or j / k, without going back to the list.",
    href: "/[brand]/formats",
    screen: "/[brand]/formats",
    audience: { usersOf: ["/[brand]/formats", "/[brand]/formats/[id]"] },
  },
  {
    id: "2026-12-03-dashboard-compare-to",
    shippedAt: "2026-12-03T16:20:00Z",
    kind: "feature",
    title: "The dashboard now says what it's comparing with",
    body: "Every chart on the dashboard is measured against the previous period: the card says the total, whether it is up or down, and the exact dates on both sides, and a dotted line shows the earlier period. Use the new Compare to filter to switch to the same period last year, pick your own start date, or turn it off.",
    href: "/[brand]",
    screen: "dashboard:filter:compare:year",
    audience: { usersOf: ["/[brand]", "/all"] },
  },
  {
    id: "2026-12-03-cross-post-needs-edit",
    shippedAt: "2026-12-03T15:44:00Z",
    kind: "feature",
    title: "Send a cross-post that needs an edit straight to the editor",
    body: "When you cross-post, tick a channel and click \"Needs edit?\" on it: that one is created as Assigned to its editor (they get a notification), while the other channels land in Ready To Publish as before. No more opening the new post to move it by hand.",
    href: "/[brand]/queue/cross-post",
    screen: "cross-post:needs-edit",
    audience: { usersOf: ["/[brand]/queue/cross-post", "/[brand]/queue"] },
  },
  {
    id: "2026-12-03-today-so-far",
    shippedAt: "2026-12-03T07:03:00Z",
    kind: "feature",
    title: "See how today is going at a glance",
    body: "The Production This Week tile on the dashboard now says \"Today 7 · usual by now 9\": posts out since midnight next to what a usual day of this weekday had by this hour. Hover it to see the past days it compares with.",
    href: "/[brand]",
    screen: "dashboard:today-line:hover",
    audience: { usersOf: ["/[brand]"] },
  },
  {
    id: "2026-12-02-post-status-age",
    shippedAt: "2026-12-02T08:51:32Z",
    kind: "feature",
    title: "Posts say how long they've waited",
    body: "On a post's page, next to its status, you'll now see how long it has been there, like \"5h\" or \"3d\". A post stuck in Review or Ready To Publish for 3 days or more says \"waiting 4d\" in amber, the same as on In Production. Hover to see since when and who moved it.",
    href: "/[brand]/production",
    screen: "content:status-age:waiting",
    audience: { usersOf: ["/[brand]/content/[id]"] },
  },
  {
    id: "2026-12-02-skip-from-the-moment",
    shippedAt: "2026-12-02T02:26:56Z",
    kind: "feature",
    title: "Skip ideas and move through them from the preview",
    body: "In the clip queue's ▶ preview, Skip drops an idea in one click (Undo brings it back) and plays the next one. Press ↓ or J for the next idea, ↑ or K for the one before, and Enter to open it in the editor.",
    href: "/[brand]/queue",
    screen: "queue:moment:skip",
    audience: { usersOf: ["queue:moment:open", "/[brand]/queue", "/[brand]/queue/*", "modal:clip-editor"] },
  },
  {
    id: "2026-12-02-watch-the-moment",
    shippedAt: "2026-12-02T00:03:41Z",
    kind: "feature",
    title: "Watch a clip idea before you open it",
    body: "In the clip queue, press the small ▶ next to an idea's title to play just that moment of the video, with its words. If it's worth cutting, Open in editor takes you straight there.",
    href: "/[brand]/queue",
    screen: "queue:moment:open",
    audience: { usersOf: ["/[brand]/queue", "/[brand]/queue/*", "modal:clip-editor"] },
  },
  {
    id: "2026-12-01-cut-more-from-winning-videos",
    shippedAt: "2026-12-01T20:34:00Z",
    kind: "feature",
    title: "Cut more from the videos whose clips win",
    body: "The clip queue has a new Videos filter: pick \"From winning videos\" to see only ideas from videos whose clips beat your brand's usual. Those videos' Clip ideas tab now says how well their clips did and how many ideas are left, and Monday's winners email lists the ones still worth cutting.",
    href: "/[brand]/queue?videos=winning",
    screen: "/[brand]/queue",
    audience: { usersOf: ["/[brand]/queue"] },
  },
  {
    id: "2026-12-01-typefully-ready-drafts",
    shippedAt: "2026-12-01T16:57:14Z",
    kind: "feature",
    title: "X posts wait for you in Typefully",
    body: "When an X post on a Typefully-linked account (Starter Story, @thepatwalls) reaches Ready To Publish, a ready draft shows up in Typefully within a few minutes: the tweet, its video, and the CTA as the reply. Schedule or post it there and it's marked Published here with its link. No pasting.",
    href: "/[brand]/publish",
    screen: "/[brand]/publish",
    audience: { usersOf: ["/[brand]/publish", "/[brand]/queue/cross-post"] },
  },
  {
    id: "2026-12-01-clips-win-by-video",
    shippedAt: "2026-12-01T15:13:00Z",
    kind: "feature",
    title: "See which videos' clips are winning",
    body: "In the clip queue, a small green \"clips 3× usual\" now sits under a video whose published clips beat your brand's usual clip, so you know where to cut next. Click it to see that video's clips, best first.",
    href: "/[brand]/queue",
    screen: "/[brand]/queue",
    audience: { usersOf: ["/[brand]/queue"] },
  },
  {
    id: "2026-11-30-activity-new-since",
    shippedAt: "2026-11-30T21:56:20Z",
    kind: "feature",
    title: "See what's new on a post since you last looked",
    body: "When you come back to a post, its Activity draws a line above what others added since your last visit, and a small \"N new\" beside the heading jumps there. Your own comments and changes never count.",
    href: "/[brand]/production",
    screen: "/[brand]/content/[id]",
  },
  {
    id: "2026-11-30-linkedin-twins-by-id",
    shippedAt: "2026-11-30T16:26:28Z",
    kind: "fix",
    title: "More LinkedIn posts counted once",
    body: "Some LinkedIn posts still showed up twice when another post went out a few minutes before or after. Each one is now matched to its own copy, so those copies are folded into your posts too. LinkedIn totals may settle a little lower.",
    href: "/[brand]/content",
    screen: "/[brand]/content",
    audience: { usersOf: ["/[brand]", "/[brand]/content", "/[brand]/production"] },
  },
  {
    id: "2026-11-30-short-links-counted-once",
    shippedAt: "2026-11-30T15:30:00Z",
    kind: "fix",
    title: "TikTok and LinkedIn short links find their post",
    body: "A TikTok or LinkedIn post saved with a short share link (tiktok.com/t/… or lnkd.in/…) now gets the post's real link, so it picks up its views and the account sync stops adding a second copy. Copies already there are folded into your post.",
    href: "/[brand]/content",
    screen: "/[brand]/content",
    audience: { usersOf: ["/[brand]", "/[brand]/content", "/[brand]/production"] },
  },
  {
    id: "2026-11-30-linkedin-facebook-counted-once",
    shippedAt: "2026-11-30T13:13:52Z",
    kind: "fix",
    title: "LinkedIn and Facebook posts are counted once",
    body: "A LinkedIn or Facebook post you published by pasting its link often showed up twice: your post, plus a copy with no format that the account sync added. The copies are folded into your posts, so each one has its views and post counts aren't doubled. You may see LinkedIn and Facebook totals settle a little lower.",
    href: "/[brand]/content",
    screen: "/[brand]/content",
    audience: { usersOf: ["/[brand]", "/[brand]/content", "/[brand]/production"] },
  },
  {
    id: "2026-11-27-design-reexport-fast",
    shippedAt: "2026-11-27T11:15:25Z",
    kind: "feature",
    title: "Re-exporting a design is quick when the video slide didn't change",
    body: "Fixed one slide after exporting? Export again and the video slide is kept from your last export instead of being cut again, so the post is ready in seconds instead of about half a minute.",
    screen: "modal:design-editor",
    audience: { flag: "designEditor", usersOf: ["modal:design-editor"] },
  },
  {
    id: "2026-11-26-winners-email-everyone",
    shippedAt: "2026-11-26T15:30:42Z",
    kind: "feature",
    title: "Last week's winners, in your inbox on Mondays",
    body: "Every Monday morning you'll get one email with last week's posts that beat their own account's usual on every brand, with a line on why each one worked, plus the formats that keep winning. No email in a week when nothing won. Don't want it? Turn it off on the Monday email page, linked at the bottom of every email.",
    href: "/winners-email",
    screen: "/winners-email",
  },
  {
    id: "2026-11-25-notifications-read-on-open",
    shippedAt: "2026-11-25T20:15:08Z",
    kind: "fix",
    title: "The bell only counts what's new",
    body: "Opening a post now clears its notifications, so the red number on the bell drops as you work, even if you came in from an email. Notifications older than two weeks are still in the list, they just stop counting.",
    href: "/notifications",
    screen: "notifications:bell",
  },
  {
    id: "2026-11-24-brands-this-week",
    shippedAt: "2026-11-24T00:40:44Z",
    kind: "feature",
    title: "Every brand's week in one look",
    body: "Check several brands? The All brands dashboard now has a \"Brands this week\" line: open it to see each brand's posts so far against its goal (or last week), the ones behind pace first. Click a brand to jump to its dashboard.",
    href: "/all",
    screen: "all:brand-pace:open",
    audience: { usersOf: ["/[brand]"] },
  },
  {
    id: "2026-11-23-idea-auto-close",
    shippedAt: "2026-11-23T15:09:50Z",
    kind: "feature",
    title: "Old clip ideas now close themselves each week",
    body: "Every Monday, clip ideas nobody has touched in 60 days close on their own, so the queue stays short. Nothing is deleted: the queue's History tab shows how many closed, with an Undo that brings them all back.",
    href: "/[brand]/queue/history",
    screen: "/[brand]/queue",
    audience: { usersOf: ["/[brand]/queue"] },
  },
  {
    id: "2026-11-23-brand-switch-keeps-section",
    shippedAt: "2026-11-23T11:57:33Z",
    kind: "feature",
    title: "Switching brand keeps you on the same page",
    body: "On In Production, Content, the Queue or Accounts, picking another brand at the top now opens that brand's same page instead of its dashboard. From a post or the dashboard it still goes to the brand's dashboard.",
    href: "/[brand]/production",
    screen: "nav:brand-switch:production",
    audience: { usersOf: ["/[brand]/production", "/[brand]/content", "/[brand]/queue", "/[brand]/accounts"] },
  },
  {
    id: "2026-11-22-queue-age",
    shippedAt: "2026-11-22T23:02:52Z",
    kind: "feature",
    title: "The queue opens on the last 30 days of ideas",
    body: "Thousands of old clip ideas no longer fill the queue's tabs and counts. It now shows ideas from the last 30 days; the Age filter (or \"Show older\" under the table) brings older ones back in one click.",
    href: "/[brand]/queue",
    screen: "queue:age:older",
    audience: { usersOf: ["/[brand]/queue"] },
  },
  {
    id: "2026-11-22-publish-open-next",
    shippedAt: "2026-11-22T13:56:22Z",
    kind: "feature",
    title: "Publish, and the next Ready post opens",
    body: "Paste the live link on a Ready To Publish post and press Enter: it's published and the next one opens (the same post's next platform first), so there's no trip back to In Production. The Publish box names it; untick \"Then open\" to stay on the post.",
    href: "/[brand]/production",
    screen: "publish:open-next:same-post",
    audience: { usersOf: ["/[brand]/content/[id]"] },
  },
  {
    id: "2026-11-22-publish-kit-on-post",
    shippedAt: "2026-11-22T05:18:47Z",
    kind: "feature",
    title: "Copy the caption and download every slide from the post page",
    body: "Publishing a post natively? \"Copy caption\" sits under the caption, and on a carousel, hover the slides and press \"All\" to download every slide, numbered in post order, ready to pick in Instagram or LinkedIn.",
    href: "/[brand]/production",
    screen: "media:download-all",
    audience: { usersOf: ["/[brand]/content/[id]"] },
  },
  {
    id: "2026-11-21-peek-approve",
    shippedAt: "2026-11-21T14:02:00Z",
    kind: "feature",
    title: "Approve or clear out Review posts from In Production",
    body: "Peek a post in Review (the eye on its row, or Space) and press Approve to move it to Ready To Publish. The peek moves on to the next post. If a post has sat in Review for two weeks with no comments, the peek asks whether it's still needed, and you can put it On Hold or Kill it right there.",
    href: "/[brand]/production",
    screen: "production:peek:approved",
    audience: { usersOf: ["/[brand]/production"] },
  },
  {
    id: "2026-11-21-peek-publish",
    shippedAt: "2026-11-21T11:49:57Z",
    kind: "feature",
    title: "Publish a post in Review straight from In Production",
    body: "Peek a post in Review or Ready To Publish (the eye on its row, or Space), paste its live link and press Enter. It's marked published and the peek moves to the next post, so you don't have to open each one.",
    href: "/[brand]/production",
    screen: "production:peek:published",
    audience: { usersOf: ["/[brand]/production"] },
  },
  {
    id: "2026-11-19-cross-post-reach",
    shippedAt: "2026-11-19T17:40:37Z",
    kind: "feature",
    title: "See what each account usually gets before you cross-post to it",
    body: "On a post's Cross-post tab, accounts you've posted to recently now show their typical views over the last 30 days (hover for the numbers). Accounts where most posts got no likes say so in amber, so you can tell which channels are worth the time.",
    screen: "/[brand]/content/[id]?tab=cross-post",
    audience: { usersOf: ["/[brand]/content/[id]?tab=cross-post", "/[brand]/queue/cross-post"] },
  },
  {
    id: "2026-11-19-dm-keyword-placeholder",
    shippedAt: "2026-11-19T00:32:45Z",
    kind: "fix",
    title: "New Instagram captions say “KEYWORD” until the post has a DM keyword",
    body: "AI captions used to borrow a keyword from an older post (“Comment SIDEPROJECT…”). Now a new caption uses the post's own DM keyword, or says “KEYWORD” until you attach one, and attaching one puts it in the caption for you.",
    screen: "/[brand]/content/[id]",
    audience: { usersOf: ["/[brand]/content/[id]"] },
  },
  {
    id: "2026-11-18-cross-post-usual-editor",
    shippedAt: "2026-11-18T11:44:29Z",
    kind: "feature",
    title: "Cross-posts go straight to the editor who always takes them",
    body: "When the last few cross-posts to an account were all handed to the same editor, a new one to that account is assigned to them automatically — its row in the Cross-post dialog says \"→ <name>\". Everything else still goes to the person you pick in \"Assign to\".",
    href: "/[brand]/queue/cross-post",
    screen: "/[brand]/queue/cross-post",
    audience: { usersOf: ["/[brand]/queue/cross-post", "/[brand]/content/[id]?tab=cross-post"] },
  },
  {
    id: "2026-11-17-ai-spend-page",
    shippedAt: "2026-11-17T18:25:18Z",
    kind: "feature",
    title: "See what AI costs, by feature",
    body: "Settings → AI spend shows the last 30 days of Claude and OpenAI spend: a total per provider, a bar per day, and which features (clip ideas, transcripts, newsletter drafts…) the money went to.",
    href: "/settings/ai-spend",
    screen: "/settings/ai-spend",
    audience: { adminOnly: true },
  },
  {
    id: "2026-11-15-comment-and-send-to-review",
    shippedAt: "2026-11-15T17:44:27Z",
    kind: "feature",
    title: "Send your post to review from the comment box",
    body: "Finished a post you're editing? Write your note in the comment box and press \"Comment & send to review\": it posts the note, moves the post to Review and hands it to the reviewer, all at once. The reviewer gets one email, not two.",
    screen: "handoff:send-with-note",
    audience: { usersOf: ["/[brand]/content/[id]"] },
  },
  {
    id: "2026-11-12-cross-post-select-usual",
    shippedAt: "2026-11-12T12:55:13Z",
    kind: "feature",
    title: "Cross-post: one click picks the usual accounts",
    body: "When you open a post in the Cross-post queue, \"Select usual\" checks every account that kind of post usually goes to, based on its recent cross-posts. Then press Cross-post as before.",
    href: "/[brand]/queue/cross-post",
    screen: "/[brand]/queue/cross-post",
    audience: { usersOf: ["/[brand]/queue/cross-post"] },
  },
  {
    id: "2026-11-09-facebook-share-link-views",
    shippedAt: "2026-11-09T15:12:46Z",
    kind: "fix",
    title: "Facebook posts saved with a share link now get their views",
    body: "A Facebook post saved with a link from the Share button used to stay at zero views, because that link doesn't say which post it is. The app now follows it to the real post and fills in the views, likes and comments, and it folds away the extra copy of that post that sometimes appeared in Content.",
    screen: "/[brand]/content",
    audience: { usersOf: ["/[brand]/content"] },
  },
  {
    id: "2026-11-08-post-beat-usual",
    shippedAt: "2026-11-08T22:00:36Z",
    kind: "feature",
    title: "A post's page says when it beat its account's usual",
    body: "On a live post, the Views card now names that account's usual for the same kind of post, and says \"3.2× its usual\" in green when the post did better. Hover it to see what the usual is built from.",
    screen: "content:beat-usual",
    audience: { usersOf: ["/[brand]/content/[id]"] },
  },
  {
    id: "2026-11-07-clip-odds",
    shippedAt: "2026-11-07T21:36:57Z",
    kind: "feature",
    title: "Clip ideas show how their format really does on the account",
    body: "Each clip idea now says how its format's last clips did, like \"11/20 beat usual\": how many got more views than the account's usual post. In the Queue and on a video's Clip Ideas list, the formats that beat the usual most often come first. Hover the line for typical views. Every format's ideas now show on the video page, not just the last one made.",
    href: "/[brand]/queue",
    screen: "/[brand]/queue",
    audience: { usersOf: ["/[brand]/queue", "/[brand]/content/[id]"] },
  },
  {
    id: "2026-11-07-clip-views-honest",
    shippedAt: "2026-11-07T18:59:52Z",
    kind: "fix",
    title: "Est. Views on clip ideas now matches what clips really get",
    body: "In the Queue, Est. Views on clip-idea rows used to be the AI's own guess, and it ran about 10 times higher than what those clips went on to get. It now comes from how posts of the same format did on that platform, like every other row. Hover the number to see the usual range.",
    href: "/[brand]/queue",
    screen: "/[brand]/queue",
    audience: { usersOf: ["/[brand]/queue", "/[brand]/production"] },
  },
  {
    id: "2026-11-06-clip-ideas-trimmed",
    shippedAt: "2026-11-06T10:59:08Z",
    kind: "feature",
    title: "New clip ideas start where you'd cut them",
    body: "On about half the clips you edit, you cut the run-up at the start and the wind-down at the end by hand. New clip ideas now learn from those cuts on each format: they start on the line where the point begins and end on the payoff, so there's less to trim.",
    href: "/[brand]/queue",
    screen: "modal:clip-editor",
    audience: { flag: "clipEditor", usersOf: ["modal:clip-editor"] },
  },
  {
    id: "2026-11-05-clip-stitch-lines",
    shippedAt: "2026-11-05T19:16:11Z",
    kind: "feature",
    title: "Clip ideas suggest lines to stitch in",
    body: "When you open a clip in the editor, it can now suggest up to 3 short lines from elsewhere in the video that belong with it: the setup it needs, a detail that proves it, or the payoff. They sit above the transcript. Click Add and the line goes in where it fits. Setups play before the clip, payoffs at the end. Undo takes it out again.",
    href: "/[brand]/queue",
    screen: "modal:clip-editor",
    audience: { flag: "clipEditor", usersOf: ["modal:clip-editor"] },
  },
  {
    id: "2026-11-05-hook-rewrites-format-page",
    shippedAt: "2026-11-05T03:15:20Z",
    kind: "feature",
    title: "See how editors rewrite a format's AI hooks",
    body: "A video format's page now says, under its clip look, how often editors replace the AI hook, like \"Editors rewrite the AI hook on 18 of 20 clips\". Click it to see each AI hook next to the words the clip shipped with. New clip ideas learn from these.",
    href: "/[brand]/formats",
    screen: "formats:hook-rewrites",
    audience: { flag: "clipEditor", usersOf: ["modal:clip-editor", "/[brand]/formats/[id]"] },
  },
  {
    id: "2026-11-05-hooks-learn-rewrites",
    shippedAt: "2026-11-05T03:15:00Z",
    kind: "feature",
    title: "New clip ideas write hooks the way you ship them",
    body: "When you replace a clip's AI hook with your own line, like a short title or a line the guest says, new clip ideas for that brand and format now learn from it. Formats where editors keep the AI hook stay as they were.",
    href: "/[brand]/queue",
    screen: "/[brand]/queue",
    audience: { flag: "clipEditor", usersOf: ["modal:clip-editor"] },
  },
  {
    id: "2026-11-04-design-template-edits",
    shippedAt: "2026-11-04T02:00:00Z",
    kind: "feature",
    title: "See what editors change in a format's AI designs",
    body: "A format's page now says, under its design template, which AI-written parts editors keep changing before they export, like \"Headline words rewritten on 4 of 9 posts\". Click it for every part. Fix the template or its AI hints there, and new designs start closer to done.",
    href: "/[brand]/formats",
    screen: "formats:design-edits",
    audience: { flag: "designEditor", usersOf: ["modal:design-editor", "/[brand]/formats/[id]"] },
  },
  {
    id: "2026-11-02-carry-spelling-fixes",
    shippedAt: "2026-11-02T11:15:00Z",
    kind: "feature",
    title: "Fix a name once per video in the clip editor",
    body: "When you fix a misspelled word in one clip's transcript (like \"chat gpt\" to \"ChatGPT\"), the next clip you open from the same video starts with that fix already in its captions. A short line above the transcript lists the fixes it brought over.",
    href: "/[brand]/queue",
    screen: "clip-editor:carried-fixes",
    audience: { flag: "clipEditor", usersOf: ["modal:clip-editor"] },
  },
  {
    id: "2026-11-01-content-list-step",
    shippedAt: "2026-11-01T13:20:00Z",
    kind: "feature",
    title: "Go to the next post without going back to Content",
    body: "Open a post from the Content list and the top of the page shows where you are, like \"3 of 40\", with arrows (or the j and k keys) for the next or previous post, in the same order and filters as your list. The list also opens faster now and comes back to where you left it.",
    href: "/[brand]/content",
    screen: "content:list-run",
    audience: { usersOf: ["/[brand]/content"] },
  },
  {
    id: "2026-10-31-production-keys-peek",
    shippedAt: "2026-10-31T18:30:00Z",
    kind: "feature",
    title: "Peek at a post and move through In Production from the keyboard",
    body: "On In Production, press j and k to move down the list, Space to peek at a post (video, draft, latest comments) without opening it, and Enter to open it. When you change a post's status, a card offers the next one in that list, so you don't have to go back for it.",
    href: "/[brand]/production",
    screen: "production:peek",
    audience: { usersOf: ["/[brand]/production"] },
  },
  {
    id: "2026-10-31-production-run",
    shippedAt: "2026-10-31T16:30:00Z",
    kind: "feature",
    title: "Go to the next post without going back to In Production",
    body: "Open a post from In Production and the top of the page now shows where you are, like \"Review · 3 of 12\", with arrows (or the j and k keys) to open the next or previous post in that list. \"← In Production\" takes you back to the list with your filters.",
    href: "/[brand]/production",
    screen: "content:production-run",
    audience: { usersOf: ["/[brand]/production"] },
  },
  {
    id: "2026-10-31-format-scoreboard",
    shippedAt: "2026-10-31T16:00:00Z",
    kind: "feature",
    title: "See which formats keep beating their usual",
    body: "Under Beat their usual on your brand dashboard, a new list ranks the formats whose posts most often did better than their account's normal over the last 4 weeks, like \"3 of 4 posts\". A format that wins week after week now stands out from one lucky post.",
    href: "/[brand]",
    screen: "home:winners",
    audience: { usersOf: ["/[brand]"] },
  },
  {
    id: "2026-10-31-why-it-won",
    shippedAt: "2026-10-31T12:00:00Z",
    kind: "feature",
    title: "See why a post beat its usual",
    body: "Each post on the dashboard's Beat their usual list now has a one-line note on what it did differently from that account's usual posts, like its hook, on-screen text or format. New winners get their note within a few hours.",
    href: "/[brand]",
    screen: "home:winners",
    audience: { usersOf: ["/[brand]"] },
  },
  {
    id: "2026-10-31-winners-likes",
    shippedAt: "2026-10-31T08:00:00Z",
    kind: "fix",
    title: "Beat their usual counts likes on Facebook, LinkedIn and Threads",
    body: "Those platforms don't report views, so their posts on the dashboard's Beat their usual list are now compared on likes against the account's usual likes, and a post with only a few likes no longer makes the list.",
    href: "/[brand]",
    screen: "home:winners",
    audience: { usersOf: ["/[brand]"] },
  },
  {
    id: "2026-10-31-dashboard-winners",
    shippedAt: "2026-10-31T03:45:00Z",
    kind: "feature",
    title: "See which posts beat their usual this week",
    body:
      "Your brand dashboard now lists the week's posts that did best against their own account's normal, so a small account's breakout isn't buried under a big account's average day. Each one shows how many times its usual views it got. Click one to open it.",
    href: "/[brand]",
    screen: "home:winners",
    audience: { usersOf: ["/[brand]"] },
  },
  {
    id: "2026-10-30-api-writes-webhooks",
    shippedAt: "2026-10-30T22:30:00Z",
    kind: "feature",
    title: "The API can now make changes, call you back, and search transcripts",
    body:
      "Create a key with \"Can make changes\" and a script or an AI assistant can move statuses, assign editors, comment, accept or kill clip ideas and add posts by link, with your permissions. Add a webhook to get a call when a post is published, a status moves or a transcript is ready. Plus: search inside every transcript, and read drafts, comments, team members and statuses.",
    href: "/developers",
    screen: "developers",
  },
  {
    id: "2026-10-30-api-and-mcp",
    shippedAt: "2026-10-30T19:30:00Z",
    kind: "feature",
    title: "Hub & Spoke now has an API (and works with AI assistants)",
    body:
      "Pull any content, transcript or performance number into a spreadsheet, Zapier, a script, or Claude and Cursor. Open API & MCP from your account menu, create a key, and copy one of the ready-made snippets. Read-only, so nothing you connect can change anything here.",
    href: "/developers",
    screen: "developers",
  },
  {
    id: "2026-10-30-format-editor-rules",
    shippedAt: "2026-10-30T15:05:00Z",
    kind: "feature",
    title: "See what editors keep changing in each format",
    body:
      "Formats now list what editors keep fixing in that format's AI drafts (a line split, a different opener, a fresh comment keyword). Look for \"edit rules\" on the Formats page, then add a rule to the Skill in one click so every draft follows it.",
    href: "/[brand]/formats",
    screen: "formats:editor-rules",
    audience: { usersOf: ["/[brand]/formats/*"] },
  },
  {
    id: "2026-10-30-drafts-learn-cross-posts",
    shippedAt: "2026-10-30T07:15:00Z",
    kind: "feature",
    title: "Your cross-post fixes teach the AI drafts too",
    body:
      "When you fix a copied caption on a cross-post before publishing (a name instead of \"He\", a line split in two), the next AI draft in that format now learns from it, the same way it learns from drafts you rewrite.",
    href: "/[brand]/production",
    screen: "drafts:learned-peek",
    audience: { usersOf: ["/[brand]/production", "/[brand]/content/[id]"] },
  },
  {
    id: "2026-10-30-learned-edits-peek",
    shippedAt: "2026-10-30T03:00:00Z",
    kind: "feature",
    title: "See which edits an AI draft learned from",
    body:
      "Above a post's AI draft, a \"Learned from N recent edits\" chip now shows the latest drafts editors rewrote in that format: the AI's version, then what was published. It's how your rewrites shape the next draft.",
    href: "/[brand]/production",
    screen: "drafts:learned-peek",
    audience: { usersOf: ["/[brand]/production", "/[brand]/content/[id]"] },
  },
  {
    id: "2026-10-29-drafts-learn-edits",
    shippedAt: "2026-10-29T22:30:00Z",
    kind: "feature",
    title: "AI drafts learn from your edits",
    body:
      "When you rewrite an AI draft before publishing, the next draft in that format now sees what you changed and does it from the start, so the fixes you keep making by hand should show up less.",
    href: "/[brand]/production",
    screen: "/[brand]/content/[id]",
  },
  {
    id: "2026-10-29-cross-post-clip-caption",
    shippedAt: "2026-10-29T14:20:00Z",
    kind: "fix",
    title: "Cross-posts of a clip start with the clip's caption",
    body:
      "Cross-posting a clip (to TikTok, for example) used to fill the caption with the clip's notes (Source, Timestamp, Angle, Why). It now starts from the caption written on the clip, so there's nothing to delete before you post.",
    href: "/[brand]/production",
    screen: "/[brand]/content/[id]?tab=cross-post",
  },
  {
    id: "2026-10-29-paste-to-publish",
    shippedAt: "2026-10-29T10:00:00Z",
    kind: "feature",
    title: "Paste the live link anywhere to publish",
    body:
      "On a post that's ready to publish, just paste its live link anywhere on the page: the Publish dialog opens with the link filled in, and Enter publishes it. " +
      "No more clicking Publish or Schedule and then the link box first.",
    href: "/[brand]/production",
    screen: "/[brand]/content/[id]",
  },
  {
    id: "2026-10-29-publish-no-duplicates",
    shippedAt: "2026-10-29T01:30:00Z",
    kind: "fix",
    title: "Publishing a link no longer leaves a duplicate post",
    body:
      "When the app had already pulled the live post in from the account, publishing its link used to leave two copies, and its views counted twice. " +
      "Now the copy folds into your post, which keeps its editor, comments and history. A link from another account's post is stopped with a note saying where it lives.",
    href: "/[brand]/production",
    screen: "/[brand]/content/[id]",
  },
  {
    id: "2026-10-28-answer-from-email",
    shippedAt: "2026-10-28T20:00:00Z",
    kind: "feature",
    title: "Answer a review straight from the morning email",
    body:
      "Posts waiting on your review now show how long they've waited in the morning email, with three buttons under each: Approve, Already posted and Not this one. " +
      "Tap one, check the post, and confirm. No digging through the app, and a post you've already posted or don't want stops waiting on you.",
    href: "/my-work/email",
    screen: "/my-work/answer/[id]",
    audience: { flag: "myWorkDigest" },
  },
  {
    id: "2026-10-28-editor-review-notes",
    shippedAt: "2026-10-28T19:00:00Z",
    kind: "feature",
    title: "Review notes show up in the clip editor",
    body:
      "Notes pinned to a moment of a clip now sit as pins on the clip editor's timeline, at the right spot even after you've trimmed. Click one to jump there and mark it done. " +
      "Re-exporting the clip marks the notes left on the old cut done; anyone can reopen one from the post's Activity.",
    screen: "modal:clip-editor",
    audience: { flag: "clipEditor" },
  },
  {
    id: "2026-10-28-resolve-notes",
    shippedAt: "2026-10-28T17:00:00Z",
    kind: "feature",
    title: "Check off review notes when they're handled",
    body:
      "Every comment on a post now has Mark done. Notes pinned to a moment in the video show as \"2 open notes\" next to Activity until someone checks them off, " +
      "so the editor can see what's left to fix and the reviewer can see what's been handled.",
    screen: "comments:resolve",
  },
  {
    id: "2026-10-28-comment-at-playhead",
    shippedAt: "2026-10-28T12:45:00Z",
    kind: "feature",
    title: "Pin a comment to a moment in the video",
    body:
      "On a post's page, play or scrub the video, then click Pin to 0:12 under the comment box before you post. " +
      "Your note shows a 0:12 chip, and clicking it plays the video from that moment, so nobody has to guess what \"near the top\" means.",
    screen: "comments:timecode",
  },
  {
    id: "2026-10-28-edit-clip-chip",
    shippedAt: "2026-10-28T00:15:00Z",
    kind: "feature",
    title: "Edit a rendered clip from its page",
    body:
      "A clip made in the clip editor now shows an Edit clip button at the top of its content page, next to Clip rendered. " +
      "Click it to fix the text or the cut and export again, no need to dig into the status chip.",
    screen: "content:edit-clip",
    audience: { flag: "clipEditor" },
  },
  {
    id: "2026-10-27-production-next-rows",
    shippedAt: "2026-10-27T08:00:00Z",
    kind: "feature",
    title: "The production list marks what's next",
    body:
      "After you publish or send on a post, the production list marks the posts still waiting on you with a green \"Next · Threads\" tag, " +
      "so the same post's other platforms stand out when you head back to the list. Nothing else on the list moves.",
    href: "/[brand]/production",
    screen: "production:next-row",
  },
  {
    id: "2026-10-27-confirm-leave-published",
    shippedAt: "2026-10-27T03:05:00Z",
    kind: "fix",
    title: "A live post asks before it moves back",
    body:
      "Changing the status of a Published post on its page now asks first and names the platform (\"This YouTube post is already Published. Move it back to Review?\"), " +
      "so opening the wrong same-titled cross-post can't quietly unpublish it. Every other status change stays one click.",
    screen: "/[brand]/content/[id]",
  },
  {
    id: "2026-10-26-notification-platform",
    shippedAt: "2026-10-26T23:40:00Z",
    kind: "feature",
    title: "Notifications say which platform the post is for",
    body:
      "When you're assigned or mentioned on a cross-post, the bell now shows its platform before the title (Instagram Reel, TikTok, Threads…), " +
      "so posts with the same title no longer look alike. Open the bell at the top of any page.",
    screen: "notifications:bell",
  },
  {
    id: "2026-10-26-my-work-platform",
    shippedAt: "2026-10-26T18:29:00Z",
    kind: "feature",
    title: "My Work says which platform each post is for",
    body:
      "Cross-posts share their post's title, so every row on My Work now starts with its platform (Instagram Reel, TikTok, YouTube Community…), " +
      "and so does each line of the morning email. Pick the right one without opening it.",
    href: "/my-work",
    screen: "/my-work",
  },
  {
    id: "2026-10-26-my-work-digest-everyone",
    shippedAt: "2026-10-26T17:00:00Z",
    kind: "feature",
    title: "A morning email with what's waiting on you",
    body:
      "Starting tomorrow, on weekday mornings you get one email with how many posts are waiting on you and the five to do first: " +
      "send-backs and new comments at the top. No email on days when nothing is waiting. See it or turn it off from My Work → Morning email.",
    href: "/my-work/email",
    screen: "/my-work/email",
  },
  {
    id: "2026-10-26-next-card-platforms",
    shippedAt: "2026-10-26T14:30:00Z",
    kind: "feature",
    title: "After you publish, pick the next platform right from the card",
    body:
      "Cross-posts of one post all share its title, so the card that pops up after Publish now lists what's left by platform " +
      "(Threads, X, Facebook…). Click the one you're posting next. Up next on the post's page names the platform too.",
    screen: "/[brand]/content/[id]",
  },
  {
    id: "2026-10-26-my-work-waiting",
    shippedAt: "2026-10-26T07:55:00Z",
    kind: "feature",
    title: "My Work shows how long each post has waited",
    body:
      "Your turn and To review now have a Waiting column: how long each post has sat in its status. " +
      "It turns amber after 6 hours and red after a day, and To review puts the longest wait at the top.",
    href: "/my-work",
    screen: "/my-work",
  },
  {
    id: "2026-10-25-publish-link-platform",
    shippedAt: "2026-10-25T01:30:00Z",
    kind: "fix",
    title: "Publish catches a link from the wrong platform",
    body:
      "Paste a TikTok link into an Instagram Reel's Publish box (or any other mix-up) and the post's page now says so " +
      "and keeps Publish off until the link matches, the same check the Publish tab already had. Views keep syncing from the right post.",
    href: "/[brand]/publish",
    screen: "/[brand]/content/[id]",
  },
  {
    id: "2026-10-24-publish-next-card",
    shippedAt: "2026-10-24T18:00:00Z",
    kind: "feature",
    title: "After you publish, the next cross-post is one click away",
    body:
      "Mark a post Published on its page and a card in the corner offers the next post waiting on you, " +
      "starting with the other cross-posts of the same post (or clips of the same video). No trip back to the production list.",
    href: "/my-work",
    screen: "my-work:next-card:same-source",
  },
  {
    id: "2026-10-24-my-work-handed-to-you",
    shippedAt: "2026-10-24T13:45:00Z",
    kind: "feature",
    title: "See who handed you a post",
    body:
      "When someone makes you the editor of a post, its row in My Work now says who and when (\"From Sam · 2h\") " +
      "with a blue dot, until you work on it. New assignments no longer blend in with the rest.",
    href: "/my-work",
    screen: "/my-work",
  },
  {
    id: "2026-10-24-keep-typed-title",
    shippedAt: "2026-10-24T09:30:00Z",
    kind: "fix",
    title: "Your post title stays put when you re-export a clip",
    body:
      "Renamed a clip's post, then exported it again? Before, the title quietly went back to the on-screen hook. " +
      "Now a title you typed stays, and it only follows the hook while you haven't changed it.",
    screen: "modal:clip-editor",
  },
  {
    id: "2026-10-24-approve-after-editor",
    shippedAt: "2026-10-24T05:15:00Z",
    kind: "fix",
    title: "Approve stays one click, even after you set the editor",
    body:
      "Reviewing a post that's already back in its editor's name? The Approve button next to its status no longer " +
      "disappears. It now reads Approve → Ready To Publish and moves it in one click.",
    screen: "/[brand]/content/[id]",
  },
  {
    id: "2026-10-24-my-work-next-card",
    shippedAt: "2026-10-24T00:45:00Z",
    kind: "feature",
    title: "Done with a post? The next one is one click away",
    body:
      "When you approve a post, send it to review or hand it on from its page, a card in the corner shows " +
      "the next post waiting on you. Click Open next instead of going back to a list.",
    screen: "my-work:next-card",
  },
  {
    id: "2026-10-23-derivatives-assign-all",
    shippedAt: "2026-10-23T20:30:00Z",
    kind: "feature",
    title: "Assign a video's new posts all at once",
    body:
      "When a video's Derivatives tab has posts still at Idea, pick one editor at the top and press Assign: " +
      "they all move to Assigned with that editor, without opening each one.",
    screen: "/[brand]/content/[id]?tab=derivatives",
  },
  {
    id: "2026-10-23-my-work-up-next",
    shippedAt: "2026-10-23T16:05:00Z",
    kind: "feature",
    title: "Go straight to the next post waiting on you",
    body:
      "A post's page now shows \"Up next\" after its status: the next post waiting on you, oldest first. " +
      "Finish this one, click it, and you're on the next, without going back to a list.",
    screen: "/[brand]/content/[id]",
  },
  {
    id: "2026-10-23-my-work-digest",
    shippedAt: "2026-10-23T16:00:00Z",
    kind: "feature",
    title: "A morning email with what's waiting on you",
    body:
      "On weekday mornings you get one email with how many posts are waiting on you and the five to do first: " +
      "send-backs and new comments at the top. No email on days when nothing is waiting, and you can turn it off from My Work.",
    href: "/my-work/email",
    screen: "/my-work/email",
    audience: { flag: "myWorkDigest" },
  },
  {
    id: "2026-10-23-my-work-handoff",
    shippedAt: "2026-10-23T11:30:00Z",
    kind: "feature",
    title: "My Work hands the post to the next person",
    body:
      "The buttons on My Work rows now pass the post along too, like the handoff button on a post's page: " +
      "Send to review goes to the brand's reviewer, and Approve or Send back goes to whoever sent it. The name is on the button.",
    href: "/my-work",
    screen: "/my-work",
  },
  {
    id: "2026-10-23-cross-post-paste",
    shippedAt: "2026-10-23T07:15:00Z",
    kind: "feature",
    title: "Paste cross-post links without leaving the video",
    body:
      "On a post's Cross-post tab, every cross-post that's ready to publish now has its own link box. Post it, paste the live " +
      "link, press Enter: it's marked Published and the cursor jumps to the next one, no trip to each post's page.",
    screen: "/[brand]/content/[id]?tab=cross-post",
  },
  {
    id: "2026-10-22-my-work-news",
    shippedAt: "2026-10-22T23:30:00Z",
    kind: "feature",
    title: "See new comments and send-backs right in My Work",
    body:
      "Each post in My Work now shows the latest comment someone left on it, and \"Sent back by (name)\" when a reviewer " +
      "returned it. A dot marks what's new since you last worked on it, so you can see what needs you without opening every post.",
    href: "/my-work",
    screen: "/my-work",
  },
  {
    id: "2026-10-22-handoff-button",
    shippedAt: "2026-10-22T19:00:00Z",
    kind: "feature",
    title: "Hand a post to your reviewer in one click",
    body:
      "On a post's page, next to its status, a new button does both steps at once: \"Send to review → (name)\" moves your " +
      "post to Review and makes your brand's reviewer its editor. When you review, \"Approve → back to (name)\" marks it Ready To Publish and hands it back.",
    screen: "/[brand]/content/[id]",
  },
  {
    id: "2026-10-22-my-work-row-actions",
    shippedAt: "2026-10-22T14:00:00Z",
    kind: "feature",
    title: "Approve, send back or send to review right from My Work",
    body:
      "Each post in My Work now has its next step as a button: Send to review on your assigned posts, Approve or " +
      "Send back on posts to review (add a note and it lands as a comment for the editor). Or use the keys: j/k to move, r, a, b to act.",
    href: "/my-work",
    screen: "/my-work",
  },
  {
    id: "2026-10-22-my-work-waiting",
    shippedAt: "2026-10-22T09:39:00Z",
    kind: "feature",
    title: "My Work: everything waiting on you, one click away",
    body:
      "The new My Work button at the top of every page shows how many posts are waiting on you: ones assigned to you " +
      "to edit or post, plus a new To review list with the posts in Review on the brands you approve, oldest first.",
    href: "/my-work",
    screen: "/my-work",
  },
  {
    id: "2026-10-22-clip-editor-next-idea",
    shippedAt: "2026-10-22T05:30:00Z",
    kind: "feature",
    title: "Flip through clip ideas without leaving the editor",
    body:
      "Open a clip idea from the Queue and use the arrows next to \"2 of 12\" at the top of the editor to go to " +
      "the previous or next idea (or press [ and ]). No more closing and reopening to compare ideas; your edits still save as you go.",
    href: "/[brand]/queue",
    screen: "modal:clip-editor",
    audience: { flag: "clipEditor" },
  },
  {
    id: "2026-10-22-publish-way-in",
    shippedAt: "2026-10-22T00:54:00Z",
    kind: "feature",
    title: "Just cross-posted? Paste every link on one screen",
    body:
      "After you cross-post a video, its Cross-post tab shows how many posts are ready, with an Open Publish tab " +
      "button. The Publish tab opens with that video's posts on top and the cursor in the first link box: paste, " +
      "Enter, next. The Publish dialog on a post points there too when its sibling posts are waiting.",
    href: "/[brand]/publish",
    screen: "publish:way-in:cross-post-tab",
  },
  {
    id: "2026-10-21-publish-grouped-live",
    shippedAt: "2026-10-21T23:30:00Z",
    kind: "feature",
    title: "Publish: grouped by video, caption copy, live posts spotted",
    body:
      "On the Publish tab, posts now sit under the video they came from, so you can post one video out to every " +
      "platform in one go. Each post has Copy caption and Download media buttons. If a post is already live, " +
      "Hub & Spoke finds it and asks \"That's it?\": one click marks it Published, nothing to paste. " +
      "The Publish tab also shows how many posts are waiting.",
    href: "/[brand]/publish",
    screen: "/[brand]/publish",
  },
  {
    id: "2026-10-21-publish-screen",
    shippedAt: "2026-10-21T20:36:42Z",
    kind: "feature",
    title: "Publish: paste the link, press Enter, next",
    body:
      "The new Publish tab lists every post that's Ready To Publish. Post it, paste the live link on its row " +
      "and press Enter: it's marked Published and you jump to the next one, no need to open each post. " +
      "A link from the wrong platform gets flagged before it's saved.",
    href: "/[brand]/publish",
    screen: "/[brand]/publish",
  },
  {
    id: "2026-10-21-whats-new",
    shippedAt: "2026-10-21T20:00:00Z",
    kind: "feature",
    title: "New improvements, every few days",
    body:
      "Hub & Spoke now ships improvements regularly, shaped by how the team actually uses it. " +
      "When something new lands you'll see it here once. The full list is under your name → What's new.",
  },
];
