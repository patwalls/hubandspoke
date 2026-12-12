# Backend Automation

Source of truth for everything that runs in the background: cron sweeps,
per-item worker tasks, on-demand jobs, and the rules they obey. When you
add or change anything in `src/jobs/` or `src/lib/services/`, update the
matching section here in the same PR.

If you're new to this codebase, read in this order:
1. [At-a-glance graph](#at-a-glance-graph) — what runs when, what triggers what
2. The [lifecycle views](#post-lifecycle) — what happens to a post / account / transcript end-to-end
3. The [operational rules](#operational-rules) — the implicit invariants every task obeys

---

## At-a-glance graph

```
CRON ENTRIES (src/jobs/crontab.ts, UTC)
  * * * * *  worker-heartbeat     → (priority -10) bumps worker_heartbeat.last_seen_at. Read by GET /api/health/worker to detect silent worker wedges.
  * * * * *  webhook-dispatch-sweep → diffs production_items / transcripts against api_webhook_item_state → webhook-deliver (per subscription × event). Two indexed scans when idle. jobKey + preserve_run_at so a slow minute never stacks.
  *:00  performance-decay         → SC API. Writes views/likes/comments. Decay-tier-gated.
  *:15  threshold-monitor-sweep   → in-place scan. Auto-creates repurposed Idea items when views cross format thresholds.
  *:20  enrichment-sweep          → fan-out → enrich-item (per item) → maybe transcribe-whisper
  *:30  notion-sync               → Notion API ⇄ productionItems (YouTube long-form authoritative). NO LONGER writes clicks/leads/sales (sales removed; clicks/leads owned by sync-link-metrics).
  */30  sync-link-metrics         → go.starterstory.com short_links API → productionItems.clicks/leads (the go links are the source of truth for clicks + leads)
  */6h:20 sprout-metrics-sync      → Sprout Social API (DARK until SPROUT_METRICS_ENABLED) → links accounts.sprout_customer_profile_id, then real views on LinkedIn/FB/IG-feed/Threads (views_source='sprout') + reach/shares on all matched posts
  *:40  hook-extract-sweep        → fan-out → extract-hook (per item, claude-haiku-5-5)
  *:50  hook-fallback-sweep       → fan-out → hook-fallback (per item, no LLM)
  */20  youtube-download-sweep    → fan-out → youtube-download → transcribe-whisper → diarize-transcript (speaker detection; ≥2-min Whisper transcripts, own serialized queue)
  */30  account-content-sync-sweep → fan-out → account-content-sync (per active SC account, latest mode)
  */10  schedule-reconcile-sweep  → targeted account-content-sync (accounts w/ pending Scheduled items) + runScheduleReconcile() → auto-merge / suggest / needs-attention (date-known items only)
  :50   schedule-nodate-sweep     → same as above but for scheduledNoDate=true items; 60-min cadence, 14-day give-up window
  */5   typefully-sweep           → X/LinkedIn posts handed in with a Typefully draft link in a comment → follow that draft; Ready To Publish X/LinkedIn posts on Typefully-linked accounts → typefully-create-draft (per post); drafts not yet live here → read from Typefully, published → mark Published with the live link; posts published by hand / killed / deleted that still have a draft → delete the draft (unless Typefully posted it)
  :25   publish-live-sweep        → runReadyToPublishReconcile(): Ready To Publish items vs sync-discovered posts since they went ready → auto-merge / Publish-screen suggestion (no syncing of its own)
  :20   newsletter-send-sweep     → reads each pushed newsletter's email state (HubSpot / beehiiv; free, no stats): Ready To Publish → Scheduled when scheduled there; safety net for the per-edition newsletter-send-check (~10 min after its send time → Published)
  15:00 evergreen-scan            → AI classifier + Idea-queue refill
  (per-post) capture-velocity-snapshot → scheduled at publish+{15m,30m,1h,2h,4h,8h,24h,48h} per item; writes one view_snapshots row each
  (live)     cross-post candidate queue → GET /api/cross-post-queue, no scheduled job — runs on every page load of /[brand]/queue Cross-post tab
  Mon 17:00  account-refresh-sweep → fan-out → account-refresh (per account)
  13:00      daily-scorecard-email → HubSpot SMTP (per opted-in user). 9am EDT / 8am EST in winter.
  Mon–Fri 12:00 my-work-digest     → HubSpot SMTP: My Work morning email per flagged, opted-in person with something waiting
  */15 min   sc-credits-watch       → email Pat + Sam when SC returns HTTP 402 (deduped 4h)
  */15 min   descript-credits-watch → email Pat + Sam when Descript jobs hit "Insufficient AI credits" (deduped 4h)
  *:45       yt-archive-watch       → Sentry issue + email Pat + Sam when YouTube items sit unarchived >12h (home-machine cron down; email deduped 6h)
  15:30 UTC  clip-idea-drought-watch → Sentry warning + email Pat + Sam when a freshly-published, transcribed, sectioned video routes to a clippable format but produced 0 clip ideas (deduped per pillar+format, never repeats)
  Mon 11:00  idea-auto-close        → close clip-idea Idea rows nobody touched in 60 days (Killed + `killed` event `bulk: "auto-close"`, `run: <date>`; one tx per brand); Undo per run on the queue's History tab. Off: IDEA_AUTO_CLOSE=off
  14:00 UTC  format-editor-rules    → Haiku (~10 calls/week): per format with ≥ 4 draft → published rewrites in 60d and rules older than 6.5 days, write 3–5 "what editors keep changing" rules to formats.editor_rules (shown on the format page; people add them to the Skill)
  */3h :40   winner-notes           → Haiku (one call per NEW winner, ≤ 20 per brand): for each of the week's posts that beat their usual (strip + post page) with no note, write one "why it won" sentence (winner vs. the account's 5 posts nearest its median) to production_items.win_note
  Mon 13:00  winners-email          → every active user who hasn't turned it off (/winners-email): last week's strip winners (with win_note) + top formats from the 4-week scoreboard + quiet channels (30 d, mostly no likes), every enabled brand; no winners → no email
  (home Mac, hourly) yt-archive launchd cron → archive-yt-local.ts: yt-dlp → prod S3 + prod DB. NOT on the worker dyno — see home-machine/yt-archive/. Runs `--brands=auto` (2026-08-20): brand list resolved from the DB each run = every brand with an active YouTube account, so onboarding a brand in the settings UI is enough
  (home Mac, hourly) H&S OPS LOOP — `/go` (usually via `cx hubandspoke --go`) runs
    `.claude/commands/lap.md` on repeat through the shared fresh-context runner
    (~/.claude/loop-runner.sh, one cold `claude -p "/lap"` per tick, default 1h, model
    pinned to opus via .claude/settings.json). Supervised by the launchd agent
    com.hubandspoke.ops-loop-recovery (every 15m, home-machine/ops-loop-recovery.sh) —
    survives reboots; pause > recovery, always.
    Each lap: web+worker liveness → Sentry (pat-walls) → Heroku dynos/releases/memory +
    router request times → ONE db sweep (queue fatness, _private_tasks tripwire, cron
    last-fired liveness, stuck Descript renders, event storms, sync_log errors,
    exhausted YT downloads, db size/connections) → this-Mac checks (yt-archive exit,
    disk, swap, recovery agent loaded). Thresholds table lives in lap.md.
    SELF-HEALS: documented runbook ops freely (dyno restart, yt-archive kickstart,
    stale-lock clears, keyed Descript re-poll, cron catch-up tick, queue-corruption
    runbook) and small evidence-backed code fixes — ≤~60 lines, tests must pass, at most
    ONE push per lap, recurrence after a push escalates instead of retrying. Everything
    else → Sentry event (fingerprint hubandspoke-health-loop) +
    ~/.claude/hubandspoke-health.log. Stop: kill $(cat .loop.pid); /pause-loops stops all.

USER / API ENTRY POINTS
  POST /api/accounts/[id]/refresh?mode=async              → account-refresh
  POST /api/accounts/[id]/sync-content?mode=latest|backfill → account-content-sync
  POST /api/accounts (new account row)                    → account-content-sync (backfill) + account-refresh
  POST /api/production-items/[id]/transcript/fetch        → transcribe-whisper
  POST /api/uploads/confirm                               → transcribe-whisper
  POST /api/production-items/[id]/repurpose               → draft-algorithm-run (auto-fire after insert)
  POST /api/formats/build-skill                           → (no job) buildFormatSkill (src/lib/services/build-format-skill.ts): one Haiku call per "Build with AI" click on the format Skill box — plain-question answers + optional screenshots + the current Skill → a plain-sentence Skill (no markdown) + suggested name. Returns text only (plus, for clip formats built from example screenshots, a `look` suggestion the dialog turns into the format's clip look); nothing is saved until the operator saves the format. Fail-soft: 400 with nothing to go on, 502 on LLM error. **From past posts (2026-12-09, format-opens-its-queue M4):** with `fromPosts: { postTypes, accountIds }` the route reads up to 12 of the brand's published posts on that channel itself (`loadPastPosts`, `src/lib/formats/load-past-posts.ts` — the format's own posts first, then by views; the whole brand when its accounts have < 3; rules in `past-posts.ts`) and hands them to the same call as the brief (captions trimmed to 700 chars); 400 when fewer than 3. `GET /api/formats/past-posts` serves the same list for the panel's preview.
  POST /api/production-items/[id]/cross-post              → regenerate-cta-for-item (auto-fire after seed, CTA-capable targets only: x/linkedin/youtube_community/threads; a brand with no CTA offer set up is a `no_cta_offer` skip, not an error). Caption is NOT auto-rewritten — seedRepostContent seeds the source caption verbatim (generatedBy:"copy:source"); draft-algorithm-run is intentionally NOT enqueued. Source body is run through stripDateOpenerWithLLM (claude-haiku-5-5, fail-soft) before seedRepostContent — strips stale "X years ago today:" leads on aged sources. Since 2026-11-12 the model only names the opener line (a few output tokens; `removeOpenerLine` cuts it, and a line the body doesn't start with changes nothing), answers are remembered per body in an in-process LRU (200) so the 2nd–4th cross-post of the same source skips the call, and the route starts the call before the duplicate/format/editor lookups so they overlap. Since 2026-11-18 the call is bounded for every caller (cross-post, repost, the draft-algorithm re-seed): a caption with no line break after its first line skips the model (no standalone opener line can exist), parallel POSTs for one caption share one in-flight call, and the call has a 4 s timeout with `maxRetries: 0` — a slow or overloaded model passes the caption through unchanged (the click used to wait out the SDK's default timeout and retries; POST /cross-post p50 ≈ 1.3 s, p95 in the 14 s bucket).
  POST /api/production-items/[id]/cross-post-prepare      → (no job) source enrichment warm-up via prepareCrossPostSource (src/lib/services/cross-post-source.ts → pure src/lib/cross-post-source-preparer.ts). The triage dialog fires it once per candidate when the first target is ticked (not on open, so dismissed candidates spend no enrichment credits). Same rules the cross-post POST used inline: enrich when never enriched, or force a withMedia re-enrich for a video post with no archived video / carousel / clean original. In-process dedupe per source (web is one dyno): the warm-up and every parallel cross-post POST for that source join ONE run, reused for 60 s — before 2026-11-15 each parallel POST forced its own media download (N credit charges; the route's ~14 s p95). Enrichment errors are logged and fail-soft; the POST's readiness gate still decides.
  POST /api/production-items/[id]/cross-post  manual=true → (no job — operator opted to bypass gate + automation; row created for manual upload)
  POST /api/production-items/[id]/cross-post              → (no job) forkEditorStateForCrossPost (src/lib/services/cross-post-editor-fork.ts). After the create tx, for CROSS_POST_SEEDED_TARGETS only, copies the source's in-app editor state onto the cross-post so it opens the SAME design/clip in the editor — but as its OWN rows (fork-on-edit: editing/re-exporting the cross-post never mutates the source). Design: copies design_docs + latest done design_renders (same slide S3 keys). Clip: forks a clip_ideas row (status "assigned", acceptedProductionItemId=crossPost — kept out of triage) + its clip_edits + a done clip_renders (same mp4 key), and stamps productionItems.sourceClipIdeaId. Only fires when the source's latest render is `done`. Runs in its own tx, best-effort (failure logged, never rolls back the cross-post). No re-render, no LLM, no Underlord/Descript — pure row copy.
  POST /api/production-items/[id]/repost                  → (no Underlord job — see "Underlord usage tracking" below. Row inherits source media via seedRepostContent.) Source body is run through stripDateOpenerWithLLM (Haiku, fail-soft) before seedRepostContent — strips stale "X years ago today:" leads on repost-of-repost.
  # Clean-original media (2026-06-26): seedRepostContent + both repost/cross-post routes now call
  #   resolveCleanSourceMedia(sourceId) (src/lib/services/clean-media-resolver.ts) FIRST. It walks
  #   lineage (reposted_from_item_id → pillar_content_item_id, depth-bounded, cycle-safe) to the
  #   nearest ALREADY-SAVED clean media (Descript export / manual upload; skips tiktok_dirty
  #   downloads classified via production_item_media.source_url). When found: seed those rows
  #   (shared keys) and SKIP the withMedia:true watermark download (enrichSingleItem). When none:
  #   today's behavior (mirror source rows, mediaProvenance='watermark_fallback'). No Descript
  #   re-render — archived media only. Manual escape hatch: POST .../original-media (swap) +
  #   GET .../original-media (download).
  # Removed 2026-05-18: cross-post + repost used to enqueue
  # `descript-derivative-create`, which fires Underlord ($3.50/call) to
  # duplicate the source composition. Burned $35 in 30 min from a short
  # test session. Policy now: Underlord only fires on explicit clip-idea
  # promote buttons (see /api/clip-ideas/[id]/create-in-descript*).
  POST /api/descript/clip-out                             → descript-clip-resolve  (format-detail quick-clip only as of 2026-05-02)
  POST /api/clip-ideas/[id]/triage (action=assign)        → draft-algorithm-run (auto-fire after promote)
  POST /api/clip-ideas/[id]/create-in-descript            → descript-clip-resolve + draft-algorithm-run (auto-fire)  [UI: Underlord Edit — REMOVED from UI 2026-08-27; route + backend retained]
  POST /api/clip-ideas/[id]/create-in-descript-precise    → clip-idea-precise-cut + draft-algorithm-run (auto-fire)  [UI: Precise Cut + Layout Pack (?ai=1, applies pack); ?buffered=1 → Buffered Cut (No Underlord), ±60s padding, plain trim, NO layout pack. Service forces applyLayoutPack=false when buffered.]
  POST /api/clip-ideas/[id]/create-in-descript-full       → descript-clip-resolve (importMode=true on cold path) + draft-algorithm-run (auto-fire)  [UI: Full Video]
  GET  /api/clip-ideas/[id]/editor                        → draft-algorithm-run (jobKey draft-algorithm-run:<itemId>; only when the idea's queue item has no written caption)  [UI: opening the in-app clip editor — flag `clipEditor`. The Post tab shows/edits the result; see post-draft.ts. Since 2026-12-02 (watch-the-moment M4) opening writes NO clip_edits row: the first PUT creates it as revision 2 (`saveClipEdit`), so an open-and-close leaves nothing; a clip_edits row now always means a save]
  POST /api/clip-ideas/[id]/editor/titles                 → no task; one Haiku call in the request (~2–4 s) when the idea has an on_screen_title and no title_options yet, stored on clip_ideas.title_options  [UI: the clip editor's "Other titles", asked once on open for ideas written before hook-v9. titles-learn M3]
  POST /api/clip-ideas/[id]/editor/export                 → clip-render (queue `media-heavy`, jobKey clip-render:<editId>) + draft-algorithm-run (first export only — a safety net; normally a no-op because the open-time run above already wrote the post)  [UI: in-app clip editor "Export clip" — flag `clipEditor`, NO Descript involved]
  POST /api/production-items/[id]/design/export           → design-render (queue `media-heavy`, jobKey design-render:<docId>)  [UI: in-app design editor "Export post" — flag `designEditor`, NO Canva involved]
  POST /api/design/from-candidate, GET …/design, POST …/design/frames → design-frames (queue `media-heavy`)  [cover-photo filmstrip + Haiku pick; never edits the doc]
  GET  /api/production-items/[id]/design (first open, no design_docs row yet) → design-draft (default queue, jobKey design-draft:<itemId>, unsafe_dedupe, maxAttempts 3)  [the AI first draft; the route answers 202 { drafting: true } and the editor polls every 2s]
  POST /api/production-items/[id]/design/photos { scan: true } → design-screens (queue `media-heavy`, jobKey design-screens:<sourceId>, maxAttempts 2)  [UI: design editor picture panel "Find revenue screens in the video"; Haiku flags dashboards/charts → design_photos kind screen]
  POST /api/production-items/[id]/design/enhance { src, blur } → design-enhance (default queue, jobKey design-enhance:<sourceId>:<hash of picture+mode>, replace, maxAttempts 2)  [UI: design editor picture panel "Enhance with AI" → Enhance / Enhance + blur background; gpt-image-2 upscale → design_photos kind enhanced; the editor polls GET …/design/enhance every 3s and swaps it in]
  POST /api/production-items/[id]/design/hero             → (no job) buildHeroCoverForItem: one Opus fill of the hero cover page; the cutout is made by the browser (cutout-client.ts: BiRefNet via POST /api/design/cutout → hs-cutout Cloudflare Worker, ISNet in-browser fallback) and uploaded to …/design/upload
  POST /api/clip-ideas/[id]/editor/stitch                 → clip-section-stitch (default queue, jobKey clip-section-stitch:<sectionId>, maxAttempts 3)  [UI: clip editor opened on an idea whose section predates section-v2 — flag `clipEditor`; Haiku finds its "Lines to stitch in" once, stored on the section]
  POST /api/design/styles { productionItemId }            → design-style-extract (default queue, jobKey design-style-extract:<styleId>, maxAttempts 2)  [UI: design editor "Cover styles" gallery — flag `designEditor`; Opus reads a PUBLISHED cover into a one-page template, once per source post; POST …/design/style then fills it for the open post in the request, like the hero cover]
  POST /api/formats/[id]/design-template/import           → design-template-import (default queue, maxAttempts 2)  [UI: format page "Import from PDF" — flag `designEditor`; Opus reads the PDF into a template draft; never writes formats.design_template]
  POST /api/newsletter-drafts { formatId, days, notes }   → newsletter-draft (default queue, jobKey newsletter-draft:<draftId>, maxAttempts 2)  [UI: /<brand>/newsletters "Draft newsletter" — flag `newsletterDrafter`; Opus agent loop, writes `newsletter_drafts`, never production_items]
  POST /api/newsletter-drafts/[id]/draft { notes?, sourceItemId? } → newsletter-draft (jobKey newsletter-draft:<id>, maxAttempts 2)  [UI: the queue's "Start newsletter" dialog (pillar + angle, via `startEditionDraft`), Draft this issue on the board, Redraft, Try again]
  POST /api/production-items/[id]/suggested-dm-destination/warm → dm-suggestion-warm (default queue, jobKey dm-suggestion-warm:<itemId>, maxAttempts 2)  [UI: the post page, on open, for an Instagram post with no DM keyword (editors only); the CTA picker's fast tier picks the Attach-DM-keyword dialog's suggested link once and stores it in `dm_destination_suggestions` keyed by a hash of caption/title/format/utm (7-day max age), so the dialog's GET …/suggested-dm-destination answers at once; nothing queued when a matching row exists. Idempotent]
  POST /api/production-items/[id]/comments, PATCH /api/comments/[id] → comment-title-check (default queue, jobKey comment-title-check:<commentId>, maxAttempts 3)  [only when the post has a clip_renders row (an in-app editor clip); Haiku reads whether the comment asks for a new on-screen title and stores the exact words on `content_comments.requested_title`; cached by `title_checked_at`, which an edit clears unless the title was already used. Idempotent. titles-learn M2]
  POST /api/formats/suggestions { brand }                 → format-suggest-brand (default queue, jobKey format-suggest:<brand>, maxAttempts 2)  [UI: Formats page "Suggest formats" (editors only), on open when posts are unsorted; sorts the brand's published posts with no format (90-day window, newest 400) into its formats — rules first, then Haiku in batches of 25 (3 at a time), one retry pass for posts a batch skipped — and stores each pick in `format_suggestions` (null = none fits). Idempotent: a post with a current row (same `formats_key`) is skipped. See "Suggested formats in bulk" below]
  POST /api/newsletter-drafts/[id]/sections/[key]/regenerate { instruction } → newsletter-section-regenerate (jobKey newsletter-section:<id>:<key>, maxAttempts 1)  [UI: a section's Revise / Regenerate in the newsletter editor]
  POST /api/newsletter-drafts/[id]/revise { note }         → newsletter-revise (jobKey newsletter-revise:<id>, maxAttempts 1, 10s start delay) → newsletter-section-regenerate per touched section  [UI: the editor header's Revise]
  POST /api/newsletter-drafts/[id]/hubspot                → hubspot-newsletter-create-draft (default queue, jobKey hubspot-newsletter-create-draft:<draftId>, maxAttempts 1)  [UI: "Create HubSpot draft" — clones a portal-53 template email; never sends/schedules]
  POST /api/newsletter-drafts/[id]/hubspot/update         → hubspot-newsletter-update-draft (default queue, jobKey hubspot-newsletter-update-draft:<draftId>, maxAttempts 1)  [UI: "Update in HubSpot" — refills the pushed draft email; refuses scheduled/sent; never sends/schedules]
  POST /api/production-items (new row w/ link, no inline metrics) → refresh-item-metrics
  PUT  /api/production-items (→ Published w/ link, or link added on Published) → refresh-item-metrics
  POST /api/production-items, /comments, /clip-ideas/triage  → notification-send
  POST /api/queue/refill-reposts (admin-only)             → evergreen-scan (manual trigger from /queue/repost)
  POST /api/production-items/[id]/repost                  → (no job — verbatim seed kept; algorithm doesn't run on repost)
  POST /api/production-items/[id]/draft                   → (synchronous; no job — manual Draft Algorithm trigger)

AUTO-CHAINS (one task enqueues another)
  enrich-item        ── if updates.mediaS3Key set ─→ transcribe-whisper
  youtube-download   ── on success ────────────────→ transcribe-whisper
  archive-yt-local.ts (script)         ── on S3 upload ─→ transcribe-whisper
  backfill-instagram-bodies.mjs (script) ── on S3 upload ─→ transcribe-whisper
  transcribe-whisper ── fresh yt_long originals routed to a clippable format from THEIR account ─→ generate-clip-ideas (per matching clippable format; gates + account-aware routing in clip-ideas-auto.ts)
  enqueueNotification() ───────────────────────────→ notification-send

CONTENT VERSIONING (2026-05-13)
  Every state-changing write to tracked content (production_items field,
  content_drafts.content, production_item_media row) calls
  `recordContentChanges()` in `src/lib/services/content-revisions.ts`
  inside the same transaction as the mutating write. Emits one
  `content_changed` row to `content_events` per moved field/media. The
  payload's `source` discriminator (user / algorithm / tool / sync /
  import / api) drives the activity-feed renderer's badge + filter. No
  separate versions table — content_events IS the audit trail. The
  draft-edit path additionally clones content_drafts on every commit so
  the full prior text is recoverable from the version chain.

  Instrumented write sites:
    PUT /api/production-items                       → user
    PUT /api/production-items/[id]/drafts/[draftId] → user (clone-on-write)
    POST /api/production-items/[id]/draft (regen)   → user (when body.userInitiated=true, e.g. Redraft button), else algorithm:draft-algorithm. User-attributed changes show in the default activity feed; algorithm-attributed go behind "Show system changes" so auto-fires from cross-post/repurpose don't clutter the timeline.
    POST/DELETE /api/production-items/[id]/media    → user
    (historical rows may carry tool:canva — the Canva integration was removed 2026-10-03)
    descript-publish-and-archive task               → algorithm:slice-algorithm
    enrichment orchestrator                         → algorithm:enrichment
    hook-extract orchestrator                       → algorithm:hook-extractor
    vision-extract                                  → algorithm:vision-extractor
    repost-seed (also used by cross-post route)     → import
```

All cron entries are graphile-worker crontab — no Heroku Scheduler. Worker
dyno picks up new schedules on release-phase restart.

---

## Spec format

For each task below: **Trigger · Files · Inputs · Outputs · Downstream · Rules**.

---

## Cron sweeps

### `performance-decay` — refresh metrics
- **Trigger:** cron `0 * * * *` (every hour at :00), on graphile queue `performance-decay` — runs are serialized so a retried run and the next hour's never hold both worker slots at once (that starved `worker-heartbeat` and paged on 2026-10-21; see the comment in `src/jobs/crontab.ts`)
- **Files:** `src/jobs/tasks/scheduled.ts:41`, `src/lib/services/performance-decay.ts`, `src/app/api/cron/performance-sync/route.ts`
- **Inputs:** every published `productionItems` row with a `publishedDate`
- **Outputs:** `productionItems.views`, `likes`, `comments`, `clicks`, `leads`, `salesNum`, `salesAmount`, `lastPerformanceSyncAt`. Calls Scrape Creators (~1 credit/item/platform) for social platforms. Newsletters have no metrics source (Klaviyo cancelled 2026-10).
- **Downstream:** none
- **Rules:**
  - Decay tier gates frequency: fresh (< 24h) every hour, archived (180d+) ~monthly
  - Skips items with no `publishedDate`
  - View estimator (`view-estimator.ts`) fills `views` from `likes` when SC returns incomplete data. Per-post-type multipliers: `linkedin` 163×, `threads` 150×, `youtube_community` 194×, `instagram_post` 137×, `facebook_post` 165×. `facebook_post` was added 2026-09-29 because SC's `/facebook/profile/posts` returns no view count for any FB post (photo or video) — reactions are the only anchor, so FB views are always estimated (weak signal: ~±47% per-post, undercounts breakouts). Existing rows backfilled via `scripts/backfill-facebook-views.mjs`.
  - **Pulse-first (DARK as of 2026-07-13):** the seven single-URL fetchers are consumed via `src/lib/services/metrics-provider.ts`, which — when `PULSE_METRICS_ENABLED=1` — tries Pulse (`pulse.walls.sh`, Pat's residential-IP metrics API, free per call) before ScrapeCreators and falls back to SC on any failure or unusable answer. Flag unset (the default) → straight delegation to `sc-fetchers.ts`, exactly the pre-2026-07 behavior. Pulse-estimated views are dropped in mapping (the hub's own `view-estimator` governs). `RefreshItemResult.creditsUsed` is 0 for Pulse-served answers, 1 for SC-served, and `RefreshItemResult.source` says which provider answered — every provider-backed refresh is logged to `sc_call_log` (Pulse rows land as credits=0 tagged `via pulse` in notes, so the provider mix is queryable;). Env at cutover: `PULSE_METRICS_ENABLED=1`, optional `PULSE_API_URL` / `PULSE_API_TOKEN` / `PULSE_TIMEOUT_MS`. Files: `src/lib/services/pulse-client.ts`, `src/lib/services/metrics-provider.ts`.
  - **Sprout-sourced views win (2026-11-19):** rows with `views_source='sprout'` (see `sprout-metrics-sync` below) keep their views when an estimate path runs — every estimate write goes through `viewsPatch` (`src/lib/services/views-source.ts`), a SQL `CASE` on the row's own `views_source`. Likes/comments from SC still update; real SC view counts (reels, TikTok, YouTube, X) are unaffected.

### `sprout-metrics-sync` — Sprout Social → real views / reach / shares (DARK as of 2026-11-19)
- **Trigger:** cron `20 */6 * * *` (every 6h at :20) on graphile queue `sprout-metrics`; manual `GET /api/cron/tick?name=sprout-metrics-sync`. No-op (logs "skipped") unless `SPROUT_METRICS_ENABLED=1` **and** `SPROUT_SOCIAL_API_KEY` are set.
- **Files:** `src/jobs/tasks/scheduled.ts` (`sproutMetricsSyncTask`), `src/lib/services/sprout-metrics-sync.ts`, `src/lib/services/sprout-client.ts`, `src/lib/services/views-source.ts`; review script `scripts/sprout-link-profiles.ts` (dry run by default; `--apply`, `--apply --sync`).
- **Inputs:** Sprout Social public API (HubSpot All Accounts org, `SPROUT_CUSTOMER_ID` default `1647908`): `GET /metadata/customer` (connected profiles) and `POST /analytics/posts` (lifetime post metrics, last 180 days, ≤100 profiles per request, paged, calls paced ≥1.1s apart — Sprout allows ~60/min, 250k/month). Read-only; no per-call cost.
- **Outputs:**
  1. `accounts.sprout_customer_profile_id` — linked each run for profiles not yet linked: by handle (`native_name`), then native id (`accounts.external_id`), then post overlap (the profile's last-30-day post ids all belong to one H&S account — how YouTube channels link, since Sprout names them by display name). X is never linked: Sprout does return X impressions (checked 2026-11-30), but they're the same public count SC already supplies, so v1 skips it. Profiles H&S doesn't track (core HubSpot, INBOUND/UNBOUND, regional pages) stay unmatched.
  2. `productionItems` — on **estimated post types** (`linkedin`, `facebook_post`, `instagram_post`, `threads`, `youtube_community`): `views` = Sprout impressions, `views_estimated=false`, `views_source='sprout'`, `likes`, `comments`, `lastPerformanceSyncAt`. On **every** matched post: `reach` (`impressions_unique`) and `shares`. Only changed rows are written.
  3. `sync_logs` row (`sync_type='sprout-metrics'`, `items_fetched` = Sprout posts, `items_updated`); the task log line has matched/unmatched/linked counts.
- **Unauthorized profiles (2026-12-10):** Sprout 403s a whole `/analytics/posts` request ("Unauthorized customer profile IDs in request: [a, b]") when any one profile in it is no longer covered by the API token. `fetchSkippingUnauthorized` drops the named ids, retries the rest of the batch once, and lists them as `unauthorizedProfiles` in the task log line; those accounts keep their last numbers until the profile is reconnected in Sprout (or its `sprout_customer_profile_id` cleared). Any other error still fails the run.
- **Matching:** within the linked account, on `platform_content_id` — falling back to the id parsed from `published_link` for pasted-link rows that never got one (most `@starter_story` IG items). IG uses the URL shortcode (Sprout's guid is a numeric media id); TikTok/YouTube use the guid id; Facebook uses the post half of `p:<page>_<post>`. **LinkedIn can't match on id** — Sprout returns the share/ugcPost URN, H&S stores the activity id — so it matches when the activity id's embedded snowflake timestamp is within ±2s of Sprout's `created_time`, and only if exactly one item qualifies.
- **Downstream:** SC estimate paths (`performance-decay`, `account-content-sync`) skip views on `views_source='sprout'` rows via `viewsPatch`. Content page shows "Impressions via Sprout · N reached" and shares.
- **Rules:**
  - Sprout never claims views on reels / TikTok / YouTube / X — SC's public counts are real there and refresh hourly on fresh posts; Sprout only adds reach + shares.
  - A manual likes edit on a Sprout-sourced post re-estimates until the next Sprout run rewrites the real number.
  - First local run (2026-11-19, pulled DB): 24 profiles linked, 2,564 Sprout posts, 1,841 matched. Real ÷ estimate medians: LinkedIn 0.63×, IG feed 0.76×, Facebook 1.95×.
  - Cutover: set `SPROUT_METRICS_ENABLED=1` (key already in config). Optional review first: `heroku run --app hubandspoke npx tsx scripts/sprout-link-profiles.ts`.

### `threshold-monitor-sweep` — auto-create repurposed items
- **Trigger:** cron `15 * * * *` (every hour at :15)
- **Files:** `src/jobs/tasks/threshold-monitor-sweep.ts`
- **Inputs:** every published `productionItems` row with `views > 0` and a non-null `account_id`; `format_trigger_sources` joined with `formats` (the account→target-format routing table); existing `repurposeTriggers` (for dedup)
- **Outputs:** new `productionItems` rows with `sourceType='repurposed'`, `pillarContentItemId=parent.id`, `status='Idea'` (inherits title + thumbnail from parent; **brand comes from the target format**, not the parent — since 2026-10-23, because trigger sources can span a brand family, e.g. a Skill Leap video feeding Futurepedia's `Full Video on X`, and format lookups key on `(brand, name)`); paired `repurposeTriggers` row (targetFormatId, viewsAtTrigger; sourceFormatId=null under the new routing model)
- **Downstream:** `draft-algorithm-run` enqueued for each created row so the editor lands on a populated form (skipped internally for unsupported post types or when the pillar has no transcript yet). Otherwise the new `Idea` row enters the normal post lifecycle and may itself be picked up by enrichment / metrics / hook sweeps once published.
- **Two-path routing model (2026-08-18):** routing is account-based, not format-based. Two separate queries populate the same `sourceAccountId → [target formats]` map:
  1. **Root formats** (`parentFormatId IS NULL`): use `format_trigger_sources`. Any published item from a configured source account is eligible — no `post_type` constraint applied.
  2. **Derivative formats** (`parentFormatId IS NOT NULL`): use the **direct parent format's `format_channels`** exclusively. A production item is eligible only if BOTH its `accountId` and `postType` match a `format_channels` row on the parent. `format_trigger_sources` entries for derivative formats are completely ignored — they cannot broaden the eligible source accounts. This means a Short from @MATGpod cannot trigger "Full Video on X" (whose parent "Podcast Episode" maps @MATGpod → `youtube_long`), and a Howfinity video cannot trigger Futurepedia derivatives just because a trigger source row exists. The parent's channel config is the single source of truth.
- **`format_trigger_sources` table:** `(format_id, source_account_id)` pairs — used exclusively for root/pillar formats. One unique row per (format, account). `viewThreshold` always reads live from `formats.view_threshold`.
- **`format_channels` table:** `(format_id, account_id, post_type)` — used by derivative formats to determine eligible (account, post_type) pairs via the parent format's rows.
- **Rules:**
  - **In-place scan**, not a fan-out — does the work directly because it's pure DB and cheap
  - Dedup key = `(productionItemId, targetFormatId)`. Once a trigger row exists for that pair, that target is never re-created for that pillar. Covers both old-model rows (sourceFormatId set) and new-model rows (sourceFormatId null).
  - Skips target formats with no `viewThreshold` set
  - **Skips `is_clippable_format=true` target formats** (2026-05-27). Clippable formats are produced exclusively from the Clip Ideas queue (one clip-idea agent run per clippable format on the pillar's brand), so the sweep must not also auto-create a `repurposed` Idea when a pillar crosses a clippable target's `viewThreshold` — that double-created a redundant Idea alongside the clip-idea-promoted Reel/Short. Mirrored in the SPOKE/Repurposed queue (`spoke-candidates.ts` excludes clippable children as repurpose targets).
  - **Account pick is deterministic**: when the target format has multiple `formatChannels` rows, picks the oldest-added one (`ORDER BY created_at, id ASC LIMIT 1`). Fan-out-to-all-channels is a deliberate non-feature — one repurposed Idea per (pillar, target format) pair regardless of how many channels the target format publishes to.
  - Resolves the editor for the new item via `resolveEditor()` chain (source item → format `editorNotionUserId` → brand `defaultEditorUserId` → unassigned (null; the Pat global fallback was removed 2026-10-23))
  - **Permanent lower bound (required):** `TRIGGER_ROUTING_MIN_PUBLISHED_AT` env var (ISO timestamp). **Must be set for any triggers to fire.** When absent, the sweep logs a warning and exits cleanly — no triggers created. Set once at first deployment to 7 days prior (e.g. `2026-08-03T00:00:00Z`) so the initial sweep catches up the last week while leaving all older items permanently ineligible. Leave it set forever — removing it reactivates the lockout (safe failure mode). Pillars with `published_at IS NULL` are always excluded (treated as historic). To backfill older items, change this value explicitly — that is the required "explicit separate command."
  - This task **replaces the Asana-based `/api/trigger-repurpose` flow** — same intent, different implementation. No external systems.

### `sync-link-metrics` — go links → clicks/leads
- **Trigger:** cron `*/30 * * * *` (every 30 min); also fired best-effort per item after a CTA regenerate (`/api/production-items/[id]/regenerate-cta` → `syncLinkMetricsForItem`).
- **Files:** `src/jobs/tasks/scheduled.ts` (`syncLinkMetricsTask`), `src/lib/services/link-metrics-sync.ts`.
- **Inputs:** StarterStory short-links API (`GET /api/v1/short_links?include_archived=true`) — every hubandspoke-minted link (`content_source='hubandspoke'`), keyed by `content_external_id` (= `productionItems.id`).
- **Outputs:** writes `productionItems.clicks` (sum of the post's link click counts) + `productionItems.leads` (max of `leads_count`, which the Rails side computes by matching the link's `utm_campaign` — the post slug — against `lead_conversions.content` OR `lead_conversions.utm_id`; see `LeadConversion.for_campaigns`) + `productionItems.hubspotLeads` (max of `hubspot_leads_count`, the HubSpot-form subset of `leads_count`). Only rows whose values changed are updated. Persisting `hubspotLeads` lets the Content performance table split LEADS into sortable SS-leads (`leads - hubspotLeads`, native) and HS-leads columns across the whole dataset. The detail-page LEADS hover still reads the split live via `/api/production-items/[id]/cta-link` for the freshest single-item number.
- **Why:** the go.starterstory.com short links are the SOURCE OF TRUTH for CLICKS and LEADS. Notion no longer writes these (and SALES was removed entirely). Legacy posts get their historical clicks via the one-time `scripts/backfill-legacy-clicks.mjs`, which seeds archived `legacy`-tagged go links with the old count — this job then reads them back into the column.

### `notion-sync` — Notion ⇄ DB
- **Trigger:** cron `30 * * * *` (every hour at :30)
- **Files:** `src/jobs/tasks/scheduled.ts:44`, `src/lib/services/notion-sync.ts`, `src/app/api/cron/notion-sync/route.ts`
- **Inputs:** Notion database `8cb6cee4163d4282a5c87991ea689bde`
- **Outputs:** upserts to `productionItems`; pushes back status / pillar / utm_campaign to Notion; row in `syncLogs`
- **Downstream:** none
- **Rules:**
  - **Notion is authoritative only for YouTube long-form** — gated by `accounts.syncedFromNotion`. Other platforms are Hub & Spoke-owned.
  - Maps Notion "Channel" labels to seeded YouTube accounts; remaps legacy "Twitter" → "X"
  - Skips internal Starter Story / Pat Walls handles
  - Resolves the editor via Notion "Editor/Creator" email → `users.email` → format `editorNotionUserId` → brand `defaultEditorUserId` → unassigned (null; the Pat global fallback was removed 2026-10-23) (producer was dropped 2026-05-14 — Notion's Producer column is ignored)
  - **Pillar resolution is scoped to `source_type='original'` rows.** A post-loop UPDATE resolves `pillar_content_item_id` from `pillar_content_notion_id`, and a follow-up cleanup NULLs out stale links — both restricted to `original` items. App-code-set pillars on `repost` / `cross_post` / `repurposed` rows (which never carry a `pillar_content_notion_id`) are left untouched.

### `enrichment-sweep` — fan-out parent
- **Trigger:** cron `20 * * * *` (every hour at :20)
- **Files:** `src/jobs/tasks/scheduled.ts:51-67`, `src/lib/services/enrichment/orchestrator.ts:27-50` (`selectEnrichmentCandidates`)
- **Inputs:** `productionItems` where `status='Published' AND enrichment_completed_at IS NULL AND (enrichment_attempts < 5 OR updated_at < now()-24h)`, ordered by attempts asc, updated_at asc, limit 50
- **Outputs:** enqueues one `enrich-item` job per candidate with `jobKey: enrich-{id}` (`unsafe_dedupe`)
- **Downstream:** `enrich-item`
- **Rules:**
  - Dedupe across overlapping ticks via jobKey
  - Per-item retry caps lives in [`enrich-item`](#enrich-item--enrich-one-item)

### `hook-dispatch` — one item's unified hook pick (LLM)
- **Trigger:** fan-out child of cron `hook-dispatch-sweep` (every 5 min), `jobKey: hook-dispatch-{id}`
- **Files:** `src/jobs/tasks/hook-dispatch.ts`, `src/lib/services/hook-extract/dispatcher.ts` (`dispatchHookForItem`, `callLLM`)
- **Inputs:** items with `hookExtractedAt IS NULL` and at least one signal (title, caption/body, transcript, poster). One `claude-haiku-5-5` call sees all of them. The poster is downloaded from S3 and sent as base64 (`loadPosterImageBlock` in `vision.ts`); a missing (403/404), oversize (>5 MB) or non-image poster is treated as "no poster".
- **Outputs:** stamps `hookExtractedAt` + `hookExtractor`; writes `hook`/`hookSource` (and `overlay` when the source is overlay), `coverDescription`/`visionExtractedAt` when a poster was sent
- **Rules:**
  - Supersedes the per-item `extract-hook` / `hook-fallback` / `vision-extract` tasks (still registered for back-compat, no longer fanned out)
  - `hookSource IN ('clip_idea','manual')` is untouchable; re-running requires clearing `hookExtractedAt`
  - **LLM 400s fail soft, they do not retry.** A 400 is a permanent rejection of a body we built, so all 25 graphile attempts would fail identically. On 400 the dispatcher retries once without the poster image (the common cause — a `.jpg` key holding HEIC bytes); if that also 400s, or the 400 was raised with no poster in play, it returns a skipped result with `reasoning: llm-400:<stage>:<msg>` (`openai-400:` on rows stamped before 2026-10-08) and the caller still stamps `hookExtractedAt` so the item leaves the sweep. Non-400 errors still throw and retry normally. Matched on HTTP status, not only `instanceof BadRequestError`.

### `hook-extract-sweep` — fan-out parent (LLM)
- **Trigger:** cron `40 * * * *` (every hour at :40)
- **Files:** `src/jobs/tasks/scheduled.ts:74-88`, `src/lib/services/hook-extract/orchestrator.ts` (`selectHookCandidates`)
- **Inputs:** published short-form items (YouTube Shorts, IG Reels, TikTok, Threads short) with a transcript and no `hookExtractedAt`. Requires transcript ≥5s + ≥3 words. Ordered by views DESC.
- **Outputs:** enqueues one `extract-hook` job per candidate, `jobKey: extract-hook-{id}`
- **Downstream:** `extract-hook`
- **Rules:** kept separate from `enrichment-sweep` so LLM-gated retries don't share error columns with SC-gated retries

### `hook-fallback-sweep` — fan-out parent (no LLM)
- **Trigger:** cron `50 * * * *` (every hour at :50)
- **Files:** `src/jobs/tasks/scheduled.ts:96-110`, `src/lib/services/hook-extract/fallback.ts` (`selectHookFallbackCandidates`, `applyFallbackHookForItem`)
- **Inputs:** published items the LLM sweep doesn't cover — long-form YouTube, tweets, LinkedIn, IG posts, newsletters — plus short-form rows with no transcript
- **Outputs:** enqueues one `hook-fallback` job per candidate, `jobKey: hook-fallback-{id}`
- **Downstream:** `hook-fallback`
- **Rules:**
  - Cheap (pure DB), so the per-sweep batch can be large
  - **Will never override an LLM/manual/clip-idea hook** — gated on `hookExtractedAt IS NULL`

### `youtube-download-sweep` — fan-out parent
- **Trigger:** cron `*/20 * * * *` (every 20 min)
- **Files:** `src/jobs/tasks/youtube-download-sweep.ts`
- **Inputs:** `productionItems` where `status='Published' AND youtubeId IS NOT NULL AND mediaS3Key IS NULL AND youtubeDownloadAttempts < 5`, ordered by `publishedDate` DESC, limit 50
- **Outputs:** enqueues one `youtube-download` job per candidate, `jobKey: yt-dl-{id}`, `maxAttempts: 2` (deterministic failures don't deserve graphile's default 25)
- **Downstream:** `youtube-download` → `transcribe-whisper`
- **Rules:**
  - **NOOP in production** (`NODE_ENV=production` → logs and returns):
    YouTube bot-blocks Heroku's datacenter IPs, so in-dyno yt-dlp always hits
    "Sign in to confirm you're not a bot". Production YouTube archiving is
    owned by the **home-machine hourly cron** (`home-machine/yt-archive/` —
    launchd job `com.hubandspoke.yt-archive` running
    `scripts/archive-yt-local.ts` from a residential IP). `yt-archive-watch`
    (below) alarms when that cron stops landing archives.
  - **Pinned + sandboxed (2026-10-12, security lap S-068):** the cron no longer
    `git pull`s main. `home-machine/yt-archive/install.sh` pins a commit into
    `~/Library/Application Support/hubandspoke-yt-archive/tree/`, and every
    node/tsx child runs under `sandbox.sb` (`sandbox-exec`, `env -i`). It can't
    read `$HOME`, write outside its scratch dir, see `HEROKU_API_KEY`, or use the
    keychain. **A merged change to `archive-yt-local.ts` or the wrapper is not
    live until `install.sh --no-prompt` is re-run on the home Mac.** Details:
    `home-machine/yt-archive/README.md`.
  - **Least-privilege creds (2026-10-12):** the job connects as the Heroku PG
    credential `yt_archive` (column-level grants in
    `home-machine/yt-archive/db-grants.sql`; the wrapper fetches its URL with
    `heroku pg:credentials:url --name yt_archive`). It can't touch the job queue
    except via `yt_archive_enqueue_whisper(uuid)` (drizzle/0114, SECURITY DEFINER,
    transcribe-whisper only). Uploads use `IfNoneMatch: "*"` so its dedicated IAM
    user can create objects but never overwrite. **Changing a query in
    `archive-yt-local.ts` means updating `db-grants.sql` and re-applying it**, or
    the next run fails with permission denied.
  - **Brand scope is `--brands=auto` (2026-08-20):** the script resolves the
    brand list from the prod DB on every run — every brand with an active
    (non-deleted) YouTube account whose brand isn't disabled. Adding a brand +
    YouTube account in the settings UI is the whole onboarding step; the
    account-create backfill syncs the metadata rows and the next hourly tick
    archives anything published in the last `RUN_SINCE_DAYS` (currently 30)
    days. To exclude a brand from archiving, deactivate its YouTube account or
    set an explicit slug list in `~/.config/hubandspoke/yt-archive.env`.
  - **Auth via cookies (2026-07-29):** YouTube now bot-blocks *cookieless*
    downloads even from the residential home IP ("Sign in to confirm you're not
    a bot"), so the cron authenticates with a pre-exported Netscape cookie file
    at `~/.config/hubandspoke/cookies.txt` (`archive-yt-local.ts --cookies=<file>`;
    yt-dlp rewrites it after each run to stay fresh). It can't use
    `--cookies-from-browser` because launchd is headless — no keychain/GUI, and
    Chrome holds an exclusive lock on its live cookie DB. Re-export when it goes
    stale: `yt-dlp --cookies-from-browser chrome --cookies
    ~/.config/hubandspoke/cookies.txt --skip-download --simulate <any-yt-url>`.
  - `MAX_ATTEMPTS = 5` defined locally (`youtube-download-sweep.ts:14`); same constant duplicated in `enrichment/orchestrator.ts:20`
  - Sweep gate paces retries; dyno-level maxAttempts only retries the same tick

### `account-content-sync-sweep` — per-account content fan-out (hourly)
- **Trigger:** cron `5 * * * *` (hourly at :05). Was `*/30` before 2026-04-27 — halved frequency to cut SC spend; the PUT-time auto-fetch on operator-pasted publish links handles the common discovery case.
- **Cost:** ~22 SC credits per sweep at current volume (3 IG + 3 LinkedIn + 2 Threads + 3 TikTok + 3 X + 4 YouTube × 2 endpoints). 24 sweeps/day → ~528 SC calls/day. Tunable via `CRONTAB` in `src/jobs/crontab.ts`.
- **Files:** `src/jobs/tasks/scheduled.ts` (`accountContentSyncSweepTask`)
- **Inputs:** every active, non-deleted (`deleted_at IS NULL`) `accounts` row
  on an SC-supported platform (`youtube, instagram, tiktok, linkedin, x, threads, facebook`)
- **Outputs:** enqueues one `account-content-sync` per row with `mode=latest`, `jobKey: account-content-sync-{id}-latest`
- **Downstream:** `account-content-sync`
- **Rules:**
  - Replaces the old MATG-only `matg-sync` cron. MATG handles are just
    regular account rows now — no special-casing.
  - Skips platforms with no SC content-list coverage (`newsletter`, `other`)
  - `x` and `threads` are enqueued but always in `latest` mode (neither
    platform's SC endpoint paginates)
  - `facebook` requires `accounts.url` to be set (the page URL); the fetcher
    throws if it's missing
  - Sweeps use jobKey + `unsafe_dedupe` so overlapping ticks don't
    double-enqueue a pending account
  - **SC 5xx is retried in-call** (2026-11-02, issue #139): every SC GET goes
    through `scGetWithRetry` in `src/lib/services/sc-client.ts` — a 5xx is
    retried after 1s then 3s (`SC_RETRY_DELAYS_MS`); 4xx is never retried.
    Same helper backs
    `scFetchJson`, so the per-post enrichers get the retry too.
  - **A "content gone" 5xx is a 404** (2026-11-22, HUBANDSPOKE-84): SC answers
    a deleted / private video with `500 {"message":"This video is unavailable"}`.
    `isScContentGoneBody` spots that (SC's `message` naming the video/post as
    unavailable/private/removed) and `scGetWithRetry` skips the retries and
    answers as a 404: `null` for `scFetchJson`, else a status-404
    `ScrapeCreatorsError`, so enrichment marks it permanent instead of paging
    and retrying. `"Service Unavailable"` / `"Internal Server Error"` still retry.
  - **YouTube shorts / community failure is partial, not fatal:** if
    `/channel/shorts` or `/channel/community-posts` still 5xx after retries,
    the items already fetched are upserted
    and the run is logged to `sync_logs` as `error` (transient, account stays
    active) with the shorts message in `accounts.last_content_sync_error`.

### `schedule-reconcile-sweep` — tie live posts back to Scheduled items (every 10 min)
- **Trigger:** cron `*/10 * * * *`
- **Files:** `src/jobs/tasks/scheduled.ts` (`scheduleReconcileSweepTask`),
  `src/lib/services/schedule-reconcile/{matcher,reconcile,review}.ts`,
  `src/lib/services/merge-production-items.ts` (`reconcileScheduledIntoPublished`)
- **Why:** operators schedule a post via a platform's native scheduler / a
  post-scheduler and mark the planning item **Scheduled** (publish route,
  `mode=schedule`). When it goes live, `account-content-sync` discovers it as
  a *separate* Published row. This sweep reunites them.
- **Two jobs per tick:**
  1. **Targeted freshness:** enqueues `account-content-sync` (`mode=latest`,
     jobKey dedup) for ONLY the distinct accounts selected by
     `selectAccountsForScheduleSync()` (`reconcile.ts`) — accounts owning a
     pending Scheduled item still within the abandon horizon (items already
     flagged "needs attention" are still re-synced — see the give-up section)
     that's actually *due*: either it has
     no `expectedPublishAt` (can't tell when to expect it, so kept on the
     original every-tick behavior) or its `expectedPublishAt` has arrived —
     and, for the latter, the account hasn't already been synced (any sync,
     tracked via `accounts.last_content_sync_at`) within the last 30 min
     (`SCHEDULE_SYNC_THROTTLE_MS`). An item scheduled days ahead of its
     expected go-live no longer burns an SC credit every 10-min tick while it
     waits — added 2026-09-23 after Futurepedia's batch-ahead scheduling was
     re-syncing the same account every tick for days with nothing to find.
     ≈$0 extra SC spend when nothing is scheduled or due yet.
  2. **Match pass:** `runScheduleReconcile()` over current data. For each
     pending Scheduled item: structural candidate gate (same account,
     Published, synced-origin, published inside the scheduling window, same
     post_type) → Haiku scorer (`matcher.ts`, single pinned `return_match`
     tool, fail-soft) → tier policy.
- **Tier policy (`reconcile.ts`):** score **≥85** → auto-merge
  (`reconcileScheduledIntoPublished`: Scheduled item is pinned as merge keeper,
  absorbs the synced row, flips to Published with the real link/date/thumbnail,
  emits `status_change` + `content_changed` (`reconcile-publish-events.ts`: no
  `status_change` when the item was already Published, e.g. the link was pasted
  first), schedules velocity snapshots);
  **55–84** → upsert a `scheduled_match_suggestions` row (pending) for human
  Confirm/Reject at `/[brand]/scheduled`; **<55** → leave Scheduled, retry.
- **Surface window vs. abandon horizon:** unmatched past the surface window —
  keyed off whether there's an actual publish date: **1 day** past
  `expectedPublishAt` when the operator set one, else **5 days** past
  `scheduledAt` (a bare `scheduled_at` is only the click moment, not a target —
  so a dated item with a blank expected date surfaces at 5 days, same as an
  explicit no-date item). The dated loop is self-healing: a flag set under a
  stricter window is cleared once the item is back inside its window. Stamps
  `production_items.schedule_needs_attention_at`, surfaces the item in the
  "Needs attention" tab AND drives the brand-scoped header banner
  (`ScheduledAttentionBanner` → `/api/scheduled-needs-attention`), **but keeps
  matching and re-syncing the item.** "Needs attention" means *not matched yet*
  (go take a look / paste the live link), NOT *abandoned*. Matching only truly
  stops past the abandon horizon — `MATCH_ABANDON_HOURS` = **7 days** for dated
  items (observed real slippage is 1–6 days), `NODATE_ABANDON_HOURS` = **14
  days** for no-date — enforced as a filter on both the reconcile query and the
  freshness selector. When a candidate turns up at suggest-tier (55–84) the flag
  is cleared so the item moves from Needs-attention into Suggestions. (Bug fixed
  2026-09-29: the flag used to *stop* matching/syncing permanently, so a post
  that went live after its short window — batch-ahead scheduling, or a publish
  that slipped past its date, or a low-view X post ScrapeCreators detected late
  — was never auto-picked-up even though the live row existed.)
- **Rules / idempotency:** matcher runs against whatever Published rows exist
  now, so a post synced this tick is matched next tick (~10-min latency, by
  design). Rejected (item, candidate) pairs are excluded from future matching.
  LLM error on a tick = treat as no-match, retry. System merges pass
  `userId=null` and skip the `production_items_merges` audit row (trail is in
  `content_events`).
- **Scope:** only processes items where `scheduled_no_date = false` (or null).
  Items with `scheduled_no_date = true` are handled exclusively by
  `schedule-nodate-sweep` below.

### `schedule-nodate-sweep` — reconcile "no publish date yet" Scheduled items (every 60 min)
- **Trigger:** cron `50 * * * *`
- **Files:** `src/jobs/tasks/scheduled.ts` (`scheduleNodateSweepTask`),
  `src/lib/services/schedule-reconcile/reconcile.ts` (`runScheduleNodateReconcile`)
- **Why:** some brands upload YouTube videos as private/scheduled without
  knowing the publish date. Setting `scheduledNoDate=true` via the Schedule
  dialog (new "No publish date yet" checkbox) marks the item for this sweep
  instead of the 10-min sweep. The YouTube video is invisible to the sync API
  until it goes public, so checking hourly is sufficient — there's no date to
  target — and keeps Social Curator API usage low over the longer window.
- **Two jobs per tick:** identical structure to `schedule-reconcile-sweep`
  (targeted `account-content-sync` enqueue + `runScheduleNodateReconcile()`
  match pass), but filtered to `scheduled_no_date = true` items only.
- **Surface vs. abandon:** surfaces (`schedule_needs_attention_at` + "Needs
  attention" tab/banner) **5 days** after `scheduled_at`, but keeps matching and
  re-syncing until the **14-day** abandon horizon (`NODATE_ABANDON_HOURS`) — same
  flag-but-keep-matching shape as the dated sweep, just with a longer clock since
  there's no target date.
- **Tier policy:** identical to `schedule-reconcile-sweep` (≥85 auto-merge,
  55–84 suggestion, <55 retry).
- **Detection latency:** ~60 min (acceptable — operator doesn't know the date).
- **UI:** items with `scheduled_no_date=true` show a blue "No date yet" badge
  alongside the status chip in the content detail view.
- **Surface:** `/[brand]/scheduled` (page) + `GET /api/scheduled-matches` +
  `POST /api/scheduled-matches/[id]` (`confirm` → reconcile, `reject` → exclude).

### `publish-live-sweep` — spot Ready To Publish posts that already went live (hourly)
- **Trigger:** cron `25 * * * *` — 20 min after `account-content-sync-sweep` (:05)
  has pulled every account's latest posts.
- **Files:** `src/jobs/tasks/scheduled.ts` (`publishLiveSweepTask`),
  `src/lib/services/schedule-reconcile/reconcile.ts` (`runReadyToPublishReconcile`),
  `matcher.ts` (`loadMatchCandidates(item, { syncedOnly: true })`).
- **Why:** the curator posts Ready To Publish cross-posts natively and often
  never pastes the link back; the account sync then finds the post as its own
  Published row. Same problem the Scheduled sweep solves, without the operator
  having marked anything Scheduled.
- **What it does:** for every Ready To Publish item with an account, the window
  opens at its latest `status_change` → Ready To Publish event (else
  `created_at`, minus the matcher's 1h grace). Candidates: same account,
  Published, same post_type, published in the window, and **`created_via LIKE
  'sync:%'` only** — a hand-published planning row is another plan, never this
  one. No candidates → no LLM call. Otherwise the Haiku matcher + the Scheduled
  tier policy: **≥85** `reconcileScheduledIntoPublished` (the item becomes the
  Published row, the synced duplicate is absorbed, `status_change` event,
  velocity snapshots), **55–84** upsert a pending `scheduled_match_suggestions`
  row that the Publish screen shows on the item's row (That's it / Not it via
  `POST /api/scheduled-matches/[id]`), **<55** nothing.
- **No syncing, no needs-attention:** costs Haiku calls only — no SC credits —
  and never flags anything; the Publish screen already is the list of what's
  waiting.
- **Idempotency:** re-running re-scores the same pairs (upsert on the
  suggestion pair); rejected pairs are excluded by the matcher; a merged item
  is no longer Ready To Publish so it drops out.

### Feedhook push receiver — new-post webhooks (DARK as of 2026-07-13)
- **Trigger:** `POST /api/webhooks/feedhook` — signed deliveries from Feedhook
  (`feedhook.walls.sh`, Pat's webhook service). `video.published` for YouTube
  channels (WebSub push, ~8s after upload); `post.published` for polled
  platforms (x / instagram / tiktok — Feedhook polls Pulse `/content` every
  ~10 min server-side).
- **Files:** `src/app/api/webhooks/feedhook/route.ts`,
  `src/lib/feedhook.ts` (signature verify + types),
  `scripts/feedhook-subscribe.mjs` (cutover: create one subscription per
  active account, stamp `accounts.feedhook_subscription_id`).
- **What it does:** verify `x-feedhook-signature` (HMAC-SHA256 of the raw
  body with the shared `FEEDHOOK_WEBHOOK_SECRET` — every subscription is
  created with this same secret), match the account by
  `feedhook_subscription_id`, and enqueue the existing
  `account-content-sync` (mode=latest) for it. Duplicate deliveries are
  harmless — the sync's upsert dedup absorbs them. Always answers 2xx to
  verified deliveries (Feedhook retries 8x over ~9h otherwise).
- **DARK:** two independent switches, both currently off in prod:
  (1) no subscriptions exist until `scripts/feedhook-subscribe.mjs --apply`
  runs; (2) `FEEDHOOK_SYNC_ENABLED` unset → the receiver verifies + acks +
  logs `DARK: would sync …` but enqueues nothing.
- **Cutover intent:** replaces the SC-credit cost of `schedule-reconcile-sweep`'s
  10-min polling (push tells us when to sync instead of asking SC on a
  timer) and lets the hourly `account-content-sync-sweep` drop to a
  safety-net cadence. The reconciler itself is unchanged — it keys off
  Published rows, however they arrive.
- **Env at cutover:** `FEEDHOOK_WEBHOOK_SECRET` (receiver + subscribe script),
  `FEEDHOOK_SYNC_ENABLED=1`, `FEEDHOOK_API_KEY` (subscribe script only; the
  Feedhook account should be on the internal plan — the fleet exceeds the
  pro feed limit).

### `account-content-sync` — sync one account's content
- **Trigger:** enqueued by `account-content-sync-sweep`; on-demand
  `POST /api/accounts/[id]/sync-content?mode=latest|backfill`; auto-enqueued
  (with `mode=backfill`, `maxPages=50`) by `POST /api/accounts` on account
  create
- **Files:** `src/jobs/tasks/account-content-sync.ts`,
  `src/lib/services/account-content-sync.ts`,
  `src/app/api/accounts/[id]/sync-content/route.ts`
- **Inputs:** `{ accountId, mode: "latest" | "backfill", maxPages?, sinceIso? }`
- **Outputs:** upserts to `productionItems` keyed on
  `(account_id, platform_content_id)` via the partial unique index
  `uniq_production_items_account_platform_content_id`. Stamps
  `accounts.lastContentSyncAt` on success, `lastContentSyncError` on
  failure. Writes `syncLogs` with `sync_type=account-content-sync:<platform>`.
- **Handles pasted as URLs (2026-12-08):** the handle sent to SC goes through
  `handleFromProfileUrl` (`src/lib/platform-url.ts`), so an Instagram / TikTok /
  X / Threads / YouTube account stored as `https://…/<name>` syncs as `<name>`
  instead of failing every run with SC 400 "provide a handle, not a url".
- **Facebook share links (2026-11-09):** before fetching, a `facebook` sync runs
  `reconcileFacebookShareLinks` (`src/lib/services/facebook-share-links.ts`) on rows
  saved with a `facebook.com/share/…` link and no `platform_content_id`, up to 40 per
  sync, newest first. A free plain GET with `redirect: "manual"` follows the link; the
  row takes the post's real link, so the upsert below matches it instead of adding a
  duplicate. A row the sync already made for that post (`created_via =
  sync:account-content`, same link) is merged into the saved row with
  `mergeProductionItems` (saved row kept, as in schedule-reconcile) and its likes,
  comments, estimate flag and thumbnail are copied over. Links that don't reach a post
  (dead, login wall) leave the row untouched and retry next sync. Failures here never
  fail the sync.
- **Pasted posts under another id (2026-11-30, one-post-one-row M1):** LinkedIn
  (`urn:li:share:` / `urn:li:ugcPost:` links vs the sync's `activity` id) and Facebook
  (`/posts/pfbid…`, `/reel/<n>` vs the sync's numeric id) posts a person published by
  pasting a link never matched by id or URL, so the sync added a second, format-less
  row (~90% of pasted LinkedIn/Facebook posts in Nov 2026). `upsertItems` now runs
  `claimPastedRowsByPublishTime`: a `linkedin` / `facebook_post` post with no match
  pairs with the ONE person-made (`created_via` set, not `sync:account-content`)
  Published row on the same account + post type published within ±15 min, only when
  the pairing is unique both ways (`pairByPublishTime`,
  `src/lib/services/sync-publish-time-match.ts`). The row gets the counters and takes
  the platform's id as `platform_content_id` (its pasted link stays), so later syncs
  match it by id. Skipped when another account holds that id. Also: a fetched post with
  no id derives one from its link, and TikTok `/photo/<id>` links now yield their id
  (`extractContentId`).
  Rows the sync doubled before that are folded in by `absorbSyncTwins`
  (`src/lib/services/sync-twins-absorb.ts`), run at the start of every LinkedIn /
  Facebook account sync (after the Facebook share-link sweep): a live sync-made row pairs
  with a Published person-made row on the same account + post type within ±15 min,
  one-to-one both ways (`pairSyncTwins`), and only when the person's link is a shape the
  sync can't read (`isUnreadablePastedLink`: LinkedIn `urn:li:share|ugcPost`, lnkd.in;
  Facebook pfbid, `/reel/<n>`, `photo?fbid=`, share links). `mergeProductionItems` with the
  person's row as keeper (children repointed, the higher views kept, the twin soft-deleted),
  then the keeper takes the twin's `platform_content_id`, likes/comments and sync stamp (a
  `content_changed` event records the id). At most `MAX_TWIN_MERGES_PER_SYNC` (40) per sync;
  idempotent (a merged twin is deleted). ~374 pairs on 2026-11-30, cleared over the first syncs.
  Read: `docs/build/sql/sync-twins.sql`.
- **LinkedIn by the time inside the ids (2026-11-30, one-post-one-row M5):** every
  LinkedIn id carries the ms it was made (`id >> 22`), and a post's `activity` (what the
  sync gets) is made right after its `share`/`ugcPost` (what a pasted link names). On prod,
  179 pasted↔synced pairs within 60 s were all the same post (a model compared the team's
  title with the scraped caption; under 1 s: 175, 5–11 s: 4); none fell between 11 s and
  6 min; 37 of 38 pairs 1 min – 1 h apart were different posts. So
  `pairByLinkedInIdTime` (`src/lib/services/linkedin-id-time.ts`) pairs within 60 s,
  same account, one-to-one both ways, and runs FIRST in both places: the live claim in
  `upsertItems` (`claimPastedRowsByPublishTime`; not bounded by publish time) and
  `absorbSyncTwins`. Publish-time pairing then handles only what's left, and for LinkedIn
  it's vetoed (`linkedInIdTimesDisagree`) when both ids are readable and over 60 s apart.
  This settles the twins M2 skipped as ambiguous (another post within 15 min). Dry run on
  prod before shipping: 139 merges, all judged the same post. Read:
  `docs/build/sql/linkedin-id-twins.sql`.
- **Short links (2026-11-30, one-post-one-row M3):** a TikTok or LinkedIn sync first runs
  `reconcileShortPostLinks` (`src/lib/services/short-post-links.ts`) on rows saved with a
  share-sheet short link (`tiktok.com/t/…`, `vm.`/`vt.tiktok.com`, `lnkd.in/…`) and no
  `platform_content_id`, up to 40 per sync, newest first. A free GET with
  `redirect: "manual"` follows up to 4 hops; the row takes the post's link with the share
  query dropped (`canonicalShortLinkTarget`) and, when the link names one, its id (TikTok
  `/video|photo/<id>`, LinkedIn `activity-<id>`). A live row the sync made on this account
  holding that id is merged into the saved row (as with Facebook share links); a row a
  person made keeps the id and the saved row gets only the link. Redirects that don't land
  on a post (login wall, home page) leave the row as it is and retry next sync; failures
  never fail the sync. A redirect to `/@/video/<id>` (no handle; older links) stores `tiktok.com/video/<id>`. LinkedIn `ugcPost` slugs still carry no id the sync uses, so
  `absorbSyncTwins` (which runs after) still pairs them by publish time. 65 TikTok + 8
  LinkedIn rows on 2026-11-30; 21 of the TikToks had a sync-made twin.
- **Permanent vs transient failures:** `isPermanentSyncFailure` (deactivated
  TikTok, not-found Threads, nonexistent Facebook page via SC
  `accountDoesNotExist:true`, personal-profile LinkedIn URL) flips the account
  `is_active=false` and the task returns cleanly — no retry. Everything else
  (SC 5xx etc.) throws so graphile retries with backoff. A later successful sync
  (e.g. a manual Sync after correcting the URL) re-activates the account.
- **Deleted accounts:** an account deleted from the brand's account list
  (`deleted_at` set) is a clean no-op — no SC call, no account write, no retry —
  whichever path enqueued it. Without this, the success path above re-activated
  deleted rows and the hourly sweep kept syncing them.
- **Cross-account uniqueness:** `uniq_production_items_platform_content_id_global`
  (added 2026-04-29) makes `platform_content_id` globally unique across
  all accounts, not just per-account. The same X tweet / IG reel / YT video
  can only live as one row in the whole table — the natural keys are
  globally unique by construction (X rest_id, YT videoId, IG shortcode), so
  two rows sharing one is always a duplicate that double-counts metrics.
  Sync skips + logs cross-account collisions (`skippedDuplicates` counter
  surfaced via `lastContentSyncError`); manual writes through
  `POST /api/production-items` return `409 { error: "DUPLICATE_URL",
  existingItemId, existingAccountHandle }` so the UI can deep-link the
  operator to the existing item. The DB index is the safety net for races.
  Every route that writes `published_link` stores the key with it via
  `derivePlatformContentId()` (`src/lib/platform-url.ts`) — a null key bypasses
  both indexes and the next sync re-adds the post. The publish route
  (`POST /api/production-items/[id]/publish`) skipped it until 2026-10-29;
  now, per `publishDuplicateAction()` (`src/lib/services/publish-duplicate.ts`),
  a same-account row the sync already made is folded into the item being
  published (`mergeProductionItems`, item kept, like schedule-reconcile), a
  row on another account gets `409` with the account handle, and an item
  with no account publishes without the key. Rows duplicated before the fix
  stay until merged (`scripts/backfill-find-duplicates.mjs`).
  URL-based uniqueness is intentionally *not* enforced — placeholder URLs
  (homepage, "Twitter Post", reused Klaviyo links) appear thousands of
  times in legitimate rows; `scripts/backfill-find-duplicates.mjs` surfaces
  URL-level collisions for manual audit instead.
- **LinkedIn reshare skip:** the LinkedIn path (`fetchLinkedInCompanyPostsPaged`)
  skips reshares of other companies' posts — SC returns the ORIGINAL post's URL
  as `p.url` but the reshare's own activity ID as `p.id`, so ingesting it
  creates a row whose `published_link` points to the wrong account's post and
  embeds the wrong post on the content-detail page (`isForeignLinkedInReshare`
  detects a mismatch between `p.id` and the activity ID in `p.url`).
  (science-of-scaling incident, 2026-09.)
- **X retweet skip:** the X path (`fetchXTweetsLatest`) skips retweets of
  accounts we don't own — SC dereferences a plain retweet to the ORIGINAL
  tweet, so ingesting it records the retweeted account's tweet ID/body/metrics
  as our own post (embeds resolve by ID, not the handle in the URL — the
  tibo/saj_adib incident, 2026-09). `isForeignRetweet` skips a tweet whose
  author (`core.user_results…screen_name`) ≠ the synced handle, or that carries
  the `RT @` marker. Quote tweets are KEPT (their top-level author is us).
- **Downstream:** none directly — the newly-synced items enter the normal
  enrichment / hook / transcript lifecycle on the next sweep
- **Per-platform pagination:**
  - YouTube long → `continuationToken` (full catalog)
  - YouTube Shorts → `/v1/youtube/channel/shorts` for latest,
    `/v1/youtube/channel/shorts/simple` for backfill (SC handles pagination
    internally; costs more credits). Both endpoints 404 on channels with
    no Shorts feed (common for long-form-only podcasts) — we soft-fail and
    return empty so the long-form pass still upserts.
  - YouTube Community (third pass, 2026-11-09) →
    `/v1/youtube/channel/community-posts`, **latest page only in both
    modes** (`fetchYouTubeCommunityLatest`). Before this, community posts
    only existed if made in Hub & Spoke; posts made straight on YouTube now
    land as `postType: youtube_community`, `format: null`, body in
    `content_body`, views estimated from likes (the feed has no view or
    comment count). No history backfill on purpose: Starter Story's 164
    community rows from Mar–Sep 2025 carry `published_link =
    'starterstory.com'`, so paging back would insert a duplicate of each.
    404 (no community tab) = empty; a 5xx is partial like shorts. Matching
    tracked rows relies on `extractContentId` reading the `Ugkx…` id from
    `/post/<id>` and `?lb=<id>` links (the `?si=` share links editors paste
    never matched SC's clean URL by string).
  - Instagram → `next_max_id` until `more_available=false`
  - TikTok → `max_cursor` until `has_more=false`
  - LinkedIn → `page=1..7` (LinkedIn caps at 7 pages)
  - X → no cursor; SC returns top 100 by engagement, not chronological
  - Threads → no cursor; platform exposes only ~20–30 recent posts
- **Cost envelope:** 1 SC credit per page. `maxPages` defaults to 1 for
  `latest`, 50 for `backfill`. A new YouTube account auto-backfill costs
  ≤ ~100 credits (long + shorts). The community pass adds 1 credit per
  YouTube account per run (every 30 min → ~48/day/channel).
- **Dedup priority** (inside `loadExisting`):
  1. Match by `(accountId, platform_content_id)` — primary
  2. For legacy rows missing the column, derive id on the fly from
     `publishedLink` via `extractContentId` in `src/lib/platform-url.ts`
     and match against the same map. Manual "Add from link" rows that
     skipped populating the column still merge correctly.
  3. Loose URL fallback (strip query string, fold `threads.com` →
     `threads.net`, drop trailing slash) — only for URLs we can't parse
     into an id at all (custom shortlinks, etc.)
  4. Otherwise insert
  - Manual writes (`POST/PUT /api/production-items`) call
    `extractContentId` too, so freshly created rows always carry the
    column even when the user paste contains tracking params or a
    `threads.com` domain.
- **Threads reply filter:** the user-timeline endpoint mixes top-level
  posts and replies. Sync calls `isThreadsReply` and skips any post whose
  `is_reply` / `reply_to_author` / `reply_to_id` / `parent_pk` markers are
  set, so reply-with-CTA chains never enter analytics. Reply markers are
  defensive across SC response shapes; first sync logs counts for
  verification.
- **Timestamps:** captures the platform-reported publish moment into
  `productionItems.publishedAt` (YouTube `publishedTime`, IG `taken_at`, X
  `legacy.created_at`, TikTok `create_time`) so the content view can sort
  same-day posts by true publish order. Falls back to null when the
  response lacks a timestamp **on first INSERT only** — see the per-column
  policy below; subsequent syncs do not overwrite a stamped publishedAt.
- **Per-column write policy** (`upsertItems` in
  `src/lib/services/account-content-sync.ts`): the upsert keeps two
  payload shapes —
  - `insertPayload` (used only on INSERT): writes every column derived
    from the SC response — title, thumbnail, publishedAt, publishedDate,
    contentBody, identity columns, plus engagement counters.
  - `updatePayload` (used only on UPDATE): writes ONLY the engagement
    refresh — `views`, `likes`, `comments`, `lastPerformanceSyncAt`,
    `updatedAt`. Every other column is insert-only.

  This exists because SC occasionally returns stale or missing values on
  later sweeps (a null `publishedTime` it had populated last time; a
  caption from a different post showing up under the same item id). The
  pre-2026-04-25 writer trusted SC for everything on UPDATE, which
  caused observed `publishedAt` thrash (firing bogus "first 15 minutes"
  velocity snapshots) and `title` clobbering. **Adding a new field to
  the upsert means deciding which payload it belongs in — when in
  doubt, insert-only.**
- **Errors:** any thrown error stamps `lastContentSyncError` and re-throws
  so graphile-worker retries with backoff.

### `evergreen-scan` — daily classifier (Phase A only as of 2026-05-06)
- **Trigger:** cron `0 15 * * *` (daily 15:00 UTC)
- **Files:** `src/jobs/tasks/scheduled.ts:112`, `src/lib/services/evergreen-scan.ts`
- **Inputs:** published items with ≥10,000 views, per-post-type age gates (x 365d+, instagram_reel/post 90d+, linkedin/threads 180d+, youtube_community/shorts 180d+); existing `contentEvents` (past kill reasons fed to the classifier prompt as negative exemplars).
- **Outputs:** `productionItems.isEvergreen` + `evergreenReasoning`. The reasoning text is what the repost queue v2 modal surfaces in the yellow callout; `is_evergreen` is no longer a queue-admission gate but stays as a corroborating signal.
- **Downstream:** repost queue v2 (`/api/repost-queue`) reads `evergreen_reasoning` for flavor text. No queue rows are written by this task anymore.
- **Rules:**
  - Stratified-batch classify per post-type (per-run quotas: x 12, instagram 10, linkedin/threads/youtube 4 each). Last 10 kill reasons injected into the classifier prompt as negative exemplars; classifier draws from a 50-reason history window.
  - Phase A' re-runs classification when an item's body becomes available after a previous `not_evergreen` verdict (caption sync arrives late on IG/X). Bounded to 5 items per cron tick.
  - **Phase B retired 2026-05-06** — the queue-refill loop (LLM fit judge, per-platform diversity caps, cooldown gating) was replaced by the live-query repost candidate queue v2 (`src/lib/services/repost-candidates.ts`) which uses cohort-relative percentile evidence instead of binary classification. The `accept_exemplars` history feed and `judgeRepostFit` LLM call are no longer invoked.

### Repost candidate queue (v2) — live percentile-within-format×account view
- **Trigger:** none. `selectRepostCandidates({ brand })` runs synchronously on every `GET /api/repost-queue?brand=…` (the Repost tab fetches it on page load). No graphile-worker task, no cron, no Idea-row pre-population.
- **Files:** `src/lib/services/repost-candidates.ts` (algorithm), `src/app/api/repost-queue/route.ts` (entry), `src/components/dashboard/repost-queue-table.tsx` + `repost-triage-dialog.tsx` (UI), `src/lib/services/format-view-bars.ts` (cohort-bar fetchers — extended with `fetchAccountFormatViewBars` and `fetchBrandFormatViewBars` for the per-account/per-brand cohort tiers).
- **Cached (2026-10-01):** this and the SPOKE / cross-post algorithms are read through `src/lib/services/queue-candidates-cached.ts` — a 2-minute per-brand `unstable_cache` (tag `queue-candidates`). `invalidateReportCaches()` / `invalidateQueueCaches()` (`src/lib/invalidate-report-caches.ts`) are called by every route that changes a candidate (repurpose, repost, cross-post, the three dismiss routes, outcome/kill, design `from-candidate`), and `?fresh=1` on any of the three queue routes recomputes and resets the entry. Inside each algorithm the independent reads run under `Promise.all` (two DB round trips instead of ~ten); the candidate output is unchanged (verified byte-identical on a prod copy, 2026-10-01).
- **Target commonality** (`fetchTargetCommonalityByFormat`, same request): per source format × (account, post type), the all-time cross-post count (ranks the dialog's targets) plus `recentSources` / `recentTotal` over the last 60 days by cross-post `created_at` — the dialog's "Select usual" picks targets with ≥50% share once a format has ≥3 recent sources (`src/lib/cross-post-usual.ts`). `fetchTargetCommonalityForFormat(format)` runs the same query filtered to one format for the post page's Cross-post tab (`GET /api/production-items/[id]/cross-post-usual`, on tab open, read-only).
- **Inputs:** `productionItems.views` (kept fresh by `performance-decay`); existing reposts on each candidate (status check for kill/cooldown/in-flight); `contentEvents` rows of type `repost_dismissed` (30-day TTL hide-list); optionally `view_snapshots` for bonus velocity signals.
- **Outputs:** read-only response. Accepting in the modal calls `POST /api/production-items/[id]/repost` with `{ editorUserId, status: "Ready To Publish" }`, which lands a new `sourceType='repost'` row directly in `Ready To Publish` (skipping the Idea/Assigned review cycle) and writes a `repost_created` content_event for the activity feed.
- **Rules:**
  - **Eligibility:** `sourceType ∈ {original, cross_post, repurposed}` (no recursion on `repost`), `status='Published'`, age ≥ per-platform floor (x 365d / instagram 90d / others 180d), `accountId` + `format` + `postType` populated, `views > 0`.
  - **No-original-repost platforms (2026-05-27):** `sourceType='original'` items on YouTube are dropped — you don't re-upload a long-form video the way you re-share a banger tweet or reel. YouTube *clips* / *cross-posts* (`repurposed` / `cross_post`) stay eligible; only `original` is barred. The platform set lives in `NO_ORIGINAL_REPOST_PLATFORMS` (`repost-candidates.ts`) via the exported `isOriginalRepostBlocked(platform, sourceType)` predicate; the drop count surfaces as `stats.droppedOriginalOnPlatform` and the set as `config.noOriginalRepostPlatforms`.
  - **No-repost platforms (2026-06-23):** items on `newsletter` accounts are dropped outright — a newsletter is an email blast, not a re-shareable post — regardless of source type (vs the YouTube rule above, which only bars `original`). The set lives in `NO_REPOST_PLATFORMS` (`repost-candidates.ts`) via the exported `isPlatformRepostBlocked(platform)` predicate; the drop count surfaces as `stats.droppedNonRepostablePlatform` and the set as `config.noRepostPlatforms`.
  - **Permanent suppression:** any prior `Killed` repost on the same source → never resurface. (Operator already decided.)
  - **In-flight block:** any `Idea` / `Assigned` / `Ready To Publish` repost on the same source → skip.
  - **Cooldown:** any `Published` repost on the same source within the platform's cooldown window → skip. instagram 30d, youtube/linkedin/threads 60d, x 120d, default 60d.
  - **Cohort ladder (P75 in all three tiers):** (1) `(account, format, postType)` all-time, min cohort 5; (2) `(brand, format, postType)` all-time, min cohort 5; (3) `(format, postType)` cross-brand over 365d, min cohort 5. The strongest tier with a bar wins.
  - **Admission:** lifetime ratio (`candidate.views / cohort_P75`) ≥ 1.5×. Sort items by max ratio desc. Unlike cross-post v3 (which uses P50 and auto-admits new formats), candidates with **no cohort at all are NOT auto-admitted** — reposts require evidence; "this beat its peers" needs peers.
  - **Velocity bonus:** when `view_snapshots` rows exist for a candidate (typically only items younger than ~2 weeks at capture time), each checkpoint contributes a supplementary `hotnessSignal` against the format's same-checkpoint P75 cohort. Lifetime is the admission gate; velocity is informational only.
  - **Dismissal:** "Not interested" / "Kill this idea" → `POST /api/production-items/[id]/repost-dismiss` writes a `contentEvents` row with `type='repost_dismissed'`. The candidate is hidden for 30 days; after that it can resurface if it still clears the bar.

### Production report — queue / In Production Est. Views (on demand, 60 s cache)

- **What:** `computeProductionReport` in `src/lib/services/production-report.ts` — the pipeline rows plus a views prediction per unpublished row from `predictViews` (`src/lib/services/view-predictor.ts`: log-median blend of same pillar / format + platform / format / platform / brand cohorts, p25–p75 range). Read through `getProductionReportFast` (readers; serves the last copy when a rebuild is slow — see Web-dyno boot warmup → Last good report) / `getProductionReportCached` (60 s `compressedCache`, i.e. gzipped `unstable_cache`, tags `production-report` + `production-report:<brand>`, one cache per brand since 2026-11-16) by the queue SSR, `/api/reports/production` and `/api/warm`. Gzipped since 2026-11-08: Starter Story's report reached 2.4 MB on 2026-11-07, over Next's 2 MB entry limit, so nothing was cached and each request recomputed it (25–83 s under R14, H12/H15 on the queue page, React #412 in the browser). No LLM, no writes.
- **Clip-idea rows (changed 2026-11-07):** they get the same history-based prediction. Before, they showed `clip_ideas.estimated_views` (the clip writer's own guess) as "high confidence"; against 473 published idea clips it was ~10× high at the median, >3× high on 86%, and uncorrelated with which clips did better inside an account (corr 0.05), while the brand + format + platform 90-day median was ~1.5× off. Re-run `docs/build/sql/clip-views.sql` before changing which number wins; `production-report.test.ts` pins it. The writer still stores `estimated_views` (anchored on real outcomes since hook-v5) but nothing orders by it any more — see Clip odds below.
- **Clip odds on clip-idea rows (2026-11-07, clip-odds M2–M3):** `loadFormatOdds(brand)` (`src/lib/services/clip-odds.ts`, one read of published posts with views in the last 455 days, brand or "all") feeds `computeFormatOdds` (pure, `src/lib/clip-odds.ts`): per brand + format, of its last ≤20 clips in 365 days, how many got more views than the account's usual post on their platform (median of every post on that brand + platform in the 90 days before the clip, ≥5 posts); also the format's median / p25–p75 and today's usual. <5 scorable clips → no record. Clip rows carry it as `clipOdds` (~150 bytes each); the Queue's default sort keeps a video's rows together and puts the format with the best odds first; the Format cell shows "11/20 beat usual" (green ≥60%, amber ≤40%, tooltip = the sentence). Fail-soft (no chip). Why not order by anything about the idea itself: on the 315 published idea clips with a baseline, within one video neither the writer's guess (corr −0.06 with lift over the format's usual), clip length (−0.08), hook length (0.09) nor a spoken intro (0.03) told the winners apart; position in the video weakly (−0.17). Format on the account differs a lot (MATG Podcast Clip With Hook ~0.6× its Instagram usual, X Quotables at par). `docs/build/sql/clip-odds.sql` re-runs that check.
- **Report scopes (2026-11-23, clip-ideas-backlog M3):** the cache and last-good copy are keyed by scope, not just `excludeIdea`: `all` (every in-flight row — the queue's Older / Any age views, and everyone without the flag), `no-ideas` (In Production, `?excludeIdea=true`) and `recent-ideas` (the queue's default "Last 30 days" view, `?ideas=recent`, flag `queueRecentOnly` checked in the API route and the queue page's SSR). `recent-ideas` leaves out Idea rows created and first edited (`content_changed`) more than 30 days ago (`getProductionPipeline({ ideasSince })`) and adds `olderIdeas` = `countOlderIdeasByFormat` (total / by format / clip ideas by format) so the queue can still say "N older ideas not shown". Old `true`/`false` arguments still mean `no-ideas`/`all`. Since the flag graduated (2026-11-23 afternoon) `/api/warm` — boot and `?only=production` — warms `recent-ideas` + `no-ideas`; `all` is built on demand only (Older / Any age). Integration `src/lib/db/queue-recent-report.integration.test.ts`; e2e `tests/e2e/queue-recent-only.spec.ts`.

### Format suggestion on the post page (on demand, 2026-12-10)

`getFormatSuggestion` (`src/lib/services/format-suggestion.ts`) runs inside `getProductionItemDetail`, only for a post with no format: two small indexed reads — same-brand posts with the same title published within 3 days that have a format, and the last 10 `content_changed` format events made by a person (`user_id` set) on the same account + post type in 90 days. The pure rule (`pickFormatSuggestion`, `src/lib/format-suggestion.ts`) offers the copy's format, else the hand-set format when ≥3 agree and none differ. No job, no LLM, nothing written until someone clicks the chip.

### Suggested formats in bulk (on demand, 2026-12-10, posts-find-their-format M3)

- **Trigger:** opening the Formats page's "Suggest formats" review (`POST /api/formats/suggestions`) when the brand has published posts in the 90-day window with no format and no current suggestion → worker task `format-suggest-brand` (`src/jobs/tasks/format-suggest-brand.ts`). The dialog polls `GET /api/formats/suggestions` every 3 s while the job is queued/running (`graphile_worker.jobs` row with key `format-suggest:<brand>`), so picks appear as they land.
- **Work:** `suggestFormatsForBrand` (`src/lib/services/bulk-format-suggest.ts`): the newest ≤400 such posts; for each, the post page's structural rules first (`getFormatSuggestion`: same-title copy, the account's usual); the rest go to Haiku (`classifyPostFormats`, `src/lib/services/classify-post-formats.ts`, metered as `formats/bulk-suggest`) in batches of 25, 3 calls at a time, with each format's name, the "What this format is" part of its Skill and its 5 newest posts. The model may answer null ("no format fits" — most synced text posts were made outside any format). Picks it skipped get one retry pass; a failed batch leaves its posts unsorted for the next open. Rules and prompt are pure in `src/lib/formats/bulk-suggest.ts` (unit-tested); text sent to the model is cut by code point (`src/lib/text/clip.ts`) — a UTF-16 cut through a Unicode "bold" letter made the API reject a whole batch as invalid JSON (found on real skill-leap LinkedIn captions).
- **Output:** one `format_suggestions` row per post (`format_name` null = none fits, `reason` copy|usual|ai, `why`, `formats_key` = hash of the brand's format names). Adding or renaming a format changes the key, so every post is sorted again on the next open. ~4 s per 55 posts locally.
- **Accept / Skip:** `POST /api/formats/suggestions/accept {brand, picks}` sets `production_items.format` only where it is still null and the format still exists, logs a `content_changed` event as the person (so it also feeds the "usual" rule), deletes the rows, and expires the report caches. `POST …/skip {brand, ids}` stamps `dismissed_at`. The post page's `+ <format>` chip also offers a current stored AI pick (`storedAiSuggestion`) when neither rule fires.
- **Idempotency / failure:** re-running only touches posts without a current row; `maxAttempts 2`, and the task throws only when every batch failed. `helpers.abortSignal` is passed to every model call.

### Repost content seeding (X + Instagram, 2026-05-06 / 2026-05-07)
- **Trigger:** synchronous step inside `POST /api/production-items/[id]/repost`, in the same transaction as the new `production_items` insert. Runs for both repost-creation paths (manual button on `/content/[id]` and the queue v2 triage dialog).
- **Files:** `src/lib/services/repost-seed.ts` (the helper), `src/app/api/production-items/[id]/repost/route.ts` (call site, gated to `SEEDED_POST_TYPES = { x, instagram_post, instagram_reel, instagram_story, linkedin, tiktok }`).
- **Outputs:**
  1. Mirrored `production_item_media` rows on the new repost — same `s3_key`s as the source (no re-upload, no duplicated bytes). Drives the photo grid in the X simulator card on the redirect target. **Legacy fallback (2026-05-08):** when the source has zero `production_item_media` rows but its parent row carries a `mediaS3Key` (older single-media enrichments wrote MP4s onto `production_items.mediaS3Key` instead of into the carousel table), the seed synthesizes one `production_item_media` row with `index=0`, `kind` derived from `mediaContentType`, and the same `s3_key` / `posterS3Key`. Lets the IG Reel simulator play the source's archived video without a fresh Descript render.
  2. A v1 `content_drafts` row with `is_current=true`, `content = { <captionFieldKey>: <source caption> }` — the source caption is `loadSourceCaption` (`src/lib/services/source-caption.ts`): the source's `contentBody`, unless that is empty or a clip's clip-idea notes block (`Source: … / Timestamp: …`, written by `buildContentBody`), in which case the caption from the source's current draft; never the notes. The repost Regenerate path (`reseedRepostDraft` in draft-algorithm/run.ts) uses the same helper, `field_schema_snapshot = PLATFORM_FIELD_SCHEMAS[postType]`, `generated_by = 'copy:source'`. The `EditableField` editor binds via `draftId`, so the row has to exist before the first keystroke can PATCH against it. The caption field key is resolved via `PLATFORM_FIELD_MAP[postType].caption` (X → `tweet`, IG → `caption`, etc.) — **not** the schema's first required field, because for IG Reel that would target `hook` (on-screen overlay text) instead of the actual caption.
- **`generated_by` sentinels:** `copy:source` (this seed), `ai:<model>:v<n>` (drafts generation route), `user` (manual edits via the editor UI). The split lets us later filter "did the editor rewrite this, or ship it verbatim?" analytics without ambiguity.
- **Why synchronous:** the seed is sub-50ms (≤4 small INSERTs) — invisible next to the redirect. A background job would race the redirect and the user would see exactly the blank simulator card the seed exists to fix.

### On-demand source enrichment for repost / cross-post (2026-05-07, force-when-missing-media added 2026-05-08)

When the user clicks **Repost** or **Cross-post**, the route calls `enrichSingleItem(source.id)` synchronously before building the new row — best-effort, with the source re-fetched after to pick up the new `contentBody` / `productionItemMedia` rows / author fields. Two firing conditions:

1. **Source has never been enriched** (`enrichmentCompletedAt` IS NULL). Standard fetch — `withMedia` defaults to false (matches the auto-sweep cost model: 1 SC credit).
2. **Source IS enriched but has no archived video** for a video-bearing post type (Reel / TikTok / IG Story / etc.). Detected by `isVideoBearingPostType(source.postType) && !source.mediaS3Key && !(await hasAnyCarouselRow(source.id))`. The auto-sweep's `withMedia: false` default never archives MP4s, so a Reel that the cron successfully enriched can still be missing its video bytes. In this branch the route forces `enrichSingleItem(source.id, { withMedia: true, force: true })` — bumps the call to 10 SC credits but is the only way to backfill the MP4 in time for the seed step.

- **Files:** `src/app/api/production-items/[id]/repost/route.ts`, `src/app/api/production-items/[id]/cross-post/route.ts`. The `withMedia` / `force` flags are passed through to `src/lib/services/enrichment/orchestrator.ts:enrichSingleItem`.
- **Helpers:** `isVideoBearingPostType` in `src/lib/platform-media-rules.ts` (single source of truth for "this post type's primary asset is a video"); `hasAnyCarouselRow` in `src/lib/services/draft-media.ts` (cheap LIMIT 1 row probe).
- **Idempotent:** branch (1) short-circuits when the source is already enriched and has its media. Branch (2) re-runs with per-slide idempotency (`archiveCarouselMedia` skips slides whose `(itemId, index, sourceUrl)` is already archived). Re-running on a source that already has its MP4 is a 10-credit no-op INSERT, so the cost only kicks in for genuinely cold sources.
- **Failure-tolerant:** wrapped in try/catch. If upstream is broken or the source has no published link, the error is logged and the create proceeds. Never blocks the user's action.
- **Latency:** adds one Scrape Creators round-trip + S3 archive (typically 2–5 s for X tweets, 5–10 s for IG videos). The user explicitly opted into the wait — they prefer correct data over instant redirect.

### Descript publish + archive (2026-05-07)

Closes the loop on the clip-creation flow: when Descript finishes assembling a composition, render it to MP4, archive to our S3 bucket, and surface in the simulator on the clip's detail page. Auto-fires after every clip-creation path; can be re-triggered manually via the Actions dropdown to pull fresh edits.

**2026-08-09 incident — 7.3M-row queue runaway; every enqueue of this task now
carries `jobKey: descript-publish:<itemId>` + `jobKeyMode: "replace"` (all five
sites: both self-polls, both auto-chain kickoffs, the manual route).** Root
cause was NOT this task's logic: the May DB migration dropped
`graphile_worker._private_tasks`' primary key and unique constraint (identity
sequence also reset). graphile registers tasks with `ON CONFLICT DO NOTHING` —
with no unique constraint the conflict never fires, so every worker boot
re-inserted all ~55 identifiers (→7,473 rows), and because job inserts resolve
task by identifier, **every single enqueue inserted one job row per duplicate
task row** (~×3,974 by the end, +1 per enqueue). This task's 10s self-poll made
it the dominant victim: 5.8M pending rows, each *worked* poll spawning ~4k
more, ~490k rows/hour at peak. Fallout: repeated phase-1 re-kicks created real
Descript publish jobs (the "clip ready in Descript ×hundreds" notifications),
the dashboard's `descript-status` route seq-scanned the 2.9 GB table on every
poll (H12 timeouts = "server crashing"), and cross-post enqueues drowned.
Remediation: purged the queue (7.36M → 241 legit rows), rebuilt
`_private_tasks` (55 rows, pkey + unique restored, ambiguous task_ids resolved
by payload shape), `VACUUM FULL` (2,984 MB → 240 KB), and added the jobKeys as
belt-and-braces. **Diagnostic that cracked it:** `SELECT count(*), count(DISTINCT
identifier) FROM graphile_worker._private_tasks` — if those numbers ever
diverge again, the constraints are gone again. A one-row-per-instant burst
(`GROUP BY created_at ORDER BY count DESC`) shows the amplification factor.
Note: the popular first guess "millions of *failed* jobs" was wrong — only 263
jobs had failed; 7.17M had never been attempted because workers only fetch jobs
whose task_id matches the task rows registered at their own boot.

- **Files:**
  - `src/jobs/tasks/descript-publish-and-archive.ts` — self-polling task. Phase 1 calls `POST /jobs/publish` and stamps `descript_publish_job_id`. Phase 2 polls `GET /jobs/{id}` every 10s; on `job_state="stopped"` + `result.status="success"`, downloads the MP4 via `archiveRemoteToS3`, deletes prior Descript-published media rows (matched by `source_url LIKE 'https://production-273614-media-export.storage.googleapis.com/%'`, so manual uploads are preserved), **inserts the new `production_item_media` row at `index = 0`** (shifts every remaining row up by 1 first, via a two-pass negative-scratch UPDATE so the `(production_item_id, index)` unique constraint doesn't collide mid-renumber), mirrors the cover columns, and stamps `descript_published_at`. **Index-0 is the canonical slot for the rendered clip** — simulator `slides[0]` and the legacy `mediaS3Key` mirror (which picks the lowest-index row) both resolve to it. Inherited source media from `repost-seed` (which copies the parent's media preserving the parent's original index) gets pushed to index 1+ instead of squatting on index 0 and hiding the render. 15-minute deadline.
  - `src/jobs/tasks/descript-clip-resolve.ts` — auto-chains: after stamping `descript_composition_id` on the derivative item, enqueues `descript-publish-and-archive`. **Underlord settle delay (2026-05-20):** when the resolver finishes an agent path (`importMode=false`, i.e. Underlord just stopped), the publish enqueue runs with `runAt = now + DESCRIPT_UNDERLORD_SETTLE_MS` (default 60s). Descript flips the agent job to `stopped` as soon as instructions are dispatched, but the composition mutations (layout pack, captions, filler trims) can still be writing for ~30-60s afterwards; publishing immediately renders a pre-layout MP4. Cold-import (`importMode=true`) has no Underlord involved, so no delay. Same settle wait applies in `clip-idea-precise-cut.ts pollLayoutOnce` after the precise-cut layout-pack Underlord call stops. Override via env. Idempotent (no-op if already rendered).
  - `src/lib/descript.ts` — `publishDescriptComposition({projectId, compositionId, resolution, accessLevel})` returns `{jobId}`. `DESCRIPT_EXPORT_URL_PREFIX` constant identifies Descript's GCS export bucket for source-URL matching. **Dual-account routing (2026-08-10):** `authHeader(account?)` selects `DESCRIPT_API_TOKEN_HUBSPOT` when `account === 'hubspot'`, otherwise falls back to `DESCRIPT_API_TOKEN` (Pat's legacy account). All outbound call functions (`publishDescriptComposition`, `fetchDescriptJob`, `invokeDescriptAgent`, `duplicateDescriptComposition`, `cutSegmentWithRules`, `createDescriptProjectFromUrl`) accept `account?: string | null` and pass it to `authHeader`. Every call site reads `descript_account` from the item's DB row and threads it through. Existing rows with `descript_account IS NULL` use the legacy token with no behavior change. **All NEW projects go to `'hubspot'`** (`NEW_DESCRIPT_PROJECT_ACCOUNT` in `src/lib/services/descript-account.ts`) as of 2026-09-03: clip-queue promotions stamp it and carry it through the `clip-idea-precise-cut` payload (`descriptAccountFromPayload` — an explicit `null` in a payload means the legacy account and must NOT be `??`-defaulted away; only an absent field falls back to `'hubspot'`), and the draft-algorithm Descript step (`draft-algorithm/descript-step.ts`) — unmigrated in the 2026-08-10 change and briefly per-actor on 2026-09-03 (v837–v839) — now cold-imports pillars into `'hubspot'` and stamps both rows, while its warm path follows the pillar's existing stamp. The manual create-project route, cross-post re-aspect cold imports, and `coldImportPillar` hardcode `'hubspot'` as before. **Layout-pack registry (2026-09-03):** formats reference their Underlord layout pack via `formats.descript_layout_pack_id` → `descript_layout_packs` (name + Descript template-project id + page URL; rows validated at registration by `probeDescriptLayoutPack` in `src/lib/descript.ts`). `injectLayoutPackInstruction` (`src/lib/format-skill.ts`) splices a canonical apply-by-id instruction into the Skill's Descript section at every prompt-composition site: `loadPromotedClipFormat` (promote/reprocess/precise-cut service), the `clip-idea-precise-cut` layout phase, and the draft-algorithm Descript branch in `run.ts` (scoped so caption prompts never see it). The instruction includes the hard-won "query_layout_packs may return an empty list — do NOT stop there; apply by id" clause: Underlord's pack-listing tool is blind inside API-created projects, but apply-by-id works. One-shot backfill `scripts/backfill-descript-layout-packs.mjs` registered "Reels Layout", pointed the three starter-story clip formats at it, and cleaned pack prose out of all 12 Skills.
  - `src/app/api/production-items/[id]/sync-descript-publish/route.ts` — manual re-trigger. Race guard: returns 409 if a render is already in flight, unless `{force: true}` is passed (used by the Retry button on a failed pill).
  - `src/lib/services/enrichment/shared.ts` — `archiveRemoteToS3` handles files up to 2 GB. Any file with a `Content-Length` ≤2 GB is streamed directly to S3 via `Readable.fromWeb(res.body)` + `putObjectFromStream` (constant memory). Files >2 GB: rejected with a hard error (was 500 MB until 2026-10-02, when a 958 MB Descript render could never archive). Servers that omit `Content-Length` fall through to the `arrayBuffer()` buffer path, capped at 200 MB. (2026-09-19: buffering every sub-200 MB file held a Descript render in RAM and pinned the 512 MB worker at R14 — 529M/103% for an hour+ — so streaming no longer waits for the 200 MB mark.) (2026-08-25: Descript was rendering some 1080p compositions at ~242 MB, silently poisoning the `media-heavy` graphile-worker queue on retries.)
  - `src/app/api/production-items/[id]/descript-status/route.ts` — extended to return a `publish: { state, jobId, publishedAt, error }` block. Pill polls every 10s while `state === "rendering"`.
- **Schema:** columns on `production_items`:
  - `descript_account` — which Descript account owns this item's project. `NULL` = Pat's legacy account (`DESCRIPT_API_TOKEN`); `'hubspot'` = HubSpot shared account (`DESCRIPT_API_TOKEN_HUBSPOT`). Stamped at project-creation time; never changes after that. Migration: `drizzle/0100_giant_molly_hayes.sql`.
  - `descript_publish_job_id` — current/last publish job id (null = idle).
  - `descript_published_at` — when the MP4 archive completed.
  - `descript_publish_error` — last error if failed (truncated to 1000 chars).
  - Derivable states: `idle` (both null), `rendering` (job id set, not published, no error), `rendered` (published_at set), `failed` (error set).
- **Race condition:** every polling tick re-reads `descript_publish_job_id` from the row; if it doesn't match the payload's job id (the user clicked Sync mid-poll and a fresh job kicked off), the stale poller bails.
- **Failure tolerance:** task throws on Descript errors / timeout; graphile-worker retries with backoff. Every failure path — including the Phase-1 kickoff call to `publishDescriptComposition` (fixed 2026-08-29) — stamps `descript_publish_error` before rethrowing, so the error is surfaced via the pill with a Retry button. **Any path that throws without stamping leaves the row in the derivable `rendering` state forever** (stale job id, no error, no `published_at`): the pill spins, no Retry appears, and the only signal is a Sentry event once the job exhausts its 25 attempts days later. That's what stranded item `78b7cc20` from 2026-08-12 to 2026-08-29 after its Descript composition was deleted.
- **UI:** Actions dropdown gains a "Download from Descript" item when `hasDescriptProject && descriptCompositionId`. The `DescriptStatusPill` shows a Render section inside its popover with rendering/rendered/failed sub-state and a Retry/Re-sync button. Once `descript_published_at` flips, the next page-data refresh returns the new media row and the simulator re-renders with the actual MP4.

### Canva integration — REMOVED (2026-10-03)

The Canva Connect integration (`canva-create-copy`, `canva-export-design`, `canva-export-page-video`, `src/lib/canva*.ts`, `scripts/canva-*.mjs`, and the `is_canva_format` toggle) was deleted 2026-10-03. The `canva_*` columns on `production_items`, `formats.is_canva_format` and the `canva_oauth` table are deliberately KEPT as inert historical data — nothing reads or writes them. Its job is done in-app by the design editor (see `design-render`). Do not re-add a Canva API path; `CANVA_*` env vars can be unset on Heroku. Historical `content_revisions` / activity rows may still carry `source.tool = "canva"`, which is why the union keeps that literal.

- **Cross-derivative leak fix (2026-05-12):** the descript-status endpoint now short-circuits when the item's own descript_* columns are all NULL. Without this gate the trigger lookup walked up to the pillar and picked up Descript triggers from sibling derivatives, so a Tech Stack Slideshow item showed "Descript ready" because the pillar happened to have a clip in flight.

### Manual media upload to drafts (X + Instagram, 2026-05-07)

Browser-driven companion to `archiveCarouselMedia` (enrichment-time URL ingest) and `seedRepostContent` (repost-time row mirror). All three write into the same `production_item_media` table with identical column conventions — that's the **single shared schema** for media on a production item.

- **Files:**
  - `src/lib/services/draft-media.ts` — primitive: `addMediaRowsToDraft`, `removeMediaRowFromDraft`, `validateMediaForPostType`, `X_ALLOWED_CONTENT_TYPES`, `MAX_IMAGE_BYTES` (15 MB), `MAX_VIDEO_BYTES` (200 MB). No S3 calls — pure DB + validation. Both routes below funnel through it.
  - `src/app/api/production-items/[id]/media/presign/route.ts` — POST. Validates the batch against the post-type rules + per-file size + content-type allowlist (`image/jpeg|png|gif|webp` + `video/mp4|quicktime`). Issues 15-min presigned PUT URLs via `getPresignedPutUrl`. Refuses on `status === "Published"`.
  - `src/app/api/production-items/[id]/media/route.ts` — POST (confirm). HEAD-checks each S3 key landed, re-runs the validator (defense-in-depth), inserts rows in one `db.transaction`, and mirrors the new index 0 onto `production_items.media_s3_*` + `poster_s3_key` so cover-thumbnail consumers (queue/list views) see the latest cover. Returns presigned GET URLs for the new rows so the simulator renders without a full refetch.
  - `src/app/api/production-items/[id]/media/[mediaId]/route.ts` — DELETE. Drops the row, recomputes the legacy single-cover columns from the new index 0 (or nulls them when empty). **Does not delete the S3 object** — the same `s3_key` may be referenced by another item (reposts share keys). Orphan-cleanup is a separate concern.
- **Per-platform rules** (encoded in `validateMediaForPostType`):
  - `x`: combined ≤4 photos OR ≤1 video, no mixing.
  - `instagram_post`: combined ≤10 items, photos and videos can mix freely (Meta carousel limit).
  - `instagram_reel`: exactly 1 video, no photos.
  - `instagram_story`: exactly 1 photo OR 1 video.
  - Other post types refuse manual upload (explicit allowlist — adding LinkedIn/TikTok/YouTube means extending the validator + `dropZoneOptionsForPostType`).
- **Per-platform dropzone config** (`dropZoneOptionsForPostType` in `src/lib/services/draft-media.ts`) supplies the file-picker `accept` string + max-total + the "Add ..." button label per post type. Drives client-side UI; server-side validator is the source of truth.
- **Refuses on published items:** both routes check `item.status === "Published"` and return 400. Server-side gate is the source of truth; client also hides the dropzone via the `editable` prop.
- **No worker, no background job.** The browser does presign → PUT → confirm in three round-trips; the simulator drops in a placeholder + spinner per file and refetches on success.

### `capture-velocity-snapshot` — per-post scheduled velocity snapshots

Measures how fast each Published original is growing by taking up to **five** Scrape-Creators view-count snapshots at fixed post ages (15m, 30m, 1h, 2h, 4h). The cross-post scanner reads those snapshots to decide which posts are "taking off."

**Why this design.** Earlier iterations used a blanket `*/15` cron (`fresh-metrics-sync`) that hit SC for every item <72h old on every sweep — ~4,800 SC calls/day. That was both expensive and produced inconsistent data (a snapshot at age 14h tagged nothing meaningful). The per-post scheduled design fires exactly 5 SC calls per post, each aligned to a known age, yielding clean comparable data across items.

#### Data model

`view_snapshots` table (`src/lib/db/schema.ts`):

| Column | Notes |
|---|---|
| `id` | bigserial PK |
| `production_item_id` | FK → `production_items.id`, cascade-delete |
| `views`, `likes`, `comments` | point-in-time counters. CHECK: `views >= 0`. |
| `taken_at` | when this row was written |
| `post_age_minutes` | actual age (in minutes) when snapshot was taken. Informational; may differ from checkpoint target by a few minutes due to worker dispatch latency. CHECK: `>= 0`. |
| `checkpoint_key` | one of `'15m' \| '30m' \| '1h' \| '2h' \| '4h'`. **Authoritative** identifier for which checkpoint this snapshot represents. CHECK constraint enforced at the DB. |

**Invariants** (enforced at the DB):
- `checkpoint_key` is non-null and one of the 5 valid keys.
- `UNIQUE (production_item_id, checkpoint_key)` — no item has two snapshots for the same checkpoint.
- `post_age_minutes >= 0`, `views >= 0`.

The **checkpoint configuration** lives in `src/lib/velocity-checkpoints.ts` and is the single source of truth for timing. Each entry is `{key, offsetMinutes, windowMin, windowMax}`:

| Key | Target age | Acceptance window | Gap to next |
|---|---:|---|---:|
| `15m` | 15 min | 9–22 | 1 min |
| `30m` | 30 min | 23–45 | 1 min |
| `1h` | 60 min | 46–90 | 10 min |
| `2h` | 120 min | 100–179 | 36 min |
| `4h` | 240 min | 215–300 | 2 h |
| `8h` | 8 h | 7–12 h | 8 h |
| `24h` | 24 h | 20–36 h | 4 h |
| `48h` | 48 h | 40–72 h | — |

Windows are **non-overlapping** by design — any age maps to at most one checkpoint. Adjacent gaps are intentional and get rejected by the window check (indicates a job fired out of band).

#### Lifecycle of one snapshot

```
Item becomes Published
   │
   ▼
scheduleVelocitySnapshots(itemId, publishedAt)   // src/jobs/tasks/capture-velocity-snapshot.ts
   │  ┌── SELECT already-captured checkpoints for this item
   │  │     → skip those                         (skippedCaptured++)
   │  ├── For each remaining checkpoint:
   │  │     if now > publishedAt + windowMax:     (skippedPast++)
   │  │       skip — window closed
   │  │     else:
   │  │       runAt = max(target, now + 5s)      // fire immediately if target past but window open
   │  │       enqueue with jobKey `velocity-<id>-<cp>`   (scheduled++)
   │
   ▼  … runAt elapses, worker picks up job …
captureVelocitySnapshotTask({ productionItemId, checkpointKey })
   │  ┌── validate checkpointKey is a known key  (throw otherwise)
   │  ├── SELECT item by id
   │  │     missing / deleted       → log info, return (no SC call)
   │  │     status !== 'Published'  → log info, return
   │  │     publishedAt null        → log warn, return
   │  ├── SELECT any existing snapshot for (item, checkpoint)
   │  │     already captured        → log info, return (no SC call)
   │  ├── compute age = now - publishedAt
   │  │     age outside window      → log warn, return (no SC call)
   │  ├── refreshItemMetrics(itemId)                            → 1 SC call
   │  │     refresh failed / returned null views → log info, return
   │  ├── INSERT into view_snapshots (views, age, checkpoint_key)
   │  │     unique-key violation caught → log info, return
   │  └── success
```

#### Edge cases and guards

| Scenario | What happens |
|---|---|
| `publishedAt` is null at schedule time | `scheduleVelocitySnapshots` returns early; 0 jobs enqueued |
| `publishedAt` is a string we can't parse | Same — returns early |
| `publishedAt` is in the far past (4h+) | All 5 checkpoint windows already closed; 0 jobs enqueued; `skippedPast = 5` |
| Item re-synced 30 min after publish | 15m window closed → skipped; 30m/1h/2h/4h scheduled. If 30m already captured (prior run), `skippedCaptured` increments instead |
| Item discovered by sync at age 18m | 15m's target was 3 min ago but its window [9, 22] is still open → fire immediately at `now + 5s`; on execution, age ≈ 18, passes the window check, snapshot written |
| Item's `publishedAt` differs on a later SC sync | Sync no longer corrects the stamp on UPDATE (per insert-only policy added 2026-04-25), so no re-scheduling happens. The original schedule from INSERT stands. If `publishedAt` was wrong at INSERT time, the per-checkpoint in-window check at fire time skips out-of-window jobs |
| Item deleted between schedule and fire | Task's `deletedAt` guard skips; no SC call |
| Item un-published between schedule and fire | Task's `status !== 'Published'` guard skips; no SC call |
| Job retries past its window (rare) | Task's age-within-window guard rejects; no SC call; no misleading row |
| Two jobs race to write the same (item, cp) | DB unique index rejects the second; task catches `duplicate key` and logs; no crash |
| Platform returns no view signal (LinkedIn with no likes yet) | Task logs "no-snapshot"; no row written; 1 SC credit spent |
| Invalid `checkpointKey` in payload | Task throws up-front; graphile-worker marks the job failed; no DB work done |

#### Cost

- **Per post:** up to 8 SC calls if every checkpoint lands in its window (early ones within hours of publish, late ones over 2 days). Fewer for late-discovered posts (whichever windows are still open).
- **At current volume** (~17 Published originals/day): ~136 SC calls/day for velocity data (≤8 × 17). Still ~35× cheaper than the old `fresh-metrics-sync` design (~4,800/day).
- Baseline `performance-decay` runs on the existing tiered cadence (hourly for <24h, 6h for 1–7d, etc.) independent of this.

#### Enqueue callsites

| File | Branch | `publishedAt` source |
|---|---|---|
| `src/lib/services/account-content-sync.ts` | INSERT (new post discovered) | SC-reported timestamp |
| `src/lib/services/account-content-sync.ts` | UPDATE (existing post re-synced) | _no-op since 2026-04-25_ — UPDATE branch does not re-schedule; publishedAt is now insert-only |
| `src/app/api/production-items/route.ts` | POST (add-from-link) | body `publishedAt` (from SC preview) or `new Date()` |
| `src/app/api/production-items/route.ts` | PUT (link added on already-Published) | existing `publishedAt`, or stamped `new Date()` on fresh transition |
| `src/app/api/production-items/[id]/publish/route.ts` | POST mode=`publish` (Ready→Published transition) | existing `publishedAt`, or stamped `new Date()` on first publish |

#### Testing

Full test suite (`src/lib/velocity-checkpoints.test.ts` + `src/jobs/tasks/capture-velocity-snapshot.integration.test.ts`) covers every edge case above. Run:
```
npm run test              # both unit + integration
npm run test:unit         # unit only
npm run test:integration  # hits DATABASE_URL from .env.local
```
Integration tests mock `refreshItemMetrics` (no SC credits spent) and the `enqueue` helper (no real worker jobs created). Disposable production_items fixtures are cleaned up per-test.

#### Troubleshooting

```sql
-- How many snapshots and of what kind exist right now?
SELECT checkpoint_key, count(*) AS rows,
       min(post_age_minutes) AS min_age, max(post_age_minutes) AS max_age
FROM view_snapshots GROUP BY 1 ORDER BY 1;

-- Pending velocity jobs (should be 0-5 × recent-Published-items)
SELECT key, run_at, attempts, last_error
FROM graphile_worker.jobs
WHERE task_identifier = 'capture-velocity-snapshot'
ORDER BY run_at LIMIT 20;

-- Any items failing repeatedly? (attempts >= 1 is a red flag; the task
-- shouldn't normally throw)
SELECT key, attempts, last_error
FROM graphile_worker.jobs
WHERE task_identifier = 'capture-velocity-snapshot' AND attempts >= 1;

-- Recent Published originals that got no velocity data at all
-- (likely null publishedAt or platform returned no views)
SELECT pi.id, pi.title, pi.published_at
FROM production_items pi
LEFT JOIN view_snapshots vs ON vs.production_item_id = pi.id
WHERE pi.status = 'Published'
  AND pi.source_type = 'original'
  AND pi.deleted_at IS NULL
  AND pi.published_at > now() - interval '6 hours'
GROUP BY pi.id, pi.title, pi.published_at
HAVING count(vs.id) = 0
ORDER BY pi.published_at DESC;
```

### Cross-post candidate queue (v3) — live percentile-within-format view
- **Trigger:** none. `selectCrossPostCandidates({ brand })` runs synchronously on every `GET /api/cross-post-queue?brand=…` (the Cross-post tab fetches it on page load). No graphile-worker task, no cron.
- **Files:** `src/lib/services/cross-post-candidates.ts` (algorithm), `src/app/api/cross-post-queue/route.ts` (entry), `src/components/dashboard/cross-post-queue-table.tsx` + `cross-post-triage-dialog.tsx` (UI), `src/lib/cross-post-compat.ts` (still the source of truth for which target post types are eligible).
- **Inputs:** `productionItems.views` (kept fresh by `performance-decay`'s decay-tier sync — <6h stale for items <7d old); `contentEvents` rows of type `cross_post_dismissed` (30-day TTL hide-list).
- **Outputs:** read-only response. The actual cross-post production items are created on click via `POST /api/production-items/[id]/cross-post` with `assign:true`, which lands them as `Assigned` rows for an editor.
- **Rules:**
  - **Candidate window:** published items from the last 21 days. `sourceType` ∈ {`original`, `repurposed`, `repost`} — `cross_post` is excluded (no recursion). Notion-authoritative post types (long-form YT pillars) excluded.
  - **Cohort:** same `format` over the last 90 days, cross-brand. Lifetime cohort floor is 0 (a brand-new format with one prior post still gets a noisy P50 — operators dismiss what they don't want); per-checkpoint cohort floor is 5 (velocity baselines need at least a handful of points to be meaningful). Formats with no cohort at all auto-admit and are tagged `NEW` in the badge.
  - **Hotness signals:** for each candidate we compute up to two flavors of ratio and take the strongest:
    - **Lifetime** — cumulative `views` ÷ format's lifetime P50.
    - **Velocity** — for each `view_snapshots.checkpoint_key` available on the candidate (15m / 30m / 1h / 2h / 4h / 8h / 24h / 48h), `views_at_checkpoint` ÷ format's same-checkpoint P50.
  - **Admission:** max ratio ≥ 0.8× — within 20% of the median (lowered from 1.0× on 2026-11-17 so more lands in the queue; or auto-admit when no cohort exists). Sort by max ratio desc. The top signal drives the badge label (`8.7× 1h` vs `1.8× lifetime`) and a `whyHot` explainer string is computed server-side and surfaced in the modal + tooltip.
  - **Why P50 instead of P75:** young posts haven't had time to accumulate the lifetime views that the 90-day cohort has, so the lifetime gate is biased against them. P50 (median) surfaces ideas that beat the average without flooding the queue. Velocity comparisons are age-fair (snapshot-vs-snapshot) and not affected.
  - **Already-done dedup:** drop a candidate if every eligible `(target account, target post type)` pair already has a `productionItems` row with `sourceType='cross_post'` and `repostedFromItemId = candidate.id`. Modal still shows partially-done state (per-target disabled cards "Already posted · Xd ago") when some targets remain. The check walks the candidate's DOWNSTREAM repost tree only (descendants reached via `reposted_from_item_id` edges) — it does *not* walk up to the lineage root and then back down through siblings. A repost is its own content event for cross-posting purposes; the ancestor's months-old cross-posts shouldn't gate it. See HUBANDSPOKE-? (2026-05-15) for the regression that prompted this when an "up-then-down" walk was briefly the behavior.
  - **Dismissal:** "Not interested" → `POST /api/production-items/[id]/cross-post-dismiss` writes a `contentEvents` row with `type='cross_post_dismissed'`. The candidate selector hides it for 30 days; after that it can resurface if it's still hot.
  - **Format compat:** unchanged from v2 — `compatibleTargetsFor()` matrix gates which target post types appear as cards in the modal.

### v2 cross-post scanner (`cross-post-scan`) — REMOVED 2026-05-02
v2 (LLM-recommended source × target pairs admitted to the queue at ≥70 confidence) was retired in favor of the v3 candidate queue above. `runCrossPostScan`, `cross-post-recommend.ts`, the manual `/api/cross-post-scan` route, the graphile-worker task, and `scripts/run-cross-post-scan.mjs` are all deleted. `cross_post_decisions`, `crossPostFitVerdicts`, `crossPostRules`, and `productionItems.crossPostConfidence` remain for historical reads (retrospective at `/[brand]/accounts/cross-posting`); see Planned-removal in `docs/features.md`.

### `account-refresh-sweep` — weekly metadata refresh
- **Trigger:** cron `0 17 * * 1` (Mondays 17:00 UTC)
- **Files:** `src/jobs/tasks/scheduled.ts:125-147`
- **Inputs:** active, non-deleted `accounts` on SC-supported platforms (`youtube, instagram, x, tiktok, linkedin, threads, facebook`)
- **Outputs:** enqueues one `account-refresh` job per account, `jobKey: account-refresh-{id}`
- **Downstream:** `account-refresh`
- **Rules:** explicitly skips `newsletter` and `other` (no SC coverage)

### `my-work-digest` — My Work morning email (my-day M4)
- **Trigger:** cron `0 12 * * 1-5` (12:00 UTC weekdays; 8am EDT / 7am EST).
- **Files:** `src/jobs/tasks/scheduled.ts` (`myWorkDigestTask`),
  `src/lib/my-work/digest.ts` (`buildMyWorkDigest`, pure, unit-tested),
  `src/lib/my-work/queries.ts` (`loadMyWorkDigest`), `src/lib/email.ts`
  (`sendMyWorkDigestEmail`).
- **Inputs:** the same reads as `/my-work` (`getMyWork` + `getRowNews`).
  Recipients = users with the `myWorkDigest` flag AND
  `users.my_work_digest_enabled = true` (opt-out, default true) AND not
  deactivated (`users.deactivated_at IS NULL`, 2026-10-28). The flag is
  `everyone: true` since 2026-10-26 (Pat-only 10-23 → 10-26), so in practice
  every account that hasn't opted out; ~12–15 have something waiting on a
  given weekday.
- **Outputs:** one HubSpot SMTP send per recipient with something on their
  turn or to review; nothing waiting → no email. No DB writes.
- **Idempotency:** per-person sends are wrapped and the task never throws,
  so graphile never retries it and nobody gets two.
- **Preview / opt-out:** `/my-work/email` renders the exact email for the
  signed-in person and has the on/off switch (`PATCH /api/my-work/digest`).
- **Order and reasons:** send-backs, then new comments and posts handed to
  you since your last action ("Handed to you by …", my-day M9), then To
  review oldest first, then Your turn.
- **Answer links (2026-10-28):** To review lines say how long they've waited
  (`getStatusSinceMany`, falling back to `updatedAt`) and carry Approve /
  Already posted / Not this one links to `/my-work/answer/[id]?a=…`. The
  links only open a page; the answer saves on the tap there, so mail
  scanners that follow links change nothing. Rules in
  `src/lib/my-work/answer.ts`.
- **Your wins (2026-11-09, wins-reach-makers M4):** under the button, up to
  3 posts the recipient is the editor of whose `win_note` the `winner-notes`
  cron wrote since the previous run (`previousDigestSend`: the latest
  weekday 12:00 UTC at least an hour back, so Monday covers Friday on), each
  with its ×N and the note. The cron notes a post once, so a win is in one
  email. `getMyNewWins` in `queries.ts`. Never in the subject and never a
  reason to send: nothing waiting still means no email.
- **Stuck hand-offs first (2026-11-02, handoffs-dont-stall M3):** a To
  review or Ready To Publish row that has sat 3+ days in that status (same
  rule as In Production's "waiting Nd", `src/lib/production/waiting.ts`;
  status time from `getStatusSinceMany`, falling back to `updatedAt`) ranks
  right after send-backs and new comments, its line says "Ready To Publish,
  waiting N days", and one line under the subject counts them ("N of these
  have waited 3+ days to move on"). Assigned rows never get a wait.

### `daily-scorecard-email` — daily publish-count scorecard
- **Trigger:** cron `0 13 * * *` (13:00 UTC daily). 9am EDT during DST,
  8am EST in winter — see DST note in `src/jobs/crontab.ts`.
- **Files:** `src/jobs/tasks/scheduled.ts` (`dailyScorecardEmailTask`),
  `src/lib/services/scorecard.ts` (data),
  `src/lib/email-templates/daily-scorecard.ts` (rendering),
  `src/lib/email.ts` (`sendDailyScorecardEmail`)
- **Recipients:** `daily_scorecard_email_enabled = true` and not deactivated
  (`deactivated_at IS NULL`, 2026-10-28).
- **Inputs:** rolling 7-day publish counts (`publishedDate` in [today−7, today)
  vs [today−14, today−7)). Recipients = users with
  `daily_scorecard_email_enabled = true`.
- **Outputs:** one HubSpot SMTP send per recipient. No DB writes. Admin
  recipients also get the AI-spend spike line when a feature spiked yesterday
  (`getAiSpendSpikes`, `src/lib/services/ai-spend.ts`, 2026-11-17; see AI
  call metering below). Non-admins never see AI spend.
- **Downstream:** none.
- **Preview / dogfood:** admin-only `GET /api/admin/scorecard-email/preview`
  renders the HTML in-browser; append `?send=me` to send the rendered
  email to the logged-in admin's address (real email send).
- **Recipient gate:** the column is the source of truth — `role='admin'`
  is not re-checked at send time. If a non-admin gets the flag set, they
  get the email. Toggle from `/settings/users` (admin-only UI) or via
  direct SQL.
- **Failure mode:** each send is wrapped; one email-send failure increments
  the `failed` counter and logs but does not starve the rest of the batch.
  The whole task is retried by graphile-worker on uncaught exceptions
  (e.g. DB unavailable), but a per-recipient failure does not retry.

### `sc-credits-watch` — Scrape Creators credit-exhaustion alert
- **Trigger:** cron `*/15 * * * *` (every 15 minutes).
- **Files:** `src/jobs/tasks/scheduled.ts` (`scCreditsWatchTask`),
  `src/lib/services/sc-credits-watch.ts` (detection + dedupe),
  `src/lib/email.ts` (`sendScCreditsExhaustedEmail`),
  `src/lib/services/alert-recipients.ts` (`ALERT_RECIPIENTS`)
- **Inputs:** `sc_call_log` rows in the last hour where `ok=false` and
  notes match `%out of credits%` or `%(402)%`.
- **Outputs:**
  - Email to every address in `ALERT_RECIPIENTS` (Pat + Sam). Updated
    2026-05-18 from the prior `daily_scorecard_email_enabled` opt-in
    list — credit-exhaustion blocks the workflow and needs to reach the
    operators who can act on it regardless of any per-user opt-in.
  - One `sync_logs` row with `sync_type='sc-credits-alert'` per send for
    dedupe — the next 4 hours of ticks read this and skip emailing.
  - Drives the dashboard banner indirectly: `/api/sc-credits-status`
    reads the same detection helper and `<ScCreditsBanner>` polls it
    every 60s on every dashboard page.
- **Downstream:** none. The banner clears itself the moment SC starts
  returning 200s again — no manual reset needed.
- **Why every 15 min and not the 60s the banner polls:** the banner is
  the user-facing surface (instant visibility); the cron's only job is
  to send one email on state transition, where 15-min granularity is
  fine and avoids hammering the mail provider on flapping.

### `descript-credits-watch` — Descript AI-credit exhaustion alert
- **Trigger:** cron `*/15 * * * *` (every 15 minutes). Added 2026-05-18.
- **Files:** `src/jobs/tasks/scheduled.ts` (`descriptCreditsWatchTask`),
  `src/lib/services/descript-credits-watch.ts` (detection + dedupe),
  `src/lib/email.ts` (`sendDescriptCreditsExhaustedEmail`),
  `src/lib/services/alert-recipients.ts`
- **Inputs:** `graphile_worker.jobs` rows updated in the last hour where
  `task_identifier` is one of `descript-clip-resolve`,
  `descript-derivative-create`, `descript-publish-and-archive`, or
  `clip-idea-precise-cut`, AND `last_error` matches
  `%Insufficient AI credits%` or `%Out of AI credits%`.
- **Outputs:**
  - Email to `ALERT_RECIPIENTS` (Pat + Sam) — same fixed list the SC
    watcher uses.
  - One `sync_logs` row with `sync_type='descript-credits-alert'` per
    send for dedupe — the next 4 hours of ticks skip emailing.
  - Drives the dashboard banner indirectly: `/api/descript-credits-status`
    reads the same detection helper and `<DescriptCreditsBanner>`
    polls it every 60s on every dashboard page.
- **Downstream:** none. The banner auto-clears within ~1 minute of the
  first Descript job retrying successfully (a successful job leaves the
  queue → row disappears from the view → count drops to zero).
- **Why graphile_worker.jobs and not a dedicated descript_call_log:**
  there's no Descript-side call log table today and standing one up
  just for this alarm would be over-engineered. The queue view already
  carries the upstream's verbatim error in `last_error` and tracks
  `updated_at` on every retry, which is the auto-resolve signal.

### `yt-archive-watch` — home-machine YouTube archiver watchdog
- **Trigger:** cron `45 * * * *` (hourly at :45). Added 2026-06-09 after the
  home cron silently failed for 3 days (the repo checkout it `git pull`s was
  switched off the branch carrying its `--since-days` flag support — fixed by
  landing the flags on `main`, but the class of failure is "anything that
  stops the home Mac's hourly run", which nothing server-side noticed).
- **Files:** `src/jobs/tasks/scheduled.ts` (`ytArchiveWatchTask`),
  `src/lib/services/yt-archive-watch.ts` (detection + dedupe),
  `src/lib/email.ts` (`sendYtArchiveBehindEmail`),
  `src/lib/services/alert-recipients.ts`
- **Inputs:** `productionItems` where `status='Published' AND youtube_id IS
  NOT NULL AND media_s3_key IS NULL AND deleted_at IS NULL AND
  COALESCE(youtube_download_attempts,0)=0`,
  brand in the watched set, published more than 12h ago (grace window) and
  within the last 30 days (the home cron's own look-back).
- **Outputs:**
  - **Sentry event** every tick while broken — fingerprinted to one grouped
    issue (`yt-archive-behind`) so alert rules fire on new/regression and the
    event count is the "still broken" heartbeat.
  - Email to `ALERT_RECIPIENTS` (Pat + Sam), deduped to one per 6h via
    `sync_logs.sync_type='yt-archive-alert'`.

    **The email deliberately does not assert a cause.** It only knows items
    aren't being archived; it cannot distinguish "Mac is off" from "downloads
    failing" from "Heroku creds expired". It claimed *"has likely stopped
    running"* twice in a row (2026-07-30, 2026-08-06) and named the wrong reason
    both times — sending people to `heroku login` for a memory problem, and to
    the launchd job for a credentials problem. It now says runs aren't
    completing, points at the log as authoritative, and includes an exit-code
    decoder (0/2 ran fine · 6 Heroku creds · 8 host OOM · other = bailed early;
    4 = pinned tree / sandbox profile missing → re-run `install.sh --no-prompt`).
- **Downstream:** none. Once the home cron is healthy it backfills
  automatically (it looks back `RUN_SINCE_DAYS`) and the alert self-clears.
- **Why attempts=0 and not "no media":** `archive-yt-local.ts` increments
  `youtube_download_attempts` on success AND failure, so attempts=0 past the
  grace window means the cron never even saw the item — machine off, wrapper
  broken, checkout wedged. Items with attempts>0 are per-video failures
  (dead/private/bot-gated), which are expected and not systemic.
- **This invariant was false until 2026-07-30.** `archiveOne` returned early on
  the "all player-client strategies failed" path instead of throwing, skipping
  the catch block that does the increment. So the single most common systemic
  failure — every strategy timing out — looked identical to "the Mac is off",
  and the watchdog emailed Pat + Sam that the archiver had *stopped running*
  while it was in fact running hourly and failing on those exact items. It also
  meant those items never aged past the `attempts < 3` candidate filter, so each
  hourly run re-downloaded the same doomed videos. Fixed at
  `scripts/archive-yt-local.ts:267` (throw, don't return). **When reading a
  `yt-archive-behind` alert, confirm against
  `~/Library/Logs/hubandspoke-yt-archive.log` before concluding the cron is
  down** — attempts=0 is now trustworthy, but the log is authoritative.
- **`deleted_at IS NULL` is load-bearing (added 2026-09-12).** The home cron's
  candidate query filters soft-deleted rows (`scripts/archive-yt-local.ts`), so
  a deleted item is never archived *by design* — its `youtube_download_attempts`
  stays 0 forever. Without the matching filter here, one soft-deleted item trips
  the watchdog every tick for the full 30-day look-back: a Sentry event hourly
  plus an email to Pat + Sam every 6h, all describing a cron that is running
  fine. Caught in production by item `48b994d6` (brand futurepedia, published
  2026-09-11 18:30Z, deleted 20 minutes later at 18:50Z) — the archiver logged
  `0 candidates` on every hourly tick while `yt-archive-behind` fired. **Any
  predicate added to the home cron's candidate query has to be mirrored here**,
  or the watchdog alarms on work the archiver was never going to do.

### `format-editor-rules` — "what editors keep changing", per format
- **Trigger:** cron `0 14 * * *` (daily), but each format refreshes at most
  weekly (`rulesAreStale`, 6.5 days) — daily so a fresh deploy or a format
  that just crossed the bar gets rules the same day. Added 2026-10-30
  (drafts-learn M4).
- **Files:** `src/jobs/tasks/scheduled.ts` (`formatEditorRulesTask`),
  `src/lib/services/draft-algorithm/editor-rules.ts` (`refreshEditorRules`,
  `summarizeEditorRules`, `parseEditorRules`), pairs from
  `loadEditorRewrites` in `editor-rewrites.ts` (same query the draft prompt's
  WHAT EDITORS CHANGED block uses, `limit` 12).
- **Inputs → outputs:** every `formats` row; a format with < 4 pairs or fresh
  rules is skipped (no LLM call). Otherwise one `claude-haiku-5-5` call with a
  pinned `return_rules` tool → 1–5 cleaned rules (`parseEditorRules`) →
  `formats.editor_rules = {rules, pairCount, generatedAt, model}`.
- **Failure:** fail-soft per format — an API error or empty answer logs a
  warning and keeps last week's rules; the task itself only throws on a DB error
  (graphile retries; a rerun is idempotent).
- **Never** writes `formats.instructions`: the format page's "Add to Skill"
  does that, one rule at a time, through the normal autosave.

### `winner-notes` — "why it won" under the dashboard's winners and on the post page
- **Trigger:** cron `40 */3 * * *`. Added 2026-10-31 (build loop, whats-working M2).
- **Files:** `src/jobs/tasks/scheduled.ts` (`winnerNotesTask`),
  `src/lib/services/winners/why-it-won.ts` (`refreshWinNotes`, `buildWhyPrompt`,
  `parseWhyNote`, `explainWinner`); winners come from `getRecentWinners`
  (`src/lib/db/winners.ts`, the same rules as the strip).
- **Inputs → outputs:** every enabled brand's winners of the last 7 days, best
  lift first, up to `WIN_NOTES_PER_BRAND` (20; was the strip's 5 until
  2026-11-09, when the post page started showing the note on any winning post —
  wins-reach-makers M2). A winner that
  already has `win_note`, or has no text / no baseline posts to compare, is
  skipped (no LLM call). Otherwise one `claude-haiku-5-5` call with a pinned
  `return_note` tool, reading the winner's format, title, hook, on-screen text and
  caption next to the same account + post type's 5 baseline posts closest to
  its median → one sentence ≤ 180 chars →
  `production_items.win_note = {note, lift, generatedAt, model}`. Written once;
  never refreshed, never on a page load.
  **2026-11-12 (wins-reach-makers M3):** right after writing a note, `notifyEditorOfWin`
  (`src/lib/services/notifications.ts`) inserts one `notifications` row (kind `win`) for the
  post's editor — skipped when there is no editor, the editor is deactivated, or a win row
  already exists for that person + post. No email is queued. The log line adds `notified=N`;
  a notify failure is logged and doesn't stop the run (the note is already saved).
- **Failure:** fail-soft per winner — an API error or empty answer logs a warning
  and leaves the note null, so the next run retries. The task only throws on a
  DB error (graphile retries; idempotent).

### `winners-email` — Monday "beat their usual" email
- **Trigger:** cron `0 13 * * 1` (13:00 UTC Mondays = 9am EDT / 8am EST), after
  `winner-notes` has had the weekend to write notes. Added 2026-10-31
  (whats-working M4, idea aaeca7).
- **Files:** `src/jobs/tasks/scheduled.ts` (`winnersEmailTask`),
  `src/lib/services/winners/weekly-email.ts` (`loadWinnersEmailBrands`),
  `src/lib/winners/email.ts` (`buildWinnersEmail`, pure, unit-tested),
  `src/lib/email.ts` (`sendWinnersEmail`).
- **Inputs:** for every enabled brand, the dashboard strip's winners
  (`getRecentWinners`, last 7 days, ≤ 5) and format scoreboard
  (`getFormatScoreboard`, last 28 days; top 3 in the email), plus its quiet
  channels (`getQuietChannels`: account × post type with ≥ 10 published,
  linked posts in 30 days and ≥ half at 0 likes — `quietChannels` in
  `src/lib/channel-reach.ts`; worst 3 in the email, channels-worth-it M4).
  Quiet channels alone never send the email.
  Also its videos still worth cutting (`getVideosWorthCutting` in
  `src/lib/pillar-wins/query.ts`: long videos whose published clips beat the
  brand's usual clip, 90 d, ≥ 1.5×, that still have `suggested` clip ideas;
  top 3, clips-win-by-video M4, fail-soft to none). They never send the email
  on their own either. Read once, shared
  across recipients. Recipients = `loadWinnersEmailRecipients`: every user
  with `deactivated_at IS NULL` and `winners_email_enabled = true` (the
  `winnersEmail` flag is `everyone` since 2026-11-26, idea eaa54a — Pat-only
  from 10-31 until then). Opt-out: each email's footer links to
  `/winners-email`, which shows the email and flips the column
  (`PATCH /api/winners-email`).
- **Outputs:** one HubSpot SMTP send per recipient; no winner on any brand →
  no email. No DB writes, no LLM calls (the "Why:" lines are `win_note`).
- **Idempotency:** per-person sends are wrapped and the task never throws after
  the reads, so graphile never retries into a double send.
- **Preview:** `/winners-email` (the on/off page) and
  `GET /api/winners-email/preview` (flag-gated) render the exact email;
  `?send=me` sends it to yourself.

### `clip-idea-drought-watch` — silent clip-idea generation failure alert
- **Trigger:** cron `30 15 * * *` (daily at 15:30 UTC ≈ 11:30am ET). Added
  2026-09-08 after futurepedia's "Repackage Section w/ Hook" ideas silently
  stopped for 14 days (root cause: Haiku normalised smart-quote apostrophes on
  echo, causing all blueprint-anchor matches to fail; fixed in
  `clip-hook-agent.ts` the same day).
- **Files:** `src/jobs/tasks/scheduled.ts` (`clipIdeaDroughtWatchTask`),
  `src/lib/services/clip-idea-drought-watch.ts` (detection + dedupe),
  `src/lib/email.ts` (`sendClipIdeaDroughtEmail`),
  `src/lib/services/alert-recipients.ts`,
  `src/lib/db/schema.ts` (`clipIdeaDroughtAlerts`, `clipIdeaRuns`)
- **Inputs:** `productionItems` (youtube_long, Published, not deleted) published
  within the last 7 days that have a transcript AND ≥1 live `clip_sections` row,
  route to ≥1 clippable format under `getClippableFormatsForSourceAccount` rules
  (root via `format_trigger_sources`, derivative via parent's `format_channels`),
  but have **zero** `clip_ideas` rows for that format — meaning the pipeline ran
  and came up empty, not "video not yet processed".
  **The route must predate the writer's last run (2026-10-21):** a (pillar,
  format) is only a gap when `GREATEST(format.created_at, wire.created_at)` ≤
  the pillar's last generation activity (`max(clip_sections.created_at,
  clip_ideas.created_at)`). A clippable format created — or wired to the
  channel — after the auto fan-out was never offered to the writer, so 0 ideas
  is "not processed", not a drought. Nothing backfills a new format onto
  already-processed videos: to fill one, enqueue `generate-clip-ideas` with
  that `targetFormatId` (or the pillar's Regenerate button). Cause of the
  2026-10-21 alert: Futurepedia X Quotables was created Oct 20, a day after
  the Oct 19 pillar's run.
  **The zero must be unexplained (2026-11-19):** every pass-2 run writes a
  `clip_idea_runs` row (`clip-idea-generate.ts` → `recordClipIdeaRun`:
  sections read, ideas made, `agent_errors`, and `skips` = each skipped
  section's topic + reason + `agentError`). A gap whose **latest** run made 0
  ideas with 0 agent errors is skipped — the writer read every section and
  none fit, so the video simply doesn't have that format's subject. No run row
  (older runs, or the job died mid-pass) still alerts, as before. Cause of the
  2026-11-19 alert (HUBANDSPOKE-81): "How I Built It: $600K/Month SaaS" never
  names a tool or a work routine — all 10 sections were rightly
  `eligible:false` for Repackage Tech Stack With Hook (read-only replay), so it
  was a false alarm. When it does alert, the email names how many sections
  the writer gave up on and one reason.
- **Dedup:** one row per `(pillar_id, format_id)` in `clip_idea_drought_alerts`.
  Once a gap is recorded it never re-alerts, even if the gap persists. If
  ideas are later regenerated, the row stays — no false-positive repeat.
- **Outputs:**
  - **Sentry warning** (fingerprint `clip-idea-drought`) with gap count + 5-row
    sample.
  - Email to `ALERT_RECIPIENTS` (Pat + Sam), one email per drought-watch run
    (not per gap). Recording to `clip_idea_drought_alerts` is gated on ≥1
    successful send — if all sends fail, the next run retries the same gaps.
- **Downstream:** none. The alert names the pillar + format + section count so
  the operator can manually trigger `generate-clip-ideas` or investigate the
  blueprint-anchor / hook-writer logs.
- **Triage — bug vs. skill mismatch:** a drought is not always a pipeline bug.
  Ineligible reasons aren't persisted, so re-run pass 2 read-only against the
  live sections (same inputs as `clip-idea-generate.ts`) and read each
  `reason`. `agent error: validation failed …` on every section = pipeline bug
  (the 2026-09-08 smart-quote case). Clean `eligible:false` reasons that all
  cite the format's own requirements = the format's `## Clip Idea Generation`
  skill doesn't fit that channel's content, so fix the skill (data), not the code. 2026-10-10:
  futurepedia's X Quotables skill had been written for founder interviews
  ("This guy X who makes $80K/month… says:", quantified result required), so a
  pure-demo SkillLeapAI tutorial went 0/13. After rewriting the skill around
  the creator's tested takeaways, regenerating gave 5 ideas. **2026-10-21 — the
  real cause:** that rewrite had been *appended* as a second `## Clip Idea
  Generation` block, and `extractClipIdeaSection` returned only the first
  (the founder-interview bullets), so the writer never saw it; the new
  Futurepedia X Quotables format copied the same skill and went 0/12. The
  extractor now joins every block with that heading, and the stale block was
  removed from both futurepedia skills (Oct 19 pillar: 0 → 2 ideas). If
  every reason cites rules the skill no longer seems to say, check for a
  repeated heading. **2026-11-02 — short section anchors:** the $400K/Month
  iOS App video's "Brainrot's full tech stack" section went 0 ideas for
  Repackage Tech Stack With Hook with `agent error: validation failed:
  transcriptAnchorQuote shorter than 8 words`. Pass 1 keeps a section whose
  anchor is under 8 words when the quote still resolves ("We use Superwall
  for our paywalls."), and pass 2 told the writer to copy that anchor and then
  rejected it for being short, so such a section could never clip in any format
  (34 of 1,926 live sections; tech-stack lists of short "We use X for Y" lines
  are the usual victims). `clip-hook-agent.ts` now always accepts the
  section's own anchor, and falls back to it (and to the full section range if
  a narrowed cut drops it) when the writer's quote is missing, short or not in
  the transcript. A read-only replay of pass 2 (import
  `writeFormatHookForSection` + `loadLiveSectionsForPillar` in a throwaway
  tsx script against prod `DATABASE_URL`, with a logging `client`) shows the
  raw tool input, which is the fastest way to tell these cases apart.
- **Brand scope:** the home cron only archives the brands in its env file
  (`BRANDS` in `~/.config/hubandspoke/yt-archive.env`). The watchdog mirrors
  that list in `DEFAULT_WATCH_BRANDS`, overridable without a deploy via the
  `YT_ARCHIVE_WATCH_BRANDS` Heroku config var — **keep both in sync when
  changing the brand set.** `skill-leap` + `howfinity` were added 2026-10-23 when they split out
  of `futurepedia` (their YouTube items used to be `futurepedia` items).
- **Belt-and-braces:** the wrapper itself (`home-machine/yt-archive/wrapper.sh`)
  also fires a Sentry event (fingerprint `yt-archive-home-cron`) on any exit
  other than 0/2, with the log tail attached. The server-side watch is the
  authoritative catcher — it fires even when the Mac is off.
- **Host-contention guards (added 2026-07-30).** The home Mac is shared with
  Pulse's local LLM judge, whose ollama model (`qwen3:30b-a3b`) holds ~19 GB
  resident on a 32 GB box. When that drove swap to 97% full, every yt-dlp child
  stalled past its 300s per-strategy timeout and one `heroku config:get` wedged
  in uninterruptible I/O for 60+ minutes. Because launchd will not start a
  second instance of a `StartInterval` job while the first is alive, that single
  hang blocked *every* subsequent hourly tick. Three guards now exist:
  - **Work check before anything else** (`--count-only`, added 2026-08-07) —
    the wrapper resolves `DATABASE_URL`, runs `archive-yt-local.ts --count-only`
    (a single DB query, prints `CANDIDATES=<n>`), and **exits 0 without touching
    ollama when there is no work**. Previously the eviction ran unconditionally,
    so a quiet day still cost 24 evictions — ~450 GB/day of pointless SSD reads
    reloading an 18.8 GB model plus 24 needless judge stalls. Measured: a no-work
    tick is now ~6s and leaves the model resident.

    The probe **fails open**: a timeout, error, or unparseable output means "assume
    there is work" and the normal path runs. A guard that quietly stops archiving
    is the exact failure that cost 2026-07-31 — never let this one do that.
    `--count-only` also skips the `HUBANDSPOKE_S3_BUCKET` requirement, so an
    unrelated S3 misconfiguration can't make the probe fail closed.
  - **Memory preflight with model eviction** — *only reached when there is work.*
    When swap free < 2 GB *and* system free memory < 15%, the wrapper evicts the
    loaded ollama model, waits for reclamation, and runs. Only exits **8**
    (→ Sentry) if memory is still exhausted afterwards.

    **Ordering gap (proposed fix 2026-09-01, `ops/yt-archive-memory-guard-before-heroku`).**
    Because the preflight is only reached once `--count-only` has run, and
    `--count-only` needs the `DATABASE_URL` from `heroku config:get`, a host
    starved *before* that call dies at it (`exit 6`, 120s timeout) and never
    reaches its own eviction path. Seen 2026-08-07, 2026-08-16 and 2026-09-01 —
    on the last, `git pull` had already degraded from 1s to 17s and swap free
    was under 1.4 GB. The fix retries `heroku config:get` once, after running
    `ensure_memory_or_exit`, and **only on rc=124** — a healthy host never times
    out on this call, so the "no evictions on a quiet day" property is kept. A
    genuinely exhausted host then exits **8** ("skipping run") instead of **6**,
    which attributes the lost hour to memory rather than to the heroku CLI.

    **Why eviction and not just skipping:** skipping alone was tried first and
    failed — Slope's judge holds `qwen3:30b-a3b` (~18.8 GB) resident 24/7 on
    this 32 GB box, so the preflight skipped **24 consecutive hourly ticks** and
    nothing archived for a full day. Measured over 5 minutes, the model never
    actually unloads on its own: it enters `Stopping...` and Slope re-requests
    it before the memory is released, so free memory never leaves 8–9%. There is
    no idle window to wait for, and a bare `ollama stop` is undone within
    seconds. The archiver has to take the memory, use it, and give it back.

    **Measured cost:** eviction reclaims ~2 GB of swap in ~32s; a full 5-video
    batch (incl. a 411 MB video) ran in 233s; the model reloads automatically on
    Slope's next judge call in **6s cold** — against pulse's 120s
    `AbortSignal.timeout`. So the price is a ~6s judge latency spike once an
    hour, only when there is archiving work. Set `YT_ARCHIVE_EVICT_OLLAMA=0` in
    `~/.config/hubandspoke/yt-archive.env` to disable and revert to skipping.

    Eviction is deliberately narrow: it fires only when the **top memory
    consumer is `llama-server`**, and only calls `ollama stop <model>`. It never
    kills arbitrary processes.
  - **`timeout 120` on `heroku config:get`** and **`timeout 3000` on the
    archive run** — no single call can ever again block later ticks.
  - **`LowPriorityIO` removed from the plist.** Its comment claimed it skipped
    runs on battery; it does not (that would be `PowerType`). It only
    deprioritized this job's disk I/O, which made the archiver the first thing
    on the machine to starve under memory pressure.

---

### `idea-auto-close` — weekly close of untouched clip ideas (Mon 11:00 UTC)

clip-ideas-backlog M4 (Pat's yes 2026-11-23, Cockpit idea 4ead9b). ~170 clip
ideas a week are written and ~75% are never decided; the queue had ~5,000 open
ideas over 30 days old. Opus Clip expires unpicked clips at ~30 days.

- **Code:** `src/lib/services/idea-auto-close.ts` (+ unit + integration
  tests), task `ideaAutoCloseTask` in `src/jobs/tasks/scheduled.ts`.
- **Scope:** production_items status `Idea`, not deleted, `source_type =
  'repurposed'` with `source_clip_idea_id` (clip ideas only — never hand-made
  ideas, cross-posts or reposts), created > 60 days ago, and **no
  content_events in the last 60 days other than `editor_change`**. Editor
  changes don't count as a touch: on Idea rows they're the automatic
  "to self" on create or a bulk sweep (2026-10-23 one unassign pass stamped
  1,296 of the 1,711 ideas in scope). **A clip-editor draft saved in the
  last 60 days is a touch** (`clip_edits.updated_at`): the editor autosaves
  there and writes no content_event — before 2026-11-24 the first run would
  have closed 49 ideas an editor had a draft on (73 over the next weeks).
  "Kill all older ideas" still kills drafted rows: it is a person's choice on
  a list they can see.
- **Effect:** one transaction per brand: item → `Killed`, one `killed` event
  per item (`reason` "Closed itself: nobody touched it for 60 days", `bulk:
  "auto-close"`, `run: <YYYY-MM-DD>`, no user), its `suggested` clip idea →
  `killed` with the same reason. Same end state as "Kill all older ideas";
  the History tab skips bulk events. Idempotent — a retry finds nothing.
  First prod run (2026-11-30) ≈ 1,711 ideas (matg ~1,100 of them).
- **Undo:** `GET/POST /api/queue/auto-close` — the History tab shows the
  brand's latest run (last 30 days) as one line with **Undo**, which puts
  that run's still-Killed items back to `Idea` (clip idea → `suggested`) and
  writes a `status_change` Killed → Idea event. That event is a touch, so an
  undone idea is safe for the next 60 days of runs. Marks
  `queue:auto-close:undo`.
- **Off switch:** `heroku config:set IDEA_AUTO_CLOSE=off --app hubandspoke`
  (the task logs "skipped" and returns).
- **Log line:** `idea-auto-close run=… total=… byBrand={…}`.

### `webhook-dispatch-sweep` — outgoing webhooks (every minute)

- **Trigger:** cron `* * * * *` (`?jobKey=webhook-dispatch-sweep&jobKeyMode=preserve_run_at` — one in flight at a time).
- **Code:** `src/jobs/tasks/webhook-dispatch-sweep.ts` → `runWebhookDispatchSweep()` in `src/lib/services/webhook-dispatch.ts`.
- **What it does:** reads `production_items` with `updated_at` past the watermark in `api_webhook_cursors` (5 s overlap), compares `status` to `api_webhook_item_state`, and emits `content.created` (row born after the sweep started), `content.status_changed`, `content.published` (status became Published); reads `transcripts` with `updated_at` past the transcript watermark and emits `transcript.ready` when `fetched_at` differs from the last seen value (errored rows skipped). Upserts the state table, advances both watermarks, then inserts one `api_webhook_deliveries` row per active subscription whose `events` include the event (and whose `brand` matches, if set) and enqueues `webhook-deliver` for each.
- **First run / no subscriptions:** seeds `api_webhook_item_state` from every live item and sets the watermarks to now without emitting — history is never replayed. The seed runs even with zero subscriptions so the first one never sees a backfill.
- **Why a diff, not write-site hooks:** `production_items.status` is written by the app's PUT and publish routes, the API, Notion sync, account syncs, three schedule sweeps and merges; only some write `content_events`. The diff sees all of them.
- **Idle cost:** two index range scans (`idx_production_items_updated_at`, `idx_transcripts_updated_at`), no writes. Batch cap 500 rows per table per minute (catches up on the next tick).

### `webhook-deliver` — POST one delivery

- **Trigger:** enqueued by the sweep and by `POST /api/v1/webhooks/{id}/test` (`event: ping`). `maxAttempts: 8` (graphile exponential backoff, roughly a day), `jobKey: webhook-deliver:<deliveryId>`.
- **Code:** `src/jobs/tasks/webhook-deliver.ts` → `deliverWebhook()`.
- **Request:** JSON `{ id, event, created_at, data }`, headers `X-HubSpoke-Event`, `X-HubSpoke-Delivery`, `X-HubSpoke-Timestamp`, `X-HubSpoke-Signature: sha256=HMAC-SHA256(secret, "<timestamp>.<body>")`, 10 s timeout, redirects not followed, bounded by `helpers.abortSignal`. In production the URL must resolve to a public address (`assertPublicUrl`) and the POST goes through undici with `publicOnlyDispatcher`, which refuses private addresses at connect time (S-204, DNS rebinding); a refusal is recorded as the delivery error like any other failure.
- **Outcome:** 2xx → delivery `delivered`, subscription `last_success_at` set and `consecutive_failures` reset. Otherwise the task throws (retry); on the final attempt the delivery is `failed`, the subscription's `consecutive_failures` increments and at 25 the subscription is paused (`active = false`; "Resume" on /developers resets it). A paused subscription's pending deliveries are marked failed on pickup.
- **Observability:** /developers → Webhooks → Deliveries (per hook, last 20) and `GET /api/v1/webhooks/{id}/deliveries`.

## Per-item child tasks

### `enrich-item` — enrich one item
- **Trigger:** enqueued by `enrichment-sweep`; on-demand `GET /api/cron/enrichment-sweep?itemId=<id>` (runs inline, doesn't enqueue); on-demand `POST /api/production-items/[id]/enrich`
- **Files:** `src/jobs/tasks/enrich-item.ts`, `src/lib/services/enrichment/orchestrator.ts:61-124` (`enrichSingleItem`), platform enrichers in `src/lib/services/enrichment/{instagram,youtube,youtube-community,twitter,threads,linkedin,tiktok,newsletter}.ts`
- **Inputs:** `{ productionItemId, force?, withMedia? }`
- **Outputs:** writes per-platform enriched fields (caption, author, like counts, media URLs); on success stamps `enrichmentCompletedAt`, clears `enrichmentError`, increments `enrichmentAttempts`. On **transient** failure (network, SC 5xx, 429): increments `enrichmentAttempts`, writes `enrichmentError` (1000-char cap), **throws** (graphile retries with backoff). On **permanent** failure (see rule below): stamps `enrichmentAttempts = MAX_ATTEMPTS` + `enrichmentError`, **swallows** (no throw → no retry, no Sentry).
- **Downstream:** **if `result.updates.mediaS3Key` was set**, enqueues `transcribe-whisper` via `maybeEnqueueWhisperTranscribe()` (`enrichment/orchestrator.ts`)
- **Rules:**
  - Idempotent on `enrichmentCompletedAt` (skips unless `force=true`)
  - Returns `null` if no enricher matches the platform (null / unmapped `post_type`) — but before returning, stamps `enrichmentAttempts = MAX_ATTEMPTS` + `enrichmentError = 'no-enricher-for-post-type:<pt>'` + fresh `updatedAt`. **Why (2026-07-14):** without this, unenrichable rows kept `attempts=0` and their old `updated_at`, so they stayed pinned to the front of the `(attempts ASC, updated_at ASC)` selection and ate the entire 50-item batch every tick — the sweep enqueued the same ~68 dead rows hourly and never advanced to real work. Stamping drops them out of the primary `attempts < 5` branch; the `updated_at < now()-24h` cooldown clause still re-checks them daily in case an enricher for their platform later lands. Mirrors the performance-decay path's `stampSyncResult()` guard.
  - **Permanent per-item failures fail soft (2026-07-19):** a bad/missing `published_link` (post_type routes to an enricher but the URL is for a different platform or absent — e.g. an `x.com` link on a `threads` item) or a deleted/private source post (SC 404/400) can never succeed on retry. The enrichers throw a typed `PermanentEnrichmentError` for URL mismatches (`src/lib/services/enrichment/errors.ts`); the orchestrator also classifies `ScrapeCreatorsError` with status 404/403/400 as permanent (403 = SC "forbidden" for private/age-gated/blocked posts, HUBANDSPOKE-26). Both catch blocks (`enrichSingleItem` + `runEnrichmentSweep`) stamp `attempts = MAX_ATTEMPTS` and **swallow** instead of re-throwing — before this, every such row threw out of the task every tick → graphile retry storm → one Sentry page per max-attempts exhaustion (HUBANDSPOKE-20/27/1Z/23/28/29/2A, the top recurring worker errors). Rows are left **un-completed**, so a corrected `published_link` self-heals on the next 24h-cooldown sweep. The final persist (`persistEnrichmentUpdates`) additionally catches a `23505` collision on `uniq_production_items_platform_content_id_global` (two rows backed by the same underlying post — the newsletter enricher deriving a duplicate campaign id) and re-persists the rest of the enrichment without `platform_content_id` rather than crashing (HUBANDSPOKE-1Y).
  - `withMedia=true` (Instagram only) also archives the raw video to S3 (10 SC credits vs ~2)
  - **Carousel slides are archived on every run (2026-09-18):** `edge_sidecar_to_children` (per-slide image + video URLs) is on the plain 1-credit response, so `carouselSlidesFrom` (`instagram.ts`) always archives every slide of a carousel into `production_item_media`; `withMedia` only matters for single-media posts, whose bytes are only in the paid `download_media_urls[]`. Before this, the hourly sweep left our own published PLAYBOOK/TMZ/Slideshow carousels with a poster and zero slides. Backfill: `scripts/backfill-ig-carousel-slides.mjs [--apply]` re-enqueues `enrich-item` (`force: true`, 1 credit) for Published `instagram.com/p/` items with no media rows.
  - **LinkedIn OG image fallback (V1.4, 2026-05-09):** when SC's `/v1/linkedin/post` returns empty `images[]` AND no `thumbnail` / `thumbnailUrl`, the LinkedIn enricher fetches the post URL itself (5s timeout, ~64 KB read cap) and parses `<meta property="og:image">` from the head as a final fallback before giving up on media. Best-effort: failures log a `console.warn` and never block enrichment. Closes the gap where SC under-reports media on some LinkedIn share variants.

### `extract-hook` — Haiku hook extraction
- **Trigger:** enqueued by `hook-extract-sweep`
- **Files:** `src/jobs/tasks/extract-hook.ts`, `src/lib/services/hook-extract/orchestrator.ts`
- **Inputs:** `{ productionItemId }`
- **Outputs:** `productionItems.hook` (verbatim opening line), `hookExtractedAt`, `hookSource='llm'`
- **Downstream:** none
- **Rules:**
  - Feeds only the opening 20s of the transcript to the model
  - **Substring-match validation** rejects hallucinated rewordings (normalize whitespace + case)
  - Model history: `claude-haiku-4-5` → OpenAI `gpt-4.1-mini` (2026-05-02) → `claude-haiku-5-5` (2026-10-08). Largely deprecated in favor of the unified `dispatch-hook` path

### `hook-fallback` — fill hooks without LLM
- **Trigger:** enqueued by `hook-fallback-sweep`
- **Files:** `src/jobs/tasks/hook-fallback.ts`, `src/lib/services/hook-extract/fallback.ts` (`applyFallbackHookForItem`)
- **Inputs:** `{ productionItemId }`
- **Outputs:** `productionItems.hook`, `hookExtractedAt`, `hookSource` (whatever the fallback chose: title, body opening, etc.)
- **Downstream:** none
- **Rules:** never overrides an existing hook — checks `hookExtractedAt IS NULL` at the top

### Overlay text: vision OCR is the only source of truth
- **Where:** `src/lib/services/hook-extract/vision.ts` (`extractVisionForItem`), via `vision-extract` per-item task and the scheduled `vision-extract-sweep` (cron `55 * * * *` in `src/jobs/crontab.ts`)
- **What:** `claude-haiku-5-5` (vision) reads the bold burn-in text painted onto the cover image and writes it verbatim to `productionItems.overlay`, plus to `hook` (when the existing hook source is overwritable: null/title/content_body) with `hookSource='vision'`. Model history: `claude-haiku-4-5` → `gpt-4.1-mini` (2026-05-02) → `claude-haiku-5-5` (2026-10-08). The poster is downloaded and sent as base64, not as a URL.
- **Why this is the only path:** an earlier attempt (2026-05-01, reverted) trusted `title` as a proxy for the on-video overlay for "Reel: Repackage Section w/ Hook" items. Spot checks against the rendered cover proved title is unreliable — often it's the caption's first sentence or a draft framing, not the overlay. The overlay text only exists in the rendered video frame; OCR is the only way to read it
- **One-shot recovery:** `scripts/revert-repackage-overlay-backfill.mjs` (clears the bad rows) + `scripts/enqueue-vision-for-repackage.mjs` (fans out vision-extract for IG Repackage items with a poster). Going forward the cron picks up new posts hourly
- **Permanent vision 400s** (unsupported image format, broken image, etc.) are caught and treated as a skipped extraction so `visionExtractedAt` still gets stamped — otherwise the same bad poster would burn the full retry budget every sweep.
- **Non-image poster guard:** before calling vision, the extractor checks `posterS3Key`'s extension and short-circuits to a skip+stamp if it's not jpg/png/webp/gif (the vision API's supported set — *not* heic/heif/avif, which the API rejects with `400 You uploaded an unsupported image`; HUBANDSPOKE-V, 179 events in 8 min when an iPhone HEIC poster slipped through). Same `isLikelyImageKey` helper is now also applied in `src/lib/services/hook-extract/dispatcher.ts` before downloading the poster, so the unified dispatcher path doesn't bypass the check. Legacy rows (pre-2026-05) can have a video key in `posterS3Key` because the media-confirm route used to fall back to `s3Key` for video slides — see HUBANDSPOKE-J (Sentry).
- **Bytes-level fallback (2026-05-17):** the extension allowlist catches obvious mismatches but not bytes-level ones — a `.jpg` key whose contents are actually HEIC, or a truncated/zero-byte poster-extract output. The dispatcher (`callLLM` in `src/lib/services/hook-extract/dispatcher.ts`) now wraps the image-bearing LLM call in a try/catch — on a 400, it retries once without the image so text signals (title/body/transcript) still produce a hook and `hookExtractedAt` stamps. Without this every sweep re-tried the same item; HUBANDSPOKE-V was 237 events in one day on this bypass before the catch landed.

### `extract-poster-sweep` — ffmpeg poster fallback
- **Trigger:** cron `35 * * * *`
- **Files:** `src/jobs/tasks/scheduled.ts` (`extractPosterSweepTask`), `src/jobs/tasks/extract-poster.ts` (per-item task + `selectExtractPosterCandidates`), `src/jobs/tasks/poster-extract-pipeline.ts` (worker-only ffmpeg helper)
- **Inputs:** Published short-form items (`instagram_reel`, `instagram_post`, `tiktok`, `youtube_shorts`) where `mediaS3Key IS NOT NULL AND posterS3Key IS NULL` and `mediaContentType` is not `audio/*` (an audio-only archive has no frame to grab — HUBANDSPOKE-3C, a TikTok archived as `audio/mp4`). Ordered by views DESC, batch 50.
- **Outputs:** enqueues one `extract-poster` job per candidate, `jobKey: extract-poster-{id}`, `jobKeyMode: unsafe_dedupe`
- **Why:** IG's Scrape Creators response sometimes omits `display_url`; without a poster, vision OCR can't run and the hook stays null. Frame 0 of the archived .mp4 IS the cover with overlay — same image vision needs.
- **Sequencing:** runs after `enrichment-sweep` (`:20`, archives the .mp4) and before `vision-extract-sweep` (`:55`, OCRs the poster), so a freshly-enriched reel can land all three steps in a single hour.

### `extract-poster` — frame 0 → S3 JPEG
- **Trigger:** enqueued by `extract-poster-sweep`; manual `GET /api/cron/tick?name=extract-poster-sweep`
- **Files:** `src/jobs/tasks/extract-poster.ts`, `src/jobs/tasks/poster-extract-pipeline.ts`
- **Inputs:** `{ productionItemId, force? }`
- **Outputs:** `productionItems.posterS3Key`, `mediaS3Bucket` (if not already set)
- **Rules:**
  - Streams the archived .mp4 from S3 to a tempfile, runs `ffmpeg -ss 0 -i input -frames:v 1 -q:v 2 frame.jpg`, uploads the JPEG to `{prefix}/{itemId}/{uuid}-frame0-poster.jpg`
  - Idempotent on `posterS3Key`: skips when one is already present unless `force=true`
  - 60s ffmpeg timeout, 5 MB cap on extracted frame
  - **No video, no poster, no error (2026-10-23, HUBANDSPOKE-3C):** an `audio/*` `mediaContentType` skips before download; media labelled video whose bytes have no video stream (ffmpeg: `does not contain any stream`) raises `PosterExtractError` kind `no_video_stream`, which the task logs as a skip and completes instead of burning 25 retries. Every other kind still throws and retries. Note the mislabelled case stays a sweep candidate and is re-checked hourly (one download each) — no stamp column exists for it
  - Backfill: `scripts/enqueue-poster-extract.mjs --apply`

### Clip-idea promotion stamps `hookSource='clip_idea'`
- **Where:** `src/lib/services/promote-clip-idea.ts` — `assignClipIdea`, `createClipIdeaInDescript`, `createClipIdeaInDescriptFullVideo`
- **What:** every promotion path sets `hookSource='clip_idea'`, `hookExtractor='promote-clip-idea:v1'`, `hookExtractedAt=now()` alongside `hook`. Required so the dispatcher's `clip_idea`/`manual` protection actually fires — previously these fields were left null and the dispatcher reprocessed the item, frequently overwriting the clip idea's hook with the IG caption

### Clip-format resolution tolerates a stale `target_format` (2026-06-19)
- **Where:** `src/lib/services/promote-clip-idea.ts` — `loadPromotedClipFormat`, called by all three `createClipIdeaInDescript*` paths.
- **What:** the clip-idea generator stores `formats.name` into `clip_ideas.target_format` at generation time. When a format is later **renamed**, every previously-generated idea's stored string stops matching. `loadPromotedClipFormat` does an exact-name lookup; the no-match branch used to throw `NoClippableFormatForBrandError`, which **no route caught** → the promote UI showed a bare `Failed (502)`. This stranded ~4000 suggested ideas (my-first-million `Repackage Section w/ Hook` → renamed to `Repackage Section With Hook`; futurepedia `Repackage Section w/ Hook` → renamed to `Shorts: Repackage Section with Hook`).
- **Fix:** on no exact match, fall back to the brand's primary clippable format (same contract as `getPrimaryClippableFormat`) and `console.warn` the drift, instead of throwing. `NoClippableFormatForBrandError` now fires only when the brand has **zero** clippable formats, and all three routes catch it → actionable 400, never a 502. Safe because every brand carrying stale rows has exactly one clippable format; multi-clippable brands (matg, starter-story) have no stale rows.
- **Stops the drift at the source (2026-06-19):** the fallback above rescues *existing* stale rows; `cascadeFormatRename` (`src/lib/services/format-rename.ts`) stops new ones. Format name is the string key that `production_items.format` + `clip_ideas.target_format`/`accepted_target_format` join on, so `PUT /api/formats` now rewrites every referencing row in the same transaction as the `formats.name` UPDATE, **brand-scoped** (clip_ideas has no brand column — scoped via `source_production_item_id → production_items.brand`; the same name can exist on two brands, e.g. "X Quotables" on matg + starter-story, so an unscoped rewrite would corrupt the other brand). `GET /api/formats/rename-impact` feeds the format-detail confirm dialog its blast radius before the rename commits. Replaced the old unconditional, unscoped `productionItems.format`-only rewrite in the PUT route (cross-brand bug; skipped clip_ideas entirely).

### Underlord agent prompt — Descript packs (per-format)
- **Tables:** `descript_packs` (id, name, prompt, created/updated_at) — first-class reusable entity. `formats.descript_pack_id` is a nullable FK; null means "no Descript creation allowed for this format" and gates all four clip-triage dropdown items.
- **Where:** `src/lib/services/promote-clip-idea.ts` (`buildDescriptPrompt` + `loadPromotedClipFormat` for the agent path); `src/jobs/tasks/clip-idea-precise-cut.ts` (loads pack via `repurpose_triggers.target_format_id → formats.descript_pack_id → descript_packs.prompt` for the precise-cut layout-apply phase); `src/lib/descript.ts` (`buildLayoutPackPrompt`, `substituteFormatPrompt`).
- **Pack prompt is path-agnostic:** describes what to do *to a composition* (apply layout pack, set hook track, ignore fillers, etc.). Code wraps with path-specific scaffolding — agent path adds "find segment X-Y, create a new comp" preamble; precise-cut adds "apply to compositionId='Y'" preamble. Same pack prompt drives both paths.
- **Placeholders** substituted before sending to Underlord: `{{hook}}`, `{{startTimestamp}}` (HH:MM:SS), `{{endTimestamp}}`, `{{startSec}}`, `{{endSec}}`, `{{durationSec}}`, `{{compositionId}}` (empty on agent path). Unknown placeholders pass through (so typos are visible).
- **Layout-pack URL** lives literally inside the pack prompt as a Descript project URL like `https://web.descript.com/<uuid>` (verified Underlord resolves URLs end-to-end on 2026-05-05). Editing that URL in the pack swaps the layout for every format using the pack on the next promotion — the dynamic-config goal.
- **Gating** (`createClipIdeaInDescript*` + clip-triage UI): the styling paths (Precise Cut, Buffered Cut + Layout Pack, Full Video) require a Skill/pack — service throws `FormatMissingDescriptPackError` (caught by the routes → 400) when missing, and the UI disables those items + shows "No Descript pack attached". **Plain Buffered Cut is exempt:** it runs no Underlord call, so it works for formats with no pack (e.g. X Quotables). Enforced by `loadPromotedClipFormat({ requireSkill: args.applyLayoutPack })` — only required when the pack will actually be applied.
- **Four promotion options surfaced in BOTH the clip-triage dropdown** (`src/components/dashboard/clip-triage-dialog.tsx`) **and the content-detail "Send to Descript" submenu** (`src/components/dashboard/content-detail.tsx` → `POST /api/production-items/[id]/send-to-descript?mode=…` → `reprocess-in-descript.ts`). Both surfaces show identical labels, descriptions, and order:

  | UI Button | Service entrypoint (triage) / `mode` (content-detail) | What editor receives |
  |---|---|---|
  | Full Video | `createClipIdeaInDescriptFullVideo` / `mode=full` | Full pillar video as a new composition — editor trims manually. No AI. |
  | Precise Cut + Layout Pack | `createClipIdeaInDescriptPreciseCut({ applyLayoutPack: true })` / `mode=precise` | New project with exactly Claude's startSec–endSec, then the format layout pack applied via Underlord. No re-trim (see below). |
  | Buffered Cut + Layout Pack | `createClipIdeaInDescriptPreciseCut({ buffered: true, applyLayoutPack: true })` / `mode=buffered-pack` | New project with Claude's range ±60s padding, then the format layout pack applied via Underlord with `preserveAllFootage: true` so the buffer is never stripped. Disabled in the UI when no pack is attached. |
  | Buffered Cut (No Underlord) | `createClipIdeaInDescriptPreciseCut({ buffered: true })` / `mode=buffered` | New project with Claude's range ±60s padding. Plain trim — **NO Underlord call**, imports as-is, no layout pack. Works for formats with no pack (e.g. X Quotables). Editor finalizes boundaries and styles manually. |

  **Service-layer routing (2026-09-03):** `reprocess-in-descript` derives two flags: `isBuffered = mode === "buffered" || mode === "buffered-pack"` (adds ±60s); `applyPack = mode === "precise" || mode === "buffered-pack"` (fires Underlord). Plain `buffered` never calls Underlord regardless of any route param.

  **Underlord Edit was removed from BOTH UIs on 2026-08-27** — its route (`create-in-descript`) and backend (agent path / `reprocess … mode=agent`) are retained for now; scheduled for separate removal after confirming no other callers.

  Internal `descriptImportPath` values (`"full-video"`, `"precise-cut"`, `"agent"`) are unchanged — previously queued jobs continue to resolve correctly. Buffered Cut reuses `"precise-cut"` as its import path; the wider range is carried in `ClipIdeaPreciseCutPayload.cutStartSec`/`cutEndSec`.

- **Layout step NEVER re-clips (2026-08-27):** when `applyLayoutPack=true` (Precise Cut, Buffered Cut + Layout Pack, or the agent-fallthrough), the `clip-idea-precise-cut` task always calls `buildLayoutPackPrompt({ preserveAllFootage: true })` — the hard no-trim override. This applies to both precise and buffered-pack modes: the composition is already the exact footage the editor wants (precise trim or deliberate buffer), so Underlord must only style it. The override's framing follows the format's resolved `aspectRatio` (16:9 formats like X Quotables stay horizontal). Plain Buffered Cut never reaches this phase (`applyLayoutPack=false`).

- **Buffered Cut range:** `cutStartSec = Math.max(0, startSec - 60)`, `cutEndSec = endSec + 60`. ffmpeg stops naturally at actual EOF if `cutEndSec` exceeds file length. Original `startSec`/`endSec` on the clip idea row are never overwritten.
- **Agent-path fall-through:** when a clip-idea source has `mediaS3Key` but no Descript project yet, `createClipIdeaInDescript` transparently falls through to `createClipIdeaInDescriptPreciseCut({ applyLayoutPack: true })` — the precise-cut Underlord layout-apply path. This is an internal routing detail not visible in the UI.
- **Pack management UI:** inline on the format detail page (`/<brand>/formats/<id>`). Picker + create / edit / attach / detach modal in `src/components/dashboard/format-detail.tsx` (`DescriptPackModal`). CRUD via `/api/descript-packs` + `/api/descript-packs/[id]`. Auto-attaches a freshly-created pack to the current format (most common intent).

### `youtube-download` — yt-dlp → S3 archive
- **Trigger:** enqueued by `youtube-download-sweep`; manual `POST /api/cron/tick?name=youtube-download-sweep`
- **Files:** `src/jobs/tasks/youtube-download.ts`
- **Inputs:** `{ productionItemId, force? }`
- **Outputs:** `productionItems.mediaS3Bucket`, `mediaS3Key`, `mediaS3UploadedAt`, `mediaSizeBytes`, `mediaContentType='video/mp4'`, `youtubeDownloadSource='yt-dlp'`, `youtubeDownloadAttempts++`, clears `youtubeDownloadError`
- **Downstream:** on success enqueues `transcribe-whisper` via `maybeEnqueueWhisperTranscribe`
- **Rules:**
  - Tries 3 player-client strategies in order (web → embedded → mobile)
  - ffmpeg merges video + audio, prefers H.264
  - Uses `YT_DLP_COOKIES` env (Netscape format) if set — needed for age-gated content
  - 20-min timeout per download
  - Skips if `mediaS3Key` set (unless `force=true`)
  - Errors truncated to 500 chars in `youtubeDownloadError`

### `refresh-item-metrics` — on-demand per-item metrics pull
- **Trigger:** enqueued by `POST /api/production-items` when a new row has a `publishedLink` and no inline metrics; enqueued by `PUT /api/production-items` when a row flips to `status='Published'` with a link, or when `publishedLink` is freshly added/changed on an already-Published row
- **Files:** `src/jobs/tasks/refresh-item-metrics.ts`, `src/lib/services/performance-decay.ts:216` (`refreshItemMetrics`), `src/app/api/production-items/route.ts`
- **Inputs:** `{ productionItemId }`
- **Outputs:** same as `performance-decay`'s per-item path — writes `views`, `likes`, `comments`, `viewsEstimated`, `lastPerformanceSyncAt`, `lastPerformanceSyncError`, `thumbnail` (Instagram). Calls Scrape Creators (~1 credit).
- **Downstream:** none
- **Rules:**
  - Same idempotent write path as the hourly sweep — jobKey `refresh-item-metrics-<id>` with `unsafe_dedupe` coalesces back-to-back saves
  - A freshly-created row with inline metrics (YouTube auto-fetch, preview-link flow) is NOT enqueued — `lastPerformanceSyncAt` already stamped, no credit to spend
  - Same decay-tier cadence still governs subsequent refreshes via the hourly `performance-decay` sweep — this task just fills the first sync window

### `account-refresh` — refresh one account
- **Trigger:** enqueued by `account-refresh-sweep`; on-demand `POST /api/accounts/[id]/refresh?mode=async`
- **Files:** `src/jobs/tasks/account-refresh.ts`, `src/lib/services/account-refresh.ts`
- **Inputs:** `{ accountId }`
- **Outputs:** `accounts.displayName`, `avatarUrl`, `bio`, `followerCount`, `followingCount`, `postCount`, `totalViews`, `verified`, `bannerUrl`, `location`, `url`, `externalId`, `metadata` (raw SC response), `lastRefreshError` on failure
- **Downstream:** none
- **Rules:**
  - Idempotent — overwrites whatever SC returned non-null
  - Per-platform endpoints; skips platforms without SC support
  - 1 SC credit per account
- **Durable avatars (2026-09-20):** after a successful refresh the task archives the platform avatar to S3 (`src/lib/services/account-avatar.ts` → `<prefix>/accounts/<id>/avatar-<hash>.<ext>`, skipped when the platform URL is unchanged) and rewrites `accounts.avatar_url` to `/api/media-proxy?key=<avatar_s3_key>` — same-origin and permanent, so the simulator/AccountBadge/channel element stop falling back to a monogram when Instagram's CDN link expires (they last days). `avatar_source_url` keeps the platform URL. Server-side fetchers (the design render) use `avatarFetchUrl` to presign. Backfill: `npx tsx scripts/backfill-account-avatars.ts --apply` archives what's still reachable and enqueues `account-refresh` for accounts whose URL already expired (ran on prod 2026-09-20).

### `transcribe-whisper` — Whisper transcription (ffmpeg + OpenAI)
- **Trigger:** enqueued by `enrich-item` (when it sets `mediaS3Key`), by `youtube-download` (on success), by `POST /api/uploads/confirm` (user direct upload), by `POST /api/production-items/[id]/transcript/fetch` (manual refetch), and by `descript-derivative-create` with `needWords: true` when a cross-post's source (or pillar) has only a caption-scrape transcript (HUBANDSPOKE-3E, 2026-10-30). Operational kill switch: `WHISPER_TRANSCRIBE_LIVE=false` disables enqueue-side firing.
- **Files:** `src/jobs/tasks/transcribe-whisper.ts`, `src/lib/services/whisper-transcribe.ts`, `src/lib/services/transcribe-after-upload.ts` (`maybeEnqueueWhisperTranscribe`)
- **Inputs:** `{ productionItemId, audioS3Key?, audioS3Bucket?, audioChunks?, needWords? }` — `needWords` re-transcribes over a text-only row (an Instagram/TikTok caption scrape); only a row with `words` counts as done. Carried into phase 2.
- **Outputs (by phase):**
  1. No `audioS3Key` → download archived S3 video, ffmpeg segment-extract mono 16kHz opus audio into 10-min chunks (`<prefix>/audio/<itemId>/<runId>-NNN.ogg`), upload each, re-enqueue with chunk manifest carried on payload
  2. `audioS3Key` set → for each chunk: fetch from S3, call OpenAI `whisper-1` with `verbose_json` + `timestamp_granularities: ["word", "segment"]` + an **item-aware prompt** (title + author names + description snippet) so Whisper biases proper nouns correctly, plus — since fix-names-once M4 (2026-11-03) — a `Names: …` line with the brand's vocabulary: every spelling the team fixed by hand in a recent clip edit of this brand (`loadBrandVocabulary` in `src/lib/services/clip-editor/brand-spellings.ts`, one video is enough, most-fixed first, cached 30 min per brand, best-effort — a failed lookup never blocks the transcript). Budget split (item line keeps its start, names ≤200 chars of whole names, previous chunk's tail ≤300 chars keeps its end, total ≤800) lives in `src/lib/transcripts/whisper-prompt.ts`. Offset chunk-local timestamps by `chunk.startSec`, merge, upsert `transcripts` row (source=`whisper`, model, segments, **words**, fullText, durationSec, language, audioS3Bucket, audioS3Key, audioChunks)
- **Downstream:** **`draft-algorithm-run` for an uploaded finished clip (2026-12-08):** `maybeDraftUploadedClip` — when the item is `createdVia='new-menu:upload'` (New menu → Finished clip), after the phase-2 save or an unprocessable-media skip; jobKey `draft-algorithm-run:<itemId>`, best-effort. Also **narrow auto-enqueue of `generate-clip-ideas` (2026-06-09):** after a phase-2 transcript save, `maybeAutoEnqueueClipIdeas` fans out one `generate-clip-ideas` job per clippable format — but ONLY when a cost gate in `src/lib/services/clip-ideas-auto.ts` passes. Two paths through the gate: (1) **source_recording items** (`source_type='source_recording'`, `post_type='youtube_long'` — covers both MP4 uploads via `+ Custom MP4 upload` and external YouTube links via `+ Upload external link`) — skip the brand allowlist, Published status, and recency cap entirely; the upload itself is the intent signal. (2) **standard youtube_long originals** — brand auto-enabled (since 2026-08-20 the default is derived from the data: any brand with ≥1 clippable format qualifies, so creating the clippable format in the UI IS the per-brand opt-in; setting `AUTO_CLIP_IDEAS_BRANDS` overrides with an explicit allowlist, empty string = kill switch), `status='Published'`, `source_type='original'`, `post_type='youtube_long'`, and published within the last 7 days (`AUTO_CLIP_IDEAS_MAX_AGE_DAYS`); recency cap exists so whisper backfill scripts over old videos never fan out. **Account-aware routing (2026-08-31):** once the gate passes, the fan-out no longer targets every clippable format on the brand — it targets only the clippable formats wired to the pillar's OWN source account, mirroring the threshold-monitor-sweep's routing (root formats via `format_trigger_sources`; derivative formats via the DIRECT PARENT's `format_channels`, matched on account + post_type). This stops a sibling channel on a shared brand (e.g. @Howfinity) from spawning another channel's clip ideas (e.g. @futurepedia_io's `Repackage Section w/ Hook`). Accountless items (some source_recordings) have no channel to route by and fall back to the brand-wide fan-out via `getClippableFormats`. Same routing governs the manual Regenerate route's default fan-out (`/api/production-items/[id]/clip-ideas/generate`); an explicit `targetFormatId` there still bypasses the check as an operator override. Best-effort: enqueue failures log and never fail the transcript save. Everything else remains manual-only.
- **Rules:**
  - **Skips at top if a `transcripts` row with non-empty `fullText` exists** for this item (don't burn another API call).
  - **Fail-soft on unprocessable media (2026-07-19):** the task catches `WhisperTranscribeError` whose kind is permanent (`no_media`, `not_av`, `ffmpeg_failed`, `audio_too_large` — see `isPermanentWhisperError`) and returns cleanly instead of throwing. Before this, a video with no decodable stream (corrupt / wrong container / image mislabeled as video) threw `ffmpeg exited 1: Output file #0 does not contain any stream` on every graphile retry until max-attempts → a Sentry page each time (HUBANDSPOKE-24). The ffmpeg **timeout** path was split off to its own retryable kind `ffmpeg_timeout` (a slow-dyno/big-file resource condition, not bad input), so genuine timeouts still retry with backoff; only truly-unprocessable media is swallowed.
  - **Short-invocation pattern**: phase 1 finishes with a re-enqueue for phase 2 (1s delay), so a SIGTERM during ffmpeg or Whisper doesn't waste the other half.
  - Uses jobKey `transcribe-whisper:<id>` so back-to-back UI refetch clicks dedupe.
  - **Chunking** handles long-form content (podcasts): each chunk is ≤10 min and stays under OpenAI's 25 MB per-request cap. For chunk N>0 the prompt appends the tail of running fullText so context carries across the cut (helps with mid-sentence splits and keeps name-bias sticky).
  - Extracted audio stays in S3 — enables future re-runs (different model, diarization, vision) without re-downloading the full video. ~5 MB per 24-min video.
- **Punctuation on words (2026-09-20):** Whisper's word timestamps come back stripped of punctuation while its segments are punctuated; the pipeline now aligns the segment text back onto the timed words before saving (`src/lib/transcripts/punctuate-words.ts`, pure/tested: exact one-to-one match, else LCS over letters-only keys — timing untouched, unmatched words left as they were). Every consumer of `transcripts.words` (clip captions, design captions, sentence snapping, the transcript editors) sees sentence ends. Backfill for older rows: `npx tsx scripts/backfill-punctuate-words.ts [--apply]` (no API calls; ran on prod 2026-09-20).

### `diarize-transcript` — speaker detection for Whisper transcripts (2026-09-17)
- **Trigger:** auto-enqueued by `transcribe-whisper` right after a phase-2 transcript save (`maybeEnqueueDiarize(id, { force: true })` — new words carry no labels); manually by `POST /api/production-items/[id]/transcript/speakers` (the "Detect speakers" / "Re-detect" button in the transcript dialog, which bypasses the duration gate); in bulk by `scripts/backfill-diarize.mjs`. **Not feature-flagged.** Kill switch: `DIARIZE_LIVE=false` (same convention as `WHISPER_TRANSCRIBE_LIVE`).
- **Gate** (`src/lib/services/diarization/enqueue.ts`): Whisper transcripts only (caption-scrape rows have no audio of ours and no word timings), with extracted audio in S3, **≥ 2 min** long (short-form is overwhelmingly one voice), not already diarized unless forced.
- **Files:** `src/jobs/tasks/diarize-transcript.ts` (worker-only: ffmpeg + OpenAI SDK), pure logic in `src/lib/diarization/` (`assign.ts` words⇄turns, `identity.ts` cross-chunk speaker identity, `finalize.ts` labelled transcript, `types.ts`), `src/lib/services/diarization/name-speakers.ts` (Haiku naming), `src/lib/services/diarization/enqueue.ts` (gate; safe to import from web).
- **Why a second model instead of replacing Whisper:** `gpt-4o-transcribe-diarize` knows WHO is speaking but returns only coarse segments — **no word timestamps**, and it accepts **no vocabulary prompt**, so its text is worse than Whisper's on names. Whisper's words + timings stay canonical (clip cutting, captions and anchor matching all depend on them); the diarizer contributes speaker turns only, joined to words **by time**.
- **Inputs:** `{ productionItemId, runId?, force?, queue? }`. Reuses the 10-min mono 16 kHz opus chunks Whisper already left in S3 (`transcripts.audio_chunks`) — no re-download or re-extract of the video. (The API's docs don't list ogg; it accepts our ogg/opus chunks — verified.)
- **Outputs:** `transcripts.words[].speakerId`, `transcripts.segments[].speakerId` + `.speaker` (the DISPLAY name — this is the field `getTranscriptForPrompt` prints as `[MM:SS] speaker: text` and the transcript dialog renders, so every LLM prompt that reads a transcript gets speakers for free), `transcripts.speakers` (`TranscriptSpeaker[]`: id, name, nameSource `llm|user|null`, role `host|guest|narrator|unknown`, talkTimeSec, wordCount, firstSec), `transcripts.diarization` (job state + raw turns + token usage), `transcripts.diarized_at`. Migration `drizzle/0105_spicy_garia.sql` (additive).
- **How it works:**
  1. **Kickoff** (no `runId`): writes a fresh `runId` + `status: "running"` into `transcripts.diarization`, re-enqueues itself.
  2. **One chunk per invocation.** A diarize call on a 10-min chunk takes **~4–5 minutes** (measured), so a podcast in one invocation would be an hour-long job that any deploy restarts from zero. Each invocation diarizes one chunk, checkpoints, re-enqueues; a dyno restart costs at most the chunk in flight.
  3. **Cross-chunk identity.** The diarizer names speakers afresh per request (A, B…). From each chunk we cut a 2–8 s reference clip from the *middle of each speaker's longest turn* (`pickReferences`; ends trimmed — that's where crosstalk lives; a speaker with no ≥2 s turn gets NO reference, since a bad one is worse than none) and send them to later chunks as `known_speaker_names[]` = our stable ids (`S1`, `S2`…) + `known_speaker_references[]` (wav data URLs, API max 4 — we keep the 4 biggest talkers and upgrade a short early reference when a longer one appears). A label that comes back that we didn't send is a NEW speaker, even if it's spelled "A".
  4. **Finalize:** `labelTranscript` votes each Whisper word onto the turn it overlaps most, fills gaps from neighbours, and **absorbs islands** (≤2 words and ≤0.9 s sandwiched inside another speaker's speech — diarizer jitter and zero-length junk turns like `[A] 24.9–24.9 "Where"` are real and observed). A Whisper segment whose words change speaker mid-way is **split** at the change when both sides are ≥3 words and its text tokens line up 1:1 with its words (so the punctuated text is cut at the same word); otherwise majority wins. **One voice → no labels at all** (the single speaker is recorded in `speakers`, but "Speaker 1:" on every line of a monologue is noise).
  5. **Naming** (≥2 speakers): Haiku, one pinned tool, `temperature: 0`, fail-soft. Evidence = title, description, channel + owner, each speaker's talk share and first lines, and the opening with ids inline. A name is only APPLIED at `confidence: "high"` (a wrong name gets pasted into prompts as fact; "Speaker 2" doesn't), roles are kept at any confidence, and if two voices get the same name neither is trusted. Naming failing is not a task failure.
- **Rules:**
  - **Run isolation by `runId`:** every checkpoint and the final write are conditional `UPDATE … WHERE diarization->>'runId' = <mine>`. Starting a new run (re-detect, re-transcription) retires the old one at its next write — two runs can never interleave their turns.
  - **A user's rename is sticky.** `PATCH …/transcript/speakers` sets `nameSource: "user"`; re-detection carries it over by id and the LLM never overwrites it. The whisper upsert clears `diarized_at` (so detection re-runs) but deliberately keeps `speakers` — ids are assigned by first appearance, so on the same audio the rename still lands on the right voice.
  - jobKey `diarize:<itemId>` (`replace`); queues **`diarize`** (live) and **`diarize-backfill`** — both serialized, separate from each other and from `media-heavy`, so a backfill never delays a fresh video. The queue name rides in the payload because graphile's `Job` type doesn't expose it.
  - **The 12-min API timeout needs `longRequestOptions`** (`src/lib/long-request.ts`): Node's built-in fetch gives up after 300 s without response headers no matter what `timeout` the SDK is given, and reports it as "Request timed out." On 2026-10-26 OpenAI's diarize calls crossed 5 min and every chunk failed at 300.7 s. The newsletter drafter's non-streaming Anthropic calls (8–10 min timeouts) use the same helper. Any SDK call allowed more than 5 min must too.
  - Errors: stamped into `diarization.error` and rethrown for graphile's backoff (`maxAttempts: 5`); only the last attempt flips `status: "failed"`. OpenAI SDK retries are OFF (`maxRetries: 0`) — graphile owns retries, and a silent SDK retry of a 5-minute call would double the bill.
- **Cost (measured 2026-09-17, real two-person interview):** $2.50/M audio-in + $10/M out ⇒ **≈ $0.22 per 10 min ≈ $1.35 per hour of audio**; ≈ 28 min of API time per hour of audio. Token usage per run is recorded in `diarization.usage`. The back catalogue at that date was ~680 h (≈ $900, ≈ 13 days on one queue) — which is why backfill is a **targeted, opt-in script**, not automatic: `node scripts/backfill-diarize.mjs --brand … --since … --limit …` (dry-run by default, prints the cost estimate).
- **Worker-slot cost:** the worker runs `concurrency: 2` (`src/jobs/worker.ts`) and a diarize call is a ~5-minute network wait that holds one slot the whole time (no CPU, ~no memory — but a slot). One new video = one slot busy for ~7 min per 15 min of audio, which is fine. A large backfill keeps a slot busy for HOURS, halving throughput for everything else: run backfills off-hours with a small `--limit`, or off the worker entirely on a one-off dyno (`heroku run:detached --app hubandspoke -- npx tsx scripts/diarize-run.ts <itemId>`). Raising worker concurrency would fix this properly but changes the memory/connection budget for every task — a deliberate decision, not made here.
- **Known gap:** `generate-clip-ideas` is auto-enqueued at the same moment and does NOT wait for speakers, so a brand-new video's first clip-idea pass reads an unlabelled transcript; re-generating later picks the labels up. Making clip-idea generation wait is a deliberate follow-up, not an oversight.
- **Local dev:** `npx tsx --env-file=.env.local scripts/diarize-run.ts <productionItemId> [--force]` drives the task through kickoff + every chunk in-process (no worker — see the warning under `clip-render`).
- **Diagnostics:**
  ```sql
  SELECT production_item_id, diarization->>'status' AS status,
         diarization->>'chunksDone' AS done, diarization->>'chunksTotal' AS total,
         jsonb_array_length(coalesce(speakers,'[]')) AS speakers,
         diarization->'usage' AS usage, left(diarization->>'error', 120) AS error
  FROM transcripts WHERE diarization IS NOT NULL ORDER BY updated_at DESC LIMIT 20;
  ```

### `generate-clip-ideas` — Splice v10 two-pass clip-idea pipeline
- **Trigger:** **Fan-out per clippable format**, from two places:
  - **Manual:** `POST /api/production-items/[id]/clip-ideas/generate` enqueues one job per `is_clippable_format=true` row on the pillar's brand. Body accepts `{ targetFormatId?, forceSections? }` — `targetFormatId` limits to one format; `forceSections: true` kills the existing section batch + cascade-deletes its derived clip_ideas across every format and re-detects from scratch.
  - **Auto (2026-06-09, narrow; extended 2026-06-29):** `transcribe-whisper` phase-2 success fires the same fan-out for (a) `source_recording` items uploaded via `+ Custom MP4 Upload` (`source_type='source_recording'` bypasses brand allowlist/status/recency gates) and (b) youtube_long originals on auto-enabled brands — gates in `src/lib/services/clip-ideas-auto.ts` (default since 2026-08-20: any brand with ≥1 clippable format; `AUTO_CLIP_IDEAS_BRANDS` env = explicit-allowlist override, empty = kill switch; plus Published + original + youtube_long, ≤7-day recency `AUTO_CLIP_IDEAS_MAX_AGE_DAYS`). The global post-`transcribe-whisper` auto-enqueue removed 2026-05-03 stays removed for everything else; per-(pillar, format) idempotency makes the auto path safe to race with a manual click.
- **Files:** Section picker → `src/lib/clip-section-agent.ts` (Sonnet 5.5, format-agnostic) + `src/lib/services/clip-sections-detect.ts` (advisory-lock + persistence). Hook writer → `src/lib/clip-hook-agent.ts` (Haiku 5.5, per-(section, format)). Orchestrator → `src/lib/services/clip-idea-generate.ts`. Shared anchor utils → `src/lib/clip-anchor-utils.ts` (used by both v1 legacy and v2 agents). Worker task → `src/jobs/tasks/generate-clip-ideas.ts`.
- **Run record (2026-11-19):** each pass-2 run (0 ideas or more) inserts one
  `clip_idea_runs` row — sections read, ideas made, `agent_errors` (sections
  the writer gave up on: `HookCandidate.agentError`), and `skips` (topic +
  reason per skipped section). Fail-soft. Read by `clip-idea-drought-watch` to
  tell a broken run from an honest "nothing fits"; also the place to read why
  a format skipped a video without replaying Haiku.
- **Owner (2026-10-23):** every generated idea row starts **unassigned** (`editor_user_id` NULL) — not the Generate clicker (`actorUserId`, now only stamped as killer on superseded ideas) and not the pillar's owner. Row values live in `src/lib/services/clip-idea-item-values.ts` (unit-tested). Whoever accepts/assigns the idea becomes its editor.
- **Brand language (2026-08-20):** the orchestrator (`clip-idea-generate.ts`) looks up `brands.language` by slug after loading the item and passes it into `writeFormatHookForSection` (`HookGenerateArgs.language`). When `"pt-BR"`, the hook writer appends `"Respond exclusively in Brazilian Portuguese."` to its system prompt. All other brands default to English (no prompt change).
- **v10 two-pass architecture (2026-05-22):** clip ideas are now generated in two passes instead of one full Sonnet pass per format:
  - **Pass 1 — section detection (Sonnet 5.5, `claude-sonnet-5-5:section-v1`, ~$0.10/pillar):** reads the full pillar transcript, picks 8-15 distinct "interesting moments" and persists each as a `clip_sections` row with `start/end_sec`, verbatim `transcript_anchor_quote`, one-line `topic`, neutral 2-3 sentence `summary`, free-form `theme_tags`, and `estimated_views`. Format-agnostic. One batch per pillar; subsequent format jobs for the same pillar reuse it via a Postgres advisory lock keyed on `pillar_id`. `force_sections: true` marks the existing batch killed and re-runs.
  - **Pass 2 — per-format hook writing (Haiku 5.5, `claude-haiku-5-5:hook-v2`, ~$0.003/call):** for each section × clippable format, a Haiku call reads the section's transcript excerpt + that format's `## Clip Idea Generation` skill section + 5 reference hooks. Returns `{ eligible, reason, hook?, angle?, rationale?, extras?, tightStartSec?, ... }`. **Auto-eligibility model:** when the section doesn't fit the format (e.g. a non-tech-stack section evaluated against the Tech Stack format), Haiku returns `eligible: false` with a one-sentence reason — no `clip_ideas` row inserted, reason logged to worker output + Sentry. Format formats see ~30-70% eligibility on a typical pillar.
  - **section-v2 — stitch suggestions (2026-11-05, clip-stitch M1):** the section picker also names 0–3 `supportingQuotes` per section — short verbatim lines from OUTSIDE the section's window an editor would stitch in (`setup` / `detail` / `payoff` + a one-line `why`). On hand-edited clips editors pull such moments in by hand on ~a quarter of clips (most on tutorial-style brands). `locateSupportingMoments` (`src/lib/clip-stitch.ts`, unit-tested) keeps only quotes found verbatim, outside the window, ≤30 s once cue-aligned, non-overlapping; a bad suggestion is dropped, never fails the section. Stored on `clip_sections.supporting_moments` (null = none / pre-v2). **M2 (2026-11-05):** the clip editor session (`loadClipEditorSession`, via `clip_ideas.clip_section_id`; none for a killed section) carries them as `supportingMoments`, shown as "Lines to stitch in" above the transcript with one-click Add (`stitchInMoment`, `src/lib/clip-editor/stitch.ts`: setup plays before the first body scene, payoff last, detail in recording order after any intro; a touching moment just extends that scene). Adds are tracked as `clip-editor:stitch-add:<role>` usage marks. **M3 (2026-11-06):** sections from before section-v2 get theirs on demand — see `clip-section-stitch` below. Adds ~1–2K output tokens per pillar (~$0.02). Saved read: `docs/build/sql/clip-stitch.sql`.
  - **hook-v3 — learns editors' hook rewrites (2026-11-05, hooks-learn M1):** before pass 2, `loadHookRewrites` (`services/clip-editor/hook-rewrites.ts`) reads the brand + format's last 40 edited clips (`clip_edits.revision > 1`, last 60 days) and pairs each clip idea's AI hook with the words the clip shipped on screen (`collectHookRewrites`, pure, `src/lib/clip-editor/hook-rewrites.ts`: the visible hook layer, or — hook hidden — the editor's own visible text lines). Changes that only tidy emoji/case/spaces/punctuation don't count; one pair per shipped line, newest first, max 8. `hookRewritesBlock` adds them to the hook writer's system prompt (match the editors' length, voice and kind of line; never copy facts). One query per generation run, no extra LLM call, fail-soft (a failed read = no block). `generated_by` moves to `:hook-v3` so rewrite rates on v3 ideas can be compared with v2.
  - **hook-v4 — learns how editors trim the clip window (2026-11-06, clip-trim M1):** before pass 2, `loadTrimHabits` (`services/clip-editor/trim-habits.ts`) reads the same rows (brand + format, last 40 clip edits with revision > 1, last 60 days) with each idea's AI `start_sec`/`end_sec`. `clipTrim` (pure, `src/lib/clip-editor/trim-habits.ts`) measures what the editor cut off each end of the window: the source scene overlapping the window most, its start/end moved past removals that touch the edge (a cut in the middle is a tangent, not a trim; uploaded scenes don't count). `summarizeTrims` counts clips cut ≥ 3 s at each end with the medians; under 5 clips or under 25% trimmed at both ends → null. `trimHabitsBlock` tells the writer to start/end where editors do via the existing `tightStartSec`/`tightEndSec` (narrow only, anchor inside, ≥ 25 s). One query per run, no extra LLM call, fail-soft. Keeps v3's rewrites block, so hooks-learn reads `hook-v3` and later together.
  - **hook-v5 — anchors `estimatedViews` on real outcomes (2026-11-07, clip-odds M4):** before pass 2, `loadFormatOdds` (above, Production report → Clip odds) gives the writer the format's record on the account; `oddsPromptBlock` adds a REAL OUTCOMES block (last N clips' median and middle half, how many beat the account's usual) and the estimatedViews instruction says to start at that median — the REFERENCE LIBRARY is the format's best hits, which is why v1–v4 guesses ran ~10× high. No record → no block (old behaviour). One query per run, no extra LLM call, fail-soft. The `clip-count` cap still keeps the top-N by the writer's number (within one format that order carried no signal either; left as-is). Read: `docs/build/sql/clip-views.sql` with `ci.generated_by LIKE '%hook-v5'`; done-when writer |ln err| < 0.7.
  - **hook-v6 — short on-screen titles where editors retitle (2026-11-15, hooks-learn M3):** `loadHookLearning` replaces `loadHookRewrites` in the run — one read of the same rows returns the pairs AND `startsWithTitle` (pure, `src/lib/clip-editor/hook-rewrites.ts`): ≥ 3 counted clips and ≥ 50% (`RETITLE_SHARE`) of them *retitled* (AI hook layer hidden + the editor's own visible text). Then the writer gets an ON-SCREEN TITLE block and an `onScreenTitle` tool field (3–8 words, ≤ 60 chars; `cleanOnScreenTitle` drops a missing/overlong one without failing the hook) and the title lands in `clip_ideas.on_screen_title`; `hook` stays the full narrator line (captions, drafts). A NEW clip edit's hook layer starts with the title (`startingHookText` in `services/clip-editor/session.ts`); existing edits are never touched. **Since hooks-learn M4 (2026-12-03)** a format whose saved look carries its own title slot (exactly one visible whole-clip generic text layer) gets the title IN that slot and the hook layer starts hidden (`startInTitleSlot`, pure, applied after `applyLook` in `session.ts`): on the one brand that retitles, editors hid the hook AND the slot on every clip and rebuilt the slot's exact style by hand with their title. The slot is refitted to the title and, when the clip opens with an intro, set on the body section only. No title, no slot, or two candidates → unchanged. Read: `docs/build/sql/title-slot.sql`. Formats whose editors keep the AI hook see no change. No extra LLM call. Prompt otherwise = v5, so clip-odds / clip-trim reads use `generated_by ~ 'hook-v[56]'`.
  - **hook-v7 — quoted endings (2026-11-18, clip-trim M3):** on hook-v5/v6 the opening cut fell (42% → 20% of edited clips) but editors still cut the ending on ~60%, so seconds alone weren't enough. The run calls `loadTrimHabits({ …, withEndings: true })`: when the format's tail habit passes the same ≥25%-of-≥5 rule, it loads the source transcripts (one `inArray` query) of the newest ≤10 clips whose end was cut ≥ 3 s and `endingPairs` (pure, `src/lib/clip-editor/trim-habits.ts`) quotes the AI window's last 12 words vs the last 12 the editor kept. `trimHabitsBlock` adds up to 5 of them under **WHERE THEY ENDED INSTEAD**. The format page and the clip editor call `loadTrimHabits` without `withEndings` (no transcript read). No extra LLM call; fail-soft like the rest. Prompt otherwise = v6; reads use `generated_by ~ 'hook-v[5-7]'`, and `docs/build/sql/clip-trim-ends.sql` compares head/tail cut shares per writer version.
  - **hook-v8 — titles learn from the titles that shipped (2026-12-11, titles-learn M1):** on the one brand whose look has a title slot, 5 of 6 edited clips after hooks-learn M4 still swapped the AI title, and the brand's reviewer asked for a new title in the comments on most of them (Title Case, a dollar figure from the clip, a payoff) — each one a round trip and a re-export. The pairs compared the shipped words with the long narrator `hook`, so a kept AI title still read as "rewritten" and the writer never saw its own titles next to the shipped ones. `loadRows` (`services/clip-editor/hook-rewrites.ts`) now also reads `clip_ideas.on_screen_title`; `hookRewrite(aiHook, doc, aiTitle)` (pure) compares with the title when the idea had one: kept → no pair, changed → `{ ai: title, shipped, kind: "title" }`. `hookRewritesBlock` labels those "AI title / Shipped title", and `onScreenTitleBlock(pairs)` adds one paragraph only when title pairs exist: write like the shipped titles (capitalization, length, a concrete number from THIS section when theirs lead with one, never an invented one). The format page's line says "Editors change the AI title on N of M" when most counted clips started with a title (`HookRewriteSummary.titled`). No extra LLM call, no schema change. Prompt otherwise = v7; reads use `generated_by ~ 'hook-v[5-8]'`, and `docs/build/sql/title-slot.sql` now splits by writer version.
  - **hook-v9 — other titles to pick from (2026-12-11, titles-learn M3):** with the on-screen title the writer also returns `otherTitles` (3 more titles for the same section, different angles; `cleanTitleOptions` drops overlong ones and repeats of the title or each other), stored on `clip_ideas.title_options` only next to a title. The clip editor's inspector shows them under **Other titles** with the AI title; a click puts one on screen. Ideas written before v9 get theirs on demand (`loadOrWriteTitleOptions` in `services/clip-editor/title-options.ts` → `writeTitleOptions` in `src/lib/title-options-agent.ts`: the section's transcript words, the AI title + hook, the format's "AI title → shipped" pairs; feature `title-options` in `llm_calls`). Prompt otherwise = v8 (same title instructions), so titles-learn reads v8 and v9 together; clip-odds / clip-trim reads use `generated_by ~ 'hook-v[5-9]'`.
  - **hook-v2 — subject-strict eligibility (2026-05-27):** v1 decided fit on framing and would stretch a section to match a format's name — it accepted an app-feature *demo* (founder walking through what his app does: calculator, dose logger, injection tracker) for the Tech Stack format by relabeling it a "feature stack." The eligibility constraint never reached the writer: the Tech Stack format had **no `## Clip Idea Generation` section**, so the writer fell back to the generic default block (zero subject rule) — the only "tech stack only" instruction lived in `### Descript Clip & Pack Info`, read far later at cut time. Fix was two-part: (1) the shared eligibility prompt (`clip-hook-agent.ts` step 1) now matches on the section's *actual subject* and explicitly forbids reframing/relabeling to fit a narrow-subject format; (2) the Tech Stack format gained a `## Clip Idea Generation` section defining tech-stack (tools the product is built on) vs app-features (what the product does for users). Guarded by `src/lib/clip-hook-agent.eval.test.ts` (gated live Haiku eval — `npm run test:eval`) + deterministic wiring tests in `clip-hook-agent.test.ts`.
  - **Per-pillar cost (3 clippable formats, ~15K char transcript):** ~$0.10 (sections) + 36 gpt-4.1 hook calls ≈ ~$0.50–1.00. Adding a 4th format costs ~$0.15 marginal. Was ~$0.30 in v9 (3 × $0.10 independent Sonnet passes). Hook writer upgraded from gpt-4.1-mini to gpt-4.1 (2026-08-04) to recover clip quality.
- **Legacy V9 prompt (2026-05-21, retired):** single Sonnet pass per format with `SECTION_SELECTION_PROMPT_BASE` + per-format FORMAT block. Replaced by v10's two-pass split. Legacy `clip_ideas` rows (4358 as of cutover) have `clip_section_id = NULL` and stay readable in their per-format Queue tabs; promote/Descript flows are unaffected.
- **V8/V7/V6 history:** lead-in cap (`MAX_LEAD_IN_SEC=15`), verbatim `transcriptAnchorQuote` gate, `blueprintAnchorHook` from format reference library. All preserved in v10's shared `clip-anchor-utils.ts` + per-pass validation.
- **Outputs:**
  - One `clip_sections` batch per pillar (8-15 rows, one batch alive at a time per pillar; older batches killed when `force_sections: true`).
  - Per-format: one `clip_ideas` row per eligible section (count varies by format — universal formats get ~all sections, conditional formats like Tech Stack get a subset). Each row carries `clip_section_id` FK + `eligibility_reason` (Haiku's audit trail) + `target_format` + `extras` JSONB.
  - One paired `production_items` row per `clip_ideas` row (`source_type='repurposed'`, `source_clip_idea_id` back-link, platform/postType from format's `clip_target_*` columns).
- **Downstream:** new `Idea` rows surface in the brand's per-format Queue tab. Killing a `clip_sections` row cascade-deletes its derived `clip_ideas` (and via existing FK, the production_items siblings). The per-pillar Clip Ideas panel (`GET /api/production-items/[id]/clip-ideas`) lists the newest batch of EACH format (`latestClipIdeaBatches`, `src/lib/services/pillar-clip-ideas.ts`; before 2026-11-07 only the newest batch overall, i.e. one format), ordered by clip odds then video order, each with its format name + odds chip. Operator-facing "Regenerate" on the per-pillar Clip Ideas panel offers two modes — "Regenerate hooks only" (re-runs pass 2 across all formats, sections unchanged) vs "Regenerate sections + hooks (full)" (re-runs both passes).
- **Rules:**
  - **Backfill path gates** on `source_type='original'` AND `post_type='youtube_long'`. Manual route passes `skipPostTypeGate: true`.
  - **Idempotent at two layers:** (1) sections are detect-once-per-pillar via the advisory lock; (2) per-(pillar, target_format) clip_ideas skip if a batch already exists (unless `force: true`). Worker retries are safe.
  - **Concurrency:** Pass 2 runs hook writers across sections in parallel with a 5-wide semaphore (`mapWithConcurrency` in clip-idea-generate.ts).
  - Editor on the new prod_item rows: manual route uses the actor; cron/backfill path falls through `resolveEditor`.
  - **Eligibility logs:** every skipped (section, format) pair is logged to worker output as `[clip-idea-generate] section "<topic>" skipped for format "<name>": <reason>`. Useful when triaging "why didn't Tech Stack spawn ideas for pillar X?"
  - **Plain-text Skills (2026-11-06):** the Formats tab's Skill box and "Build with AI" write plain sentences with no headings. `extractClipIdeaSection` now returns the WHOLE Skill when it has no headings at all, so a plain-text Skill steers pass 2 (which moments fit, eligibility). A Skill that has headings but no `## Clip Idea Generation` section still falls back to the default block; every clip format that existed before this change has headings, so none of them changes. Plain sentences added later to a heading-style Skill do NOT reach pass 2.
  - **Per-format clip count cap (`clip-count` block, 2026-08-17):** a format's `## Clip Idea Generation` skill section can include a fenced block to cap how many clip ideas get inserted. When present, the service sorts eligible sections by estimated views descending and takes only the top N. Absent = no cap (all eligible sections produce a clip idea — existing behavior for every format without the block). Example: add the block below to a format's skill to cap at 1 idea per pillar: ` ```clip-count` / `1` / ` ``` `. Parsed by `extractClipCount` in `src/lib/format-skill.ts`; applied in `src/lib/services/clip-idea-generate.ts` after pass 2 completes.

### `draft-algorithm-run` — The Draft Algorithm V1.7 (2026-05-15)
- **Trigger:** auto-enqueued from four places — (1) `POST /api/production-items/[id]/cross-post` after the seed-content tx commits, for any post type in `CROSS_POST_SEEDED_TARGETS`; (2) `POST /api/production-items/[id]/repurpose` after the new row + repurpose-trigger inserts (manual repurpose); (3) `threshold-monitor-sweep.ts` after each cron-created `sourceType='repurposed'` row — so derivatives created when a pillar crosses a child format's `viewThreshold` land with a populated draft instead of a blank form; (4) `promote-clip-idea.ts` — every clip-idea promotion path (`assignClipIdea`, `createClipIdeaInDescript`, `createClipIdeaInDescriptPreciseCut`, `createClipIdeaInDescriptFullVideo`) fire-and-forgets after flipping the production_item to `Assigned`, so the new Reel/Short lands with a populated caption instead of a blank field. Also called *synchronously* by `POST /api/production-items/[id]/draft` — the Regenerate button on every simulator caption panel skips the queue and waits for the agent inline (Opus call ~5–10s; route's `maxDuration` is 60s). **Repost does not fire** — the seeded `copy:source` body is kept verbatim because same-content same-platform doesn't benefit from a rewrite.
- **Files:** `src/jobs/tasks/draft-algorithm-run.ts`, `src/lib/services/draft-algorithm/run.ts`, `src/lib/services/draft-algorithm/exemplars.ts`, `src/lib/draft-agent.ts` (the underlying Opus agent — unchanged), `src/app/api/production-items/[id]/draft/route.ts`. **Forwarder:** `src/jobs/tasks/generate-instagram-caption.ts` is kept under the old task name so any in-flight `generate-instagram-caption` jobs in `graphile_worker.jobs` resolve to the new algorithm; safe to delete in V2 once queue has drained.
- **Inputs:** `{ productionItemId, force? }`. Service loads (a) the pillar transcript via `getTranscriptForPrompt(item.pillarContentItemId ?? item.id)`, (b) `formats.instructions` for editorial voice, (c) up to 8 **view-ranked, format-scoped-first** published `productionItems.contentBody` rows. **V1.2 exemplar policy:** the helper first pulls rows where `lower(format) = lower(item.format)` AND `(brand, post_type)` match AND `published_at > now() - 180 days`, ordered `views DESC NULLS LAST`. If fewer than 5 format-scoped winners exist, the bag is topped up to 8 with platform-scoped rows (v1.1's brand+post_type filter, excluding the format ids already pulled). The two groups are tagged via a `source: "format" | "platform"` discriminator on `PastCaptionExample` — the prompt builder renders them as separate labeled blocks (`## TOP-PERFORMING EXAMPLES IN THIS FORMAT — "<format name>"` vs `## OTHER STRONG EXAMPLES ON THIS PLATFORM`). The system prompt's STRUCTURE RULE points only at the format block: "mirror recurring structural patterns (timestamp breakdowns, listicles) when the format examples share one." Platform-scoped rows stay voice/tone reference. Whole premise: structure lives at the format level — see HUBANDSPOKE issue / Pat's screenshot of Full Video On X! tweets that all open with a hook + bulleted timestamps.
- **Outputs:** a new `contentDrafts` row via the demote-then-insert tx (current row → `is_current=false`, new row → `is_current=true`, same `production_item_id`, version+1). `generatedBy = "draft-algo:v1.7:claude-opus-5-5:v13"` — the prefix tags the algorithm version, the suffix carries the underlying agent model+prompt version (`PROMPT_VERSION` bumped to 13 for the v13 proximity rule + prior-pairs few-shot + required-field validation — see V1.8 rule below). `modelUsage` populated. **V1.1 media write still active:** if the agent's `media_action` is `attach_pillar_full_video` or `attach_pillar_poster` AND the item has zero existing `production_item_media` rows AND the action is fulfillable (pillar has the asset, platform rule accepts the kind), the algorithm inserts a media row pointing at the pillar's S3 key (byte-cost zero — same bucket reuse) inside the same tx, and mirrors `mediaS3Key/Bucket/ContentType/posterS3Key` on `productionItems` to keep legacy single-media columns consistent.
- **Downstream:** none.
- **Rules:**
  - **Built-in cross-post rules (2026-11-06):** on the `cross_post` path, when the format Skill has no `Cross Post Rules` section (most don't — the guided Skill box on the Formats tab is plain text now), `defaultCrossPostRules(item.postType)` (`src/lib/services/draft-algorithm/cross-post-defaults.ts`) fills the same `crossPostCaptionRules` slot: X / Threads = the clip's on-screen hook verbatim, one line, no thread/link/CTA; LinkedIn = 2–3 line professional caption, no hashtags; Reels / IG post / TikTok / Shorts / Facebook = keep the caption, fit the length. The text itself says the format's own notes and the account's consistent past cross-posts win over it. A Skill section, when present, replaces the defaults entirely (unchanged). The slot already existed, so `PROMPT_VERSION` is unchanged.
  - **DM KEYWORD (`PROMPT_VERSION` 18, 2026-11-19):** Instagram reels/posts on a brand with ManyChat keywords (Starter Story's go.starterstory.com pool, MATG/MFM on Rebrandly) get a `## DM KEYWORD` block (`renderDmKeywordBlock` in `src/lib/draft-agent.ts`, context from `dmKeywordContext` in `src/lib/services/draft-algorithm/dm-keyword-context.ts`). With a keyword attached (`commentKeywordFor(brand, short_link_slug)`) the caption's comment CTA must use it; without one the writer writes the placeholder `"KEYWORD"` (`KEYWORD_PLACEHOLDER`, `src/lib/dm-keyword-text.ts`) and never copies a keyword quoted in past captions / editor rewrites — those belong to other posts (about 50 keyword-only caption fixes a month came from v1 drafts that had copied one). Attaching a keyword fills the placeholder: the dialogs via `followKeywordInCaption`, the design path in `seedCaption` (below).
  - **WHAT EDITORS CHANGED (`PROMPT_VERSION` 16, 2026-10-29):** `loadEditorRewrites` (`src/lib/services/draft-algorithm/editor-rewrites.ts`) pulls the 3 newest Published items of the same brand + format (case-insensitive, 60-day window, excluding the item itself) whose **current** `content_drafts` row is `user%` and pairs it with the newest earlier `draft-algo%` version (LATERAL join). `pickRewrite` (pure) keeps the first body field (caption → tweet → post → body → description → title) whose text differs beyond whitespace; CTA-only or no-op saves drop out; bodies are clipped at 1,200 chars. Rendered in the per-call payload as `## WHAT EDITORS CHANGED` (DRAFT / EDITOR PUBLISHED), after the prior cross-post pairs. Fail-soft: a lookup error logs and drafts without the block. How it lands: share of `draft-algo…:v16` drafts whose item publishes with no `user%` version, vs. `:v15` (~⅓ were rewritten). **Shown to editors (2026-10-30, drafts-learn M3):** `GET /api/production-items/[id]/learned-edits` re-runs `loadEditorRewrites` for the content page's "Learned from N recent edits" chip (`LearnedEditsChip`, mark `drafts:learned-peek` on open) — only when one of the item's drafts passes `learnedFromEdits(generated_by)` (`draft-algo…:v<N>`, N ≥ 16), so a pre-v16 or copied draft never claims it learned. Read-only, one query per pre-publish page load, no LLM. **Cross-posts count (`PROMPT_VERSION` 17, 2026-10-30, drafts-learn M2):** the LATERAL also takes a `copy:source%` version (a cross-post / repost seeded with the source's caption) as the starting text; `rewriteOrigin` (pure) tags each pair `ai` or `copy` and drops a copy that was the clip-idea notes block (`isClipIdeaNotes`, pre-#111 clip cross-posts — replaced wholesale, not edited). Copy pairs render as `COPIED CAPTION` instead of `DRAFT` in the prompt and as "Copied caption" in the chip. Titles/slides were checked and left out: 0 of 208 rewrites in 60 days changed a draft's `title` or `slides`.
  - **THE CLIP in the prompt (`PROMPT_VERSION` 15, 2026-09-21):** for clip-idea-spawned items (`sourceClipIdeaId` set) the editorial block now carries (a) **what the clip actually says** — `loadClipCut` (`src/lib/services/clip-editor/post-draft.ts`): the kept words of the idea's `clip_edits` doc when the in-app editor has one (removals dropped, trims kept, sections in play order — `src/lib/clip-editor/clip-cut.ts`, pure), else every word inside the idea's `[startSec, endSec]`; rendered with the pillar range and the post-cut length — and (b) **`clip_ideas.extras`** (e.g. X Quotables' three verbatim `quotables`, which before only ever reached the Descript prompt). The system prompt rule: verbatim pulls come from THE CLIP word-for-word, never from elsewhere in the transcript; pre-picked extras win where they survived the cut. Before v15 the agent only saw the whole pillar transcript + a one-line anchor quote and had no idea which 25 seconds made the video.
  - **Video posts on X from the Repurposed queue (2026-10-16):** opening a SPOKE candidate of a video-on-X format calls `POST /api/clip-editor/from-candidate` → `findOrCreateClipPost` (`src/lib/services/clip-editor/from-candidate.ts`), which synchronously (web dyno, ~2s Haiku call in `pick-post-clip.ts`, fail-soft to the opening ~minute) writes a `clip_ideas` row (`generated_by='clip-editor:spoke'`, status `suggested`), the derivative item (`created_via='clip-editor'`, `Assigned`, `pillarContentItemId` + `sourceClipIdeaId`), its `clip_edits` doc and a `repurpose_triggers` dedup row — no job is enqueued there. The editor then opens on it and the normal "drafted when the clip editor opens" path below writes the copy; with both a pillar and a clip idea on the item, the draft grounds in the whole pillar transcript plus the clip's kept words. Idempotent: an open (not Published/Killed) item for the pair is reused, and concurrent opens serialize on a per-pair `pg_advisory_xact_lock` so a double click makes one post. Whole-video Skills are refused (422 `whole_video`, verdict cached per web process) — a full-length re-encode would hold the serial `media-heavy` queue.
  - **Which formats count as "video on X" (2026-11-16):** `clipPostRoutingFor` / `formatsForClipPosts` in `from-candidate.ts`, rule in `src/lib/clip-editor/clip-post-route.ts`. The format needs an X channel and EITHER signal: (a) its Skill cuts a clip from the video, read by Haiku in `src/lib/services/clip-editor/skill-clip-check.ts` (verdict `clip` / `whole_video` / `none` saved on `formats.clip_post_skill_check`, keyed by a hash of the Skill, so the model runs once per Skill edit; read lazily on the first `GET /api/clip-editor/post-formats` or `…/post-route` after an edit, all of a brand's X formats in parallel; fail-soft: a failed call saves nothing and the history signal still applies), so a brand-new format works from its first post; or (b) ≥50% of its last year's published posts carried a video (min 3). A `whole_video` Skill stays classic even with video history, and a format with a design template (stored or a built-in preset, `formatsWithDesignTemplate`) never routes here — the template outranks both signals and its Skill isn't read. Not related to `is_clippable_format`. Shown read-only on the format page as **Opens in** (`GET /api/clip-editor/post-route?formatId=`).
  - **Video posts on X from the All / Triggered tabs (2026-11-16):** an existing repurposed `Idea` of such a format (e.g. a `cron:threshold-monitor-sweep` row) opens the editor through `POST /api/clip-editor/from-item` → `attachClipPostToItem` (same file): the same checks + Haiku pick, then a `clip_ideas` row (`acceptedProductionItemId` = the item) linked as the item's `sourceClipIdeaId`, plus its `clip_edits` doc. No new item and no `repurpose_triggers` row (the item already exists). The item stays `Idea` until export moves it to Assigned; its existing caption is kept (`ensureClipPostDraft` never redrafts a written post — the Post tab's Redraft does). Idempotent: an item already linked returns its clip idea; concurrent opens serialize on a per-item advisory lock. Refused with 422 `not_eligible` for an item past `Idea` or with no pillar.
  - **Drafted when the clip editor opens (2026-09-21):** `GET /api/clip-ideas/[id]/editor` → `ensureClipPostDraft` enqueues this task for the idea's queue item (every idea has one from generation, status `Idea`) unless its current draft already has a non-blank caption — so the editor's Post tab has copy while the cut is still being made, and export no longer waits on it. Keyed `draft-algorithm-run:<itemId>` (default `replace` mode: repeat opens fold into the queued run; a mid-flight run is re-run once afterwards and hits `already_filled`; a permanently failed run is retried). The Post tab's **Redraft** is `POST /api/production-items/[id]/draft` with `force+userInitiated`, after flushing the clip's autosave so the run reads the current cut.
  - **Source-type branch:** `repost` with `force=false` (auto-fire) skips with `repost_kept_verbatim`; `repost` with `force=true` (manual Regenerate, 2026-05-20) takes the re-seed path below; `original` with no `pillarContentItemId` (= a true pillar item) skips with `pillar_item_no_draft`; `cross_post`, `repurposed` (covers both threshold-monitor cron auto-spawns AND clip-idea-promoted rows — the latter set `sourceClipIdeaId`), and `original`-with-pillar (manually-created repurpose) all fall through and draft.
  - **Repost re-seed (V1.8, 2026-05-20):** clicking Regenerate on a `sourceType='repost'` row used to hit the unconditional skip and toast `repost_kept_verbatim` — useless when the initial seed wrote an empty body (source unenriched at create time) or the source body has since changed. Manual Regenerate now calls `reseedRepostDraft` (in `run.ts`): re-fetches `source.contentBody`, runs it through `stripDateOpenerWithLLM` (same Haiku cleanup as the create route), demote-then-inserts a new draft version with `generatedBy="copy:source:reseed"`, and emits an `import`-source `content_changed` event. No LLM rewrite — repost is same-content same-platform, the agent loop stays out of this path. New skip codes for the unhappy cases: `source_body_empty` (source exists but has no body) and `no_source_for_reseed` (defensive — `repostedFromItemId` null or pointing at a missing row). Both surface as friendly toasts on the `/draft` route. Auto-fire path (any non-Regenerate enqueue, today there are none) keeps the verbatim skip.
  - **V1.1 media-action enum:** the agent emits `media_action ∈ {attach_pillar_full_video, attach_pillar_poster, none}`. Decision is driven by the format **Skill** (the `formats.instructions` text) — directives like *"This tweet should have the full video from YouTube as the media of the tweet"* translate to `attach_pillar_full_video`. The service skips the attach silently if the item already has any media (preserves manual edits and makes Redraft idempotent), if the pillar lacks the requested asset, or if the platform rule rejects the implied kind.
  - **V1 supported post types** (everything else skips with `unsupported_post_type`): `x`, `linkedin`, `instagram_post`, `instagram_reel`, `instagram_story`, `tiktok`, `youtube_community`, `youtube_shorts`, `threads`. Newsletter + youtube_long are out of scope — editors hand-write those today.
  - **Idempotency:** skips with `reason="already_filled"` when the current draft has a non-empty primary caption AND `generatedBy !== "copy:source"` AND `force=false`. Auto-fire overwrites the seeded `copy:source` body; manual Regenerate button passes `force=true` when an existing caption is present.
  - **Substrate (V1.4):** the agent grounds its draft in either (a) the upstream's transcript when one exists (long-form pillar derivatives — unchanged path) or (b) the upstream's `contentBody`, falling back to `description` (LinkedIn long-form bodies live in this column — SC routinely returns the multi-paragraph LinkedIn body under `data.description` rather than `data.text/bodyText/postBody/headline`, and the LinkedIn enricher writes it through unchanged), then `title`. Upstream resolution chain is `pillarContentItemId ?? repostedFromItemId ?? item.id` — V1.2 was missing the `repostedFromItemId` step, so cross-posts always fell through to `item.id` (the just-created empty new row) and skipped with `no_transcript`. **Skip code is `no_substrate`** and only fires when transcript, body, description, AND title are all empty across the chain. Auto-fire silently no-ops on `no_substrate`; manual route returns 400 with a friendly message.
  - **Rich-substrate prompt directive (V1.4) — REPLACED by platform-proximity rule (V1.8, see below).** Original behavior: when the resolved `source_body` substrate was ≥120 characters or contained a newline, the SOURCE POST BODY block told the agent to *pull EVERY concrete element*; short substrates got a softer "adapt this." Now keyed off platform proximity, not source length.
  - **Platform-proximity rule (V1.8, 2026-05-20):** the SOURCE POST BODY directive is now driven by the (sourcePostType, targetPostType) pair instead of source body length. Three tiers in `src/lib/services/draft-algorithm/platform-proximity.ts`: `same_surface` (x ↔ threads — preserve near-verbatim, only trim for length cap), `same_family` (text-primary triad crossings like x ↔ linkedin, visual-primary caption family like instagram_post ↔ tiktok — preserve spine, tighten/expand at edges), `cross_family` (everything else — the legacy "pull every concrete element" behavior). System prompt has a new PROXIMITY RULE section paired with the existing STRUCTURE RULE — proximity HARD-OVERRIDES the past-caption exemplars on rewrite aggressiveness (exemplars still teach voice and structure). Fixes the Threads → X failure where the v7 length-based heuristic told the agent to expand a near-identical surface.
  - **Prior cross-post pairs few-shot (V1.8, 2026-05-20):** for `source_body` substrates, the algorithm now loads the team's last 3 published `(sourcePostType → targetPostType)` cross-post pairs for the same `accountId` via `src/lib/services/draft-algorithm/prior-cross-post-examples.ts` and renders them as a `## PRIOR CROSS-POST EXAMPLES` block ABOVE the past-captions exemplars. Same-brand only — see plan: cross-brand pairs risk mixing voices. The PROXIMITY RULE tells the agent these examples HARD-OVERRIDE exemplars on the *how much rewriting* question. Block is omitted when no pairs exist; proximity rule alone is the signal until the team accumulates pairs in a direction.
  - **Required-field validation + one-shot retry (V1.8, 2026-05-20):** after the agent calls `propose_draft`, `findEmptyRequiredFields(input, fieldSchema)` walks the platform's field schema for any `required: true` field that normalizes to empty. If empty: the loop appends a tool_result + corrective user message naming the empty fields and re-calls the agent ONCE. After one retry, throws `DraftGenerationError` with `code: "empty_required_field"` instead of writing an empty draft to the DB. Fixes the YouTube Community failure where the agent silently returned `body: ""` and the editor saw the `"Write a post for the Community tab…"` placeholder.
  - **`itemAlreadyHasMedia` (V1.4):** the algorithm queries `production_item_media` rows on the target item before calling the agent and surfaces `{ count, kinds }` in `MediaContext`. Cross-posts inherit source media via `seedRepostContent` *before* the algorithm fires, so this signal tells the agent the post will publish with N images already attached and to pick `media_action="none"` (the system prompt's MEDIA ACTION RULES enforce this). Without the signal the agent had no idea the source-mirrored media existed and could try to attach pillar media on top.
  - **Agentic tool loop (V1.5, 2026-05-10):** `generateDraft` is no longer a single-shot `messages.create` with `tool_choice` forcing `propose_draft`. It's now a loop (max 5 iterations) with `tool_choice: "auto"` — the agent picks tool calls itself. Specialized tools run as separate Anthropic calls and return their results to the main agent via `tool_result` messages; the main agent calls `propose_draft` as its terminal action. Architecture supports adding more tools (e.g. `find_money_quote`, `find_image_moment`) as one-file changes inside the same loop. Loop bounds: typical drafts run 1–2 iterations (zero or one tool call + the propose_draft); the 5-iteration cap throws so runaway tool-loops are visible in Sentry. Token usage on `content_drafts.modelUsage` accumulates across iterations.
  - **First specialized tool: `find_interesting_timestamps` (V1.5).** Lives in `src/lib/services/draft-algorithm/timestamp-finder.ts`. Registered in the agent's `tools[]` only when `substrate.kind === "transcript"` (cross-posts using source-body substrate skip the tool entirely — single-shot exactly like v1.4). The tool runs a separate Opus 5.5 sub-agent with the raw `transcripts.segments` jsonb array (not just the rendered markdown) and returns `Array<{ mmss, label, reason }>` with N validated picks. Each `mmss` is post-validated against the segments — out-of-range values are dropped with a `console.warn` so the main agent never sees fabricated timestamps. Cost: ~$0.015/call, so a transcript-bearing draft that triggers the tool is ~$0.045 vs $0.03 for tool-less drafts. Pat picked Opus deliberately for editorial judgment ("what's interesting" needs nuance).
  - **On-demand exemplar enrichment (V1.6, 2026-05-10):** the format-scoped exemplars query no longer pre-filters on `contentBody IS NOT NULL`. It pulls the top N by views regardless, then on-demand calls `enrichSingleItem` on any row missing a body — in parallel, capped at 10 seconds total wall time. Pre-v1.6 the algorithm silently skipped top-performer items that hadn't been enriched yet (e.g. the 373K-view "Full Video On X!" tweet was sitting in the DB unenriched and never reaching the agent — see Pat's audit). Rows that still have no body after the enrichment pass are dropped with a `console.warn` listing their ids. Platform-scoped top-up rows keep the contentBody filter (no enrichment) to bound SC credit cost — they're voice/tone reference, not structural.
  - **Skill-count adherence (V1.6):** the system prompt's TOOLS section now spells out that when the format Skill specifies a count (e.g. "4-6 timestamp bulletpoints"), the agent must pass that count to `find_interesting_timestamps` and retry ONCE with a broader focus if the tool short-returns. The `tool_result` body now carries `{ requestedCount, validatedCount, timestamps, note? }` so the agent has structured numbers to reason about rather than counting an array by eyeballing.
  - **Diagnostic logging (V1.6):** worker logs now print, per draft, `draft-algorithm v1.6 item=<id> format="<name>" substrate=<kind> skill_chars=<n> skill_head="<first 160 chars>"` and `exemplars_format=<n> exemplars_platform=<n>`. Plus per tool call: `draft-agent v1.6 tool=find_interesting_timestamps iter=<i> focus="..." count=N` and `timestamp-finder: focus="..." requested=N validated=M (dropped K)`. Lets Pat audit Skill-reading and tool-counting end-to-end via `heroku logs --dyno worker --tail | grep draft`.
  - **Descript branch (V1.7, 2026-05-14; cold-import added 2026-05-15; per-derivative hook generation added 2026-05-15; flag decoupled from clip-promotion 2026-05-18):** after the caption-write tx commits, the algorithm checks whether the format Skill contains a `### Descript Clip & Pack Info` heading. When it does, it runs `runDescriptStepForDerivative` (in `src/lib/services/draft-algorithm/descript-step.ts`) which extracts the format Skill's `### Descript Clip & Pack Info` section. If that section contains the `{{hook}}` placeholder (six of the in-use clip-descript formats do — e.g. "Repackage Tech Stack With Hook"), it calls `generateDerivativeHook` *before* firing Underlord: a single Haiku 5.5 call grounded in the pillar's `transcripts.full_text` plus up to 12 past hooks from the same `format` (ordered by views desc) writes a one-line hook in the format's style. The hook is persisted on the derivative row (`hook`, `hook_source='derivative-hook-v1'`, `hook_extractor`, `hook_extracted_at`) and substituted into the Skill via `substituteFormatPrompt` (same quote-escaping the clip-idea path uses). Fail-soft: when the pillar has no transcript or Haiku errors, the warning `descript-step item=<id> hook-generation failed: <reason>` is logged and the literal `{{hook}}` passes through to Underlord — better a visible bad-hook than a blocked Descript step. The fix exists because earlier triggers (pre-2026-05-15) shipped clips with the literal text `{{ hook }}` painted on top — see the Angus Cheng incident on item `a641b637-52a1-40c3-8717-eb43c965b4be`. **Why the signal is Skill-section presence, NOT `formats.is_clip_descript_format`:** the `is_clip_descript_format` flag's original (and only) purpose is to mark the clip-idea promotion target for a brand — `loadPromotedClipFormat` is a `LIMIT 1` lookup with no `ORDER BY`, so the flag MUST be exactly-one-per-brand. The original V1.7 gated the Descript step on the same flag, so editors who wanted to fire Descript on a second format ticked the box on that format too, which silently broke clip-idea routing (the lookup started returning whichever row Postgres emitted first). Decoupling makes the two concerns independent: the flag stays clip-idea-routing-only; any format whose Skill has the section heading fires Descript on its derivatives. Picks one of two paths by pillar state:
    - **Warm (`triggered_warm`)** — pillar already has `descriptProjectId`: invoke Descript's `/jobs/agent` against that project with the Skill prompt; stamp `descriptProjectId/Url` on the derivative and clear `descriptCompositionId` + publish state so the UI shows "rendering…" until the resolver fires; insert `repurposeTriggers` (`descriptImportPath="agent"`); enqueue `descript-clip-resolve` which writes the new composition id back and auto-chains `descript-publish-and-archive`.
    - **Cold (`triggered_cold_import`)** — pillar has `mediaS3Key` but no `descriptProjectId`: presigned-URL upload via `createDescriptProjectFromUrl`, stamp the pillar with the new `descriptProjectId / descriptProjectUrl / descriptImportedAt` immediately (so concurrent / subsequent derivatives for the same pillar take the warm path), stamp the derivative with the same project, insert `repurposeTriggers` (`descriptImportPath="agent-cold-import"`) carrying the agent prompt on `descriptPrompt`, and enqueue `descript-clip-resolve` with `importMode=true` + `postImportAgentPrompt`. The resolver's cold-chain branch: when the import stops, stamps the imported composition_id on the pillar as `descriptSeedCompositionId` (warming it for future derivatives' duplicate-via-agent path), invokes Underlord on the now-warm project with the saved prompt, repoints the trigger at the agent job_id, and re-enqueues itself with `importMode=false`. On the next stop, the existing non-import branch writes the derivative's composition_id and chains publish. Tiny race window: two concurrent derivatives on the same cold pillar could each start an import; first writer wins on the pillar stamp, the loser's project becomes a harmless orphan in Descript.
    - **Skip reasons** surface as `descriptStep` on the return (and the manual `/draft` route's response): `skipped_no_skill` (no Descript section in the format Skill), `skipped_no_video_source` (text-only pillar — no Descript project AND no S3 media), `skipped_already_done` (derivative already has a composition AND `force=false`).
    - **Redraft (`force=true`)** re-fires Underlord and replaces the stale composition. **Errors don't fail the draft** — caption still saves; the Descript step's exception is logged with prefix `draft-algorithm v1.6 item=<id> descript_step error:` and dropped.
  - **Overload retry (V1.7):** every `client.messages.create` call inside the agent loop is wrapped with `createMessagesWithOverloadRetry` — one retry after 1.5s when Anthropic returns 529 (`overloaded_error`). Brief Anthropic capacity blips were surfacing as "couldn't redraft" toasts in the UI; one retry covers the common case where the second request lands on a less-loaded shard. Persistent overloads still fail fast (no loop). Manual workaround when 529s persist: `heroku run --app hubandspoke npx tsx scripts/fire-descript-for-item.ts <itemId>` runs the Descript step standalone (bypasses caption regen) for a single derivative.
  - **CTA reply baseline (V1.7, 2026-05-15):** the `cta` field on x / linkedin / youtube_community drafts is now always-on. v1.6 left it empty when the format Skill was silent on CTAs — every editor opening a draft hit an "Add a reply with the CTA..." placeholder. v1.7 routes a `channel` per post type (`CTA_CHANNEL_BY_POST_TYPE` in `run.ts`: `x → "x"`, `linkedin → "linkedin"`, `youtube_community → "ytcommunity"`) and the item's `utmCampaign` into a new `## CTA CONTEXT` block in the per-call payload. The agent's system prompt swaps `CTA RULES` for `CTA BASELINE TEMPLATE` (in `draft-agent.ts`): default shape `"If you want more stuff like this, check out\n\n<link>"`, link defaults to `https://starterstory.com/micro`, UTMs pasted verbatim from CTA CONTEXT. **Skill still wins** — when `FORMAT REFERENCES & EDITORIAL NOTES` specifies an explicit CTA pattern (link template, copy, or shape), the agent follows the Skill instead of the baseline. **Episode lookup:** when this draft has a `cta`, the algorithm registers Anthropic's `web_search_20250305` server tool with `max_uses: 2`; the prompt tells the agent to call it ONLY when the Skill/context implies "link to the actual episode" (vs a lead magnet), so the lookup runs rarely and adds bounded cost when it does. Other post types (instagram_*, tiktok, threads, youtube_long/shorts) have no `cta` field in `PLATFORM_FIELD_SCHEMAS` — the algorithm omits both the CTA context block and the web_search tool for those, and the agent single-shots the v1.6 path.
  - **Smart tracked CTA (v2, 2026-06-06):** the reply CTA is no longer drafted inside the body agent. `run.ts` now passes `cta: undefined` to `generateDraft` and, for x / linkedin / youtube_community / threads, drafts the CTA in a SEPARATE step via the shared `generateTrackedCta` service (`src/lib/services/draft-algorithm/tracked-cta.ts`) — the same service the Regenerate CTA button uses. It (1) reads the freshly-generated post body + format Skill + the lead-magnet catalog (`listLeadMagnets` → StarterStory `GET /api/v1/lead_magnets`); (2) one Opus 5.5 call picks a target **episode-first** (a `find_episode` tool backed by `searchContent` → `GET /api/v1/content` resolves a specific guest's episode) **else the best-fit lead magnet**, and writes a house-style one-liner ending in a colon (few-shot from `cta-exemplars.ts`); (3) mints ONE tracked link per post — reuse-or-create against `findShortLinksByContent` / `createShortLink` / `updateShortLink`, destination = target + UTMs (`buildDestinationUrl` — since 2026-10-15 the same `OFFER_UTM_RULE` every other brand uses: `utm_medium=email-media-newsletter&utm_source=starterstory&utm_campaign=owned&utm_content=Social&utm_term=<platform>&utm_id=<post slug>`; existing `utm_*` on the target are replaced), recording the content association (`content_external_id`=production_items.id, `lead_magnet_id`, `target_type`, `channel`, `utm_campaign`) on the Rails `short_links` table, and persists the slug to `productionItems.shortLinkSlug`; (4) the final cta is `"<one-liner>:\n https://go.starterstory.com/<slug>"`. Failures are caught and logged — the draft still saves with a blank cta the editor can Regenerate. Format Skill still wins (`target_type="custom"`). The old `web_search` episode lookup + the hard-coded `starterstory.com/micro` baseline are gone (replaced by the content API + real lead-magnet selection).
  - **CTA planner tiers (2026-11-12):** `planCta` runs on one of two tiers from `ctaPlannerConfig` (`tracked-cta.ts`). **full** (Opus 5.5, effort high, no search cap) for every CTA that ships in a post: Regenerate CTA, the draft algorithm, cross-post. **fast** (Haiku 5.5, effort low, ONE `find_episode` round of parallel queries, then it must propose) only for `suggestCtaDestination` → `GET /api/production-items/[id]/suggested-dm-destination`, the DM-keyword dialog's editable pre-filled Destination, where only the URL is used. Measured on 5 prod posts: ~9 s → ~4 s, same pick on 4/5. `find_episode` calls now run in parallel on both tiers.
  - **Per-format CTA offer — every brand except Starter Story (MATG 2026-10-08, MFM 2026-10-09, all others 2026-10-14):** for brands where `usesCtaOffer` is true (`src/lib/cta-offer-brands.ts`: every brand not in `CTA_OFFER_EXCLUDED_BRANDS` = `starter-story`), `generateTrackedCta` and `suggestCtaDestination` skip everything above (no Opus pick, no Starter Story catalog, no go.starterstory.com link) and call `resolveCtaOffer` (`src/lib/services/cta-offer.ts`) instead. The post's format sets `formats.cta_strategy`: `pillar_offer` → Haiku (`claude-haiku-5-5`, was Haiku 4.5 until 2026-10-17; forced `tool_choice` still accepted on Haiku 5.5) picks the primary offer `{label, url}` out of the pillar's YouTube `description`, a clickhubspot/hubs.ly link is followed server-side (`redirect: "manual"`, ≤6 hops, 5s/hop) to the real offer page, old `utm_*` / `hsa_*` / `_hs*` params are stripped, and the clean URL + label are cached on the pillar (`production_items.cta_offer_url` / `cta_offer_label` / `cta_offer_checked_at` — "checked, no offer" is cached too; LLM or redirect failures are not, so they retry). `pillar_video` → the pillar's `youtube_url`. `fixed` → `formats.cta_fixed_url`. `brand_default` → `brands.cta_fallback_url`. No strategy set → `defaultCtaStrategy(brand)`: `brand_default` for MATG/MFM, `pillar_offer` for every other brand. No result → `brands.cta_fallback_url`; none → `generateTrackedCta` throws the typed `NoCtaOfferError` (draft saves a blank cta; `regenerateCtaForItem` returns `skipped`/`no_cta_offer`, so the cross-post `regenerate-cta-for-item` job logs a skip instead of erroring and retrying — HUBANDSPOKE-3D, 2026-10-26 — and Regenerate CTA returns 400 with the same message). The post's UTMs go on last — one fixed rule for every such brand (`OFFER_UTM_RULE` / `offerUtms`: `utm_medium=email-media-newsletter`, `utm_source=<BRAND_SHORT_NAME>`, `utm_campaign=owned`, `utm_content=Social`, `utm_term=<platform>`, `utm_id=<post's utm_campaign>`; `ytcommunity` → `youtube`; a blank `utm_id` is omitted). Old tracking params are stripped from every offer URL first. CTA text = `"<label>:\n<url>"`. Resolving a short link once per pillar may register one click in HubSpot's link stats. `ensureDmKeyword` returns null for these brands so they never borrow a Starter Story DM keyword. Starter Story keeps its own target picker + go.starterstory.com link (one extra brand lookup at the top of `generateTrackedCta`) but shares the UTM rule via `buildDestinationUrl` (`BRAND_SHORT_NAME["starter-story"] = "starterstory"`). The short link's own `utm_campaign` field still stores the post slug; Starter Story records the visitor's `utm_id` on `lead_conversions` and counts per-link leads on `content` OR `utm_id`, so links minted before the switch keep counting the same way. Brands other than MATG/MFM have no DM keyword pool yet, so `ensureDmKeyword` returns null for them.
  - **Prompt caching:** `cache_control: { type: "ephemeral" }` markers on the system prompt and the format-stable preamble (target platform + field schema + `formatInstructions` + past captions). Transcript stays uncached because it's per-item. Regenerate within 5 minutes reads the cached prefix.
  - **Cost:** ~$0.03 per Opus call. Caching takes a chunk off the input tokens on Regenerate.
  - **Brand language (2026-08-20):** `run.ts` looks up `brands.language` by slug after loading the item. For `generateDraft`, a second (uncached) system block `"Respond exclusively in Brazilian Portuguese."` is appended when `language === "pt-BR"` — placed after the cached prompt so the cache hit is unaffected. For `runDescriptStepForDerivative` (and transitively `generateDerivativeHook`), the language is threaded through `descript-step.ts` → `derivative-hook.ts`, where it's appended to `SS_SYSTEM_PROMPT` / `NON_SS_SYSTEM_PROMPT` at call time. English brands: no change.

### Underlord usage tracking (added 2026-05-18)

Every `invokeDescriptAgent` call writes a row to `descript_agent_calls` BEFORE hitting Descript's API — so even calls that throw or get killed mid-flight leave a trace. Columns: `caller` (string tag, required), `project_id`, `production_item_id` (nullable), `prompt`, `descript_job_id`, `status` (`started` / `ok` / `failed`), `error_message`, `created_at`, `completed_at`. Indexed on `created_at` and `caller`.

Diagnostic queries:

```sql
-- Who's firing right now?
SELECT caller, count(*) FROM descript_agent_calls
WHERE created_at > now() - interval '30 minutes'
GROUP BY caller ORDER BY count DESC;

-- Anything stuck in "started" longer than a minute? = process crash or hung call
SELECT id, caller, project_id, created_at FROM descript_agent_calls
WHERE status = 'started' AND created_at < now() - interval '1 minute';

-- Recent failures
SELECT caller, error_message, count(*) FROM descript_agent_calls
WHERE status = 'failed' AND created_at > now() - interval '24 hours'
GROUP BY caller, error_message ORDER BY count DESC;
```

**Global rate limit:** `assertUnderlordBudget` runs before every call; refuses with a thrown error when there are ≥10 calls in the last 10 minutes (override via `UNDERLORD_RATE_LIMIT_PER_10MIN`). Sized to cap worst-case burn around $35 — the spike that motivated this instrumentation. Raise it deliberately when you have a legitimate burst workflow.

**Live callers** (all explicit user-action paths):

- `clip-idea-promote-agent` — `POST /api/clip-ideas/[id]/create-in-descript`
- `clip-idea-promote-full-video` — `POST /api/clip-ideas/[id]/create-in-descript-full`
- `clip-idea-promote-precise-layout` — `POST /api/clip-ideas/[id]/create-in-descript-precise?ai=1` (post-import layout-pack phase only)
- `legacy-descript-clip-out` — `POST /api/descript/clip-out`

**Disabled callers** (kept in-tree behind kill switches for easy re-enable):

- `draft-algorithm-descript-step` — gated off by `UNDERLORD_AUTO_FIRE_ENABLED = false` in `src/lib/services/draft-algorithm/descript-step.ts`. Used to fire on every derivative whose format Skill had `### Descript Clip & Pack Info`.
- `descript-derivative-create-*` — no longer enqueued automatically on cross-post creation (disabled 2026-05-18), but re-enabled as a **manual** trigger via `POST /api/production-items/[id]/descript-derivative-create` (2026-09-02). The helper in `src/jobs/tasks/descript-derivative-create.ts` also handles in-queue jobs predating commit `e61a6d9`.
- `descript-clip-resolve-post-import` — the cold-chain post-import agent invoke. Removed from `src/jobs/tasks/descript-clip-resolve.ts`; the cold path now just stamps `descript_seed_composition_id` on the pillar and returns.

Regression guard: `src/lib/services/underlord-auto-fire.regression.test.ts` greps the relevant source files and fails CI if `enqueue("descript-derivative-create", …)` or `invokeDescriptAgent` is reintroduced in any of the disabled call sites.

### `descript-derivative-create` — copy a composition for cross-post / repost (auto-fire DISABLED 2026-05-18; manual trigger re-enabled 2026-09-02)
- **Status:** Auto-fire on cross-post/repost creation was disabled 2026-05-18 (cost ~$3.50/call). **Manual trigger re-enabled 2026-09-02:** `POST /api/production-items/[id]/descript-derivative-create` enqueues this task for a cross-post item when the operator clicks "Create in Descript" in the `DescriptStatusPill` popover. The route validates `sourceType === "cross_post"` and `repostedFromItemId` is set before enqueuing. Cross-post rules (from the format Skill's `### Cross Post Rules` section) are read by the task and passed as `crossPostRules` to `invokeRulesAwareDuplicate`, which tells Underlord to re-aspect (e.g. vertical Instagram Reel → horizontal for X/LinkedIn).
- **Trigger (historical):** enqueued by `POST /api/production-items/[id]/cross-post` and `POST /api/production-items/[id]/repost` after the new derivative row is inserted. Each route hard-gated upfront on `checkRepostReadiness(source)`. **Manual escape (still live on cross-post):** `{ manual: true }` bypasses the readiness gate; the row is created empty for the operator to attach media themselves. Surfaced in `cross-post-triage-dialog.tsx` as the "I'll do it manually" button on the inline gate-failure banner.
- **Files:** `src/jobs/tasks/descript-derivative-create.ts`, `src/lib/services/descript-derivative.ts` (helpers: `hasDescriptableMedia` / `hasDescriptableMediaForRepost`, `resolveImportTarget` / `resolveImportTargetForRepost`, `loadPillarForSource`, `coldImportPillar`)
- **Inputs:** `{ derivativeItemId, sourceItemId, mode?: "repost" | "cross-post", attempt?, wordsRequested? }` — `mode` defaults to `cross-post` for back-compat with jobs enqueued before the field was added.
- **Outputs:** Inserts a `repurpose_triggers` row tagged `descript_import_path='derivative-copy'`, enqueues `descript-clip-resolve` to poll the duplicate-composition job. The new composition_id is written to the derivative when the resolver fires.
- **Downstream:** `descript-clip-resolve` → `descript-publish-and-archive`
- **Rules:**
  - **Cross-post mode** — pillar-aware. Target = pillar (or source-as-pillar when source has no upstream). Decision tree:
    1. Source has own composition → duplicate it via `invokeRulesAwareDuplicate` (applies Cross Post Rules from the source's format so Underlord re-aspects for the target platform).
    2. Pillar has seed → transcript-anchored cut via `findAnchorInWords` + `cutSegmentWithRules`. Both source and target need word-level Whisper transcripts. **A side with only a caption scrape but archived media** gets `transcribe-whisper { needWords: true }` (jobKey `transcribe-whisper:<id>`, asked once — `wordsRequested` on the payload) and the task re-polls every 180s on the shared `attempt` budget; no media, or budget spent → `blocked:needs_transcript` (HUBANDSPOKE-3E, 2026-10-30).
    3. Pillar has only `mediaS3Key` → `coldImportPillar(pillar.id)` + `descript-clip-resolve` for the pillar import + 60s self re-enqueue. Next pass picks up the freshly-stamped seed.
    4. Otherwise → `blocked:needs_pillar_media`.
  - **Repost mode (added 2026-05-16)** — same-platform / same-aspect. Pillar IGNORED even when present; target is always source-as-pillar via `resolveImportTargetForRepost`. Decision tree:
    1. Source has own composition → plain `invokeRulesAwareDuplicate` with `crossPostRules=null` (no re-aspect prompt).
    2. Source has own seed → plain `duplicateDescriptComposition` of the seed. No anchor search (cut range is "full duration"), no transcript required.
    3. Source has only `mediaS3Key` → `coldImportPillar(source.id)` (stamps source's own row) + `descript-clip-resolve` + 60s self re-enqueue. Next pass picks up the seed on the source.
    4. Otherwise → `blocked:needs_pillar_media` (same error code; details say "repost source has no own composition and no archived media").
  - Repost mode never consults `pillarContentItemId` because a Reel's already-cropped pixels ARE the correct material to re-air. The repost route's pre-gate enrichment (`enrichSingleItem(..., { withMedia: true })`) usually backfills `source.mediaS3Key` for video-bearing posts before this task ever runs, so case 3 is the common path for legacy derivatives.
  - Idempotent: returns early if a `repurpose_triggers` row already exists for the derivative with `descript_import_path='derivative-copy'`. Repeated enqueues are no-ops.
  - `coldImportPillar` uses `SELECT … FOR UPDATE` on the import-target row (pillar in cross-post mode, source in repost mode) to serialize parallel cold-imports; the second caller sees `descript_project_id` set and returns `imported:false`.
  - 10 attempts max; throws after that so the failure shows up in `graphile_worker.jobs.last_error` instead of looping forever.

### `descript-clip-resolve` — poll Descript clip-out
- **Trigger:** enqueued by `POST /api/descript/clip-out`; enqueued by `promote-clip-idea` service (agent flow + full-video flow); enqueued by `runDraftAlgorithm`'s V1.7 Descript branch when a derivative is created/redrafted for a format flagged `is_clip_descript_format` and the pillar is already in Descript
- **Files:** `src/jobs/tasks/descript-clip-resolve.ts`
- **Inputs:** `{ triggerId, jobId, derivativeItemId?, pillarItemId?, importMode?, deadlineAt? }`
- **Outputs:** `repurposeTriggers.descriptCompositionId`; if `derivativeItemId`, also `productionItems.descriptCompositionId` on the derivative (pre-checked via `assertCompositionUnique` and protected by a unique partial index on `descript_composition_id`); if `pillarItemId` + `importMode`, also stamps `productionItems.descript_seed_composition_id` on the pillar so future full-video clips skip the upload. **Pillars never own a `descript_composition_id`** — that column is reserved for the derivative that holds the composition. The pillar's `descript_seed_composition_id` points at the same Descript composition (it's the "what should the warm path duplicate from?" pointer) but lives in a different column so the unique constraint holds. Inserts a `tool_action` row into `content_events` (tool=`descript`, action=`clip_created`) so the activity feed surfaces the completion with an "Open in Descript" link.
- **Downstream:** none
- **Rules:**
  - Polls every 5s, 10-min deadline; short-invocation re-enqueue
  - `importMode=true` switches the result parse from `agent_response` (regex) to `created_compositions[0].id` (used by the cold full-video upload path)
  - Hard error on cross-row composition collision: writing a `descript_composition_id` that's already on another `production_items` row throws (service-layer `assertCompositionUnique` + DB unique partial index). Graphile-worker retries with exponential backoff and surfaces the error in `graphile_worker.jobs.last_error` after exhaustion.
  - **Composition ID extraction order (2026-08-13):** `created_compositions[0].id` → last `compositionId="…"` regex match in `agent_response` → null. When null, logs the raw `agent_response` (first 600 chars) for diagnosis. A regex match on a `<target compositionId="…">` tag (Underlord's reference to an *existing* composition) will still trigger `assertCompositionUnique` and the job will exhaust — this is intentional, surfaces real Descript-side failures.
  - **`descript_seed_composition_id` invariant:** this column on a pillar must point to the **full-length source composition** — the one Underlord reads to find the requested time range. The Underlord-edit prompt passes this ID explicitly as `compositionId="<seed>"` in step 1 (since 2026-08-13). If the seed is corrupted (e.g. a prior ambiguous "main composition" Underlord run edited the source down to a short clip), all Underlord-edit and Full-video–no-AI jobs from that pillar will fail. To repair: open the Descript project, find the full-length source composition ID, and run `UPDATE production_items SET descript_seed_composition_id = '<correct-id>' WHERE id = '<pillar-id>';`. If the source composition was permanently edited/destroyed, re-import the pillar's `media_s3_key` via the "Full video – no AI" cold path (clears project-level state and starts fresh).

### `clip-idea-precise-cut` — ffmpeg trim + Descript import + (optional) Underlord layout-pack apply
- **Trigger:** enqueued by `promote-clip-idea` service from two button paths in the clip-triage dialog: "Precise cut — no AI" (`applyLayoutPack=false`) and "Precise cut + Underlord" (`applyLayoutPack=true`). Same task, same payload shape, different terminal behavior.
- **Files:** `src/jobs/tasks/clip-idea-precise-cut.ts`
- **Inputs:** `{ clipIdeaId, triggerId, derivativeItemId, uploadJobId?, layoutJobId?, applyLayoutPack?, deadlineAt? }`
- **Outputs:**
  - Phase 1 (no `uploadJobId`, no `layoutJobId`): download source from S3, ffmpeg-trim to [startSec, endSec], **re-upload the trimmed mp4 to a temp S3 key (`<prefix>/clip-tmp/<clipIdeaId>/<uuid>.mp4`)**, then call `createDescriptProjectFromUrl` with a presigned GET URL so Descript pulls the bytes itself. Save `descriptJobId` + `descriptProjectUrl` to `repurposeTriggers`; save `descriptProjectId` + URL to `productionItems`. (We previously used Descript's signed-PUT path — `createDescriptProjectWithUpload` + PUT bytes — but Descript's importer started rejecting those uploads with a generic "Import failed" 1–2s after PUT, even for synthetic test patterns; verified 2026-05-05. URL-fetch path is what the cold full-video flow already uses and remains stable.)
  - **Hook prepend (2026-06-25):** if `clip_ideas.hook_segments` is non-empty (the editor ticked "Include intro at top" in the triage dialog), phase 1 assembles `[hook ranges…, body]` instead of a single trim. Each entry is a source `[startSec,endSec]` range pulled from elsewhere in the video (typically the opening line). The assembly is one `ffmpeg` pass that opens the source once PER segment with input seeking (`-ss <start> -t <dur> -i src` per range) then `concat`s them — built by `buildConcatFfmpegArgs` in `src/lib/clip-assembly.ts` (pure, unit-tested in `clip-assembly.test.ts`). **Input-seek is load-bearing for perf:** the original single-input `filter_complex trim` decoded the source from 0 up to the LAST segment's end — minutes of wasted decode on the Basic dyno when the body sits deep in a long pillar (observed jobs locked 6+ min). Input-seeking only decodes the seconds kept. Same libx264/AAC/+faststart codecs and clean-PTS property as the single trim, so Descript's importer accepts it identically. Invalid ranges are filtered (`isValidSegment`); empty/absent `hook_segments` is the unchanged single-range path. Descript still re-transcribes the assembled file, so on-screen captions cover the prepended hook for free. **Only the precise-cut paths honor `hook_segments`** — the full-video/agent paths can't prepend a non-contiguous range, so the triage UI disables them when an intro is active. **Layout-pack never re-clips (2026-08-27):** when the layout phase runs (`applyLayoutPack=true` — Precise Cut or the agent-fallthrough; Buffered Cut skips it entirely), it ALWAYS calls `buildLayoutPackPrompt({ preserveAllFootage: true })` — the hard no-trim override — because this task always imports an already-trimmed composition (exact Precise Cut, or intro+body). Without the override the format Skill's "only clip out the section…" instruction makes Underlord re-clip: it would re-trim a Precise Cut below Claude's range or DELETE a prepended intro. With the override Underlord only styles (pack + hook + filler marking) and keeps all footage. (Previously the override was gated on `hook_segments` being present, so plain Precise cuts were re-clipped.)
  - Phase 2 (`uploadJobId` set): poll import, save composition ID to both tables, and insert a `tool_action` row into `content_events` (tool=`descript`, action=`clip_created`, meta.importPath=`precise-cut`) so the activity feed shows the completion. When `applyLayoutPack=true` AND `DESCRIPT_LAYOUT_PACK_NAME` is enabled, invoke Underlord against the new project with `buildLayoutPackPrompt()` to apply the pack + mark fillers, save the prompt to `repurposeTriggers.descriptPrompt`, and re-enqueue with `layoutJobId`. Otherwise the task ends here.
  - Phase 3 (`layoutJobId` set): poll the layout-apply Underlord job. Composition ID is unchanged (Underlord mutates in place), so this phase is purely status-watching — exits when the job stops.
- **Downstream:** none
- **Rules:**
  - ffmpeg always re-encodes (libx264 veryfast + AAC). The previous stream-copy fast path was removed 2026-05-05; turned out the actual culprit was Descript's signed-PUT path, but always-re-encode is also the cleaner default.
  - 30-min deadline per Descript job (import OR layout-apply); each phase carries its own `deadlineAt`
  - Short-invocation re-enqueue
  - Layout-apply phase is opt-in per-promotion via `applyLayoutPack` (route reads `?ai=1`) AND requires `DESCRIPT_LAYOUT_PACK_NAME` to resolve to a non-empty value. Either gate set false → no Underlord call.

### `comment-title-check` — a comment asks for a new clip title → "Use this title" (2026-12-11, titles-learn M2)
- **Why:** on the one retitling brand the reviewer asked for a new title in the comments on 8 clips in 6 weeks ("Could we update the title to this: …"); each time the editor opened the clip, found the title layer, retyped it and re-exported.
- **Trigger:** `queueCommentTitleCheck` (`src/lib/services/clip-editor/title-requests.ts`), fire-and-forget from `POST /api/production-items/[id]/comments` and `PATCH /api/comments/[id]`. Posts with no `clip_renders` row never queue anything.
- **Task:** `src/jobs/tasks/comment-title-check.ts` → `checkCommentTitleRequest(commentId)`: comment already read → `cached`; post not an editor clip → stamps `title_checked_at`, no model call; otherwise one Haiku call (`readTitleRequest`, `src/lib/comments/title-request-agent.ts`, feature `title-request` in `llm_calls`, pinned tool, fail-soft) with the comment as plain text plus the title on screen now (`shippedHookLine` of the latest render's edit). Stores `requested_title` (null = no ask) + `title_checked_at`. A failed model call throws → graphile retries (3 attempts). Checked against the 23 prod comments on editor clips that mention "title" (2026-12-11): 8/8 asks with the exact words, 0 false asks (moves, "the current title works", an editor's two options).
- **Use:** the activity route returns `requestedTitle` + `titleUsedAt`; under such a comment the post page shows **New title: …  [Use this title]** to people with `clipEditor` + brand edit. `POST /api/comments/[id]/use-title` → `useRequestedTitle`: `applyRequestedTitle` (pure, `src/lib/clip-editor/requested-title.ts`) puts the words where the clip's title is — the visible hook layer, else the editor's visible text layer(s) when they all show the same words (one per scene) — keeping each layer's look and shrinking its size only if the words don't fit; `saveClipEdit` at the stored revision; stamps `title_used_at`. Two different visible texts, or none → 422 `no_slot` (change it by hand). The page then fires `hs:open-clip-editor` and the clip chip opens the editor, ready to export. Nothing is exported automatically.
- **Learning:** the title the clip then ships with is what hook-v8 learns from (its "AI title → Shipped title" pairs), so there is no separate store of requested titles.
- **Marks:** `content:use-title:click`, `content:use-title:open-editor`, `content:use-title:reopen`.
- **Tests:** `requested-title.test.ts` (prod layer shapes), `title-request-agent.test.ts`, `title-requests.integration.test.ts`, e2e `tests/e2e/use-requested-title.spec.ts`.

### `clip-render` — in-app clip editor export (ffmpeg, no Descript) (2026-09-17, flag `clipEditor`)
- **Status:** behind the per-user `clipEditor` feature flag (`src/lib/feature-flags.ts` — Pat only). Nothing enqueues this task for anyone else.
- **Trigger:** `POST /api/clip-ideas/[id]/editor/export` → `exportClipEdit` (`src/lib/services/clip-editor/export.ts`) inserts a `clip_renders` row and enqueues `{ renderId }`. Also re-fired by the "Retry render" / "Edit clip & re-export" actions on the content-detail `ClipRenderStatusPill` (same route).
- **Files:** `src/jobs/tasks/clip-render.ts`; pure render pipeline in `src/lib/clip-editor/` (`doc.ts` model → `plan.ts` → `scene.ts`/`layout.ts` → `ass.ts` + `ffmpeg-args.ts`); `src/lib/services/clip-editor/install-rendered-media.ts`.
- **Inputs:** `{ renderId }`. The task reads ONLY the render row's `doc` snapshot (never the live `clip_edits.doc`), the source item's `media_s3_key`, and the source transcript's words (for captions).
- **Uploaded clips (2026-10-15):** a scene with `mediaId` plays a file uploaded in the editor (`doc.media[]`, S3 key under the uploads prefix — anything else is refused). The task downloads each one the plan uses to `media-<id>`, probes it (`probeSource` now reports `hasAudio`) for its size and whether it has sound, and opens it as that scene's input; a silent one gets `anullsrc` audio so the concat stays aligned. Captions on it come from its own words (`media.words`, filled by `POST /api/clip-editor/transcribe-upload` — an on-demand, web-dyno Whisper call on audio the browser extracted; `src/lib/services/clip-editor/transcribe-upload.ts`, no queue).
- **Outputs:** MP4 at `<prefix>/<itemId>/<uuid>-clip-editor-render.mp4`; a `production_item_media` row at **index 0** with `source_url = clip-editor://render/<renderId>` (same "rendered clip owns slot 0" contract as `descript-publish-and-archive`, so the simulator, the legacy `media_s3_key` mirror and the publish/schedule flows pick it up unchanged); `clip_renders` → `done` with `duration_sec`, `render_seconds`, `output_*`; `tool_action` events (`tool=clip-editor`, `render_started` / `clip_rendered`) + `media_added`/`media_removed` content changes under `source: { kind: "tool", tool: "clip-editor" }`.
- **Cover frame (2026-12-12, clip-cover M1):** when the render's doc has `cover`, after the MP4 upload the task runs one more short ffmpeg (`coverFrameArgs` — one JPEG at `coverOutputSec(doc, plan)`, output time, clamped inside the clip) on the finished file, uploads it as `<prefix>/<itemId>/<uuid>-clip-editor-cover.jpg` and passes it to `installRenderedClipMedia` as the slot-0 row's `poster_s3_key` (and so the legacy `production_items.poster_s3_key` mirror). Best-effort: a failed cover logs a warning and the render still finishes, poster null. Same abort signal and ffmpeg ceilings as the render.
- **Workflow side effects live in the export service, not the task** — and mirror `createClipIdeaInDescriptPreciseCut` exactly so a clip made here is indistinguishable downstream: queue item → `Assigned` + `editorUserId` + title/hook/contentBody; idea → `assigned` + `acceptedProductionItemId`; an activity comment (deliberately terser than the Descript paths' — where in the source it plays, played duration and hook only, `buildClipCreatedComment`; since 2026-11-24 the place is the parts that play — `01:38–01:52 + 06:48–07:12`, gaps under 3 s merged, parts under 1 s (slivers between two cuts) left out, past four parts "+ N more", `sourceParts` in `src/lib/clip-editor/source-parts.ts` — not the hull from first to last second, which read as a 5-minute clip when 38 s played); fire-and-forget `draft-algorithm-run` as a safety net (the post is normally already written — it is drafted when the editor opens, see `draft-algorithm-run` → "Drafted when the clip editor opens"). No `repurpose_triggers` row and no `descript_*` columns are written, so `DescriptStatusPill` stays hidden for these items. **Re-export** (idea already `assigned` *by this editor*, i.e. it has a prior `clip_renders` row) queues a new render and skips the one-time steps; an idea decided any other way (killed, promoted via Descript) is refused with 409. **The title follows the hook only until someone types their own** (`titleAfterHookChange`, `src/lib/services/title-after-hook-change.ts`): export, re-export and a hook edit through `PATCH /api/clip-ideas/[id]` set the item's title to the new hook only when the title is blank or still equals the item's or idea's previous hook; `hook` always updates. Before 2026-10-24 every re-export reset a typed post title to the on-screen hook, with no activity event.
- **How the render works:** one ffmpeg pass. One input-seeked open of the source per doc section (`-ss`/`-t` before `-i`, read straight from a presigned S3 URL by HTTP range — the source is **not** downloaded; on failure the task falls back to download-then-render). Cuts are `select`/`aselect` on **frame number** after `fps=30` and `asetnsamples=1600` (1600 samples @ 48 kHz = exactly one video frame), so a clip with dozens of filler-word cuts is a single predicate, and audio and video are cut at the identical instant — sync cannot drift (verified with a beep/timecode source: onsets land frame-exact). Then the video is placed on the canvas using **exact pixel geometry from `resolveVideoBox` (`video-box.ts`) — the same function the browser stage uses** — which needs the source's display size: the task probes it by parsing the `ffmpeg -i` banner (`parseSourceDimensions`; there is no ffprobe in `@ffmpeg-installer`; rotation metadata is honored). Fit = scale+pad, Fill = scale+crop; **rounded corners** = an `alphamerge` mask whose rounded-rect distance field is evaluated by `geq` for ONE frame and looped (per-frame `geq` would be ~100× slower than the encode), composited with `overlay` onto a `color` background. **Both generated streams are `trim`med to the plan's exact frame count — an unbounded looped mask makes ffmpeg encode forever (it did, in development).** If the probe fails the graph falls back to aspect expressions and ignores inset/rounding. Verified on a dyno with prod's 2018 ffmpeg: rounded path 244 MB peak. Finally hook + captions are burned in with the `ass` filter (libass) using the fonts in `public/fonts/clip-editor/`. Text layout (line breaks, baselines) is computed once in `layout.ts` and both the browser preview and the ASS script draw the same pre-broken lines — that is what keeps preview == export.
- **Rules:**
  - **Single long invocation, deliberately not a self-re-enqueue chain** — an encode can't be checkpointed. A deploy's SIGTERM aborts `helpers.abortSignal` → the download/ffmpeg helper kills its child → the task throws inside graphile's 20s grace → the job AND the `media-heavy` queue lock are released cleanly → retry on the new dyno from the top (`maxAttempts: 3`).
  - **Bounded, always (2026-10-15):** every blocking step has a ceiling — source/image download 10 min (`DOWNLOAD_TIMEOUT_MS`), ffmpeg killed after 3 min without progress (`FFMPEG_STALL_TIMEOUT_MS`) or 30 min total (`FFMPEG_MAX_RUNTIME_MS`), all in `src/lib/services/ffmpeg-process.ts` (shared with the design tasks; `clip-render.ts` no longer has its own spawn code). Before this, a hung download/encode held the serial `media-heavy` queue for every other render and survived restarts as an orphaned lock — see *Queue health and lock reconciliation* below. Any new media task MUST go through these helpers and pass `helpers.abortSignal`.
  - **Every failure path stamps `status='failed'` + `error` before rethrowing**, and `heartbeat_at` ticks with ffmpeg progress so a SIGKILLed render (no exception to catch) reads as **`stalled`** after 5 min instead of "rendering" forever (`toRenderStatus` in `render-status.ts` — derived, never stored). This is the lesson from the stranded Descript publish `78b7cc20` above.
  - jobKey `clip-render:<clipEditId>` (`replace`) → at most one pending render per edit; `queueName: "media-heavy"` serializes it behind precise-cut / Descript publish work. A newer export marks older `queued`/`rendering` rows `superseded`, and the task re-checks "am I still the newest render for this edit?" on pickup.
  - **Closes review notes (2026-10-28, review-notes M4):** after the render is `done`, `closeNotesSettledByRender` (`src/lib/services/clip-editor/review-notes.ts`) marks done every open pinned comment (`at_seconds` set) on the item created before the render row — resolver = `requested_by_user_id`, `resolved_by_render_id` = the render. Notes written while it rendered stay open. Idempotent (only touches open notes); the count goes into the `clip_rendered` tool action label and log line.
  - Idempotent: `done`/`superseded` rows return early; `installRenderedClipMedia` finds its own `source_url` and no-ops on retry. Re-export replaces only rows with the `clip-editor://render/` prefix — manual uploads and Descript renders on the item survive — and **renumbers** the remaining media to 1…n (a blind +1 shift would leave a gap that grows with every export).
  - **Thread caps are load-bearing** (`ffmpeg-args.ts`): a dyno reports 8 cores, so by default the decoders and x264 each allocate 8 threads of 1080p frame buffers. Measured on a hubandspoke dyno with prod's ffmpeg, 40s clip: default **457 MB** peak RSS / 14s; decode 1 + filter 1 + x264 2 → **229 MB** / 15s. The caps stay until renders move off the 512 MB worker.
  - Prod's ffmpeg is the 2018 johnvansickle static build from `@ffmpeg-installer` — it has `ass`, `select`/`aselect`, `asetnsamples` (checked on a dyno), but predates variable-font support: **static TTFs only** in `public/fonts/clip-editor/`.
  - **Image layers (logos, 2026-09-21):** each visible `image` layer in the doc is one extra `-i` input after the video inputs (a bundled `/watermarks/…` asset is copied from `public/`, an S3 or URL source is downloaded first — never an https input), then `format=rgba,scale=<width>:-1` (height follows the picture), `colorchannelmixer=aa=` for opacity, and an `overlay` at the layer's anchor using `overlay_w/overlay_h` expressions, in z-order between the placed video and the ASS burn-in. A still's single frame repeats for the whole clip (`overlay`'s default eof_action). Verified locally 2026-09-21 (PNG with alpha at 85%); prod's 2018 build has these filters.
- **Cost:** no third-party API. ~2× realtime on a Basic dyno (40s clip ≈ 15–20s). The only LLM call in the feature is the optional on-demand "Remove filler words" button (`detect-fillers.ts`, Haiku, `temperature: 0`, one pinned tool returning word positions) — it runs on the web dyno inside the request, not in this task.
- **Local dev:** do NOT run `npm run worker` against a `/pulldb` database to test this — it would start executing every queued prod job and cron. Use `npx tsx --env-file=.env.local scripts/clip-editor-run-render.ts latest` (runs exactly one render in-process; needs S3 credentials in the env), and `npx tsx scripts/clip-editor-render-smoke.ts` for a no-DB/no-S3 pipeline check.
- **Diagnostics:**
  ```sql
  -- What's rendering / stuck / failing?
  SELECT id, status, progress, left(error, 120) AS error, render_seconds,
         now() - coalesce(heartbeat_at, created_at) AS since_heartbeat
  FROM clip_renders ORDER BY created_at DESC LIMIT 20;
  ```
- **Local source (2026-09-19):** the task downloads the source to the dyno before probing or rendering. The static ffmpeg on the dyno segfaults on any https input (see `design-frames` → ffmpeg note), so the old https-first order meant the size probe ALWAYS failed in prod and the graph took the aspect-only fallback — the editor's video inset/rounded-corner settings were silently dropped from every prod export until this fix (Pat noticed on 45334d1e).

### New menu posts (`POST /api/new-post`, 2026-10-27, flag `newsletterDrafter`) — no new task

`src/lib/services/new-post.ts`. Creates the post and hands it to existing machinery; enqueues nothing of its own:
- **post** editor → inserts the item (`status='Assigned'`, `sourceType='repurposed'`, `createdVia='new-menu'`, `angle`) + a `repurpose_triggers` row when it has a format (so `threshold-monitor-sweep` won't make a twin) → enqueues **`draft-algorithm-run`** (jobKey `draft-algorithm-run:<itemId>`).
- **design** editor → `findOrCreateDesignItem` (now takes `angle`, written in the insert so its `draft-algorithm-run` sees it) → the editor's open enqueues **`design-draft`**, whose first draft passes `item.angle` as the instruction.
- **clip** editor, reel/Short → Haiku pick (in the request, ~2–5s; whole transcript, angle-first) → `clip_ideas` row (`generatedBy='clip-editor:new-menu'`) + item in one transaction; the editor's open runs `ensureClipPostDraft` (→ `draft-algorithm-run`) and makes the 9:16 edit doc. X video formats → `findOrCreateClipPost` (now takes `angle`); a whole-video / no-video X format falls back to the post path.
- **Facebook post (2026-12-03):** no format has a Facebook channel — Facebook posts are cross-posts that keep the X / Instagram format they came from. So the Facebook kind offers formats with a `facebook_post` channel PLUS every format with a non-deleted `facebook_post` item in the last 365 days (`formatsForKind`), and routes each like its own posts: design template → `findOrCreateDesignItem`, X video format → `findOrCreateClipPost`, reel/Short format → the reel cut, else the post path — all made AS `facebook_post` on the brand's Facebook account via `postAs: { postType, accountId }` (account = `accountFor(brand, format, 'facebook_post')`, i.e. the format's best Facebook performer). Both reuse lookups now match on post type, so a format's Instagram/X post and its Facebook twin are separate posts. `CLIP_POST_TYPES` (from-candidate.ts) also counts a `facebook_post` channel, so a format that does get one routes like X in the Repurposed queue too.
- **Finished clip (2026-12-08):** New → **Upload mp4** (2026-12-10) takes the same path, its kind read from the picked format's channel instead of chosen. The dialog's "Finished clip" box (every kind whose platform posts video — `takesUploadedClip` in `src/lib/new-post-kinds.ts`; not YouTube community posts) sends `uploadedClip: true` → the **post** path whatever the format's editor (no cut, no design, no clip idea), `createdVia='new-menu:upload'`, still linked to the pillar, and **no `draft-algorithm-run` yet**. The browser then uploads the clip (`upload-finished-clip.ts`: multipart → `POST /api/production-items/[id]/media` as the post's video slide, skipped for a Short whose media rule takes no manual uploads → `POST /api/uploads/confirm`, which sets `media_s3_key` and enqueues **`transcribe-whisper`**). When the transcript lands, `transcribe-whisper` enqueues **`draft-algorithm-run`** (also on an unprocessable-media skip, so the caption is then written from the pillar). The Draft Algorithm reads an uploaded clip's OWN transcript before the pillar's (`loadDraftSubstrate`) and never runs its Descript step on one. A failed upload leaves the post made; the dialog's "Retry upload" reuses it. With `WHISPER_TRANSCRIBE_LIVE=false` no caption is queued — use the post's Draft button.
- Not idempotent by design (each New is a new post) except where it reuses the queue paths' "open draft for this pillar × format" (per post type).
- `GET /api/new-post` (the dialog's options) → `listNewPostPillars` also returns each video's `youtubeId` (`youtube_id`, else parsed from `youtube_url` / `published_link`) so the dialog can embed it for a quick watch. Read-only.

**Angle everywhere (2026-10-27).** `production_items.angle` → Draft Algorithm (`editorAngle`, rendered first as THE EDITOR'S ANGLE), `design-draft` first draft, the clip pick. Newsletters: `newsletter_drafts.notes` is shown as **Angle**; `newsletter-draft` puts it right after the pillar as THE ANGLE (ahead of the template and story plan, restated at the end), and `newsletter-review` / subject suggestions check against it. When the angle themes the stories ("businesses AI won't replace"), `ANGLE_STORY_TEST` (agent.ts) makes it a test every story section must pass: pick each story for it (the date-picked story-plan suggestions are flagged as predating the angle, so a weak fit — even the newest video — gets swapped), and say concretely why the story fits, never tease it. Find new story and `newsletter-review` apply the same test.

### `design-draft` — the design editor's AI draft of a post: first draft and Regenerate (2026-10-14, flag `designEditor`)

- **Why it's a job:** the draft (Opus fill of the format template from the transcript + best past posts, plus the DM keyword) takes 15–25s+ and ran inside `GET …/design`. A slow run crossed Heroku's 30s router limit: the 503 page wasn't JSON, so the dialog dropped to the classic view with no message (Pat, 2026-10-14). **Since 2026-10-16 the fill can also web-search / web-fetch the founder** (`research: true`, worker paths only — the in-request hero-cover and cover-style fills leave it off), which measured 89s, so **Regenerate runs here too**.
- **Trigger:** `loadDesignEditorSession` (`src/lib/services/design-editor/session.ts`) on an open with no `design_docs` row: enqueues `{ productionItemId, userId }` with jobKey `design-draft:<itemId>` in `unsafe_dedupe` mode (every 2s poll lands here while it runs; dedupe means one draft, never two) and returns `{ drafting: true }` → HTTP 202. The editor (`design-editor-dialog.tsx`) polls until 200; it gives up with a message after 5 min or 5 non-JSON responses, never silently. **Regenerate:** `POST …/design/regenerate { instruction? }` → `requestDesignRegenerate` enqueues `{ …, regenerate: true, instruction }` under the SAME key (a running draft/re-draft means "already drafting", no second run; a leftover failed job is cleared first) and answers 202; while that job exists the open route answers `{ drafting: true }` even though a document exists, and the dialog's Regenerate polls `GET …/design` until the revision is above the one it holds, then `replaceDoc`s and shows the brief's `notes`.
- **Files:** `src/jobs/tasks/design-draft.ts`, `draftFirstDesign` + `regenerateDesign` (worker side) + `requestDesignRegenerate` + `loadDesignEditorSession` in `src/lib/services/design-editor/session.ts`; the fill itself in `src/lib/services/design-editor/fill-brief.ts`.
- **What it does:** first draft: no-op if the item already has a document; else `ensureDmKeyword` (when the template has a keyword slot), the AI draft, and `INSERT … ON CONFLICT DO NOTHING` into `design_docs`. Regenerate: the same draft with the editor's instruction, upserted as a new revision (an editor still holding the old one gets a conflict, not a clobber). The next poll finds the row and opens the editor (caption seeding and the photo pick happen there, as before).
- **Keeps the AI's draft (2026-11-03):** both the first draft and every Regenerate also write the drafted doc to `design_docs.generated_doc`; the editor's saves (`saveDesignDoc`, the session's self-heal update) only ever touch `doc`, so `designEdits(generated_doc, doc)` (`src/lib/design-editor/design-edits.ts`, pure) lists what the editor changed per element — words, move, resize, style fields, picture, added/removed, page count. Read: `docs/build/sql/design-edits.sql`. Cross-post forks copy an already-edited doc and leave it null. **Read on the format page (2026-11-04, design-edits M2):** `loadTemplateEdits(brand, format)` (`src/lib/services/design-editor/template-edits.ts`) reads the format's 30 most recent docs that have a brief (forks have none) on each `GET /api/formats/[id]/design-template` and rolls them up per AI-filled element (`rollUpTemplateEdits`): words rewritten = the element's final text matches none of the brief's values (works for every draft — slot + name survive saves); moved / resized / restyled only from docs with `generated_doc`. No job, no cache — one capped indexed join on page open. **Fed back into the fill (2026-11-04, design-edits M4):** `generateDesignFill` loads `loadSlotRewrites` (same file) — the format's (AI wrote → editor shipped) pairs per AI text slot from docs of the same brand + format updated in the last 60 days (never the post being filled), newest first, ≤3 per slot and ≤12 in all, each side ≤300 chars — and `buildFillPrompt` adds them as a "HOW EDITORS REWROTE THIS FORMAT'S PAST AI DRAFTS" block before the slots (make the same kinds of change; never copy their facts). Pairing is `slotRewrites` (`design-edits.ts`, pure): by element id against `generated_doc` when kept, else the brief key is placed through the format's current template (`listSlots`: slot name + page) and paired with the final's single AI element of that name on that page; ambiguous matches are skipped. Fail-soft (a failed read fills without the block); the worker log line `[design-fill] … rewrites=N` says how many went in. No extra LLM call.
- **The fill's inputs (2026-10-16):** the transcript, the source video's **description** (the founder's links — X profile, site), the format Skill, and the best past posts of the format as **headline + their slides (`content_drafts.content.slides`, or `body`/`post` for a text post) + caption** — before this only headline + caption went in, so the model never saw that the format puts one app per slide; given "28 apps" it wrote one "28-App Portfolio" slide and left the other four app pages empty (Max, 2026-10-16). The system prompt now says one thing per slide (pick the items the founder names, in order, never merge them into a summary slide), lets the model look the founder up with `web_search_20260209` (max 10) + `web_fetch_20260209` (max 6) when the template needs what the transcript lacks, resumes `pause_turn` (max 4), and asks for `notes` — what was looked up (with URLs), slides left empty and why, what to add by hand — stored on the brief and shown under the page. Retries carry the conversation (an incomplete fill is answered with an `is_error` tool_result + nudge, so the research isn't redone). On Max's video the model found no app names on his X profile or starterstory.com page and said so in notes rather than inventing any.
- **Failure:** maxAttempts 3 — a flaky AI call retries on graphile's backoff (~3s, ~7s) before anyone sees it; the fill itself also re-asks the model once when it skips the tool or leaves slots empty. A `DesignUnsupportedError` (no transcript, the AI failed) or a crash leaves the job's `last_error`. The poll reports it only when the job is **unlocked** and out of tries — graphile counts an attempt at pickup, so a running last try already reads `attempts = max_attempts` (reading that as failed showed a bare "couldn't draft" 2s in while the draft went on to succeed, 2026-10-14). It's reported once (422 → the classic view with a toast naming the reason — `describeFillFailure` / `draftFailed` never return a reasonless message) and `remove_job`'d, so the following open drafts again.

### `newsletter-draft` — the newsletter drafter's agent run (2026-10-20, flag `newsletterDrafter`, Starter Story pilot)

- **Why:** moves a teammate's Claude-skill newsletter workflow (new video → transcript pasted into Claude → drafted issue → beehiiv) into Hub & Spoke so any brand's newsletter can use it. Pilot: Starter Story's Daily Seinfeld + Sunday Breakfast, built in HubSpot portal 53. Pilot drafts live in `newsletter_drafts`, NOT `production_items`, so they never reach the queue, reports or metrics.
- **Trigger:** `POST /api/newsletter-drafts { formatId, days?, notes? }` (`requireFeature("newsletterDrafter")`) inserts a `drafting` row with window `[now - days, now]` (default 7, clamped 1–31) and enqueues `{ newsletterDraftId }`, jobKey `newsletter-draft:<id>`, **maxAttempts 2**. The page (`/<brand>/newsletters`) polls `GET /api/newsletter-drafts` every 5s (via `startVisibleInterval`) only while a row is `drafting`.
- **Files:** `src/jobs/tasks/newsletter-draft.ts` → `runNewsletterDraft` (`src/lib/services/newsletter-drafter/run.ts`) → `runNewsletterAgent` (`agent.ts`); data tools in `sources.ts`; window math in `window.ts`; route queries in `queries.ts`.
- **What it does:** one Opus 5.5 manual agent loop (adaptive thinking, effort high, `fallbacks: "default"`, ≤30 turns, `helpers.abortSignal` passed to every call). **Non-streaming `messages.create` with an explicit 10-min timeout on purpose:** on the worker, Sentry's Anthropic integration (`src/jobs/instrument.ts`) replaces a streamed response with its own async generator that has no `.controller`, and the SDK's `messages.stream()` helper then crashes with "Cannot read properties of undefined (reading 'signal')" after the last event (2026-10-20, first prod run). It only shows up on Heroku because Sentry init is gated on `DYNO`. System prompt = `brands.brand_guidelines` + the format Skill (`formats.instructions`; its `## Newsletter Drafter` section sets the lookback and source mix) + the format's 6 most recent published issues (`getPastIssues`: `newsletter_body_html` tag-stripped via sanitize-html, else `content_body`; deliberately not `getTopPerformingCaptions`, which has a freshness cutoff + an enrichment hop). The editor's `notes` (e.g. the offer to pitch) go in the user turn and override the Skill. Tools: `list_recent_videos` (brand's published, non-deleted `youtube_long` in the window, `COALESCE(published_at, published_date)`), `get_video_transcript` (`getTranscriptForPrompt`, plain text, capped at 60k chars), `list_recent_case_studies` (Rails `GET /api/v1/content` newest 25 interviews + breakdowns via `searchContent`, filtered to the window), `list_lead_magnets`, Anthropic `web_fetch_20260209` limited to `starterstory.com` (≤12 uses), and `submit_newsletter`. The FIRST `submit_newsletter` gets a review prompt back (check against the Skill's checklist + past issues, fix, resubmit); the SECOND is saved: `status=ready`, `subject_options`, `subject`, `preview_text`, `body_markdown`, `sources`, `model`. `pause_turn` (web_fetch) resumes; `refusal` / `max_tokens` / no submission → error.
- **The Special from Asana (2026-10-20):** formats listed in `PROMO_CALENDARS` (`src/lib/services/newsletter-drafter/promo.ts`; today only Sunday Breakfast → project **MEDIA | Starter Story Promo Calendar** `1213468297418521`, section **Native Ad**) look up their sponsored section before the agent runs: `findSpecial(format, send_date)` lists the project's tasks (incomplete or completed within 60 days of the send date), picks the one in that section whose `due_on` equals the draft's `send_date`, then reads the copy from its **"Final Newsletter Copy" subtask** description, falling back to the form answer **"What should we focus on in the ad copy?"** (pilot placeholder until the promo team adds the subtask). The landing page comes from the form answer **"Which landing page URL should we use?"** (`parseAsanaFormNotes` in `src/lib/asana.ts`, read-only client on `ASANA_ACCESS_TOKEN`). When found, the agent is told NOT to write that section and to leave `[[THE_SPECIAL]]` on its own line (a submission without the marker is rejected and resubmitted); the row stores `special_copy` + `special_original` (verbatim), `special_mode=verbatim`, `special_source` (task gid/name/url, landing URL, `copyFrom`). Not found / Asana error → `special_error` is shown on the page and the agent writes the section itself as before. `composeBody` (`special-compose.ts`, shared by the page preview and the HubSpot push) swaps the marker for the copy plus a "Check it out HERE" link to the landing page when the copy doesn't already contain it. `POST /api/newsletter-drafts/[id]/special { action }`: `verbatim` restores the Asana copy, `rewrite` runs one in-request Haiku 5.5 rewrite in the format's voice (`special-rewrite.ts`; keeps the offer/claims, links the landing URL; fail-soft 502), `refresh` re-pulls Asana for the send date. **The ad panel (2026-10-27):** the sponsor section is treated as the issue's ad wherever its copy comes from, and every action goes through `applySpecialAction` (`special.ts`): `paste {copy, link?, rewrite?}` (copy from Slack / a doc / an email, used as written or written in our voice; drops `special_source` so an Asana landing page can't add a second CTA), `rewrite {instruction?, current?}` ("Make changes" works on the ad as it is now; a drafter-written ad becomes `special_original` on its first rewrite), `link {url, current}` (swaps every copy of the main link, found by `adLink` in `special-compose.ts`, and the source's landing URL), `remove` (`special_mode=removed`, empties the slot so `pruneForSend` drops it and its heading; the copy stays in `special_original` for Put it back = `verbatim`). **Every write bumps `revision`:** the editor re-seeds local state only when the revision moves, so before this its autosave wrote the old copy back over a rewrite or refresh.
- **Format kinds (2026-10-20, `src/lib/services/newsletter-drafter/format-config.ts`, keyed by format name):** `roundup` (default: the agent searches the window with the tools above) or `single_video`, the **How-To** ported from the Futurepedia team's Claude-skill workflow (format `Futurepedia Newsletter`, brand `futurepedia`: YouTube `futurepedia_io` → Kevin's voice, `SkillLeapAI` → Saj's voice; the two per-channel pilot formats were deleted 2026-10-21). A single_video draft stores `source_item_id` (migration 0121; `POST /api/newsletter-drafts` rejects a video from any other channel, and the page's picker comes from `GET /api/newsletter-drafts/videos?formatId=`, the channel's published `youtube_long` from the last 45 days with a transcript flag). The run loads that video + its full transcript (≤200k chars, `getVideoTranscript`) into the first user turn with the video URL and YouTube thumbnail, runs on the format's model (**Sonnet 5.5** for the How-To, matching the original workflow) and gives the agent ONLY `submit_newsletter` (no search, no web: every capability must come from the transcript); `sources` is the picked video. The How-To's sponsored section is **Free Resource** from **MEDIA | Futurepedia Promo Calendar** (`1213986172831893`, section Native Ad) with `onMiss: placeholder`: no task due on the send date → the agent writes a complete, italic `[PLACEHOLDER: …]` offer instead of inventing one. The How-To Skills (writer, editor, subject-line rules, Kevin/Saj voice, plus a governing section that overrides them) were composed from the team's handoff bundle and live in the two formats' `instructions`.
- **Cost:** one Opus agent run per click (Sonnet for the How-To) (typically several transcripts + a few fetched pages, prompt cached across turns). Nothing auto-fires: no cron, no transcript hook.
- **Ownership (fixed 2026-10-23):** the run owns the row while it is `drafting` with the `updated_at` it started from (`draftOwnedBy` in run.ts), compared at **millisecond** precision — drafts created by `POST /api/newsletter-drafts` get `updated_at` from Postgres `now()` (microseconds) and an exact compare against the JS Date never matched, so every New → Newsletter draft skipped itself as "cancelled" and sat on Drafting.
- **Failure:** any error writes `status=failed` + `error` BEFORE re-throwing, so the second attempt sees a non-`drafting` row and no-ops (no second paid run). An abort (deploy SIGTERM) leaves the row `drafting`, so the second attempt redrafts. The page shows the error; the user starts a new draft (regenerate = new row).

### Newsletters in the regular queue (2026-10-21)
- **Roundups (2026-12-03):** an item with `created_via = 'design-roundup'` (New → an Instagram / Facebook post on a design format → **Roundup**; `createRoundupDesignItem` in `create-item.ts`) has no pillar video. Its first draft and Regenerate call `generateRoundupFill` (`src/lib/services/design-editor/roundup-fill.ts`) instead of the single-video fill: an Opus 5.5 tool loop (≤12 turns, ≤30 videos read) over a catalog of **every** published `youtube_long` of the brand (ref, date, title, 240 chars of description; prompt-cached), with a `read_video` tool (full description + the first 12K chars of the transcript) and `fill_design` + `sources` (the video behind each row). The item's `angle` is the TOPIC ("boring software businesses"); a Regenerate instruction is added on top. The videos used are appended to the brief's `notes` with their links. No filmstrip (`requestAutoFrames` is skipped), no photo, no clips, no Draft Algorithm run (the fill's caption seeds the Post tab). Videos only for now, no case studies. Cost: one Opus run per roundup, a few minutes. The `Google Sheets UI` format's default template is the `sheets-roundup` preset (`src/lib/design-editor/sheets-roundup-template.ts`).

- **One "Futurepedia Newsletter" format for both channels:** a ROOT format (trigger sources @futurepedia_io + @SkillLeapAI, view threshold 1, channel = the Futurepedia newsletter account) with `schedule.trigger = { kind: "queue" }` (`format-config.ts`). `threshold-monitor-sweep` creates its Idea item (sourceType `repurposed`, pillar = the video, post_type `newsletter`) for **long-form videos published in the last 7 days only** (root formats otherwise fire on any post from their trigger accounts) via `planVideoEdition` (skips a video that already has an edition here or in the beehiiv history/team drafts; send date by `videoSendDate`), then `insertVideoEdition` writes the linked edition (`newsletter_drafts.production_item_id`, migration 0126) instead of enqueuing `draft-algorithm-run`. The video's channel picks the voice (`voiceForChannel`: futurepedia_io → Kevin, SkillLeapAI → Saj) for the drafter (a VOICE line in the first turn; the merged Skill carries both voice guides) and the beehiiv author. The two per-channel pilot formats are retired (no new editions; kept until deleted so old editions open).
- **Scheduled newsletters (Sunday Breakfast, Daily Seinfeld):** `newsletter-slots-sweep` gives every upcoming slot a queue item too (`ensureSlotQueueItems`: status Idea, format = the newsletter, account = the format's channel — the Starter Story HubSpot newsletter account — no pillar, `created_via='newsletter-slots-sweep'`). Opening an undrafted one asks for the pillar video + angle first ("Start newsletter", 2026-10-27); the pick pins the slot's `source_item_id` and becomes the item's pillar — the sweep never picks a roundup's pillar.
- **Pipeline stages** (`queue-status.ts`, `advanceNewsletterItem`; reworked 2026-10-22 to work like designs): the item stays **Idea** — in the queue — while it's drafted, edited and closed (the queue row shows a **Draft** badge, `GET /api/newsletter-drafts/drafted-items` → `NewsletterDraftBadge`), and moves forward only when the email draft is created: Idea → **Ready To Publish** (HubSpot / beehiiv draft created, the push tasks) → **Scheduled** → **Published** (`newsletter-send-sweep`, below). **Queue name** (`syncNewsletterItemTitle`, pure rule `newsletterQueueTitle` in `newsletter-template.ts`): the item is named what the email tool names it — a HubSpot format → the email name from its mapping ("Starter Story | Newsletter | October 25", set when the slot's queue item is created), a beehiiv format → the subject line (set when the draft lands, and again whenever the subject is saved; until then it keeps its video-based name). Never renames a Published item (`history.ts` reads those titles as past issues). The queue list is cached ~60s, so a rename shows on the second refresh. Drafting no longer moves it to Assigned / Review (the Futurepedia Live Dashboards edition was moved back to Idea by hand on 2026-10-22; Daily Seinfeld Oct 22 was left in Review on purpose). Hand-set stages (On Hold, Scheduled, Published, Killed, custom) are never touched. In Production rows open the content page, which has **Open newsletter editor** (`NewsletterEditorLauncher`).
- **Opening one:** the queue's Idea row opens the newsletter editor for flagged users (`NewsletterItemEditor` → `GET /api/newsletter-drafts/for-item/[itemId]`); others still get the triage dialog. Switching an edition's video moves the item's pillar too. The Newsletters board still lists the same editions.

### Futurepedia How-To: video-triggered editions + beehiiv (2026-10-21)

- **Queued per video, not per day:** the How-To group (`futurepedia-howto`; Kevin's Futurepedia format + Saj's Skill Leap format) has `schedule.trigger = { kind: "queue", maxPerWeek: 7 }` (no weekly cap since 2026-10-23: **every** newly published video gets an edition via the queue's `threshold-monitor-sweep` → `planVideoEdition`, which only skips a video that is older than the 7-day lookback or already has an edition here / in beehiiv; the cap only ever moved the send DATE, never dropped a video). The `newsletter-slots-sweep` path below (`ensureVideoEditions`, trigger kind `video`) is the older pilot path and also queues one edition per video. `ensureVideoEditions` (slots.ts, from `newsletter-slots-sweep`, now **every 2 hours** `10 */2 * * *`, and every board load) queues ONE pinned `idea` edition for each long-form video from either channel published in the last 7 days that has a transcript and no edition yet — here, or in the beehiiv history (matched by its "Watch The Full Video" link). The edition sits on the video's channel's format (voice + beehiiv template follow the video). Send date = `videoSendDate`: the first open Tue/Fri in the week the video lands (weekend videos count from Monday, so a Sunday and a Monday video both go Tuesday); if that week's Tue+Fri are taken, the next weekday as the week's extra send (no cap); else the next open Tue/Fri. No empty Tue/Fri slots are made (old empty fixed-Tuesday slots are deleted on the next sweep); thin weeks just have fewer editions, busy weeks build a backlog. Why: Bryce (2026-10-21) moved the How-To to 3 sends a week; Sam (2026-10-23) dropped the cap — every video gets an edition; Sam: "a newsletter gets triggered in the queue once a video is published".
- **History:** `newsletter-history-sync` also reads Futurepedia's published beehiiv posts (read-only client) into `newsletter_issue_history`: How-To editions (cards "How We Did It" / "Watch The Full Video") as group `futurepedia-howto` with their video keys, everything else as `futurepedia-other`. Posts are fetched once each. The team's own beehiiv **drafts** (their Claude-skill flow still runs in parallel) are stored too, as origin `beehiiv-draft` with the send date from the slug's `-MM-DD-YYYY`: their videos count as used and their dates as taken, and an undrafted, un-picked edition here whose video the team already has is dropped. The drafter's first turn gets the last 15 editions' subjects (history + ready drafts; `loadRecentEditions`) so it teaches a fresh task.
- **`beehiiv-newsletter-create-draft`** (`POST /api/newsletter-drafts/[id]/beehiiv` → task, jobKey `beehiiv-newsletter-create-draft:<id>`, maxAttempts 1, editor button "Create draft in beehiiv" on formats whose template has `beehiiv`): `buildBeehiivDraftRequest` (beehiiv-draft.ts) → `createFuturepediaDraft`. **Since 2026-10-26 the post is the designed email itself:** `renderEmailBody` (the same HTML the editor's canvas, the exact preview and the HubSpot push use — the template's `layout`, or `layoutFromBeehiiv` for a template not yet redesigned, with the issue's `layout` override and its `variables`) goes over as ONE `html` block (beehiiv keeps inline styles, strips `<style>`/`<link>`; the base template's own fonts cover Open Sans / Poppins), followed by the native feedback-poll card (`poll_2384fd00…`, when `template.beehiiv.layout.poll`). Picked screenshots are public links in that HTML (frames in the `www.starterstory.com` bucket are public; an upload to another bucket is a 7-day signed link — the same caveat as the HubSpot push). Before that the push rebuilt the Kevin/Saj cards as native blocks from `template.beehiiv.layout` (`markdownToBlocks`, removed 2026-10-26; `beehiiv-blocks.ts` keeps only the layout helpers the renderer uses: `layoutSection`, `splitStepTitles`, `flattenBullets`, `arrowAfterLink`, `keepSignoff`); the first live test on 2026-10-21 had shown beehiiv's API can't fill a template's placeholders. `template.beehiiv.layout` now only supplies the default design (`layoutFromBeehiiv`: masthead, cards, labels — with `{tool}` / `{closer_1}` / `{closer_2}` fields — outro) and the poll switch. It starts from the "Hub & Spoke" template (`HOWTO_BASE_TEMPLATE_ID`, an emptied copy of the Saj template made 2026-10-21) so the footer (social icons, HubSpot Media cross-promo, privacy, unsubscribe) comes from beehiiv, with Kevin or Saj as guest author (`voiceForChannel` from the video's channel, else `template.beehiiv.author`). Title + email subject = subject, subtitle + preview = preview text, slug `<subject>-MM-DD-YYYY`, display title/subtitle off, free tier, **Skill Leap members excluded**, YouTube thumbnail. `assertSafeDraftCreate` refuses any body that isn't `status: "draft"`, carries `scheduled_at` / `override_scheduled_at` / `newsletter_list_id` / `body_content` / any unlisted field, uses another template, has a block type other than html/section/heading/paragraph/list/image/button/the feedback poll or any per-block `visibility_settings`, an `html` block that contains `<script>`, `<iframe>`, `<object>`, `<embed>`, `<form>`, `<meta>`, `<base>`, a `javascript:` URL or an `on*=` handler (`assertSafeHtmlBlock`), names an author other than Kevin/Saj, or doesn't exclude the Skill Leap segment; the post is read back and must be a draft. Never retried. The post id/url are saved the moment beehiiv returns them (before the read-back). **Live-verified 2026-10-26** (post `post_f1323c90…`, read back with `expand[]=free_email_content`): beehiiv's email HTML embeds the block as live markup inside its `#content-blocks` cell (`padding:4px 12px`), the thumbnail is re-hosted on media.beehiiv.com, our public S3 screenshot links are kept as-is, and the poll + footer follow. **What the beehiiv editor shows is one "HTML Snippet" block — its code, with an `HTML code | Preview` toggle on the block** (that is how beehiiv presents any `html` block, not a push error); the editor's word count counts the markup. So beehiiv is where the subject, preview text and send settings get edited and the send button lives; the words and design are edited in Hub & Spoke. The draft editor says so under the header after a push and offers **Preview in beehiiv** (`beehiivPreviewUrlFromEditUrl`, `src/lib/beehiiv-links.ts`: the API's `preview_url` form, `/posts/post_<uuid>/preview`) and **Update in beehiiv** (next bullet) in the ⋯ menu. The create task records `beehiiv_pushed_text` (the words sent) for the update's hand-edit guard.
- **`beehiiv-newsletter-update-draft`** (2026-10-26; `POST /api/newsletter-drafts/[id]/beehiiv/update` `{ force?: boolean }` → task, jobKey `beehiiv-newsletter-update-draft:<id>`, maxAttempts 1; the editor's **Update in beehiiv**, in the note under the header and in ⋯): "edit here, re-push" — the body of the draft post the newsletter was pushed to is replaced with the email as it is now. Both push tasks build the same request through `loadBeehiivPush` (`services/newsletter-drafter/beehiiv-push.ts`: the draft + format, pending screenshots resolved, `buildBeehiivDraftRequest`); the update sends only its `blocks` with `content_merge_strategy: "replace"` through `updateFuturepediaDraft` (beehiiv.ts), so the title, subject line, preview text and send settings set in beehiiv stay. **Guards:** the post is read first and must still be `draft` (a sent or scheduled post is refused with its state); and unless `force`, a post whose copy was **edited by hand in beehiiv** since the last push is refused (`handEditedInBeehiiv`: the words of the fragment we last sent — `newsletter_drafts.beehiiv_pushed_text`, `htmlToText` in `html-text.ts`, written by both tasks (migration 0135) — must still appear in beehiiv's rendered email; beehiiv re-links and wraps the block, so it's a words check, not an HTML diff). The editor shows the refusal with a **Replace anyway** button (`force: true`). After the update the post is read back and must still be a draft. **Allowlist:** `PATCH /publications/<futurepedia>/posts/post_<uuid>` is the only write besides the create; `assertSafeDraftUpdate` allows only `blocks` (checked like a create's), `content_merge_strategy` "replace", `title`, `subtitle`, `email_settings` (subject / preview / display flags) and `thumbnail_image_url` — never `status`, `scheduled_at`, `recipients`, authors, `body_content` or `web_settings`. Not retried (one run per click; a failure is shown and the next click runs it again). Live-tested 2026-10-26 on a throwaway post: guard refused → forced replace → clean update. HubSpot has no equivalent yet.
- **Design pass (2026-10-26):** the renderer's cards-on-a-page mode (`cardsOnPage`: the email is the page's own color, Futurepedia) uses a 12px gutter instead of 24 (`CARD_PAD_X`; every card adds its own padding, and a phone has ~375px — the sent issues' text column was ~255px wide, now ~320px), cards have 12px corners and 20px side padding, card labels are 12px uppercase kickers with 0.08em tracking, numbered step titles ("**1. Write a short script**", as `splitStepTitles` lays them out) draw as 17px Poppins-600 headings (`steps` option, beehiiv-style templates only), images get 12px corners, buttons are 15px/600 with 10px corners, titles track −0.01em; `FUTUREPEDIA_LOOK` moves titles to Poppins 500 and links to #0B78BF (beehiiv's #49adff is 2.4:1 on white). No `<style>` / media queries anywhere (beehiiv strips them), so phone and desktop are the same fluid HTML.
- **beehiiv issues → content items (2026-10-22, every issue since 2026-10-30):** `newsletter-history-sync` also runs `importBeehiivIssues` (history.ts): history rows in groups `futurepedia-howto` AND `futurepedia-other` (News & Tools etc.), origin `beehiiv`, sent date ≤ today, without a content item yet → one read-only `getFuturepediaPost` each (skipped if still scheduled) → a Published `newsletter` production item (editor via `resolveEditor`, `created_via` `sync:beehiiv`, all on the How-To newsletter's account). How-Tos use the group's primary format and link the video they cover; the other issues use a format named "Futurepedia News & Tools" if one exists, else no format, so they never reach the How-To drafter's examples. Idempotent by `platform_content_id`. Scheduled/draft posts are never imported; an edition our own push made is marked Published by the send sweep instead.
- **beehiiv issue stats (2026-10-30, `src/lib/services/newsletter-drafter/beehiiv-stats.ts`):** the same as the HubSpot stats below, for Futurepedia: `newsletter-history-sync` refreshes every published Futurepedia `newsletter` item since `since` whose `platform_content_id` is a beehiiv post id — one read-only `getFuturepediaPostStats` each (`GET …/posts/{id}?expand[]=stats`, counts only) → `views` = unique opens, `clicks` = unique clicks, `newsletter_recipients` = delivered (`stats.email.unique_opens` / `unique_clicks` / `delivered`), `last_performance_sync_at` stamped; a post with no stats yet keeps its numbers and gets `last_performance_sync_error`. The content page's **Sync metrics** takes the same path (0 SC credits). Issues sent through our flow carry the id too: the send sweep saves it on the item when it marks it Published.
- **Models (2026-10-22):** every newsletter run (drafts, section rewrites, sponsor-copy rewrites in `special-rewrite.ts`) uses `newsletterModel()`: `NEWSLETTER_MODEL_OVERRIDE` (Heroku; unset 2026-10-22) > the format's `model` in format-config (none set now) > `NEWSLETTER_MODEL` (Opus 5.5).
- **Manual video edition (2026-10-22):** the Repurpose tab's create route makes the edition for a video-triggered newsletter format (`planVideoEdition` with `manual: true`, then `insertVideoEdition`) instead of enqueueing `draft-algorithm-run`; it undoes the item if the send-date slot was taken in a race.
- **Video thumbnail — any newsletter (2026-10-22):** a section's `thumbnail` template setting adds `THUMBNAIL_RULE` + a "THUMBNAIL" line in `describeTemplate` (and the section rewrite); single-video drafts get `THUMBNAIL URL` in the first turn, roundups read `thumbnailUrl` on `list_recent_videos` / `list_older_videos` rows. The hard-coded "place it under the first article headline" line is gone.
- **Screenshots — any newsletter (2026-10-22):** screenshots are a **per-section template setting** (`screenshots` on the section, "Screenshots from the video" in Edit template), not a format kind. The drafter's `SCREENSHOT_RULE` + a "SCREENSHOTS" line per flagged section come from `describeTemplate` (and the section rewrite), and `get_video_transcript` returns the `[M:SS]`-timestamped transcript when any section asks (`wantsScreenshots`). A placeholder's video is the issue's video (single-video formats) or its section's story video (roundups; `sectionVideoId` / `placeholderVideos` in `services/newsletter-drafter/screenshots.ts`); case-study sections are upload-only. **Auto-pick:** when a draft lands (`runNewsletterDraft`, which also resets `screenshots` to `{}`) or a section is regenerated (`regenerateDraftSection`; Find new story drops that section's old picks first), `autoPickScreenshotsSafely` → one `requestFramesAt(video, secs)` per video (each placeholder's moment plus its 12-frame step window, `screenshotWindowSecs`: every 4s from sec−4 to sec+40) for each placeholder with a moment and no pick; the exact-moment frame is the pick, saved as `source: "auto", pending: true`; never fails the draft. `resolvePendingScreenshots` fills pending picks in (or drops failed grabs) whenever the draft is read (`getNewsletterDraft`, `GET …/screenshots`) or pushed (beehiiv **and** HubSpot pushes; HubSpot images get `width=100%` in `markdownToEmailHtml`). **Picker (2026-10-22):** the editor's side panel shows the current pick (Remove / Upload / Use the video thumbnail), a grid of the frames from the step's window (click to pick; "Show 12 frames from this step" → `POST …/screenshots { markKey, window: true }` → `requestScreenshotWindow` when fewer than 6 exist), and `TranscriptScrubber` (`src/components/dashboard/transcript-scrubber.tsx`): the video with sound, opened at the moment, plus the timestamped transcript (`GET …/screenshots` returns `transcripts` per video) with search, click-a-line-to-seek and the spoken line highlighted; "Use this frame" → `POST …/screenshots { markKey, sec, exact: true }` → `grabScreenshotAt`. No AI: the frames are ffmpeg on our worker. **Add / remove (2026-10-22):** "+ Add screenshot" under a numbered step with no image (`stepsWithoutScreenshots` / `insertStepScreenshot` in `newsletter-screenshots.ts`) → `POST …/screenshots/suggest { sectionKey, step }` → `suggestStepMoment`: **one Haiku 5.5 call (paid, ~$0.003)** over the section video's timestamped transcript, forced tool `pick_moment` → `{ sec, label }`, fail-soft `{ sec: null }` (no video / transcript / key → the editor adds an untimed placeholder to pick by hand). The editor saves the placeholder after the step's text, then `POST …/screenshots { auto: true }` → `autoPickScreenshots` grabs + picks its frame and strip. The trash icon (and the panel's Remove) takes the placeholder out of the text (`removeScreenshotMark`). The beehiiv push leaves out any placeholder still without an image (it used to go out as italic text).
- **Screenshots (2026-10-21, How-To first version):** the How-To drafter gets the **timestamped** transcript (`getTimestampedTranscript`, `[M:SS]` per line) and writes each placeholder as `*[Screenshot @ M:SS: what it shows]*` (`newsletter-screenshots.ts` parses them). In the editor each placeholder gets **Find frames** → `POST /api/newsletter-drafts/[id]/screenshots { sec }` → `requestFrameAt` (the design editor's `design-frames` task on the `media-heavy` queue, ffmpeg on the archived video — free, no AI) at sec−2, sec, sec+3; clicking a frame saves it (`PUT …/screenshots { markKey, frameId }` → `newsletter_drafts.screenshots`, migration 0127). The preview and the beehiiv push swap picked frames in as images (`applyScreenshots`); the push links the frame's public S3 URL (the `www.starterstory.com` frames bucket serves objects publicly; other buckets get a 7-day signed link) and beehiiv copies it to its own CDN at create time (checked 2026-10-21 with a test draft). **Grab at M:SS** grabs frames at any other moment; **Upload** (`POST …/screenshots/upload`, multipart, PNG/JPG/WebP/GIF ≤10 MB → `putObject` under `newsletter-screenshots/<draftId>/`, recorded with `source: "upload"`, `frameId: null`) uses your own image; **Remove** (`PUT { markKey, frameId: null }`) takes it off. The push maps chosen images to URLs by S3 key, so frames and uploads go through the same path. Unpicked placeholders stay as italic text.
- **Template fields + the Futurepedia template rewritten from the sent issues (2026-10-26):** the design's `{name}` tokens are FIELDS the drafter fills per issue (`describeFields` → a TEMPLATE FIELDS block in the first turn + a required `variables` object on `submit_newsletter`; `submissionProblem` rejects a blank one; stored on `newsletter_drafts.variables`, migration 0134; editable in the draft editor's side panel under Template fields; `template.variables[name] = { hint, sample }` edited in the builder's Whole template panel). The Futurepedia default (`DEFAULT_TEMPLATES["futurepedia newsletter"]`) now has `{tool}` (guide card labels), `{steps_heading}` ("How We Did It" in 38/38 sent issues, but free for a tour/comparison video), `{closer_1}` / `{closer_2}` (the two closing cards: Use Cases / Bonus Tips in most issues, named for what they are otherwise), and section instructions written from the 38 How-To issues (Mar–Oct 2026): what each card does and roughly how much of the issue it is (walkthrough ≈ half, 400–460 words; issues run 870–1,040 words), with the variation the issues actually show instead of fixed counts. `TEMPLATE_FRAMING` ("the skeleton is fixed, the filling is the issue's call") now goes into every templated draft, examples or not. The Skill's "How-To rules for Hub & Spoke" block in `formats.instructions` was rewritten the same day to defer structure to the template (voice, facts, offer and subject rules kept; the old "design a useful task anyway" rule softened: a launch/tour/comparison video can become a guided first try); the previous text is in the session scratchpad only. The look (`FUTUREPEDIA_LOOK`) was re-read off the sent emails' HTML: page #F5F8FB, links #49adff (labels stay #00AEEF via the layout), Poppins titles at 400, cards 2px borders at 6px radius, 14px apart. `THUMBNAIL_RULE` now links the thumbnail to the video. Past-issue matching and the exemplars resolve field headings to their samples (`sectionHeadings`), so `{steps_heading}` still finds "How We Did It" in the sent issues.
- **Skills:** both How-To formats' Skills were trimmed 2026-10-21 (rules section kept, plus a "Recent editions" rule; off-topic registers — X, LinkedIn, YouTube descriptions, short-form, News & Tools — and the reference skills' conflicting Hook / Level Up / What's Next / output-format sections removed).

### `newsletter-slots-sweep` — keep the next 2 weeks of newsletter slots (2026-10-20, flag `newsletterDrafter`)

- **Schedule:** cron `10 12 * * *` (daily, 12:10 UTC). Also run (DB part only) on every `GET /api/newsletter-slots` (the board) and, with the Asana part, on `POST /api/newsletter-slots/refresh` ("Refresh sponsors").
- **Files:** `src/jobs/tasks/newsletter-slots-sweep.ts` → `ensureSlots` + `refreshSlotSponsors` (`src/lib/services/newsletter-drafter/slots.ts`); schedules in `format-config.ts` (`schedule: { group, days, primary }`).
- **What it does:** for every scheduled group's primary format, inserts one `newsletter_drafts` row per upcoming send date in the next 14 days with `status=idea`, `slot_key="<group>:<YYYY-MM-DD>"` (partial unique index → `ON CONFLICT DO NOTHING`), roundup window = the 7 days before the send date. Groups: `sunday-breakfast` (Sun), `daily-seinfeld` (Tue/Thu), `futurepedia-howto` (Tue; the Futurepedia + Skill Leap How-To formats share it — the team ships ONE Tuesday How-To from the newest video of either channel, per their tracker + futurepedia.io archive; the Friday edition is out of scope). How-To slots get a suggested `source_item_id`: the newest published `youtube_long` with a transcript from either channel, in the 21 days before the send date, not committed to another slot (drafted, or `source_pinned`), dealt earliest send date first; the slot's `format_id` follows the video's channel (Kevin vs Saj format). Undrafted, un-pinned slots are re-dealt every run, so a newer video replaces a stale suggestion; picking a video in the editor sets `source_pinned`. `refreshSlotSponsors` re-runs `findSpecial` for every upcoming idea slot (read-only Asana) and writes `special_*`, so cards show "Sponsor booked / No sponsor booked".
- **Cost:** DB + a few read-only Asana calls per slot. No model calls: slots draft only when opened.

### `newsletter-send-sweep` + `newsletter-send-check` — Scheduled / Published for pushed newsletters (2026-10-22, flag `newsletterDrafter`)

- **Flow:** the push (`hubspot-` / `beehiiv-newsletter-create-draft`) → **Ready To Publish**. When someone schedules the email in the email tool → **Scheduled** (`expected_publish_at` = the send time). ~10 minutes after that time one check reads the email again; if it went out → **Published** (`published_at` = the send time, `published_date` = its Eastern date, `published_link` = the beehiiv post page, or the HubSpot editor link, `platform_content_id` = the HubSpot email id / beehiiv post id so the stats syncs find it) and the edition shows in the Content tab. Unscheduled back to a draft → back to Ready To Publish. Items someone set by hand (On Hold, Killed, a custom stage) are never touched.
- **Files:** `src/lib/services/newsletter-drafter/send-state.ts` (`classifyHubspot` / `classifyBeehiiv` pure; `syncNewsletterSendState`; `editionsToCheck`), `src/jobs/tasks/newsletter-send-sweep.ts` (both tasks), cron `20 * * * *`. `GET /api/cron/tick?name=newsletter-send-sweep` runs it by hand.
- **States:** HubSpot `state` — `DRAFT` draft, `SCHEDULED*` scheduled for `publishDate`, `PROCESSING` sending, `PUBLISHED*` sent (`PUBLISHED_OR_SCHEDULED` by whether `publishDate` is still ahead). beehiiv — `draft`; `confirmed` with a `publish_date` in the future = scheduled, in the past = sent (the assumption `importBeehiivHowToIssues` already makes; confirm on the first real scheduled post).
- **Cost control:** the sweep only reads editions that have an email and are Ready To Publish within −3…+14 days of their send date, plus Scheduled ones whose check time passed (2-day floor) — a handful of GETs an hour. A scheduled edition is NOT polled: `syncNewsletterSendState` enqueues ONE `newsletter-send-check` (jobKey `newsletter-send-check:<draftId>`, mode `replace`, so a re-schedule moves it) at send time + 10 min; if it's still not out then, it retries every 10 min for 3 hours, after which only the hourly sweep looks. No AI, no stats, no new HubSpot scope (the service key still has only `content`) and no new beehiiv allowlist entry (the single-email / single-post reads were already allowed).
- **Not matched to social posts:** Scheduled newsletters are skipped by `schedule-reconcile-sweep` / `schedule-nodate-sweep` (`notNewsletter`, `schedule-reconcile/scope.ts`) — no account sync, no paid matcher, no needs-attention banner. They still list under the Scheduled tab's "waiting".
- **Not done (held, Sam checking with the team):** opens / clicks / any send statistics, and `scheduleVelocitySnapshots` (nothing to count).

### Newsletter model override (2026-10-21)

- `NEWSLETTER_MODEL_OVERRIDE` (Heroku config) beats every format's model for draft + section runs (`newsletterModel()` in `agent.ts`; order: override → format's `model` → Opus 5.5). Set to `claude-sonnet-5-5` on 2026-10-21 while features are tested (story picks matter, copy quality less so); `heroku config:unset NEWSLETTER_MODEL_OVERRIDE` returns to Opus. Each draft's `model` column records what wrote it.

### Starting + cancelling paid newsletter runs (2026-10-21)

- **Nothing drafts on open.** Opening an undrafted slot shows "Draft this issue" (with a heads-up when the send date is more than 7 days out: its stories mostly aren't published yet). Only that button, Redraft, Try again, Regenerate and Find new story start a paid run.
- **Start delay:** `newsletter-draft` and `newsletter-section-regenerate` are enqueued with `runAt = now + NEWSLETTER_START_DELAY_MS` (10s, `format-config.ts`). The editor counts it down ("Starting in 8s… Cancel now and nothing runs").
- **Cancel:** `POST /api/newsletter-drafts/[id]/cancel {}` (draft) or `{ section }` (`cancel.ts`). A draft goes back to `ready` if it already had an issue (a cancelled Redraft keeps it), else `idea`; a section leaves `regenerating`. Then `graphile_worker.remove_job(<jobKey>)` drops the queued job (no-op once a worker holds it). Runs already going check before every model call (`shouldStop` in `runLoop`): the draft run only owns the row while it's `drafting` with the `updated_at` it started from (cancel and a new Redraft both move it), and its final write is conditioned on the same, so a cancelled run writes nothing and returns `skipped: cancelled`; a section run checks its key is still in `regenerating`. Cost after the delay = the steps already done.
- **Board:** "This week" (send dates through this Sunday) and "Upcoming", then one-off and past drafts.

### `newsletter-section-regenerate` — rewrite one section of a draft (2026-10-20, flag `newsletterDrafter`)

- **Trigger:** `POST /api/newsletter-drafts/[id]/sections/[key]/regenerate { instruction? }` (draft must be `ready` and the key in its template) appends the key to `regenerating` and enqueues `{ newsletterDraftId, sectionKey, instruction }`, jobKey `newsletter-section:<id>:<key>`, **maxAttempts 1**. The editor polls the draft until the key leaves `regenerating`.
- **Files:** `src/jobs/tasks/newsletter-section-regenerate.ts` → `regenerateDraftSection` (`src/lib/services/newsletter-drafter/section.ts`) → `regenerateSection` (`agent.ts`, same loop + system prompt as the draft, tool `submit_section`; single-video gets the transcript again, roundups get the source tools + the issue's sources list).
- **What it does:** rewrites ONLY that section given the whole current issue, the section's hint and the editor's instruction; splices it into `sections`, recomposes `body_markdown` (`composeIssue`), bumps `revision`. Failure → `error` on the draft (shown in the editor), key cleared.

### Newsletter templates + the editor (2026-10-20)

- **Template:** `formats.newsletter_template` (migration 0122; zod schema `src/lib/newsletter-template.ts`): ordered sections `{key, heading|null, headingLevel, kind: text|sponsor, hint}`; null → `DEFAULT_TEMPLATES` by format name (Sunday Breakfast's six courses, Daily Seinfeld story + pitch, the How-To's intro/article/why/steps/Free Resource/steps continued/use cases/bonus tips). Edited on the format page (`GET|PUT|DELETE /api/formats/[id]/newsletter-template`). With a template, `newsletter-draft` gives the agent the section list and `submit_newsletter` takes `sections[{key, markdown}]` (every key, no unknown keys; the sponsor section may be empty only when Asana supplies it); stored on `newsletter_drafts.sections` with `body_markdown` = `composeIssue(template, sections, sponsor)` (what the HubSpot push sends). Free-form formats keep `body_markdown` + the `[[THE_SPECIAL]]` marker.
- **Look (2026-10-20):** the template also carries `style` (masthead image + link + background, font, text/heading/link/page colors, dividers) and per-section `pillColor` (rounded heading pill, Sunday Breakfast's courses) + `boxColor` (tinted content box, e.g. the sponsor). Starter Story's defaults were read off past issues' HTML (masthead image, #EBECFC masthead, Inter, #616161 text, #197bbd links, course pills #fed7aa / #fae8ff / #fef9c3 / #dcfce7 / #e0f2fe). One style map, `emailCss()` in `newsletter-template.ts`, drives both renderers: `renderEmailHtml` (`newsletter-email-html.ts`, full inline-CSS email HTML for the email push — worker/server-side only, because it uses react-dom/server, which Next forbids in route handlers) and `<EmailPreview>` (`src/components/dashboard/email-preview.tsx`, the browser preview in the format card thumbnail, the template editor and the draft editor).
- **Editor:** `src/components/dashboard/newsletter-editor-dialog.tsx`. `PATCH /api/newsletter-drafts/[id]` accepts `sections` + `revision` (409 on a stale revision, e.g. a regenerate landed) and recomposes the body. How-To slots switch video via `GET|PUT /api/newsletter-drafts/[id]/video` (either channel's last 6 weeks; the slot moves to that channel's format).

### No repeat stories + `newsletter-history-sync` (2026-10-21, flag `newsletterDrafter`)

- **Why:** a video that went out in last Sunday morning's issue fell inside this Sunday's 7-day lookback and could run again. Roundup drafts now never reuse a story run recently in the same newsletter, can fall back to older stories when the window is thin, and the editor shows each section's story and how often it ran ("2× before · last Sep 14").
- **Story keys** (`src/lib/services/newsletter-drafter/usage.ts`): `video:<production_items.id>` (YouTube links resolve via `youtube_id`) and `case:<starterstory.com path>` (footer/landing paths like /explore, /data/… are ignored). Each template section stores `source {kind, key, title, url}` + `tried[]` (keys Find new story already moved away from). The agent doesn't always fill `source` (first prod redraft, 2026-10-21: 0 of 5 courses), so `withInferredSources` fills a missing one from the section's story link matched against the issue's `sources` (a story linked from several sections stays with the longest); applied when the draft is saved, read (`getNewsletterDraft`) and regenerated, so older drafts get chips + Find new story too.
- **Usage** (`loadUsage(group)`, group = the format's schedule group, e.g. Sunday Breakfast + Daily Seinfeld counted separately): Hub & Spoke drafts that went out (`hubspot_status=created`, or `ready` with a past send date) + `newsletter_issue_history`. **Blocked** = ran within `RECENT_BLOCK_DAYS` (21) of the new issue's send date. Older-story backfill (`list_older_videos`, `search_case_studies` agent tools) only offers stories not run in `EVERGREEN_MIN_DAYS` (90). Every source tool result is annotated with `story_key`, `times_run_in_this_newsletter`, `last_run`, `blocked`; `submissionProblem` rejects a blocked story or the same story in two sections (the agent resubmits).
- **Find new story:** `POST /api/newsletter-drafts/[id]/sections/[key]/regenerate { newStory: true }` → `newsletter-section-regenerate` rewrites that section around a different story, excluding blocked keys, the section's current + `tried` stories, and every other section's story (`newStoryExclusions`). Editor: source chip + usage badge + **Find new story** per roundup section; `getNewsletterDraft` returns `sectionUsage`.
- **Suggested lineup (2026-10-21, `story-plan.ts`; settings live on the TEMPLATE):** each roundup template section has an optional `story` (`STORY_KINDS` in `newsletter-template.ts`, edited in Edit template → "Story"): `newest_video` (the window's newest unused videos, dealt in section order, topped up from the last 30 days), `recent_video`, `case_study` (the window's case studies newest first, widened to 14 days when short, else a recent video), `any`, `none`. `buildStoryPlan({ template })` gathers candidates for those settings and `describeStoryPlan` adds a SUGGESTED STORY LINEUP to the first user turn. Sunday Breakfast's default: Orange Juice + Coffee `newest_video`, Eggs / Toast / Pancakes `case_study`. Daily Seinfeld's: `story` = `any` (one video or case study, the sharpest lesson). Section instructions hold only what's special to that section; how every section sounds (and the shared course rules) lives in the Skill, rewritten for both formats 2026-10-21 (old versions kept in the session notes / git history of this doc's change). **A suggestion, not a quota** (Sam: "not a hard rule"); only the no-repeat rule is enforced. Find new story gets `newStoryGuidance` from the section's setting. Division of labour: template Story = where it looks; section instructions + Skill = what it picks and how it writes; code = guarantees (no repeats, never sends, sponsor). **Case studies, lead magnets and web_fetch are Starter Story only** (`brandHasCaseStudies` in `format-config.ts`; `sourceToolsFor(brand)` drops them for other brands, and the editor hides the case-study options). single_video formats (the How-To) have no per-section stories: the editor shows where each issue's one video comes from (`singleVideoSourceNote`). Why: the first live redraft (Oct 25 issue) ran five videos, three from 2025, while that week's Invintory + Trysiteless case studies went unused. A content-API failure just drops the lineup. Each agent turn is logged (`newsletter agent turn N: <tools>`, plus rejected submissions) to the worker log.
- **Editor label:** each story section shows its kind + link, "Published Oct 20" (videos from `production_items`; case studies from `source.publishedAt`, stamped from the lineup) and "Never featured" / "Featured 2× · last Sep 14" (issues on record: HubSpot since late Aug 2026, Klaviyo before).
- **`newsletter-history-sync`** (cron `5 12 * * *`, payload `{ sinceIso? }`, default last 45 days; `src/jobs/tasks/newsletter-history-sync.ts` → `syncNewsletterHistory` in `history.ts`): **read-only** HubSpot list — `listEmailsCreatedAfter` (`GET /marketing/v3/emails?limit&createdAfter&after`, the only new allowlist entry in `hubspot-marketing-email.ts`; the guard's regex accepts nothing else) — keeps PUBLISHED emails in business unit 4057751 named "Starter Story | Newsletter | …" (→ sunday-breakfast) or "Starter Story | Daily | …" (→ daily-seinfeld), skips emails our push created, and stores the story keys from their rich-text links with `sent_date` = publishDate. Also ingests every published Klaviyo-era `production_items` newsletter issue. Upsert by `external_id` (`hubspot:<id>` / `item:<id>`); idempotent. Table `newsletter_issue_history` (migration 0123). One-off backfill: enqueue with `{"sinceIso":"2026-06-01T00:00:00Z"}`.

### `hubspot-newsletter-create-draft` — push a ready newsletter draft into HubSpot portal 53 (2026-10-20, flag `newsletterDrafter`)

- **Trigger:** `POST /api/newsletter-drafts/[id]/hubspot` — refuses (409) unless `status=ready` and no `hubspot_email_id`; marks `hubspot_status=pending` and enqueues `{ newsletterDraftId }`, jobKey `hubspot-newsletter-create-draft:<id>`, **maxAttempts 1**. **A push the worker never finished** (pending > 10 min, `push-state.ts` `stalePush`) reads as failed in the editor with what to do, and the route takes a retry instead of answering "pending" forever (same for `beehiiv-newsletter-create-draft`). **A failure after the clone** (GET / build / PATCH) names the half-filled copy's edit URL in `hubspot_error` so it gets deleted rather than joined by a second one (2026-10-26).
- **Files:** `src/jobs/tasks/hubspot-newsletter-create-draft.ts`, client `src/lib/hubspot-marketing-email.ts`, the email renderer `src/lib/newsletter-email-html.ts` (`marked` with a renderer that emits only inline-styled, table-based tags; raw HTML in the Markdown is shown as text; pure and isomorphic — the editor's canvas, the exact preview, the format page thumbnail and this push all call it).
- **What it does (reworked 2026-10-23 — the whole email is designed in Hub & Spoke):** no-op if `hubspot_email_id` is set. Needs the format's newsletter template to carry a `hubspot` mapping (`templateEmailId` + `emailName`; the per-section `blocks` map is retired and ignored). The task renders the ENTIRE email with `renderEmailBody` (masthead from the template's `style`, each section's heading — colored pill or plain — and content, tinted boxes, `linkButtons` CTAs as bulletproof buttons, picked screenshots as public S3 links, unpicked placeholders left out, empty sections skipped; 600px fluid tables, inline CSS, system font stack — what Gmail/Outlook/Apple Mail/phones render reliably), then `POST /marketing/v3/emails/clone` of the template email, `GET` the copy (refuses if the id equals the template's), `buildHtmlEmailContent` cuts the copy's drag-and-drop layout (`content.flexAreas.main.sections`) down to TWO sections — the template's first rich-text block's slot, now the **"Hub & Spoke email" custom module** (id `225688073104`, `HUBSPOT_EMAIL_HTML_MODULE_ID`) holding the rendered email with HubSpot's module padding turned off, and the template's footer block (with any divider in its column) — and sends only those widgets plus `preview_text`, and `PATCH` sets name + subject + `content` (flexAreas + widgets). Every other widget of the template (its masthead, course labels, old rich text) is dropped with its section, so nothing shows twice; the template email only supplies sender, lists, subscription type and the footer. Verified live 2026-10-23 on a throwaway clone: PATCH 200, the HTML read back byte-identical, and a clone of the patched email shows the two-section layout (a GET right after the PATCH reads `flexAreas` back as `{main: {}}` — a read quirk, not the stored layout). The name follows the mapping's `emailName` pattern (`hubspotEmailName`; tokens {brand} {Month} {Mon} {D} from the send date): Sunday Breakfast "Starter Story | Newsletter | October 25", Daily Seinfeld "Starter Story | Daily | Oct. 15". The template email must not be deleted (every push copies it; renaming or moving it is fine — it's referenced by id). Writes `hubspot_email_id`, `hubspot_email_url` (`app.hubspot.com/email/20627419/edit/<id>/content`), `hubspot_status=created`. After the PATCH it `GET`s the copy and fails (naming the copy) unless the module's HTML reads back byte-identical (`emailModuleHtml`). **Why a custom module, not rich text (2026-10-27):** HubSpot's editor re-sanitizes a `@hubspot/rich_text` block whenever anyone opens the email and autosaves it — every `<table>` and `<img>` gone (masthead, cards, Read Time label), so the test send went out unstyled (drafts 225543005016, 225667625797; Gus's Loom). The module (Design Manager → `Hub and Spoke/Hub and Spoke email.module`, written by `scripts/hubspot-email-module.mjs` via the CMS source-code API, idempotent) is one plain-text field `html` printed with `{{ module.html|safe }}`, which the editor never rewrites; it's hidden from the editor's module picker. Don't delete or rename its `html` field — every pushed email references it. **Never publishes, schedules or sends.** Edits after the push are made in the editor and sent with **Update in HubSpot** (`hubspot-newsletter-update-draft`, below) while the email is still a draft there.
- **Before 2026-10-23 (reworked 2026-10-21):** no-op if `hubspot_email_id` is set. Needs the format's newsletter template to carry a `hubspot` mapping (`templateEmailId` + `blocks: { sectionKey → HubSpot rich-text widget id }`, `src/lib/newsletter-template.ts`; Sunday Breakfast's default maps to `[TEMPLATE] Sunday Breakfast – Hub & Spoke (do not send)` = email **225070550319** in account 20627419, a copy of the Oct 11 issue; the sign-off shares the Pancakes block. Daily Seinfeld (2026-10-21) maps to `[TEMPLATE] Daily Seinfeld – Hub & Spoke (do not send)` = **225078360688** (a copy of the Oct 15 issue) with four sections: `read_time` → the "Read Time" **label module** (filled with plain text via `label_text`), `hook`, `story`, `pitch` → its three rich-text blocks; the mid-email image block is left as the template has it. The How-To has none yet → "no HubSpot template email set up yet"). `blockMarkdown` builds each block's Markdown (sections in template order; the sponsor block uses the promo copy), each is converted with `markdownToEmailHtml` (plain tags, so HubSpot's own module styles apply). Then `POST /marketing/v3/emails/clone` of the template email, `GET` the copy (refuses if the id equals the template's), `buildWidgets` swaps only the mapped blocks' HTML + the `preview_text` widget's value and sends **every** widget back (so a PATCH can't drop one; a missing or non-rich-text mapped block throws), and `PATCH` sets name + subject + `content.widgets`. The name follows the team's hand-built convention via the mapping's `emailName` pattern (`hubspotEmailName`; tokens {brand} {Month} {Mon} {D} from the send date): Sunday Breakfast "Starter Story | Newsletter | October 25", Daily Seinfeld "Starter Story | Daily | Oct. 15". The template email must not be deleted (every push copies it; renaming or moving it to a folder is fine — it's referenced by id). Masthead, course labels, dividers and footer stay exactly as in the template email. Writes `hubspot_email_id`, `hubspot_email_url` (`app.hubspot.com/email/20627419/edit/<id>/content`), `hubspot_status=created`. **Never publishes, schedules or sends.** Verified against the real account 2026-10-21 (clone → DRAFT with identical widget ids; PATCH name round-trip).
- **Env:** `HUBSPOT_PORTAL_53_ACCESS_TOKEN` — service key for account **20627419** (the name predates finding the right account) with the **`content` scope ONLY**. HubSpot's Marketing Email API rejected a `marketing-email` key with `MISSING_SCOPES — one of marketing.email.read / marketing.email.write / content`; service keys only offer `content`. `HUBSPOT_NEWSLETTER_TEMPLATE_EMAILS` is no longer used (the template email lives on the format's template).
- **Failure:** NOT re-thrown (a HubSpot 4xx won't fix itself, and a retry after a successful clone would leave a second email): writes `hubspot_status=failed` + `hubspot_error`; the page shows it and the button stays available.

### `hubspot-newsletter-update-draft` — "Update in HubSpot": refill a pushed draft email (2026-10-27, flag `newsletterDrafter`)

- **Why:** Pat (2026-10-27): after the push "there's really no way to update it in HubSpot… I want to make a quick change, I want to update it in HubSpot" — but only "until the actual email is sent". The body lives in the Hub & Spoke email module (a code field nobody should hand-edit), so a quick fix is made in the editor and re-pushed.
- **Trigger:** `POST /api/newsletter-drafts/[id]/hubspot/update` `{ force?: boolean }` (the editor's **Update in HubSpot** button next to **Open in HubSpot**, also in ⋯; it saves first). 409 unless `status=ready` and `hubspot_email_id` is set; marks `hubspot_status=pending`, enqueues `{ newsletterDraftId, force }`, jobKey `hubspot-newsletter-update-draft:<id>`, **maxAttempts 1**. A pending update the worker never finished reads as failed (`stalePush`) like the create.
- **Files:** `src/jobs/tasks/hubspot-newsletter-update-draft.ts`; both HubSpot tasks render through `loadHubspotPush` (`src/lib/services/newsletter-drafter/hubspot-push.ts`: draft + format, pending screenshots resolved, `renderEmailBody`, the words via `htmlToText`); client `updateDraftEmail` in `src/lib/hubspot-marketing-email.ts`.
- **What it does:** `GET` the email — its HubSpot `state` must be exactly `DRAFT` (SCHEDULED, PROCESSING, PUBLISHED*, an A/B variant… are refused with the state, before anything is written; verified live on a sent email 2026-10-27); unless `force`, refused when **edited by hand in HubSpot** since the last push (`handEditedInHubspot`: the words of the module's HTML must equal `newsletter_drafts.hubspot_pushed_text`, written by both tasks, migration 0137; emails pushed before that column have no words and pass). Then `GET` the template email, `buildHtmlEmailContent` (the layout is rebuilt from the template — a pushed email's own `flexAreas` reads back `{main: {}}` — which also moves an email pushed before the module into it) and `PATCH` `{ subject, content }` — body, subject and preview text become what the editor shows; the email's name, sender, lists and send settings stay. Read back: the module must hold the HTML byte for byte and the state must still be `DRAFT`. Writes `hubspot_status=updated` + `hubspot_pushed_text`. The editor shows "draft in HubSpot (updated)"; a refusal shows in the red push banner, with **Replace anyway** (`force: true`) for a hand-edited email. "In HubSpot" checks key off `hubspot_email_id`, not `hubspot_status = 'created'` (story usage, `usage.ts`), since an update moves the status on. **Never publishes, schedules or sends.**
- **Failure:** NOT re-thrown (the editor shows the reason; the next click runs it again): `hubspot_status=failed` + `hubspot_error`.

### `newsletter-template-learn` — a newsletter template learned from the format's past issues (2026-10-23, flag `newsletterDrafter`)

- **Why:** Pat (2026-10-23): the drafter shouldn't be "so deterministic about each section"; it should be "smart enough to build templates based on past newsletter issues we sent under that format". The template is learned from the issues that actually went out; the drafter then gets each section's past renderings as examples (below) and the learned style notes in its system prompt.
- **Trigger:** `POST /api/formats/[id]/newsletter-template/learn` (format page → **Learn from past issues**; a locked template needs `newsletterTemplateAdmin`) inserts a `newsletter_template_proposals` row (`pending`, migration 0131) and enqueues `{ proposalId }`, jobKey `newsletter-template-learn:<id>`, maxAttempts 1. `GET …/learn` → the latest proposal (the page polls every 4s while pending); `DELETE …/learn` discards it.
- **Files:** `src/jobs/tasks/newsletter-template-learn.ts` → `learnTemplate` (`src/lib/services/newsletter-drafter/learn.ts`; `applyProposal` + `buildLearnPrompt` pure, unit-tested).
- **What it does:** reads up to 12 of the format's most recent published issues (`getPastIssues` with `limit: 12, charBudget: 12k`, **every layout** — the learner's job is to find the layout — so the Klaviyo era counts until the HubSpot import below brings newer ones), fails with a readable reason under 2, then ONE Opus 5.5 call (adaptive thinking, effort high, forced tool `propose_template`, one retry with the validation error fed back): the recurring sections in order, named as the issues name them, which are optional, each one's instructions written from what the issues actually do, where each looks for its story, `style_notes` (250–600 words: voice, rhythm, openings/closings, subject-line habits with real examples, what varies) and a `rationale` for the reviewer. `applyProposal` lays it over the current template: a section with the same key or heading keeps its key, pill/box colors, look, screenshots/thumbnail/bullets settings; new sections get defaults; the current sponsor slot is kept when the proposal forgot it; at most one sponsor; `style`, `hubspot`, `beehiiv`, `locked` unchanged; `styleNotes`, `learnedAt`, `learnedFrom` set. Stored as `proposal` (validated) + `rationale` + `issueCount`. **Nothing is applied automatically:** the format page shows **Review learned template** → the template editor opens on the proposal with a banner; **Save as the template** = the usual `PUT …/newsletter-template` (same rules), then the proposal row is deleted.
- **Failure:** the row ends `failed` with the reason (the page shows it with Dismiss); nothing else changes.

### `newsletter-review` — the editor's AI review of a draft (2026-10-23, flag `newsletterDrafter`)

- **Trigger:** `POST /api/newsletter-drafts/[id]/review` (editor header → **AI review**; the editor saves first) sets `newsletter_drafts.review = { status: "running", revision }` (column added in migration 0131) and enqueues `{ newsletterDraftId }`, jobKey `newsletter-review:<id>`, maxAttempts 1; the editor polls the draft while running. `PATCH …/review { findingId, state: applied | dismissed }` marks a finding; `{ clear: true }` drops the review.
- **Files:** `src/jobs/tasks/newsletter-review.ts` → `reviewDraft` (`src/lib/services/newsletter-drafter/review.ts`; `buildReviewPrompt` pure).
- **What it does:** one Opus 5.5 call (forced tool `submit_review`) over the composed issue, the subject options and preview text, the Skill, the template's `styleNotes`, the 3 most recent past issues (6k chars each) and the editor's notes → a 2–4 sentence summary and ≤10 findings `{ sectionKey | null, severity: fix | consider, note, instruction | null }`, each tied to a template section with the rewrite instruction that fixes it. Stored on `review` (`done`, with the draft `revision` it read — the editor says "from an earlier version" once the draft moves on). In the editor's review panel **Apply** = mark applied + `…/sections/[key]/regenerate` with that instruction (the usual section rewrite); **Dismiss** marks it; **Again** re-runs on the current issue.
- **Failure:** `review.status = failed` + `error`; shown in the panel.

### `newsletter-revise` — the editor's whole-email Revise (2026-10-27, flag `newsletterDrafter`)

- **Trigger:** `POST /api/newsletter-drafts/[id]/revise { note }` (editor header → **Revise**, next to Preview; the editor saves first). `startRevision` puts every revisable section (the template's text sections — never the sponsor section, which the Ad panel owns) into `regenerating`, so the editor shows them all working, then enqueues `{ newsletterDraftId, note }`, jobKey `newsletter-revise:<id>`, maxAttempts 1, `runAt = now + NEWSLETTER_START_DELAY_MS`.
- **Files:** `src/jobs/tasks/newsletter-revise.ts` → `reviseDraft` (`src/lib/services/newsletter-drafter/revise.ts`; `planRevision`, `revisionEdits`, `sectionInstruction` pure-ish/unit-tested).
- **What it does:** one Sonnet 5.5 call (forced tool `submit_revision_plan`) over the note, the angle and the sections → a rewrite instruction for each section the note touches. Untouched sections leave `regenerating`; each touched one is `helpers.addJob("newsletter-section-regenerate", { instruction })` (same jobKey as a section's own Revise) with its instruction plus the whole note for context. A section the editor cancelled while the plan ran is skipped.
- **Failure:** a failed plan releases every section it held and sets the draft's `error` ("Revise failed: …"); a plan that touches nothing says so in `error`. Idempotent enough to retry by hand: a second Revise just re-plans.

### Subject ideas, section presets, "like a past issue" (2026-10-23, request path — no worker task)

- **`POST /api/newsletter-drafts/[id]/subjects`** (`suggestSubjectLines`, `src/lib/services/newsletter-drafter/subjects.ts`): one Sonnet 5.5 call (forced tool `suggest_subjects`, fail-soft `{ ok: false, failure }`) with the newsletter's last 30 subject lines (`pastSubjects`: `newsletter_issue_history` + published `production_items` of the format) and the composed issue → six subject + preview-text pairs from different angles, deduped against the options and the past; appended to `subject_options` (≤24, revision +1). Editor: **More ideas** next to Subject (new chips are dashed; hover shows the angle and preview text).
- **`GET /api/newsletter-drafts/[id]/examples?section=<key>`** (`sectionExamplesFor`, `exemplars.ts`): up to 8 past renderings of that template section (issue subject + date + text). Editor: **Like a past issue** under a section → pick one → Regenerate with "write it the way this past issue did this section" + the text (the regenerate route's `instruction` limit is 8 000 chars for this).
- **Rewrite presets** (`REWRITE_PRESETS` in `newsletter-editor-dialog.tsx`): Shorter / Punchier / More personal / Add a number / Simpler — each is a fixed instruction to the normal section Regenerate.

### Drafting progress bar (2026-10-23)

- `newsletter_drafts.progress` (jsonb, migration 0132): `{ phase: starting | gathering | reading | writing | reviewing, turn, detail, startedAt, at }`. `runNewsletterDraft` writes `starting` before loading, then `runLoop` calls `onProgress` after every model turn with `phaseFor(tools called, reviewing)` (agent.ts, pure: list tools → gathering, transcripts / web_fetch → reading "Reading 2 transcripts and 1 page", no tools → writing, a submit → reviewing). Writes only while the run still owns the row; cleared (`null`) when the draft lands or fails. The editor's drafting screen polls the draft (4s) and draws a step bar (Finding stories → Reading sources → Writing → Reviewing; no "Finding stories" for one-video formats) with the detail line and elapsed time; `draftProgress` (`src/lib/estimated-progress.ts`, pure) sets the bar from the phase and eases it within the phase without passing the next one.

### Reading a case study in full: `read_case_study` (2026-10-23)

- The drafter (and section rewrites, and Find new story with a picked case study) reads a starterstory.com case study with the `read_case_study` tool instead of `web_fetch`: `getCaseStudy(url)` (`sources.ts`, starterstory.com only, 15s) fetches the page and `extractCaseStudyText` keeps its `<article>` — the whole interview / breakdown and the data panel (revenue, founders, employees, start date, costs, margins, growth channels, tools) — dropping scripts, the related-stories rail and the "premium members" note (the full text is in the page either way), ≤60k chars. `search_case_studies` (agent) and the editor's story search ask the content API across all editorial types (`all: true`) and keep only case-study types (`CASE_STUDY_TYPES`: story — interviews and written-only case studies —, follow_up, starter, breakdown; never blog posts, roundups, guides, idea / tool / name pages or database items), and that API matches business names as well as titles (Starter Story 3edaa5a80), so written-only case studies are found and read. `web_fetch` stays for other starterstory.com pages.

### Find new story: picked by the editor (2026-10-23)

- `POST …/sections/[key]/regenerate { story: { kind, key, title, url, productionItemId } }` → `newsletter-section-regenerate` with `story` → `regenerateDraftSection(…, { story })` → `regenerateSection` with `pinnedStory`: the turn says to rewrite the section around exactly that story (read it with get_video_transcript / web_fetch first) and a submission whose source isn't that key is rejected. The old screenshots of the section are dropped and the previous story goes to `tried`, as with Find new story. The picker reads `GET /api/newsletter-drafts/[id]/stories?q=` (`story-search.ts`, read-only).
- A draft's own design: `newsletter_drafts.layout` (migration 0133) overrides the template's layout for that issue (`layoutFor(template, override)`; the push, test email and preview pass it).

### Designed templates: the email layout (2026-10-23)

- `renderEmailBody` (the HubSpot push) and the canvas render `layoutFor(template)` (`src/lib/newsletter-layout.ts`): the template's `layout` document (masthead image, headings with an optional `pill` color, `callout` boxes, dividers, fixed text, buttons) with each `slot` filled by that section's drafted Markdown; `pruneForSend` leaves out an empty slot together with the heading right above it, a box left with only a heading, and stacked / edge dividers. Templates without a saved layout get one from their sections' pre-2026-10-23 look fields (`layoutFromSections`: masthead from `style`, dividers, pill headings, the sponsor in a box), so existing emails render unchanged; a section with no slot in a saved layout is appended at the end. Saving a template runs `withLayout`: sections in slot order, new slots get defaults, removed slots drop their section, each section's `heading` is read from the heading above its slot (what the drafter and the past-issue examples use).

### A roundup about one piece of pillar content (2026-10-23)

- `POST /api/newsletter-drafts { formatId, sourceItemId }` on a **roundup** format accepts one of the brand's `youtube_long` items with a transcript (else 400 "That isn't one of this brand's videos" / "That video has no transcript yet") and sets `source_item_id` + `source_pinned`. `runNewsletterDraft` (and the section Regenerate) load it with `loadSourceVideo` as `pillar`: `describePillar` puts the video + timestamped transcript in the first turn ("every story section draws on this video"), no story plan is built, the pillar is exempt from the no-repeat block and may be the source of several sections (`submissionProblem(…, pillarKey)`), and it leads the stored `sources`. The tools stay available for supporting material.

### Before you send: checks, proofread, test email; editor toolbar (2026-10-23, request path — no worker task)

- **`POST /api/newsletter-drafts/[id]/checks`** (`src/lib/services/newsletter-drafter/checks.ts`, no AI): `findIssues` (pure, unit-tested) — empty required sections (optional ones pass), placeholder text left (`[PLACEHOLDER`, `(#)`, TODO/TK, lorem), screenshot spots without an image, empty/example links, a sponsor slot on form-field copy, subject missing / over 60 chars, preview text missing — then `checkLinks`: every unique link and image in the sections fetched (HEAD, GET on 405/403/404; 6s each, 5 at a time, first 25) and reported when it returns ≥400, is unreachable, or an image URL doesn't serve an image. Editor: **Before you send → Checks** (side panel; a finding with a section selects it).
- **`POST …/proofread`** (`proofread.ts`): one Sonnet 5.5 call (forced tool `submit_fixes`, fail-soft) over the sections → exact `find → replace` fixes for typos, grammar, doubled words, broken Markdown, inconsistent names/numbers — never a rewrite, and the style notes are passed as "leave this alone". `applicableFixes` keeps only fixes whose `find` occurs exactly once in its section; the editor applies them to its own text (`applyFixes`, pure) and autosaves. Editor: **Proofread** → list with Apply / Apply all.
- **`POST …/test-email`** → `sendNewsletterTestEmail` (`src/lib/email.ts`, HubSpot transactional SMTP, like the scorecard): the exact `renderEmailHtml` document (personalization as samples, screenshots as preview links, a grey "test send" footer line) to **the signed-in user's own email only** — the route takes no recipient, so a test can never reach anyone else. Subject `[TEST] …`. Editor: **Send test to me**.
- **Toolbar** (`editable-section.tsx` → `Toolbar`, helpers `wrapLink` / `prefixLines` / `insertBlock` in `markdown-format.ts`, unit-tested): Bold, Italic, Link (inline URL field), Heading, bulleted / numbered list, Quote, **Button**, **Image spot** (inserts a screenshot placeholder → click it in the email to upload or pick a frame), Divider, **First name**. The renderer (`newsletter-email-html.ts`) draws `[button: Text](url)` as a button in any section (`BUTTON_PREFIX`), and `{{first_name}}` as a sample ("Pat") on the canvas / preview / test email and as HubL `{{ contact.firstname|default('there') }}` in the push (`applyPersonalization`, swapped after Markdown escaping). The editor header shows words + read time; **Notes for the drafter** is editable in the side panel (saved with the draft; Regenerate / Redraft read it).

### Past issues as examples, per section (2026-10-23)

- `getPastIssues` feeds the drafter the format's recent published issues whole (system prompt, cached). New: `sectionExamples(issues, template)` (`src/lib/services/newsletter-drafter/exemplars.ts`, pure, unit-tested) cuts each issue at the template's headings (`splitIssueSections`: a line that is the heading, `#`/emoji noise tolerated; the text before the first heading is the intro's) and gives `describeTemplate` up to 2 examples per section next to its instructions, under `TEMPLATE_FRAMING` ("the instructions say what goes there; the examples show how it reads; vary length and rhythm the way the past issues do; OPTIONAL sections may be empty"). The section Regenerate gets up to 3 for its section ("HOW THIS SECTION HAS READ IN PAST ISSUES"), loading the past issues itself (`section.ts`). A section's new `optional` template setting is accepted empty by `submissionProblem`. The template's `styleNotes` (learned or hand-written, Edit template → Whole template) go into the system prompt as "HOW THIS NEWSLETTER READS".
- **HubSpot issue stats (2026-10-27, `src/lib/services/newsletter-drafter/hubspot-stats.ts`):** `newsletter-history-sync` also refreshes every published Starter Story `newsletter` item since `since` (default 45 days) whose `platform_content_id` is a numeric HubSpot email id — one read-only `GET /marketing/v3/emails/{id}?includeStats=true` each (new allowlist entry) → `views` = unique opens, `clicks` = unique clicks, `newsletter_recipients` = delivered, `last_performance_sync_at` stamped (an email with no stats yet keeps its numbers and gets `last_performance_sync_error`). The content page's **Sync metrics** (`refreshItemMetrics`) takes the same path for these items (0 SC credits). Klaviyo-era items (alphanumeric ids) and beehiiv issues are untouched. Idempotent.
- **HubSpot issues become content items (`importHubspotIssues` in `history.ts`, run by `newsletter-history-sync`):** published Starter Story emails named "Starter Story | Newsletter | …" / "| Daily | …" (business unit 4057751) → published `newsletter` `production_items` in the group's format (`created_via` `sync:hubspot`, `platform_content_id` = the email id, `newsletter_body_html` + `content_body` from `emailContent`: the drag-and-drop layout read in order, label modules → `<h2>` headings, rich text as-is; pure, unit-tested), one read-only `GET /marketing/v3/emails/{id}` per email not imported yet. An email our own push created fills in its draft's queue item instead. So the drafter's examples are the issues actually sent, not the Klaviyo era (last synced before HubSpot). Backfill: enqueue `newsletter-history-sync` with `{ sinceIso: "2026-08-01T00:00:00Z" }` once after deploy (the daily run looks back 45 days).

### beehiiv (Futurepedia) — read-only client (2026-10-21)

- `src/lib/beehiiv.ts`, key `BEEHIIV_API_KEY` (Heroku config; beehiiv keys can't be scoped and this one covers every publication in the workspace). **Allowlist** (`assertAllowedBeehiivCall`, path + every query param checked): list publications; create ONE draft post in Futurepedia (body checked by `assertSafeDraftCreate`); the Futurepedia publication's (`pub_535435b5…`) posts, one post, post templates, one template, and the Skill Leap members segment's details. Everything else is refused before a request is sent: any write (create / update / delete / publish), subscribers, segment members/results, other publications, `stats` on lists or templates. `stats` IS allowed on the single-post read (2026-10-30: a sent edition's aggregate opens/clicks — counts only, never who) and nowhere else. Used by `newsletter-history-sync` and `beehiiv-newsletter-create-draft` (below). No update/delete endpoint is allowed.

### `clip-section-stitch` — stitch lines for a section from before section-v2 (2026-11-06, clip-stitch M3, flag `clipEditor`)

- **Why:** section-v2 (M1) only suggests "Lines to stitch in" for sections detected after it shipped, so every idea already in the queue showed none (1 of ~2,000 sections had any on 11-05).
- **Trigger:** the clip editor session carries `stitchPending` (`needsStitchSuggest`, `src/lib/clip-stitch.ts`: live section, `prompt_version` < 2, `supporting_moments` NULL). The editor then `POST /api/clip-ideas/[id]/editor/stitch` (brand-edit guarded) once, which enqueues with jobKey `clip-section-stitch:<sectionId>`, maxAttempts 3, and polls `GET` on the same route every 4 s for up to 2 min. Nothing shows while it looks; the strip appears when lines land.
- **Files:** `src/jobs/tasks/clip-section-stitch.ts` → `suggestStitchForSection` (`src/lib/services/clip-stitch-suggest.ts`) → `suggestSupportingQuotes` (`src/lib/clip-stitch-agent.ts`, Haiku 5.5, one pinned tool, the v2 picker's stitch rules, transcript capped at 200K chars) → `locateSupportingMoments`.
- **What it does:** one Haiku call per section (~$0.01–0.05 depending on transcript length), located/cue-aligned like M1, written only while the column is still NULL. **Stores `[]` when there are none** (or the pillar has no transcript), so a section is asked at most once.
- **Failure:** an API error throws (graphile retries, 3 attempts); a reply without the tool call stores `[]`.

### `design-style-extract` — a published cover read into a cover STYLE (2026-10-14, flag `designEditor`)

- **Why:** Pat (2026-10-14): the AI drafting a cover from scratch is "not deterministic enough"; what he wants is a gallery of the covers we've already posted, and "click one and it recreates that in the editor". So a style is read ONCE into a fixed template (deterministic from then on) and applying it is only the per-post text fill.
- **Trigger:** `ensureCoverStyle` (`src/lib/services/design-editor/cover-styles.ts`) from `POST /api/design/styles { productionItemId }` — the editor's Cover styles panel on the first click of a cover (a failed row is reset to pending and re-queued, and so is a done row whose `reader_version` is below `COVER_STYLE_READER_VERSION` — a better reader reaches old styles once, on their next click; v2 2026-10-15 added arrows). jobKey `design-style-extract:<styleId>`, default queue, maxAttempts 2. The panel polls `GET /api/design/styles/[styleId]` every 2s (202 pending / 200 done / 422 failed with the reason; gives up after 3 min with a message).
- **Files:** `src/jobs/tasks/design-style-extract.ts` → `extractCoverStyle`; the gallery `listCoverStyles` (`GET /api/design/styles?brand=&format=`: published `instagram_post` items with an image at `production_item_media.index = 0`, this format first, best first, ≤48 per format, presigned thumbnails); `applyCoverStyle` (`POST /api/production-items/[id]/design/style`, in the request) → `buildCoverFromTemplate` in `hero.ts` (shared with the hero cover). Table `design_cover_styles` (one row per source post: status pending | done | failed, `doc` = the one-page template, `summary` for the tooltip, `error`). Dev loop: `scripts/design-style-preview.ts <publishedItemId> <outDir> [photo] [cutout] [--force]` extracts in-process and rasterizes next to the original.
- **What it does:** downloads the cover (≤5 MB), tells Opus 5.5 the real pixel size (and overrides `pageWidth/pageHeight` with it — a misread size used to squash 6:5 archives), one vision call with the PDF importer's `build_template` tool (`src/lib/design-editor/pdf-import.ts`, extended with `statCard`, `cutout` / `screen` / `wordmark` picture slots and `rotation`): every per-post text becomes an `ai` slot whose sample is the original copy, the founder photo / cutout / screen slots stay placeholders, the brand wordmark is our asset. `normalizeImportedTemplate` scales onto the nearest canvas (type by the larger stretch). One retry on an invalid result; a page with no `ai` slot is a failure (nothing to fill). ~12–17s per cover.
- **Apply (no job):** the style doc is `resizeCanvas`'d to the open post's canvas and filled like the hero cover (keep the current headline unless the AI bar says otherwise); the editor swaps page 1 (⌘Z undoes) and makes the cutout in the browser when the style has a cutout slot and the library has none.
- **Failure:** `last_error` on the job; the row ends `failed` with the reason → the tile shows "Retry" and the next click re-queues it.

### `design-frames` — a source video's photo library (2026-09-18, reworked 2026-09-20; flag `designEditor`)
- **Status:** behind the per-user `designEditor` flag (Pat only).
- **Trigger:** `requestAutoFrames(sourceItemId)` (`src/lib/services/design-editor/frames.ts`) from `findOrCreateDesignItem` (the Repurposed-queue click) and every design session load — jobKey `design-frames:auto:<sourceId>` (`preserve_run_at`), no-op once auto frames exist; `{ force: true }` (the editor's "try again") re-runs it. `requestFrameAt` (the editor's "Use this frame" scrubber, `POST /api/production-items/[id]/design/frames { atSec }`) enqueues `design-frames:at:<sourceId>:<sec>`. `requestFramesAt(sourceId, secs)` (newsletter screenshots, 2026-10-22) upserts pending rows and enqueues ONE job `{ atSecs }` for the secs not already done — jobKey `design-frames:batch:<sourceId>:<first>-<last>:<n>` — so the task downloads the source once and grabs them all (no ranking; a sec with no media is marked failed).
- **Files:** `src/jobs/tasks/design-frames.ts`, `src/lib/services/design-editor/frames.ts`, `src/lib/design-editor/frame-times.ts` (pure: where to sample), `src/lib/services/ffmpeg-process.ts` (download + spawn/probe), `buildFrameGrabArgs` in `src/lib/design-editor/design-ffmpeg.ts`.
- **Keyed by the SOURCE video** (`design_frames.production_item_id` = the pillar; migration 0109 remapped earlier rows), so every post made from a video shares its library and its picks. The design item's frames route resolves the source itself.
- **What it does:** downloads the source to the dyno (see the ffmpeg note below), probes duration (falls back to the transcript's last word), picks 12 timestamps — **where the guest is talking** when the transcript is diarized (`frameTimes`: the founder's ≥8s stretches of speech, marks spread along them, inset from the cuts; even spacing otherwise), grabs each scaled to 1080 wide → S3 `<prefix>/<sourceId>/<uuid>-design-frame-<sec>.jpg` → one `design_frames` row per frame (`pending` → `done|failed`). Then **Haiku 5.5 ranks the 3 best founder shots** (forced tool `rank_cover_frames`; prefers the guest over the host, face sharp/lit, no burned-in graphics) → `rank` 1..3, `is_pick` = rank 1 (the cover); fails soft to middle frames. Measured locally: 12 frames + ranking in ~6s after the download.
- **ffmpeg on the dyno reads LOCAL FILES ONLY (2026-09-19):** the worker's static ffmpeg (2018 build) segfaults on any `-i https://…` — verified on a one-off dyno, SIGSEGV in ~150 ms with or without `-reconnect` — while local builds range-read https fine, which is how it went unnoticed (the first prod `design-frames` failed "couldn't read the source video's duration"; `clip-render` survived only via its download fallback). `downloadToFile` in `ffmpeg-process.ts` is used by `design-frames` and by `design-render` for video pages (one download per distinct source per render). A 130 MB source downloads in seconds from S3 on the dyno.
- **What it never does:** touch the design document. The editor polls `GET …/design/frames` while `pending` and puts the pick into the cover's photo slot itself (`applyPhotoPick`); a session load does the same server-side. **Fallback (2026-09-20):** when nothing more is coming and there is no pick (the job failed, or the video isn't archived), the cover gets the **YouTube thumbnail** (from `youtube_id`/`youtube_url`, `youtubeThumbnailFor` in `assets.ts`) — text baked in, but a real photo beats an empty slide. While the filmstrip is still being made the slot stays empty for a few seconds instead.
- **Native resolution (2026-09-21):** frames keep the source's width up to `FRAME_MAX_WIDTH` (2160; a 1080p source gives a 1920-wide still, never upscaled) as near-lossless JPEG (`-q:v 2`) — they get placed full-bleed and zoomed, so the old 1080-wide q3 grab was visibly soft. Existing libraries stay as grabbed until "try again" re-runs them.
- **Story stills (2026-09-21):** the same library feeds `frame` slots — a different still per slide, in `storyFrames` order (rank 2, 3, then the filmstrip by time; the cover pick left out). The session (`session.ts`) passes them into `fillTemplate` at draft time and re-applies them with the cover pick (`applyPhotoPick`) when the library lands after the draft; the editor does the same as it polls.
- **Queue:** `media-heavy` (serial with clip/design renders), `maxAttempts: 2`.

### `design-template-import` — a format template from an uploaded PDF (2026-10-06, flag `designEditor`)
- **Status:** behind the per-user `designEditor` flag, like the rest of the design editor.
- **Trigger:** `POST /api/formats/[id]/design-template/import` (multipart PDF ≤ 20 MB, `%PDF-` magic checked) stores the file in S3, inserts a `design_template_imports` row (`pending`) and enqueues `{ importId }` with `maxAttempts: 2`. The format page polls `GET …/design-template/import/[importId]` every 2.5s; a row still `pending` after 10 min is reported failed.
- **Files:** `src/jobs/tasks/design-template-import.ts`, `src/lib/services/design-editor/pdf-import.ts` (Claude call, row updates), `src/lib/design-editor/pdf-import.ts` (pure: the `build_template` tool schema + `normalizeImportedTemplate` — nearest canvas size, boxes/font sizes scaled from PDF units, unknown fonts/colours/slots → safe defaults; unit-tested).
- **What it does:** downloads the PDF, sends it to **Opus 5.5** (PDF document block, adaptive thinking, effort high, streamed) with what the editor can draw, the format's Skill and up to 8 of its best Published posts (`loadExemplars`, the same ones the post fill uses — tag published posts with the format and imports + drafts both learn its voice). One retry with the error fed back if the call fails or the result doesn't validate; then `done` (doc + the model's "couldn't reproduce" note) or `failed`. Paid: roughly $0.10–0.50 per import.
- **What it never does:** write `formats.design_template`. The page opens the doc in the template editor as the saved state, so nothing is written until the user's first edit (autosave → the normal `PUT …/design-template`), which replaces the format's template.
- **Idempotent:** a row that isn't `pending` is skipped. Anthropic API errors are caught (row → `failed`); other exceptions throw and Graphile retries once.
- **Queue:** default.

### `design-screens` — the dashboard / revenue screens in a source video (2026-10-13, flag `designEditor`)
- **Status:** behind the per-user `designEditor` flag, like the rest of the design editor.
- **Trigger:** `requestScreens(sourceItemId, { force })` (`src/lib/services/design-editor/photos.ts`) from `POST /api/production-items/[id]/design/photos { scan: true }` — the editor's picture panel button "Find revenue screens in the video" ("Scan the video again" = `force`). jobKey `design-screens:<sourceId>` (`preserve_run_at`), no-op when screens already exist unless forced. The editor polls `GET …/design/photos` every 3s while `screensPending` (the job key is still in `graphile_worker.jobs`).
- **Files:** `src/jobs/tasks/design-screens.ts`, `src/lib/design-editor/screen-times.ts` (pure: where to sample — every ~20s after an 8s intro, ≤60), `src/lib/services/design-editor/photos.ts` (the library: list / add / delete / cutoutFor / requestScreens).
- **What it does:** downloads the source (ffmpeg reads local files only on the dyno, see `design-frames`), grabs every sample at 640 wide, shows them to **Haiku 5.5** in batches of 12 (forced tool `flag_screens`: "is this a screen — a revenue dashboard, analytics, payout page, chart, spreadsheet — and how usable is it as proof, 1–5"), keeps score ≥ 3, de-duplicates flagged frames closer than 25s (the better one stays), re-grabs the best ≤ 8 at full resolution → S3 `<prefix>/<sourceId>/<uuid>-design-screen-<sec>.jpg` → one `design_photos` row each (kind `screen`, `sec`, `label`, `rank` 1 = best). A rescan deletes the previous screen rows first. Finding nothing is a valid result (the editor says so).
- **What it never does:** touch a design document. A template's `screen` slot takes the best screen at fill time (`fillTemplate`, dropped when there is none); otherwise the screens sit in the picture panel under "Screens from the video" for a one-click swap.
- **Queue:** `media-heavy` (serial with clip/design renders and frames), `maxAttempts: 2`. ~48 small images to Haiku per video ≈ $0.02.

### `design-enhance` — AI upscale ("Enhance") for a design-editor picture (2026-11-10, flag `designEditor`)
- **Status:** behind `designEditor` (rolled out to everyone) like the rest of the design editor. Asked for by the team (Evgeny's "enhance the founder images" Slack, 2026-11-10) — the Canva "upscale" equivalent.
- **Trigger:** `requestEnhance()` (`src/lib/services/design-editor/enhance.ts`) from `POST /api/production-items/[id]/design/enhance { src, blur }` — the inspector's "Enhance with AI" buttons on a selected picture. Returns `{ state: "done", photo }` at once when that picture was already enhanced the same way (one per picture × mode, keyed by `enhanceSourceKey` in `design_photos.source_key`), else enqueues and answers `{ state: "pending" }`. The editor polls `GET …/design/enhance?src=&blur=` every 3s (up to 5 min); a job at `attempts >= max_attempts` reads back as `{ state: "failed", error }` and the next POST re-arms it (`jobKeyMode: "replace"`).
- **Files:** `src/jobs/tasks/design-enhance.ts`, `src/lib/design-editor/enhance.ts` (pure: model, output size, prompt, key), `src/lib/services/design-editor/enhance.ts` (request / status), UI `EnhancePanel` in `src/components/design-editor/inspector.tsx` + `enhanceElement` in `design-editor-dialog.tsx`.
- **What it does:** downloads the picture (our bucket via presign, or a public https URL through the SSRF-guarded dispatcher; ≤ 25 MB), one **OpenAI `gpt-image-2`** `images.edit` (quality high, jpeg 92) at the picture's own aspect with a ~2048px long side (multiples of 16, ≤ 3:1), prompt = "enhance, keep the person/framing/logos exactly" (+ "shallow depth of field, background bokeh" for blur) → S3 `<prefix>/<sourceId>/<uuid>-design-enhanced[-blur]-<ts>.jpg` → one `design_photos` row (kind `enhanced`, label "Enhanced" / "Enhanced · background blurred"); a redo replaces the row. ~40–70s, ≈ $0.20–0.30 a picture.
- **Model choice (tested 2026-11-10 on 640×360 and 1920×1080 founder frames):** gpt-image-2 kept face, glasses, framing and on-screen logos closest while being the crispest. chatgpt-image-latest changed eye colour, gpt-image-1.5 reframed (and doesn't take arbitrary sizes), gpt-image-2.6-sunburst re-lit and nudged the subject. gpt-image-2 rejects `input_fidelity`.
- **What it never does:** touch a design document — the editor patches the element's `src` itself (framing kept, one undo step back to the original); if the element is gone by then the photo just sits in the picture panel under "Enhanced with AI".
- **Queue:** default (one HTTP call, no ffmpeg — not `media-heavy`), `maxAttempts: 2`. Bounded: 30s download timeout, 3 min OpenAI timeout, both on `helpers.abortSignal`.

### The hero cover, cutouts and the photo library (2026-10-13, flag `designEditor`) — no worker job
- **Hero cover** (`POST /api/production-items/[id]/design/hero` → `src/lib/services/design-editor/hero.ts`): rebuilds page 1 of a post from `buildHeroCover()` (`src/lib/design-editor/hero-cover-template.ts`): the founder CUT OUT over a dimmed, zoomed copy of the cover photo, a tilted `statCard` element ("Revenue · $160,324 · Last 28 days" + chart) BEHIND them, the Anton headline with red/green highlights, a footer, the wordmark — what the best hand-made Canva covers do. One Opus 5.5 `fill_design` call fills the headline (kept from the current cover unless the AI-bar instruction says otherwise), the footer and the stat card's three fields (a stat card with an `ai` slot is three text slots to the model: `<id>:label`, `<id>:value`, `<id>:sub`; no number → no card; the chart is `defaultSeries(value)`, a deterministic shape, not data). The response is the filled PAGE; the editor swaps it in (undoable) and, when the library has no cutout of the cover pick yet, makes one in the browser and drops it into the `cutout` slot (`applyPhotoPick` reshapes the box to the cutout's aspect, bottom-aligned — `fitCutoutBox`). The `playbook-hero` preset is the PLAYBOOK carousel with this cover.
- **Cutouts run on Cloudflare first (BiRefNet, 2026-10-16)**: `cutOutPicture` POSTs the picture's ImageSource to `POST /api/design/cutout`, which presigns it (10 min) and hands the URL to the **`hs-cutout` Worker** at `https://hs-cutout.starterstory.com` (source + deploy notes in `cloudflare/cutout/`; Bearer `CUTOUT_WORKER_SECRET`, URL in `CUTOUT_WORKER_URL` — both on Heroku; the Worker's copy is its `CUTOUT_SECRET` secret). The Worker `fetch`es the picture with `cf.image { segment: "foreground", format: png, ≤2048² scale-down }` — Cloudflare Images' background removal, which runs BiRefNet — and checks `cf-resized` says the transform ran. The browser stretches the returned PNG's alpha onto the full-size picture; everything after (trim, upload, layers) is unchanged. Why the Worker sits on a starterstory.com custom domain: the account is on Images' *legacy billing*, so the Images **binding** refuses (`9432 … not available using legacy billing`), while `cf.image` on a zone with transformations enabled (starterstory.com is) works; billed as ordinary transformations. Tested on 6 founder photos: same mask as BiRefNet run locally (mean diff <1/255), 3–5 s each; ISNet had turned held laptops/hands see-through and kept a houseplant. Any failure (503 = not configured, e.g. local dev without the env; 502/422; `asset` pictures) logs `[cutout] cloud cutout failed` and falls through to **the browser models**:
- **Browser fallback** (`src/lib/design-editor/cutout-client.ts`): onnxruntime-web (loaded from the jsDelivr CDN at runtime — its WebGPU build and WASM assets don't survive Next's bundler) running **ISNet general-use** (DIS, Apache-2.0; the jellybox 1024² export, ~180 MB — what imgly's remover uses) on WebGPU, else on WASM, else **MODNet** (Apache-2.0, 512², 26 MB, weaker on busy backgrounds) on WebGPU / WASM. Measured on Pat's MacBook Pro (Chrome, Metal): ISNet GPU 3.4s to prepare + 1.4s per picture; ISNet WASM 17s per picture. The model files live in our bucket (`hubandspoke/models/…`, uploaded by hand 2026-10-13; `GET /api/design/cutout-model?name=` presigns them) and the browser keeps the bytes in the Cache API after the first download. Why not elsewhere: the matting models that do this well need gigabytes at inference (BiRefNet 6.8 GB RSS, ISNet ~1 GB measured in node) — nothing a 512 MB worker dyno can run; BiRefNet (the best) can't run on Chrome's WebGPU at all today (its ORT kernels fail to compile, fp16 and fp32 both tested) and needs ~7 GB on WASM; OpenAI's image edit regenerates the face. The source picture is read from its presigned URL (the bucket allows cross-origin GETs from the app) with `/api/media-proxy?key=` as the fallback (dev on localhost; the proxy now also serves `design_frames` / `design_photos` keys). The PNG is trimmed to its opaque pixels and uploaded to `POST …/design/upload` with `kind=cutout&cutoutOf=<ImageSource JSON>` → `design_photos` (kind `cutout`, `source_key` = `imageSourceKey` of the original, one per picture — a redo replaces the row). "Remove background" on any selected picture offers two modes: **Split into layers** (2026-10-14, the common case — Canva Magic Grab / Photoshop "layer via cut" style) keeps the picture as `<name> · background` and inserts the cutout as `<name> · subject` directly above it, lined up to the pixel by `subjectLayerGeometry` (`cutout-geometry.ts`; the cutout reports where it sat in the original as 0–1 fractions, the subject inherits the original's crop clipping as `cover`+crop or is a plain `contain` box when fully in frame, and keeps any tilt), one undo step — so a stat card or shape dragged between them sits behind the person; the background is NOT inpainted, so moving the subject away shows the person still in the background. **Erase only** swaps the cutout in place (`fit: contain`, box reshaped). The buttons hide on a picture that is already a cutout. `localStorage.hsCutoutAttempt = "0–3"` pins one model/device for debugging.
- **Photo library** (`design_photos`, keyed by the SOURCE like `design_frames`): "Upload photos of the founder" in the picture panel takes several files at once (`POST …/design/upload`, kind `upload`, 15 MB / JPG-PNG-WebP), stores them on the pillar, and the first goes straight into the selected picture or onto the page; they are listed for every later post made from the video (`GET …/design/photos`, `DELETE …/design/photos?photoId=`). The session (`loadDesignEditorSession`) ships the library as `photos`; `designContext` feeds `cutout` / `screens` into every template fill, and reopening a design fills empty cutout slots from the library. **Uploaded founder photos lead the cover (2026-10-16):** `coverPhotoFor` returns the first `upload` in the library before the frame pick or the YouTube thumbnail, so every new draft, hero cover and cover style from the video uses it; reopening a post drafted before the upload swaps it into any `photo` slot that still holds the frame pick or the thumbnail (`preferFounderPhoto`) — a picture someone swapped in by hand stays. Pat: uploads "are like gold" (the frame pick had chosen the host).

### `design-render` — in-app design editor export (satori + resvg, no Canva) (2026-09-17, flag `designEditor`)
- **Status:** behind the per-user `designEditor` flag (Pat only). Nothing enqueues this for anyone else.
- **Trigger:** `POST /api/production-items/[id]/design/export` → `exportDesign` (`src/lib/services/design-editor/export.ts`) inserts a `design_renders` row (doc snapshot) and enqueues `{ renderId }`; also the "Retry render" / "Edit design & re-export" actions on the content-detail `DesignRenderStatusPill`.
- **Files:** `src/jobs/tasks/design-render.ts`; pure model/layout/render tree in `src/lib/design-editor/` (`doc.ts`, `layout.ts`, `render-tree.ts`, `playbook-template.ts`); services in `src/lib/services/design-editor/` (`brief.ts` AI, `session.ts`, `assets.ts`, `export.ts`, `install-design-media.ts`, `create-item.ts`, `render-status.ts`).
- **Stat cards and tilt (2026-10-13):** a `statCard` element renders as a card div (fill/border/radius/box-shadow) with its label / value / sub laid out by `layoutStatCard` (stat-card.ts, pure — the stage draws the same layout) and the chart as an `<img>` of a generated SVG data URL (no text in it, so no font issue in resvg); any element except video/captions may carry `rotation` (degrees), applied as `transform: rotate()` on its wrapper in both satori and the stage (text and channel rows get a wrapper div so their lines turn together). ffmpeg video pages ignore rotation.
- **Video slides (2026-09-18):** a page holding a `video` element (a clip of the source, `startSec`–`endSec`) exports as an mp4 instead of a PNG: the page is baked as two stills — everything under the clip in z-order on the page background, everything over it transparent (`videoPageLayers`) — then ffmpeg (`design-ffmpeg.ts`, pure and unit-tested) input-seeks the source over https, scales/crops it by the same `coverGeometry` the stage uses (pan + zoom from `crop`), rounds the corners with the clip editor's one-frame looped `geq` mask, stacks under → clip → over, burns the `captions` element in as ASS (`captions.ts` cuts the transcript words inside the clip into cues; `design-ass.ts` places every pre-broken line with `\pos`), and encodes 1080×1080 30fps x264 + AAC with the clip editor's thread caps. A poster JPEG (frame 0 of the output) rides along as `poster_s3_key`. Progress weights video pages 10× image pages. Measured locally: two ~45s clips in 50s total; expect 1–2 min on the dyno.
- **What it renders (image pages):** each page's `DesignPage` → satori element tree (absolutely positioned single-line text nodes from the shared layout engine — the browser stage draws the identical markup, so preview == export) → SVG → **resvg** → 1080×1080 PNG → S3 (`<prefix>/<itemId>/<uuid>-design-page-N.png`) → `installDesignMedia`: pages take `production_item_media` indexes 0…n-1 with `source_url = design-editor://render/<renderId>`, other media renumbered after them, a previous design render replaced, manual uploads kept; legacy cover columns mirrored; `media_added`/`media_removed` under `source: { kind: "tool", tool: "design-editor" }`. No browser, no Chrome: satori (Vercel's HTML/CSS→SVG) + `@resvg/resvg-js` prebuilt native binary. ~1–2 s per page.
- **Images:** the task fetches every image element itself and hands satori data URLs — `asset` sources read from `public/` (the Starter Story · HubSpot Media wordmark in `public/watermarks/`), `s3` sources are presigned, `url` fetched. **Non-image or >25 MB responses are rejected** — `production_items.poster_s3_key` can be the VIDEO key (the legacy mirror falls back to it), which is exactly what tripped the first real render.
- **Workflow side effects (in the export service):** an `Idea` item → `Assigned` + editor + an `accepted` activity event (what the classic Accept does); the AI caption is written into the item's current content draft only if the caption is empty — and if no draft exists yet (the Draft Algorithm runs later on the worker) export seeds version 1 itself rather than racing it; `tool_action` events `render_started` / `design_rendered`. Re-export supersedes any queued/rendering row. jobKey `design-render:<designDocId>` (`replace`), queue `media-heavy`, `maxAttempts: 3`. Same failure contract as `clip-render` (stamp before rethrow; heartbeat → `stalled`).
- **Entry from the Repurposed (SPOKE) queue:** rows there are pillar × format candidates, not items. `POST /api/design/from-candidate` (`findOrCreateDesignItem`) creates the derivative item the classic "Assign editor" would — same fields, `createdVia: "design-editor"`, editor = the opener, `repurpose_triggers` dedup marker, `draft-algorithm-run` enqueued — (no Canva — this editor replaced the removed Canva integration), and reuses that item on later opens until it's Published/Killed.
- **The AI fill (`fill-brief.ts`, 2026-09-19 — replaces the playbook-only brief):** the format's TEMPLATE (`formats.design_template`, else the preset in `templates.ts`) is an ordinary DesignDoc whose elements carry slots; `listSlots` turns the AI slots into a prompt (name, hint, the sample text as the style example, maxChars from the box, allowed highlight colours) and Opus 5.5 (adaptive thinking, one pinned tool `fill_design`, forced) returns a value per slot + the caption. Inputs are otherwise unchanged: transcript with speakers, format Skill, the brand's best past posts, an optional instruction. `coerceFill` validates against the slots; `fillTemplate` (pure) substitutes, fills the system slots (photo pick / video title / channel from `accounts`), drops unfilled AI slots and clipless video pages, and reflows stacks. Adding a format = save a template on its format page (or add a preset + a `DEFAULT_PRESET_FOR_FORMAT` row). **Brand-aware (2026-10-06):** the system prompt names the item's brand (`brands.label` via `systemPrompt(brandLabel)`) instead of always "Starter Story", and the queue's template lookup is per brand (`/api/design/templates?brand=`), so My First Million / Marketing Against the Grain / Futurepedia formats with a template open the editor and draft in their own voice.
- **Keyword in the caption prompt (2026-09-21):** `generateDesignFill` gets the item's attached keyword (`dmKeyword`) and the prompt's DM KEYWORD block makes the caption's CTA "comment <KEYWORD>" rather than "link in bio"; changing the keyword later rewrites the caption client-side (`dm-keyword-text.ts`).
- **Caption at open (2026-09-21):** `loadDesignEditorSession` calls `seedCaption(item, brief.caption)` every time the editor opens — the brief's caption becomes the item's content draft (v1, `generatedBy: design-editor:brief`) unless a caption already exists (an existing caption is left alone, except that its `"KEYWORD"` placeholder from the draft writer is filled with the keyword `ensureDmKeyword` attached, 2026-11-19) — so the editor's Post tab has copy from the start; export still calls it as a safety net. `findOrCreateDesignItem`'s `draft-algorithm-run` enqueue stays; whichever writes first wins and the other fills nothing.
- **Optional pages (2026-09-21):** `fillTemplate` drops a page whose AI text slots ALL came back empty — how the Full Story (up to 9 beats) and What My Apps (up to 5 apps) carousels get their length from the transcript. Pages without AI text (closers, CTAs) always stay. Presets now cover every Starter Story carousel format (`templates.ts` → `DEFAULT_PRESET_FOR_FORMAT`: PLAYBOOK, Tech Stack, Full Story, TMZ, What My Apps); `scripts/design-preview.ts` rasterizes a preset to PNGs for checking against real posts.
- **DM keywords on Rebrandly — MATG / MFM (2026-10-09):** for `usesRebrandlyDm` brands, `attachDmKeyword` / `ensureDmKeyword` (`src/lib/services/dm-keyword.ts`) skip the go→go chain: they run the same go→go chain on Rebrandly (`src/lib/services/rebrandly.ts`; `apikey` + `workspace` headers): find-or-create the post's own link `<short>-p-<id8>` (`getLinkBySlashtag` / `createLink`) pointed at the destination, then repoint the keyword link `<short>-<keyword>` at it (`updateLinkDestination`, `POST /v1/links/{id}`; title + favourite re-sent, required). The pool is `listWorkspaceLinks` (`GET /v1/links`, 25/page, up to 80 pages) filtered to the brand's keyword links — it pages through per-post links too, so revisit if the workspace grows past ~2,000 links. Synchronous, web dyno only, on editor action or design-editor first draft; 10s timeout; errors surface as `RebrandlyApiError` (missing key → 503). A leftover Starter Story slug on one of these posts isn't treated as attached; `currentDmKeyword` returns the comment word (`commentKeywordFor`). Starter Story unchanged.
- **DM keyword on first draft (2026-09-19):** when the template has a `dmKeyword` slot, `loadDesignEditorSession` calls `ensureDmKeyword(itemId)` (`src/lib/services/dm-keyword.ts`) before drafting — the same go→go chain as `POST /api/production-items/[id]/dm-keyword` (which now delegates to `attachDmKeyword`), with the keyword chosen like the attach dialog's list order and the destination from `suggestCtaDestination`. Fails soft (logged) when the pool/destination is unavailable. Side effects live on the Rails short-links API: the keyword link is repointed and a `cta-<8 hex>` per-post link is minted/updated.
- **Clip look (video formats):** `formats.clip_template` is the style half of a ClipEditDoc (`clipLookSchema`); `loadOrCreateEdit` in `services/clip-editor/session.ts` applies it (`applyLook`) to every NEW edit of the format — existing edits are untouched.
- **What editors change in the look (2026-11-04):** `loadLookEdits` (`services/clip-editor/look-edits.ts`, read on format-page open via `GET /api/formats/[id]/clip-template` → `edits`) reads the format's last 40 edited clips (revision > 1) created after `clip_template_updated_at` and rolls them up with `rollUpLookEdits` (`src/lib/clip-editor/look-edits.ts`, pure): hook hidden / restyled / moved, own text added, logo or image added, captions restyled / moved, background. Hook words, the hook's fitted size and video framing are per clip and never count. Under 3 clips or nothing changed → null. The Clip look card shows the top change as one quiet line (mark `formats:clip-look-edits` on expand). No job, no cache.
- **How editors rewrite the AI hooks (2026-11-05, hooks-learn M2):** the same `GET /api/formats/[id]/clip-template` also returns `hookRewrites` from `loadHookRewriteSummary` (`services/clip-editor/hook-rewrites.ts`) — the SAME rows the hook writer reads (brand + format, last 40 clip edits with revision > 1, last 60 days; see hook-v3 above), rolled up by `summarizeHookRewrites` (pure): clips that started from an AI hook and show words, how many shipped other words, and the writer's pairs. Under 3 clips or no rewrites → null. The Clip look card shows "Editors rewrite the AI hook on N of M clips ›", opening to the pairs (mark `formats:hook-rewrites` on expand). Shown whether or not the format has a look saved. No job, no cache. Since hooks-learn M3 (2026-11-15) the summary also carries `retitled` / `startsWithTitle`; when the format's editors retitle, the opened line ends "Editors put their own title on N of M, so new clips start with a short title like theirs." instead of "New clip ideas for this format learn from these."
- **How editors trim the AI clip windows (2026-11-06, clip-trim M2):** the same `GET /api/formats/[id]/clip-template` also returns `trims` from `loadTrimHabits` (`services/clip-editor/trim-habits.ts`) — the SAME summary the hook-v4 writer reads (brand + format, last 40 clip edits with revision > 1, last 60 days). The format page's Clip look card shows it as one quiet line ("Editors cut the opening on N of M clips (~Xs)", `trimHabitsLine`), only for the ends trimmed on ≥25% of ≥5 clips — the same rule as the prompt block, so the page names exactly what new ideas are told. Read on page open, no cache, fail-soft (null). Writer-side read: `docs/build/sql/clip-trim.sql`.
- **Skip the run-up in the clip editor (2026-11-06, clip-trim M4):** `GET /api/clip-ideas/[id]/editor` (`loadClipEditorSession`) also returns `runUpHabit` — `loadTrimHabits` again, only for ideas written before the writer learned the habit (`generated_by` ending `:hook-v1`…`v3`), and only when editors cut the opening on ≥25% of ≥5 clips (median ≥ 3 s); else null. One query per editor open, fail-soft. The dialog runs `runUpSkip` (pure, `src/lib/clip-editor/trim-habits.ts`): from the main scene's kept start, the sentence start (previous word ends in . ? !) nearest the median, between +3 s and 2× the median, leaving ≥ 25 s; nothing in reach, or the opening already cut ≥ 3 s → no offer. One click adds a `manual` removal (one undo step), mark `clip-editor:skip-run-up`.
- **Spelling carried from sibling clips (2026-11-02, build loop, project fix-names-once M1):** the same `makeDefault` then runs `carrySiblingFixes` (`src/lib/clip-editor/carry-fixes.ts`) over `loadSiblingDocs(source, idea)` — the `wordEdits` of every OTHER clip edit cut from the same source item, oldest first. Each run of consecutive corrected words becomes a phrase fix applied with "Correct all" (`correctPhrase`), newest spelling wins; case/punctuation-only tweaks and uploaded-clip (`<mediaId>@ms`) keys are never carried. NEW edits only; the names that landed inside the clip come back as `session.carriedFixes` (shown once, mark `clip-editor:carried-fixes`). No job, no LLM. **M2:** when the edit already existed, `loadClipEditorSession` runs the same `carrySiblingFixes` over the stored doc (its own `wordEdits` always win) and returns what it would add as `session.offeredFixes` — offered as one click in the editor, never written on open. **M3 brand spellings (2026-11-02):** `loadBrandSpellings(brand)` (`src/lib/services/clip-editor/brand-spellings.ts`) reads the brand's clip edits with corrections (last 90 days, newest 15 videos), each against ITS video's transcript, and `learnBrandSpellings` keeps phrase fixes made in 2+ different videos (newest spelling wins). Cached in memory per brand for 30 min on the web dyno (one transcript sweep per brand per half hour at most; a failed sweep just drops the offer). `brandSpellingDocs` keys them to this video's words and they join `session.offeredFixes` for new AND existing edits, before the same-video siblings (so the video's own spelling wins); `fromBrand: true` switches the line to "Your team's other clips spell: …". Offered only, never applied on open. Marks `clip-editor:brand-spellings` / `:apply`. No job, no LLM.
- **Re-export keeps an unchanged video slide (2026-11-27, build loop, project designs-right-first-export M1):** before rendering, the task loads the design's last `done` render (`loadPreviousExport`: its doc + each page's installed `production_item_media` row, matched by `output_keys`) and `reusableVideoPages` (`src/lib/design-editor/reuse-pages.ts`, pure, unit-tested) maps every VIDEO page that is byte-identical (same page JSON, same canvas) to that export's mp4 + poster, if the export finished < 6 h ago (the captions' transcript and the channel avatar live outside the page JSON). Those pages skip the stills + ffmpeg cut (~30 s of a ~34 s export); picture pages always re-render (~1 s). Safe because `buildKey` keys are unique per upload and `installDesignMedia` only deletes media ROWS, never S3 objects. Why: in 30 d, 31 of 35 re-exports came < 30 min after the previous one and 41 of 48 changed pages were picture slides. `design_rendered` meta carries `reusedVideos` + `renderSeconds`; read with `docs/build/sql/design-reexports.sql`.
- **Local dev:** `npx tsx --env-file=.env.local scripts/design-run-render.ts latest` runs one render in-process; `scripts/design-render-smoke.ts` renders the template from a hardcoded brief with no DB/S3/AI.

### `notification-send` — email send
- **Trigger:** enqueued by `enqueueNotification()` after a `notifications` row is inserted (comments, mentions, assignments)
- **Files:** `src/jobs/tasks/notification-send.ts`, `src/lib/services/notifications.ts` (`sendEmailForNotification`)
- **Inputs:** `{ notificationId }` — payload kept tiny, task re-fetches the row
- **Outputs:** HubSpot SMTP email send; `notifications.emailedAt` stamp
- **Downstream:** none
- **Rules:**
  - Skips self-notifications (actor == recipient)
  - Skips uninvited contractors (no `passwordHash`)
  - Skips deactivated users (`users.deactivated_at` set) — both when the
    notification is created and again at send time (2026-10-28)
  - A comment / mention email links to the comment itself (`/<brand>/content/<id>#comment-<commentId>`,
    `postPath()` in `src/lib/notifications/comment-link.ts`); assignments and wins link to the post (2026-12-06, mentions-land M1)
  - A comment / mention that answers the recipient's own earlier comment on the post (their latest one before it,
    within 14 days — `repliedToFor()`) quotes it first ("You wrote: …", then "<author> replied:"), so the email
    reads as the conversation (2026-12-07, mentions-land M3; 51 of 97 emailed mentions in 30 days were such replies).
    Template: `src/lib/email-templates/comment-email.ts` (unit-tested)
  - `resolveEditor()` (`src/lib/services/assignees.ts`) never assigns new
    work to a deactivated user; a stale format/brand default falls back to
    unassigned
  - Idempotent on `emailedAt`
  - **One email per assignment (2026-11-15, build loop):** a comment that is only
    @-mentions (`isMentionOnly`, `src/lib/comments/extract-mentions.ts`) posted
    within 10 min of an `assigned` notification to the same person on the same
    post still writes its `mention` row (the bell shows it) but enqueues no
    email — the assignment email already went out. In 30 days every bare
    mention (66) came ~6 s after assigning that same person, so editors got two
    emails per handoff. A mention with any words, link or image always emails.
    `enqueueNotification({ foldIntoRecentAssignment })`
  - **The assigner sees how they were told (2026-11-17, build loop):**
    `enqueueNotification` returns `"none" | "bell" | "email"`. `PUT
    /api/production-items` awaits the `assigned` notification (an insert + a
    queued job, not the send) and returns `assignedNotice: { name, delivery }`;
    the post page toasts "<first name> was notified by email and in their bell"
    (or warns when the person has no login, so no email went out) —
    `src/lib/assigned-notice.ts`. Why: the curator followed 68 of 75
    assignments in 30 days with a bare @-mention ~6 s later, after the
    assignment email had already gone.
  - **A post created already assigned tells its editor (2026-11-28, build loop):**
    `notifyAssignedOnCreate()` sends the same `assigned` notification from the
    create routes that take an editor from the caller — `POST
    /api/production-items/[id]/cross-post` (queue-driven: `assign` or
    `editorUserId`), `…/repost` and `…/repurpose` (an `editorUserId` picked in
    the queue). Those posts are born with `editor_user_id` set and never pass
    through the PUT's editor-change notice: from 2026-11-20 (when the queue began
    passing the editor on create) 11 of 11 cross-post assignments in 9 days
    reached nobody and the curator pinged each editor with a bare @-mention.
    Self-assignment is skipped; a failure never fails the create. Guarded by
    `src/app/api/create-assign-notifies.test.ts` (a create route that reads
    `body.editorUserId` must notify).
  - **A note sent with a handoff is bell-only for the reviewer (2026-11-15, build
    loop, editor-handoffs M1):** the content page's comment box offers
    **Comment & send to review → <reviewer>**; it saves the handoff first
    (status + editor, the usual PUT, which sends the `assigned` email), then
    posts the comment with `handoffTo`. That person's `mention` / `comment`
    row for this comment gets `inAppOnly` (row, no email) — only when they are
    the post's editor by then (`isHandoffNoteRecipient` in
    `src/lib/handoff/pick.ts`, unit-tested), so a stray `handoffTo` can't mute
    anyone. Everyone else is notified as before.
    `enqueueNotification({ inAppOnly })`

### `typefully-sweep` — Typefully drafts for Ready To Publish X/LinkedIn posts, and Published when Typefully posts them (every 5 min)
- **Trigger:** cron `*/5 * * * *` (job key `typefully-sweep`, so runs never stack).
- **Files:** `src/jobs/tasks/typefully-sweep.ts`, `src/lib/services/typefully-sync.ts`
- **Why (idea 54205c, 2026-12-01):** until then the only trigger was the insert hook in `POST /api/production-items`. X posts are now born as cross-posts / clip posts, so no draft was made after 2026-05 and the ~60 Starter Story X posts a month were posted by hand and their links pasted back. The trigger is now the post's state, whatever path made it.
- **What it does:**
  0. `findPostsWithHandedInTypefullyDraft` (≤10): X/LinkedIn post not Published/Killed, no link, no draft, no `typefully_error`, account linked, with a comment (last 30 days) linking a Typefully draft (`typefully.com/?a=<set>&d=<id>` or `/d/<id>`; parsed by `parseTypefullyDraftLinks` in `src/lib/typefully-posts.ts`) → `adoptHandedInTypefullyDraft`: the last link on the account's social set; skipped if another post owns that draft id, the draft is on another set, or Typefully answers 404/403 (re-checked next sweep while the comment is <30 days old). Reads the draft, writes the `typefully_*` columns only if the post still has no draft, adds a `tool_action` (`draft_linked`, "Following the Typefully draft from the comments") and runs `syncTypefullyPublished` with it (already posted → Published now). From then on steps 2–3 and the webhook treat it like a draft we made (including step 3 deleting it if the post goes live by hand). Why: a writer drafts X threads in Typefully herself and hands them in as a comment; we never followed those, so the post waited in Review for a hand-pasted link, and Ready To Publish would have drafted it a second time. Added 2026-12-02.
  1. `findPostsNeedingTypefullyDraft`: `post_type` x/linkedin, status **Ready To Publish**, no `published_link`, no `typefully_draft_id`, no `typefully_error`, not deleted, account has `typefully_social_set_id`, made 2 min – 30 days ago (2 min lets the reply-CTA, written ~10 s after a cross-post is made, land first) → `typefully-create-draft` per post (job key `typefully-create-draft-<id>`, 4 attempts).
  2. `findPostsAwaitingTypefullyPublish` (≤50): has a draft, no link, not Published/Killed → `syncTypefullyPublished`: reads the draft (`GET /v2/social-sets/{id}/drafts/{draft}`), refreshes `typefully_status` / dates, and when `status=published` with `x_published_url` / `linkedin_published_url` calls `publishItemWithLink` (`src/lib/services/publish-item.ts`, the same write as the Publish dialog: status, link, date from Typefully's `published_at`, dedup key, folds in a synced duplicate) with `source: { kind: "tool", tool: "typefully" }`, plus a `tool_action` (`published`). The webhook does the same instantly; this is the safety net (Typefully switched the webhook off twice in 2026-05).
  3. `findLeftoverTypefullyDrafts` (≤25, account linked): has a draft, post is Published / Killed / soft-deleted, `typefully_status` not `published`/`publishing` → `cleanupLeftoverTypefullyDraft`: reads the draft first; Typefully posted (or is posting) it → keep it, store that status. Otherwise (draft / scheduled / error) → `DELETE /v2/social-sets/{id}/drafts/{draft}` (a scheduled one would post twice), clear the `typefully_*` columns (same as the `draft.deleted` webhook) and add a `tool_action` (`draft_deleted`, "Typefully draft removed (posted by hand)"). A 404 counts as already deleted. Added 2026-12-01 at Pat's ask.
- **Rules:** a failed publish (link already tracked on another account) is written to `typefully_error` for the status pill. Worker-side, so it doesn't bust the web report caches (they rebuild on their own); the webhook path does.

### `typefully-create-draft` — make the Typefully draft for one X/LinkedIn post
- **Trigger:** `typefully-sweep` (above), or the status pill's Re-run (`POST /api/production-items/[id]/typefully-redrive`, which also clears `typefully_error`). `POST /api/production-items` no longer enqueues it (2026-12-01).
- **Files:** `src/jobs/tasks/typefully-create-draft.ts`, `src/lib/services/typefully-sync.ts` (`createTypefullyDraftForPost`), `src/lib/typefully-posts.ts` (what goes in, pure + unit-tested), `src/lib/typefully.ts` (API client)
- **Inputs:** `{ productionItemId }` — re-fetches the item, its account, the current `content_drafts` row and `production_item_media`
- **What goes in:** post 1 = the draft's caption field (X `tweet`, LinkedIn `body`; else `content_body`, else title) with the post's first video, or up to 4 images; X only: post 2 = the draft's `cta`, so Typefully posts it as the reply. LinkedIn's CTA is a first comment, which a draft can't hold, so it stays out. Media: S3 → `POST /v2/social-sets/{id}/media/upload` → presigned PUT (raw bytes, no headers) → poll `GET …/media/{id}` until `ready` (≤3 min). Then `POST /v2/social-sets/{id}/drafts` (no `publish_at`: a draft, the poster schedules or posts it in Typefully).
- **Outputs:** `production_items.typefully_draft_id`, `typefully_status`, `typefully_share_url`, `typefully_private_url`; `tool_action` (tool=`typefully`, action=`draft_created`, "Draft ready in Typefully") with the Open in Typefully link.
- **Downstream:** `/api/webhooks/typefully` keeps `typefully_status` / dates synced, and on `draft.published` marks the post Published (`syncTypefullyPublished`). Accepts both the flat body seen 2026-05 and the documented `{ event, data }`.
- **Rules:**
  - Soft-skips when: item missing/deleted, draft already exists, postType isn't x/linkedin, `published_link` set, account has no `typefully_social_set_id`
  - Typefully / media errors are written to `typefully_error` (pill shows it; the sweep stops picking the post) and thrown (graphile retries)
  - Idempotent on `typefully_draft_id`. Edits made to the post after the draft exists don't reach Typefully — the draft is the poster's from then on

### `zernio-create-draft` — scheduled TikTok LIVE publish (Zernio)

TikTok-only. Publishes the item's rendered video **live** to the connected
TikTok account via the Zernio API (a pre-audited TikTok Content Posting client
— direct post, `publishNow: true`, no own-app audit). _(Name kept from the
draft-mode original; `createTikTokPost({draft:true})` can re-enable inbox
delivery.)_

- **Trigger:** the **immediate** publish runs inline in `POST /api/production-items/[id]/tiktok-draft` (`mode=send-now`). The **scheduled** publish enqueues `zernio-create-draft` with `runAt` = the operator's go-live time and `jobKey=zernio:<id>` (`jobKeyMode='replace'`, so reschedule never leaves a second job).
- **Files:** `src/jobs/tasks/zernio-create-draft.ts`, `src/lib/services/tiktok-draft/send.ts` (shared sender + guardrails, used by both the route and the task), `src/lib/zernio.ts` (API client).
- **Inputs:** `{ productionItemId, privacyLevel? }` — the task re-validates every guardrail against a fresh DB read at fire time.
- **Outputs:** Zernio post created via `POST https://zernio.com/api/v1/posts` (`publishNow:true` + `tiktokSettings` with the chosen `privacyLevel` + consent flags). Stamps `production_items.zernio_post_id` + `zernio_status` (`published` if the response is already live, else `publishing`) + `zernio_sent_at`. **On a live URL** also sets `published_link` + `status='Published'` + `published_at` — folding into the normal publish pipeline. Inserts a `tool_action` row (`tool=zernio`, `action=published`). The presigned S3 video URL is minted **inside the send**, immediately before the call (never persisted / passed in the payload).
- **Downstream:** `/api/webhooks/zernio` — `post.published` sets `published_link` + `status='Published'` + `zernio_status='published'`; `post.failed` sets `zernio_status='failed'` + error. (Direct publish is async on Zernio's side; the webhook is how a `publishing` item becomes `published` with its live link.)
- **Guardrails (all hard blocks; nothing mutates on block):** postType must be exactly `tiktok`; **exactly one** `production_item_media` row that is a video (the slideshow guard — counts the table, NOT the legacy `media_s3_key` mirror); S3 object exists (`headObject`); non-empty caption; account has `zernio_account_id`; not already published/in-flight (atomic claim `zernio_status='sending'`, excludes sending/publishing/published/delivered); media/caption unchanged since preview. Warn-only: video >287 MB, 24h count ≥25 (TikTok's API cap — Zernio's 429 is the authority).
- **Rules:**
  - Scheduling is held in OUR queue (we call Zernio with `publishNow` at fire time) — never Zernio's `scheduledFor`, so the presigned URL is always fresh.
  - Race-guard: the task bails if `zernio_status` is no longer `scheduled` (cancelled/superseded) or `zernio_post_id` is already set (idempotent).
  - Hard guardrail blocks at fire time are swallowed after stamping `zernio_error` (retry can't help); Zernio API errors re-throw → graphile retries.
  - Privacy levels + TikTok consent are enforced server-side: the publish dialog's GET preview fetches `GET /accounts/{id}/tiktok/creator-info` for allowed `privacyLevel`s; the send sets `contentPreviewConfirmed`/`expressConsentGiven`.
  - Requires `ZERNIO_API_KEY` + `ZERNIO_PROFILE_ID` (and `ZERNIO_WEBHOOK_SECRET` for the webhook). Account connection (`accounts.zernio_account_id`) is set by the in-app OAuth flow at `/api/integrations/zernio/connect` → `/api/integrations/zernio/callback`.

### Finalizing a publish — `reconcileTikTokPublish` (3 funnels, one idempotent fn)

Direct publish is **async** on Zernio's side: the create returns `zernio_status='publishing'` and the live result lands seconds later. Three paths converge on `reconcileTikTokPublish(itemId)` in `src/lib/services/tiktok-draft/send.ts` (idempotent — re-running on a settled item is a noop) to flip `publishing → published` (+ `published_link`/`status='Published'` when TikTok returns a URL) or `→ failed`:

1. **Client poll (primary, no infra needed):** the content page's `TiktokDraftBanner` shows an animated spinner and polls `GET /api/production-items/[id]/tiktok-status` every 3s (cap ~40 tries / 2 min) while `publishing`; the endpoint calls reconcile and returns `{ settled }`. Works locally with no worker, and is what the watching user sees.
2. **Worker poll (closed-tab fallback, prod):** `sendTikTokDraft` enqueues `zernio-poll-publish` (`jobKey=zernio-poll:<id>`) on a `publishing` result; the task reconciles + self-re-enqueues every 10s until settled or a 5-min deadline. Needs the worker dyno (no-op locally).
3. **Webhook (belt-and-suspenders):** `POST /api/webhooks/zernio` `post.published` also sets `published_link`/`status`. Only fires if the Zernio webhook is configured.

**The live link:** TikTok's API almost never returns `platformPostUrl` — but `platformPostId` is `v_pub_url~v2-1.<videoId>`, so `resolveLiveUrl()` constructs the canonical `https://www.tiktok.com/@<handle>/video/<videoId>` from the embedded 19-digit video id + the connected account's handle. So `published_link` is set automatically on every publish, going forward. (For SELF_ONLY/private test posts the URL is valid but only the owner can view it; for Public posts it's the real public link.)

---

## Lifecycle views

### Post lifecycle

How a `productionItems` row evolves end-to-end. Use this section when
debugging "why didn't X happen to this post". For the rules that decide
which `sourceType` a row gets at creation, see
`docs/post-classification.md`.

**Creation paths:**
| Source | sourceType | When | Status starts as |
|---|---|---|---|
| Notion sync | `original` | every :30 cron, YouTube long-form only | inherited from Notion |
| Manual API (`POST /api/production-items`) | `original` | UI form, for platforms API can't pull from | `Idea` or `Queue` |
| Repost (`POST .../repost`) | `repost` | user button | `Idea` |
| Cross-post (manual `POST .../cross-post`) | `cross_post` | user button (body: `targetAccountId` + `targetPostType`; v3 modal also passes `assign:true`) | `Idea` (default) or `Assigned` when v3 modal sets `assign:true` |
| Clip generation — manual only (`POST /api/production-items/[id]/clip-ideas/generate`) | `clip` | admin clicks "Generate 10 ideas" on a pillar's Clip Ideas tab. The previous post-transcript auto-enqueue was removed 2026-05-03 | `Idea` |
| Clip promotion (`POST /api/clip-ideas/[id]/triage` or `.../create-in-descript[-precise]`) | `clip` | user accepts an existing clip-idea | flips pre-created row from `Idea` → `Assigned` (no new insert) |
| Threshold-based auto-repurpose (`threshold-monitor-sweep` cron) | `repurposed` | hourly :15, when parent views cross a child format's `viewThreshold` | `Idea` |

**After publication (status = `Published`):**
1. **Hour :00** — `performance-decay` may fetch metrics (decay-tier-gated)
2. **Hour :15** — `threshold-monitor-sweep` may auto-create one or more repurposed `Idea` rows if `views` crossed a child format's `viewThreshold`
3. **Hour :20** — `enrichment-sweep` queues `enrich-item` if `enrichment_completed_at IS NULL`
4. **`enrich-item`** writes platform-specific fields. **If it produces `mediaS3Key`** → auto-enqueues `transcribe-whisper`
5. **YouTube only**: every 20 min, `youtube-download-sweep` queues `youtube-download` if no `mediaS3Key` yet. On success → auto-enqueues `transcribe-whisper`
6. **`transcribe-whisper`** runs 2 phases (ffmpeg audio extract → OpenAI Whisper API), ends with `transcripts` row. Clip ideas are no longer auto-generated; an operator clicks **Generate** on the pillar's Clip Ideas tab when wanted (auto-enqueue removed 2026-05-03).
7. **Hour :40** — `hook-extract-sweep` queues `extract-hook` if short-form + has transcript + no hook yet
8. **Hour :50** — `hook-fallback-sweep` queues `hook-fallback` for everything not covered by the LLM sweep
9. **Daily 15:00** — `evergreen-scan` may classify isEvergreen and refill Idea queue
10. **Continuously** — once `views` crosses the format's P75 within 7 days of publish, the post appears in the v3 cross-post candidate queue (`/[brand]/queue` Cross-post tab) until an operator cross-posts every eligible target or dismisses it.

**Status transitions** (no centralized state machine — validation lives in the UI, the PATCH route, and the Notion push-back; this is on the cleanup list):
```
Idea → Draft → Queue → Published
                          ↓
                       (terminal — metrics + enrichment continue)
Any → Killed (logs to contentEvents with reason)
```

On the first transition into `Published`, `src/app/api/production-items/route.ts` (PUT) stamps `productionItems.publishedAt` with `now()` if it is still null. Platform-reported timestamps from MATG sync and the Add-from-link preview take precedence; the in-app stamp is only a fallback. Subsequent edits do not clobber the value.

### Account lifecycle

| Phase | Trigger | Effect |
|---|---|---|
| Create | manual `POST /api/accounts` (or seeded once during accounts rollout) | handle normalised by `normalizeAccountInput` (`src/lib/platform-url.ts`, also used by the edit `PATCH`): a pasted profile link becomes the bare handle, so the same account added again 409s on the `(platform, lower(handle))` index instead of making a second, link-shaped copy (2026-12-09); row in `accounts`, `isActive=true`; for any SC-supported platform auto-enqueues `account-refresh` + `account-content-sync` with `mode=backfill, maxPages=50` (X / Threads fall through to single-page latest inside the task) |
| Refresh (manual) | `POST /api/accounts/[id]/refresh?mode=async` (or `?mode=sync` for in-line) | enqueues `account-refresh` |
| Refresh (auto) | `account-refresh-sweep` cron, Mon 17:00 UTC | one `account-refresh` per active SC-supported account |
| Refresh execution | `account-refresh` task | overwrites `displayName, avatarUrl, bio, followerCount, ..., metadata`; writes `lastRefreshError` on failure |
| Content sync (manual) | `POST /api/accounts/[id]/sync-content?mode=latest\|backfill` (Sync button in accounts UI) | enqueues `account-content-sync` |
| Content sync (auto) | `account-content-sync-sweep` cron, every 30 min (`*/30 * * * *`) | one `account-content-sync` with `mode=latest` per active SC account. Frequent cadence is intentional — it bounds worst-case "new post detection lag" to 30 min so velocity-snapshot scheduling can catch the 1h / 2h / 4h checkpoints reliably |
| Content sync execution | `account-content-sync` task | upserts `productionItems` keyed on `(account_id, platform_content_id)`; writes `lastContentSyncAt` / `lastContentSyncError` |

**Notion authority flag:** `accounts.syncedFromNotion = true` means Notion
owns items on this account (current convention: only YouTube long-form
Starter Story account). Notion sync only upserts items on
`syncedFromNotion=true` accounts. Other accounts are Hub & Spoke-owned.

### Transcript lifecycle

A `transcripts` row is 1:1 with a `productionItems` row (cascade delete).

| Source | When | Notes |
|---|---|---|
| `whisper` | After media S3 archive — `transcribe-whisper` runs (ffmpeg audio extract → OpenAI Whisper `whisper-1`) | Default path for archived video/audio. Writes word-level timestamps to `words` jsonb alongside segment-level. |
| `scrape_creators_youtube` | During enrichment, if SC returns YouTube auto-captions | Cheaper — skips Whisper entirely when platform already has captions |
| `scrape_creators_instagram` | During enrichment, if SC returns IG auto-captions | Reels < 2 min |
| `scrape_creators_tiktok` | During enrichment, if SC returns TikTok auto-transcript | |

**Re-fetch:** `POST /api/production-items/[id]/transcript/fetch` enqueues a
fresh `transcribe-whisper` (deduped via jobKey per item).

**Consumed by:** hook extraction (LLM reads opening 20s), clip-idea
generation (LLM reads segments with timestamps), search (fullText indexed),
clip preview UI.

### Notification lifecycle

```
Comment / mention / assignment / item creation
  → enqueueNotification() inserts notifications row
  → enqueues notification-send
    → re-fetches row (payload is just the id)
    → sendEmailForNotification() via HubSpot SMTP
    → stamps notifications.emailedAt
```

Triggered from:
- `POST /api/production-items` — assignment notifications
- `POST /api/production-items/[id]/comments` — comment + mention
- `POST /api/clip-ideas/[id]/triage` — clip-idea decision

---

## Operational rules

The implicit invariants every task obeys. Change one and you'll need to
update both the code and this list.

### Retry caps and cooldowns
- **Enrichment**: `MAX_ATTEMPTS = 5` (`enrichment/orchestrator.ts:20`). After 5, item enters 24h cooldown (the sweep selects rows where `attempts < 5 OR updatedAt < now()-24h`).
- **YouTube download**: same `MAX_ATTEMPTS = 5` (`youtube-download-sweep.ts:14`) — **duplicated constant**, both should change together. Per-tick `maxAttempts: 2` because failures are deterministic.
- **graphile-worker default**: 25 retries with exponential backoff for any task we don't override.

### Long-job patterns
- `transcribe-whisper` and the remaining Descript-touching tasks (`descript-clip-resolve`, `clip-idea-precise-cut`) use the **short-invocation / self-re-enqueue** pattern so a SIGTERM mid-run never leaks a lock on multi-minute work. Descript clip-touching tasks carry a 30-min `deadlineAt`; `transcribe-whisper` splits into phase 1 (ffmpeg extract + S3 upload) and phase 2 (Whisper API call + persist), re-enqueued 1s apart.
- All other tasks complete in one run.

### Idempotency
Every task that has a "did this already happen?" check at the top:
- `transcribe-whisper` — exits if a `transcripts` row with non-empty `fullText` exists (with `needWords`: if the row has `words`)
- `enrich-item` — exits if `enrichmentCompletedAt` set (unless `force`)
- `youtube-download` — exits if `mediaS3Key` set (unless `force`)
- `hook-fallback` — only writes if `hookExtractedAt IS NULL`
- `notification-send` — only sends if `emailedAt IS NULL`

### Dedupe across overlapping sweeps
Sweep parents enqueue children with `jobKey: <name>-{id}` and `jobKeyMode: "unsafe_dedupe"` so a tick that overlaps an in-flight job won't double-fan-out. Affected: `enrichment-sweep`, `hook-extract-sweep`, `hook-fallback-sweep`, `youtube-download-sweep`, `account-refresh-sweep`.

### Hook hierarchy (don't override)
`hookExtractedAt IS NULL` is the gate for both LLM and fallback paths. Manual hooks (set in the UI), clip-idea-derived hooks, and the LLM hook all stamp it; the fallback never overrides a populated value.

### Notion authority
Only YouTube long-form items on `accounts.syncedFromNotion = true` accounts are Notion-authoritative. Hub & Spoke can edit other items freely without conflict. Status / pillar / utm_campaign are pushed back to Notion only for authoritative items.

### Heroku Postgres connection budget (Essential-0 = 20)
- web: postgres.js `max:8` + WorkerUtils `2` = 10
- worker: pg `max:6` + drizzle `3` + LISTEN `1` = 10

Scaling web past 1 dyno without lowering worker concurrency or upgrading Postgres will trip the cap.

### Payload conventions
- Keep payloads < 4 KB. Pass IDs, re-fetch in the task. Never pass comment bodies / transcripts / blobs.
- `Date` doesn't survive JSON serialization. Send ISO strings (e.g. `TranscriptFinishPayload.startedAtIso`) and parse inside the task.

### Platform-kind resolution (`post_type` is canonical)
`production_items.post_type` is the canonical, 1:1-with-SC-endpoint platform descriptor. The `production_items.platform[]` jsonb array is legacy — rows created via the account picker now store `{kind}:@{handle}:{post_type}` (e.g. `x:@thepatwalls:x`), which the legacy `platformKindsFor()` label-matcher does not recognize.

Every sweep filter AND the per-item executor must resolve platform kinds through `resolveItemPlatformKinds({ postType, platform })` in `src/lib/services/performance-decay.ts`. It prefers `post_type` and falls back to the legacy array. Keeping both sides on the same helper prevents the silent-skip failure mode where the executor could handle a row but the filter excluded it.

- `performance-decay`'s `getItemsDueForSync()` and `refreshItemMetrics()` use the helper
- `enrichment/orchestrator.ts` (`enrichSingleItem` + `runEnrichmentSweep`) uses the helper
- `hook-extract/orchestrator.ts` gates directly on `post_type` via `inArray(productionItems.postType, SHORT_FORM_POST_TYPES)`, mirroring `hook-extract/fallback.ts`

### Media storage — `media_s3_bucket` is canonical, readers must route by it
Uploaded media no longer lives in one bucket. Browser **multipart uploads** of source video/audio (the Upload Recording / draft-dropzone flow → `/api/uploads/multipart/create`) go to **Cloudflare R2** unconditionally — R2 is ~$0.015/GB-mo with **zero egress**, which matters because raw pillars get re-read repeatedly (transcribe → clip → Descript import). Everything else (images, server-side archive of IG/TikTok/YouTube media, ffmpeg-cut clips via `putObjectFromFile`) still goes to **AWS S3**. The upload route stamps `production_items.media_s3_bucket` with whichever bucket the object landed in.

`src/lib/s3.ts` routes a single client per call by bucket name: `clientForBucket(bucket)` returns the R2 client when `bucket === r2BucketName()`, else the AWS S3 client. `getPresignedGetUrl`, `headObject`, and the multipart helpers all take an optional `bucket` arg (default = AWS S3 bucket).

**The invariant:** any task that reads archived media back MUST `select` `media_s3_bucket` alongside `media_s3_key` and pass `{ bucket: row.mediaS3Bucket ?? undefined }` into the presign/head call. Omitting it signs the URL against AWS S3 — a silent 404 at download time for any R2-stored item (transcription, clipping, and Descript cold-import all fail with no upload-side symptom). `?? undefined` keeps legacy S3 rows (null bucket) on the default path unchanged. Readers that obey this: `transcribe-whisper` (`whisper-pipeline.ts`), `clip-idea-precise-cut`, `extract-poster` (→ `poster-extract-pipeline.ts`'s `sourceBucket` param), `coldImportPillar` in `descript-derivative.ts` (live via `promote-clip-idea`), and `descript-step.ts`. **Not yet bucket-aware** (safe today only because `production_item_media` is never written by the R2 path): the TikTok send path (`tiktok-draft/send.ts` reads `production_item_media.s3Key` but never selects `s3Bucket`) — fix it before any R2 object can reach `production_item_media`.

Routing contract is pinned by `src/lib/s3.test.ts`.

---

### Model calls are metered (2026-11-17)

Every Anthropic call made by a task or service (clip ideas/hooks/sections,
newsletter drafter, design editor, draft algorithm, cross-post fit, why-it-won,
schedule matcher…) goes through `meteredAnthropic(feature)`
(`src/lib/llm/metered.ts`) and writes one `llm_calls` row (feature, model,
tokens) after the response arrives. The insert is fire-and-forget on the same
process's DB pool — it never fails or delays the task. No new task or cron.

OpenAI calls (2026-11-17, ai-spend M2) go through `meteredOpenAI(feature)`
(`src/lib/llm/metered-openai.ts`) the same way, `provider = 'openai'`:
`jobs/whisper-pipeline` and `services/clip-editor/transcribe-upload`
(whisper-1, billed by duration → `audio_seconds`), `jobs/diarize-transcript`
(gpt-4o-transcribe-diarize, tokens) and `jobs/design-enhance` (gpt-image,
tokens). The model comes from the request's multipart `model` field because
those responses don't name it.

Reading it (2026-11-17, ai-spend M3 step 1): `getAiSpendSummary(days)` in
`src/lib/services/ai-spend.ts` groups `llm_calls` by UTC day × provider ×
feature × model and prices each group at read time from
`src/lib/llm/prices.ts` (list prices; dated snapshots bill like their alias).
A model with no price row stays **unpriced**: its calls count, its cost is
not guessed, and the summary lists it under `unpricedModels` so someone adds
the row. Read-only, no task or cron; the admin AI-spend page (next) renders it.

Spikes (2026-11-17, ai-spend M4): `getAiSpendSpikes()` reads the last 16 UTC
days and `findAiSpendSpikes` flags a feature whose cost **yesterday** was
≥ 3× its median day over the 14 days before (zero-filled from the first
metered day) and ≥ $2. Nothing is flagged until metering has 7 full days of
history. The `daily-scorecard-email` task adds one line ("AI spend spiked
yesterday: <feature> $X (usually $Y/day)", top 3) for **admin** recipients
only; a read error drops the line, never the email.

## External systems

| System | Used by | Cost notes |
|---|---|---|
| Scrape Creators | `performance-decay`, `account-content-sync`, `enrich-item`, `account-refresh`, `instagram-body-fetch.ts`, `tweet-body-fetch.ts` | ~1 credit per call; enrichment with media (`withMedia=true`) is ~10; `account-content-sync` with `mode=backfill` spends up to `maxPages` credits per account. Per-task spend is logged to `sc_call_log` (since 2026-04-27) and visible at `/admin/sc-usage` |
| Descript | `descript-clip-resolve`, `clip-idea-precise-cut` | Per-project API calls — used for clip editing only (transcript path moved to OpenAI Whisper 2026-04) |
| OpenAI (Whisper) | `transcribe-whisper` | `whisper-1` at $0.006/min ⇒ ~$0.14 per 24-min video; kill-switch via `WHISPER_TRANSCRIBE_LIVE=false` |
| Anthropic (Claude Haiku 5.5) | `extract-hook`, `dispatch-hook`, `vision-extract`, `repurpose-agent`, `evergreen-scan` (`classifyEvergreen` + `judgeRepostFit`), `cross-post-fit-classifier`, summary route, format/repost backfill scripts | Fractions of a cent per call ($0.10/$0.50 per MTok). On OpenAI `gpt-4.1-mini` 2026-05-02 → 2026-10-08; side-by-side on real items before switching back: evergreen 20/20 agree, hook dispatcher source 13/14, hook verbatim pass 13/15 vs 14/15, ~40% cheaper measured |
| Anthropic (Claude Sonnet 5.5) | `generate-clip-ideas` | The Splice clip-idea algorithm; ~$0.10 per pillar |
| Anthropic (Claude Opus 5.5) | draft-gen | Per-platform draft copywriting; ~$0.03 per draft |
| Notion | `notion-sync` (bi-directional) | Rate-limited; bulk push via service |
| HubSpot SMTP | `notification-send`, password reset, invite emails, credit/archiver alerts, daily scorecard | Same token pair as Starter Story (`HUBSPOT_SMTP_USER`/`HUBSPOT_SMTP_PASSWORD`); host smtp.hubapi.com:587 |
| AWS S3 | `youtube-download` (write), `transcribe-whisper` (read video + write extracted audio), `clip-idea-precise-cut` (read), uploads route (write) | Long-term archive |
| PostgreSQL | everything | See connection budget above |

---

## Inspecting the queue

```bash
# Live tail of worker logs
heroku logs --app hubandspoke --dyno worker --tail

# Pending / running / failed jobs
heroku pg:psql --app hubandspoke -c "SELECT task_identifier, attempts, max_attempts, run_at, last_error FROM graphile_worker.jobs ORDER BY run_at DESC LIMIT 20;"

# Manually fire a scheduled task right now (CRON_SECRET-gated)
curl -H "Authorization: Bearer $CRON_SECRET" "https://hubandspoke.herokuapp.com/api/cron/tick?name=enrichment-sweep"

# Backfill enrichment for one item without burning the full sweep
curl -H "Authorization: Bearer $CRON_SECRET" \
  "https://hubandspoke.herokuapp.com/api/cron/enrichment-sweep?itemId=<uuid>&force=true"
```

UI equivalent: `/(dashboard)/settings/jobs` for queue status,
`/(dashboard)/settings/sync-errors` for sync failures.

---

## Ops-loop escalation → GitHub (2026-08-09)

The health loop (`/lap`, driven by `~/.claude/loop-runner.sh`) runs hourly with fresh
context each lap. It fixes what it is allowed to fix and says nothing about it. Anything
it *can't* or *shouldn't* fix reaches humans as a **GitHub issue** — or, when it can write
the fix but not merge it, a **draft PR with the code in it**.

`scripts/ops-escalate.ts` is the only sanctioned path. Decision rules live in
`src/lib/ops/escalation-policy.ts` (pure, unit-tested in `escalation-policy.test.ts`);
the script owns the `gh` calls and the state file at
`~/.claude/hubandspoke-ops-state.json`.

```bash
npx tsx scripts/ops-escalate.ts status     # open + building + muted (run at lap start)
npx tsx scripts/ops-escalate.ts report --fingerprint <key> --severity warn|crit|attn \
    --title <t> --body-file <evidence.md> [--branch <b>]   # --branch => draft PR
npx tsx scripts/ops-escalate.ts resolve --fingerprint <key> [--note <why>]
```

**Why GitHub rather than a table in our own DB:** open/closed is acknowledgement,
`wontfix` is a permanent mute, and a closed issue is how a human decision survives into a
lap that has no memory of the conversation. The team sees the same queue Pat does.

**Noise controls** (all enforced in the policy module, all unit-tested):

| control | rule |
|---|---|
| streak gate | nothing is raised until it appears in 3 consecutive laps (2 for CRIT); `attn` never escalates |
| silent updates | an already-open finding gets its **body edited** each lap — GitHub does not notify on edits |
| comments | only when severity climbs, or when the loop auto-closes the finding |
| rate limit | at most 2 new artifacts per 90 minutes, regardless of how bad the lap is |
| auto-close | unreported for ~3.5h (≈3 missed laps) → labelled `ops:auto-closed`, then closed with a comment |
| mute | close the issue = quiet 7 days; close it with `wontfix` = never raised again |
| re-raise | a closed artifact carrying `ops:auto-closed` was the loop's own sweep, not a decision — the condition recurring opens a fresh artifact and mutes nothing |

Identity is the **fingerprint**: a stable key for the *condition*, not the moment
(`sync-error:linkedin:company-page-url`). It is written into the artifact body as
`<!-- ops-fingerprint: … -->`, so dedup survives a lost state file or a new machine.

Labels `ops-loop`, `ops:warn`, `ops:crit` are created on demand by the script.

## Error tracking (GlitchTip, Sentry SDK)

Both dynos report unhandled errors through the Sentry SDK to a **self-hosted
GlitchTip** (Sentry-protocol compatible) — org `pat-walls`, project
`hubandspoke`, https://glitchtip.walls.sh (runs on closet-cloud; setup in
`~/code/glitchtip`). Moved off sentry.io 2026-11-05: sentry.io is not a
HubSpot-approved vendor. Agents read it through GlitchTip's built-in MCP
(`.mcp.json` → `glitchtip`, token from `$GLITCHTIP_TOKEN`) or the `hk sentry*`
broker verbs.

**No user data, ever (Pat's condition for the move).** Every `Sentry.init`
spreads `sentryPrivacyOptions` from `src/lib/sentry-privacy.ts`:
`sendDefaultPii: false`, `enableLogs: false`, and a scrubber on `beforeSend`,
`beforeSendTransaction` and `beforeBreadcrumb` that drops the `user` interface,
request cookies/body/query/env and all but a few safe headers, filters values
under PII-named keys (email, name, phone, address, ip, password, token,
session, …) and redacts emails + IPv4 in every string (exception values,
messages, breadcrumbs, span descriptions, stack-frame vars), and drops
stack-frame source lines (they echoed literals in the live check). The old `setSentrySessionUser` /
`<SentryUser>` identity stamping is deleted. Spec:
`src/lib/sentry-privacy.test.ts`. The home-Mac yt-archive wrapper redacts its
log tail the same way before posting.

**GlitchTip is reserved for CRIT.** The ops loop no longer files an event per finding
— that practice produced a 22-issue unresolved backlog nobody triaged. Loop findings go
to GitHub (above); an event fires only for a CRIT that should page someone.

- **Web dyno:** Next.js auto-instrumentation via `@sentry/nextjs` (configs in
  `sentry.{server,edge}.config.ts`, `src/instrumentation.ts`,
  `src/instrumentation-client.ts`, plus `src/app/global-error.tsx` for the
  client error boundary).
- **Worker dyno:** `src/jobs/instrument.ts` initializes `@sentry/node` at the
  top of `worker.ts`. The worker explicitly captures:
  - **Permanent task failures** (max attempts exhausted) via the
    `job:failed` event — tagged with `task` and `source: graphile-worker`.
    Transient errors that succeed on retry are intentionally **not** captured
    to keep signal high. Neither are **`blocked:` errors** (`src/jobs/blocked.ts`,
    2026-10-30, HUBANDSPOKE-3E): those are human-action states the status pill
    already shows ("Needs transcript"), so the worker logs them instead of paging.
  - **Fatal worker crashes** (anything that escapes `main()`), with
    `Sentry.flush()` before exit so the event isn't lost on dyno restart.

**DSN** comes from Heroku config vars: `SENTRY_DSN` (server, edge, worker) and
`NEXT_PUBLIC_SENTRY_DSN` (browser — inlined at BUILD time, so changing it needs a
rebuild). Unset = nothing is sent. No source maps are uploaded:
`withSentryConfig` in `next.config.ts` has `sourcemaps.disable` so builds never
call sentry.io. (Issue ids HUBANDSPOKE-xx in older notes below are sentry.io ids.)

**Local dev is muted:** every `Sentry.init` is gated. Server-side configs
(`sentry.{server,edge}.config.ts`, `src/jobs/instrument.ts`) only init when
`process.env.DYNO` is set (i.e. running on Heroku). The client config
(`src/instrumentation-client.ts`) gates on `process.env.NODE_ENV === "production"`,
which Next.js inlines at build time. Without these gates, a local crash with
`NODE_ENV` unset gets reported tagged `environment: production` because that
is the SDK's fallback default — see HUBANDSPOKE-M for the incident that
prompted this. Override locally by setting `DYNO=local` and `SENTRY_DSN` if you
need to test capture.

**Trace volume:** web traces 10% (`sentry.{server,edge}.config.ts`,
`instrumentation-client.ts`); the worker traces 100% but only creates spans
around LLM calls (~2k/day). GlitchTip has no span quota (it is self-hosted, 30-day
retention) — the sentry.io 5M-span budget notes are history.

### Worker liveness (2026-05-15)

The worker dyno can silently wedge: the Node process stays alive (Heroku
healthcheck happy) but its connection to Postgres stops polling for jobs,
so backed-up cron work never runs. We hit this 2026-05-15 — `performance-decay`
queued up 5 hourly ticks and one user's `refresh-item-metrics` sat for ~10h
before Pat noticed views weren't syncing.

Detection mechanism:

- **Heartbeat table:** `worker_heartbeat` (singleton row, `id="singleton"`).
- **Cron task:** `worker-heartbeat` runs every minute via `* * * * *` in
  `src/jobs/crontab.ts`; the task body upserts `last_seen_at = NOW()` and
  records the current `DYNO` name. A wedged worker stops firing this, so
  staleness is the signal — by design, the worker can't lie about being
  alive.
  It runs at `?priority=-10`, ahead of everything else: a burst of
  ordinary jobs (the hourly `account-content-sync` fan-out) used to queue
  in front of it while a long job held the other slot, and paged on a busy,
  healthy worker (2026-10-27). It still waits for a free slot — two long
  jobs holding both slots for > 3 min will read stale.
- **Public endpoint:** `GET /api/health/worker` reads the row and returns
  503 when `NOW() - last_seen_at > 180s`, otherwise 200 with the age in
  seconds. Unauthenticated (middleware bypass on `/api/health/*`); body
  contains no sensitive data.
- **External monitor:** point UptimeRobot (or equivalent) at
  `https://hubandspoke.starterstory.com/api/health/worker` on a 3–5 min
  cadence with paging on non-200. That's the actual "page Pat" trigger.

Threshold rationale: cron fires every 60s, so 180s tolerates one missed
tick (deploy restart, brief blip) without paging. Anything longer than
~3 min of silence is the wedge.

Fix-on-page: `heroku ps:restart worker --app hubandspoke`. No locked
jobs to interrupt during a wedge (the worker isn't running anything —
that's the whole problem) and all queued tasks are designed idempotent.

**Who actually polls it (wired 2026-10-15 — until then nobody did):** see
*External monitors* under the next section.

### Queue health and lock reconciliation (2026-10-15)

A live worker is not the same as a moving queue. On 2026-10-15 the heartbeat
was green all day while the serial `media-heavy` queue sat wedged three
separate times behind a graphile lock held by a process that no longer
existed; editors' clip exports showed "Clip queued" for 40 min – 2 h, and
the ops lap could only hand Pat the SQL (its DB role is read-only since the
`hk` broker). Two mechanisms close that gap.

**1. The worker heals its own locks** (`src/jobs/lock-reconcile.ts`, wired in
`src/jobs/worker.ts`). graphile-worker ≥0.17 stamps `locked_by` with the
process's *pool id* (`pool-<hex>`, new on every boot — the `worker-<hex>` ids
in log lines are per-slot and never appear in `locked_by`). Heroku stops the
old worker dyno before starting the new one, so:

- **Orphan** — a lock whose holder ≠ our pool id AND `locked_at` < our boot
  time can only belong to a dead process → `graphile_worker.force_unlock_workers(holder)`.
- **Ghost** — a lock held by *our* pool id for > 2 min on a job that is not in
  the in-memory in-flight set (fed by the runner's `job:start`/`job:complete`
  events) → that row's lock (and its queue's) is cleared directly. This is the
  "fetched but never executed" shape seen at 13:55Z and 17:14Z.
- A foreign holder with a lock *newer* than our boot (a second worker, a
  one-off dyno, someone's local `npm run worker` against prod) is reported,
  never touched.

Runs at boot (`lock-reconcile(boot)` log line) and every 60 s. Every action
logs `[worker] lock-reconcile(...) acted=true …` and sends one Sentry
*warning* (fingerprint `graphile-lock-reconcile`) — the point is a visible
count of how often a lock wedged a **live** worker, since each one was a
render that sat queued until the pass ran. **Exception (2026-11-05,
HUBANDSPOKE-6):** a *boot* pass that only released the dead predecessor's
orphans is log-only. That's a deploy or daily-cycle restart that caught a job
mid-run, cleared seconds after boot, with nothing waiting on it. Ghosts,
foreign live holders, and any action on an interval pass still send the
warning (`shouldReportReconcile` in `lock-reconcile.ts`, unit-tested). Unit-tested classifier
(`lock-reconcile.test.ts`), integration-tested against the real graphile
tables (`lock-reconcile.integration.test.ts`).

**A failed pass (2026-11-26, HUBANDSPOKE-D / GlitchTip #93):** Heroku Postgres
maintenance kills every connection and the new primary is briefly in recovery
(`57P01`, then `25006 cannot execute LISTEN during recovery`, then
`read ECONNRESET`). A pass that lands there is a log line
(`lock-reconcile(interval) dropped connection (N in a row)`), and the next pass
60 s later uses a fresh client. It pages only after
`TRANSIENT_FAILURES_BEFORE_REPORT` (5) dropped-connection passes in a row, once
per streak. Any other error (SQL, a bug) still pages on the first failure.
`isTransientDbError` / `judgeReconcileFailure` in `lock-reconcile.ts`,
unit-tested against the pg error shapes from that maintenance.

The `worker-heartbeat` task now also publishes the live pool id
(`worker_heartbeat.pool_id`) so the web dyno can judge locks too.

**2. `GET /api/health/queue`** (`src/app/api/health/queue/route.ts`,
`src/lib/services/queue-health.ts`) — public, 503 with `reasons[]` when any of:

| check | red when | why that number |
|---|---|---|
| oldest due, unlocked, retryable job | waited > 15 min | hourly crons tolerate it; a stuck serial queue trips it within one render's worth of waiting. **A job behind a serial queue the live pool holds is timed from that queue's `locked_at`** (when it took its current job), not its own `run_at` — a diarize backlog draining one ~5-min chunk at a time is moving (2026-10-26 paged on a "51-min wait" that was exactly that). One job holding a serial queue > 15 min with others behind it is still red |
| lock held by a pool ≠ `worker_heartbeat.pool_id` | > 5 min | the worker reconciles within 60 s of boot; 5 min means the self-heal itself is broken |
| `clip_renders` stalled (render-status.ts rules) | any | `queued` > 20 min or `rendering` with no heartbeat > 5 min |

A live worker's own long lock (a 20-minute render) is *not* red.

**External monitors (both poll `/api/health/worker` + `/api/health/queue`):**

- **`.forgejo/workflows/health-monitor.yml`** — every 5 min on our forge
  (closet-cloud, so it survives anything on Heroku or at home; moved off
  GitHub Actions 2026-11-23). A red probe fails the run; its step that
  opens/updates the `health-monitor` GitHub issue can't reach GitHub from the
  forge, so the run's red/green is the signal (`~/code/cockpit/docs/forge.md`
  → Known gaps). This is the independent path, not the fast one.
- **Home-Mac probe** — `home-machine/health-probe/probe.sh`, launchd
  `com.hubandspoke.health-probe` every 300 s (install/verify:
  `home-machine/health-probe/install.sh`; log
  `~/Library/Logs/hubandspoke-health-probe.log`). Two consecutive red ticks →
  `loops alert fire --key hubandspoke/health --priority urgent` (phone +
  email via the cockpit); green → `loops alert resolve`. 404 / unreachable
  count as inconclusive, never red.
- **The ops lap** (`.claude/commands/lap.md`) curls both every lap; a 503 on
  the queue endpoint is CRIT.

**Log retention:** Heroku keeps 1,500 lines, which the `enrich-item` sweep
used to flush in ~7 min (three info lines per skipped item — now `debug`).
The free Papertrail add-on (`papertrail:choklad`, added 2026-10-15) is the
drain: `heroku addons:open papertrail --app hubandspoke`, search
`lock-reconcile` or `clip-render`.

**Log volume (2026-10-17):** the free plan has a *daily* cap. On 2026-10-16
SolarWinds reported 100% used, and past the cap every new line is dropped. The
steady-state sources and what keeps them down:

| Source | Before | Now |
|---|---|---|
| Content-detail tab: `draft-algorithm-status` every 5s, forever | ~17k router lines/day per open tab | 5s while a run is going, 30s idle, none while the tab is hidden |
| Content-detail tab: `descript-status` every 10s (stale-closure bug kept it on) | ~8.6k/day per tab | only while work is in flight, never while hidden |
| Dashboard layout: 3 banners at 60s + bell at 30s + scheduled review at 30s | ~10k/day per background tab | hidden tabs skip ticks (`startVisibleInterval`) |
| Worker: cron fire / sweep child = `start` + result + graphile `Completed task` | 3 lines per job | 1 (`src/jobs/worker-logger.ts` drops the start line and fast first-attempt successes; slow ≥10s or retried keep theirs) |
| Worker: `lock-reconcile(interval) clean` | 1,440/day | 96/day (boot + every 15th pass; `acted` always logs) |
| Health probes (GH + home Mac, 2 endpoints, every 5 min) | ~1.2k router lines/day | unchanged — they are the alarm |
| Dashboard layout, visible tabs (2026-10-19): 3 banners at 60s, bell at 30s, scheduled review at 30s | ~45% of all router lines | banners every 5 min, bell + scheduled review every 60s (bell still refetches on window focus) |

**Second cap hit, 2026-10-19.** Measured from `heroku logs -n 1500` (18 min
of a weekday afternoon): ~1.25k of 1.5k lines and ~90% of bytes were
`heroku[router]`, i.e. ~40 MB/day against the plan's **10 MB/day**. Code-side
polling cuts can't close that gap on their own, because router lines scale
with how many people have the dashboard open. The lever that does is a
**Papertrail log filter** (Settings → Log Filtering; filtered lines don't count
toward the cap) that drops successful, fast router lines:

```
heroku/router at=info .* service=[0-9]{1,4}ms status=[23]
```

It keeps router errors (`at=error`, H12/H13/…), every 4xx/5xx, and any request
that took ≥10s. `heroku logs` is unaffected (filters apply to the drain only),
so the ops-lap request-time checks still see every line.

To measure again: `heroku logs --app hubandspoke -n 1500 | grep 'heroku\[router\]' | grep -o 'path="[^"?]*' | sort | uniq -c | sort -rn | head`.

Rules for new code are in `docs/conventions.md` → Log volume.

**Runbook — queue wedged / render stuck "queued":**

1. `curl -s https://hubandspoke.starterstory.com/api/health/queue | jq` — the
   `reasons` say which of the three tripped.
2. `heroku logs --app hubandspoke --dyno worker -n 300 | grep lock-reconcile`
   — `acted=true` lines mean the worker already freed it; a `clean` line in
   the last 15 min (clean passes log at boot + every 15th minute) with
   a still-red endpoint mean the lock holder is **our live pool and the job
   is genuinely running** (check `clip_renders.heartbeat_at` ticking) — wait.
3. Manual fallback, only if the worker is down or the reconcile log is absent:
   ```sql
   SELECT queue_name, locked_at, locked_by FROM graphile_worker._private_job_queues WHERE locked_by IS NOT NULL;
   SELECT pool_id, last_seen_at FROM worker_heartbeat;           -- the live holder
   SELECT graphile_worker.force_unlock_workers(ARRAY['pool-<dead>']);
   ```
   Never unlock the live `pool_id` — that un-locks jobs that are actually running.
4. A render still shows "queued" after the queue moved → the editor's status
   pill offers Retry (`stalled` state); re-export is also safe (jobKey replace).

**Dependency pin:** `graphile-worker` is excluded from Dependabot's
auto-merged minor group (`.github/dependabot.yml`). 0.16.6 → 0.18.0 arrived
that way on 2026-10-12 and the incident rate went from ~one orphaned lock
per two weeks to three in one day; migration 19 is marked breaking so there
is no rollback. Upgrade it on purpose, release notes read, in a worktree.

---

**User context on web errors:** every authed Sentry event carries
`{ id, email, username }` so the issue page's "Affected users" panel and
filters work. Wired via `setSentrySessionUser(session)` (in
`src/lib/sentry-user.ts`) called from three places that already resolve
the session: `requireSession` / `requireAdmin` in `src/lib/auth-guards.ts`
(every authed API route), and the `await auth()` in
`src/app/(dashboard)/layout.tsx` + `src/app/formats/layout.tsx` (every
authed RSC page render). The matching browser-side stamp comes from a
tiny `<SentryUser />` client component (`src/components/sentry-user.tsx`)
rendered at the top of each authed layout — it runs `Sentry.setUser`
on mount so unhandled browser exceptions land with the same identity.
Each request/page gets its own `@sentry/nextjs` isolation scope so user
identity never leaks across users. Worker tasks don't stamp user context
yet — most cron/sweep work isn't user-attributable.

---

## Item-creation provenance (2026-05-11)

Every `production_items` insert site now sets a `created_via` string on
the row AND writes a `content_events` row with `eventType='item_created'`.
The two together answer "where did this item come from?" both at the SQL
level (fast `WHERE created_via = '...'` audits) and per-item (full
`payload` snapshot at the moment of creation, surfaced as the first row
of the Activity tab).

Helper: `recordItemCreated` in `src/lib/services/item-created.ts`. Every
insert site calls it inside the same surrounding transaction (when one
exists) or fire-and-forget against `db`. Failures are caught + logged;
they never block the row insert.

Canonical `source` strings:

| source | call site |
|---|---|
| `api:create` | `src/app/api/production-items/route.ts` (manual "Add Post") |
| `api:repost` | `src/app/api/production-items/[id]/repost/route.ts` |
| `api:cross-post` | `src/app/api/production-items/[id]/cross-post/route.ts` |
| `api:repurpose` | `src/app/api/production-items/[id]/repurpose/route.ts` |
| `api:duplicate` | `src/app/api/production-items/[id]/duplicate/route.ts` |
| `sync:account-content` | `src/lib/services/account-content-sync.ts` (cron) |
| `sync:notion` | `src/lib/services/notion-sync.ts` (cron) |
| `cron:threshold-monitor-sweep` | `src/jobs/tasks/threshold-monitor-sweep.ts` |
| `service:clip-promote` | `src/lib/services/promote-clip-idea.ts` (agent + precise-cut paths) |
| `service:clip-promote-full` | `src/lib/services/promote-clip-idea.ts` (full-video path) |
| `service:clip-idea-generate` | `src/lib/services/clip-idea-generate.ts` |
| `legacy:descript-clip-out` | `src/app/api/descript/clip-out/route.ts` (two sub-paths) |

The schema column is nullable; rows created before this commit have
`created_via = NULL`. The Activity-tab renderer falls back gracefully —
no `item_created` event means no "created via" row, no error.

---

## Known seams (future cleanup)

These show up here so changes don't accidentally widen them. Each one
has a row in `docs/features.md`'s cleanup backlog.

- **`MAX_ATTEMPTS = 5` is duplicated** between `enrichment/orchestrator.ts:20` and `youtube-download-sweep.ts:14`. Extract to a shared constant once we touch retry semantics.
- **`selectEnrichmentCandidates()` and the legacy `selectEnrichmentItems()`** in `enrichment/orchestrator.ts` are nearly identical. Legacy path is the in-process loop used by `runEnrichmentSweep()` (called from `/api/cron/enrichment-sweep` with no `itemId`). Consolidate the query builder when we delete the legacy `runEnrichmentSweep` path.
- **No central status-transition state machine.** Validation logic lives in the UI, the PATCH route, and the Notion push-back independently. Adding a new status today requires touching all three.
- **`/api/cron/*` routes** still exist. `tick` is debug; the others (`notion-sync`, `performance-sync`, `enrichment-sweep`) still run their underlying sync inline and are useful for manual re-runs. The old `/api/cron/youtube-sync` + `/api/sync/youtube` routes were removed alongside `matg-sync` — use `/api/cron/tick?name=account-content-sync-sweep` for a manual full-fleet sync.
- **`assignees.ts` resolution chain** is consolidated under `resolveEditor()` — source item → format `editorNotionUserId` → brand `defaultEditorUserId` → unassigned (null; the Pat global fallback was removed 2026-10-23). The producer role and its parallel chain were dropped 2026-05-14; every creation site (Notion sync, manual CRUD, derivative routes, threshold-monitor, account-content-sync) goes through this one function.

### Web-dyno boot warmup (2026-08-10)
- `Procfile` web = `bash scripts/boot-web.sh`: starts Next, then fires
  `GET /api/warm` (Bearer `CRON_SECRET`, middleware-exempt like /api/cron)
  once the port answers. The warmer imports the heavy server modules and
  pre-populates the shared 60s report cache (`src/lib/db/queries-cached.ts`)
  for every enabled brand + the credits banners — measured 892ms total.
  The production report is warmed under both keys people load: the queue
  page's default one (`recent-ideas` since 2026-11-23; the full `all` report
  before) and In Production's `no-ideas` one (2026-11-02 —
  only the queue key was warmed, so In Production, the busier screen, paid
  the cold report after every deploy).
  **After-edit re-warm (2026-11-03):** every `invalidateReportCaches()` (any
  pipeline write) expires the production report for every brand, so the next
  In Production load blocked on a 1.5–6 s recompute (sentry-tx p95 4.7 s on
  `/api/reports/production`, p50 65 ms). It now also calls
  `scheduleProductionRewarm()` (`src/lib/report-rewarm.ts`): 4 s after the
  last invalidation the web dyno requests its own
  `GET /api/warm?only=production` (Bearer `CRON_SECRET`, `127.0.0.1:$PORT`),
  which rebuilds In Production's `no-ideas` key and (since 2026-11-17) the queue's
default key (`recent-ideas` since 2026-11-23) per enabled brand,
  sequentially. Bursts coalesce, one warm at a time, warms ≥30 s apart (an edit
  during a warm queues exactly one more). A self-request rather than an
  in-process call so it runs in its own request scope after the revalidation
  is applied. Noop without `CRON_SECRET` and under Vitest. Unit:
  `src/lib/report-rewarm.test.ts`, `src/app/api/warm/route.test.ts`; e2e
  `tests/e2e/production-rewarm.spec.ts`.
  **One brand at a time (2026-11-16, build loop, project production-instant
  M1):** the re-warm didn't move the p95 (still 6.0 s on 95 samples, p50
  59 ms): one shared tag meant any edit anywhere expired ~10 brands at once
  and the sequential warm left most of them cold for most of a minute. Each
  brand's report is now its own `unstable_cache` with tags
  `production-report` + `production-report:<brand>`
  (`src/lib/production-report-tags.ts`). `invalidateReportCaches({ brands })`
  expires only those brands plus `production-report:all` (the `/all` sum);
  called without brands (or when the brand lookup is empty) it expires the
  shared tag as before. PUT / DELETE `/api/production-items` (the curator's
  hot path) pass the post's brand before and after the write. **M2
  (2026-11-16):** every other API write names its brands too — POST
  `/api/production-items`, cross-post / repost / repurpose / duplicate /
  outcome (the new or changed row's brand; a cross-post's row lives on the
  source's brand), `/api/new-post`, and the clip/design `from-candidate`
  routes (the pillar's and the target format's brand).
  `src/app/api/report-invalidation-brands.test.ts` fails any API file that
  calls the bare `invalidateReportCaches()`. The re-warm remembers which
  brands were expired since the last warm and requests
  `/api/warm?only=production&brands=a,b` (an unscoped expiry makes it warm
  every brand). Unit: `production-report-tags.test.ts`,
  `services/production-report-cache.test.ts`, `report-rewarm.test.ts`,
  `warm/route.test.ts`; e2e `production-rewarm.spec.ts` (an edit shows on
  its brand's and /all's next read).
  **M3 (2026-11-17):** 24 h after M2 the p95s held (`/api/reports/production`
  6.0 s, `/[brand]/queue` 4.8 s, `/api/warm` 14.4 s). Two causes fixed: (1) the
  re-warm rebuilt only In Production's `excludeIdea=true` key, while the queue
  page SSRs and fetches `excludeIdea=false`, so every queue open after an
  edit computed it cold — `?only=production` now rebuilds both keys (In
  Production's first); (2) every cold report re-read all of the brand's
  published rows for the view-prediction history
  (`buildViewPredictorContext`) and the format odds (`loadFormatOdds`),
  which only move when views sync. Both are now memoized per dyno in
  `services/production-report.ts` via `createSwrMemo` (`src/lib/swr-memo.ts`):
  fresh 10 min, then served while one refresh runs behind it (a failed
  refresh keeps the old value; past 6 h a caller waits), and simultaneous
  callers share one load. Predictions can lag a views sync by ≤10 min; the
  pipeline rows themselves are never memoized, so an edit always shows on
  the next read. Sentry spans `production-report` (compute / pipeline /
  view-predictor / clip-odds) time the parts in sampled traces. Unit:
  `swr-memo.test.ts`, `production-report-cache.test.ts`,
  `warm/route.test.ts`; e2e `production-rewarm.spec.ts` (both keys show an
  edit after the re-warm).
  **Last good report (2026-11-19, build loop, production-instant M4):** the
  11-19 read still had `/api/reports/production` p95 6.0 s and the queue page
  4.8 s (p50s 59 / 16 ms) — the reader right after an edit still waited on the
  rebuild. Readers (`/api/reports/production`, the queue page's SSR) now go
  through `getProductionReportFast`: wait up to 800 ms for the cached/fresh
  report, else get this dyno's last copy of it (≤ 10 min old, kept gzipped by
  `createLastGood`, `src/lib/last-good.ts`, via `compressedCacheParts`) with
  `stale: true` while the rebuild keeps going and replaces it. In Production
  (`production-view.tsx`) re-fetches 4 s after a stale answer (at most twice in
  a row); the queue swaps in the fresh rows 4 s after a stale SSR, no spinner.
  So an edit can take ~4 s to show for the next reader instead of making them
  wait. A failed rebuild with a copy on hand serves the copy. `/api/warm`'s
  plain read (`getProductionReportCached`) always waits and refreshes the copy.
  Logs `[production-report] served last-good brand=… age_s=…`. Unit
  `last-good.test.ts`; e2e `production-last-good.spec.ts`.
  Why: the first user after every deploy paid ~2.3s of lazy route-module
  init PLUS cold caches on every dashboard route ("everything feels slow
  right after a deploy" — 2026-08-09). Re-callable any time; safe noop
  without the secret.
