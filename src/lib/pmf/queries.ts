/**
 * The reads behind /pmf. Three grouped queries (usage, making, published
 * posts) come back as a few thousand rows; report.ts and origin.ts turn them
 * into the page. Nothing here is cached: the page is opened a few times a day
 * by admins.
 */
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { getBrands } from "@/lib/db/brands";
import { featureForContentEvent, featureForUsage } from "./features";
import { buildOrigin, type OriginReport, type PublishedRow } from "./origin";
import { SURVEY_ROUND, summarizeSurvey, type SurveySegment, type SurveySummary } from "./survey";
import { addDays, buildReport, buildSignals, MAX_WEEKS, type ActivityRow, type PmfPerson, type PmfReport, type Signal } from "./report";

export interface PmfData {
  report: PmfReport;
  origin: OriginReport;
  signals: Signal[];
  /** Sign-ins recorded in the last 28 days (recorded since the page shipped). */
  signIns: number;
  /** The "would you miss it?" survey, as totals. No names leave the server. */
  survey: SurveySummary;
}

const ORIGIN_WEEKS = 26;

export async function getPmfData(now = new Date()): Promise<PmfData> {
  const today = now.toISOString().slice(0, 10);
  const since = addDays(today, -(MAX_WEEKS * 7 - 1));
  const originSince = addDays(today, -(ORIGIN_WEEKS * 7 - 1));

  const [userRows, usage, making, comments, published, surveyRows, brands] = await Promise.all([
    db.execute<{ id: string; name: string | null; email: string; role: string; content_role: string | null; joined: string }>(sql`
      SELECT id, name, email, role, content_role, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS joined
      FROM users
      WHERE deactivated_at IS NULL AND email NOT LIKE '%@local.test'
    `),
    db.execute<{ user_id: string; day: string; kind: string; screen: string; brand: string | null; n: number }>(sql`
      SELECT user_id, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, kind, screen,
             CASE WHEN brand IN ('academy', 'learning-center') THEN brand END AS brand,
             count(*)::int AS n
      FROM usage_events
      WHERE user_id IS NOT NULL AND created_at >= ${since}::date
      GROUP BY 1, 2, 3, 4, 5
    `),
    db.execute<{ user_id: string; day: string; event_type: string; tool: string | null; n: number }>(sql`
      SELECT user_id, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, event_type,
             CASE WHEN event_type = 'tool_action' THEN payload->>'tool' END AS tool,
             count(*)::int AS n
      FROM content_events
      WHERE user_id IS NOT NULL AND created_at >= ${since}::date
      GROUP BY 1, 2, 3, 4
    `),
    db.execute<{ user_id: string; day: string; n: number }>(sql`
      SELECT user_id, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, count(*)::int AS n
      FROM content_comments
      WHERE user_id IS NOT NULL AND created_at >= ${since}::date
      GROUP BY 1, 2
    `),
    db.execute<{ day: string; brand: string; created_via: string | null; n: number }>(sql`
      SELECT to_char(published_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, brand, created_via, count(*)::int AS n
      FROM production_items
      WHERE status = 'Published'
        AND deleted_at IS NULL
        AND is_external = false
        AND source_type <> 'source_recording'
        AND published_at >= ${originSince}::date
        AND published_at < (${today}::date + 1)
      GROUP BY 1, 2, 3
    `),
    db.execute<{ user_id: string; answer: string | null }>(sql`
      SELECT user_id, answer FROM pmf_survey_responses WHERE round = ${SURVEY_ROUND}
    `),
    getBrands(),
  ]);

  const people: PmfPerson[] = [...userRows].map((u) => ({
    id: u.id,
    name: u.name?.trim() || u.email.split("@")[0],
    role: u.role,
    contentRole: u.content_role,
    joined: u.joined,
  }));

  let signIns = 0;
  const monthStart = addDays(today, -27);
  const rows: ActivityRow[] = [];
  for (const r of usage) {
    if (r.screen === "auth:sign-in" && r.day >= monthStart) signIns += r.n;
    rows.push({ userId: r.user_id, day: r.day, feature: featureForUsage(r.kind, r.screen, r.brand), n: r.n, made: false });
  }
  for (const r of making) {
    rows.push({ userId: r.user_id, day: r.day, feature: featureForContentEvent(r.event_type, r.tool), n: r.n, made: true });
  }
  for (const r of comments) rows.push({ userId: r.user_id, day: r.day, feature: "comments", n: r.n, made: true });

  // Usage tracking began on a known day; making actions go back further, so
  // the window starts at the first usage event, not the first content event.
  const firstUsage = [...usage].reduce<string | null>((min, r) => (!min || r.day < min ? r.day : min), null);
  const report = buildReport({ people, rows, today, start: firstUsage ?? today });

  const publishedRows: PublishedRow[] = [...published].map((r) => ({
    day: r.day,
    brand: r.brand,
    createdVia: r.created_via,
    n: r.n,
  }));
  const origin = buildOrigin(publishedRows, today, new Map(brands.map((b) => [b.slug, b.label])), ORIGIN_WEEKS);

  // Each answer is tagged with what the person does (from the last 28 days),
  // then the names are dropped: /pmf shows totals only.
  const kindOf = new Map(report.people.map((p) => [p.id, p.kind]));
  const survey = summarizeSurvey(
    [...surveyRows]
      .filter((r) => kindOf.has(r.user_id))
      .map((r) => {
        const kind = kindOf.get(r.user_id);
        const segment: SurveySegment =
          kind === "both" || kind === "makes" ? "maker" : kind === "reads" || kind === "other" ? "reader" : "inactive";
        return { answer: r.answer, segment };
      }),
    people.length,
  );

  return { report, origin, signals: buildSignals(report, origin.month.share), signIns, survey };
}
