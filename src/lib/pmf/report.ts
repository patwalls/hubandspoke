/**
 * The numbers on /pmf, worked out from per-person-per-day activity rows.
 * Pure: queries.ts fetches the rows, this file does the arithmetic, so every
 * definition below is unit-tested without a database.
 *
 * Definitions (the page prints the same words):
 *   active      — any usage event (a page view or a mark) or any making
 *                 action that day.
 *   making      — an action attributed to the person that changes content:
 *                 a `content_events` row or a comment.
 *   maker       — made something in the window. reader — active, made nothing.
 *   week        — a rolling 7 days ending today, so the latest week is never
 *                 a half-empty calendar week. Weeks count back from today.
 *   month       — the last 28 days (four whole weeks).
 */
import { FEATURES, FEATURE_BY_KEY, type FeatureGroup, type FeatureKey } from "./features";

export interface PmfPerson {
  id: string;
  name: string;
  role: string;
  contentRole: string | null;
  /** YYYY-MM-DD the account was created. */
  joined: string;
}

export interface ActivityRow {
  userId: string;
  /** YYYY-MM-DD, UTC. */
  day: string;
  feature: FeatureKey | null;
  n: number;
  /** A making action (content_events / comments), not a usage event. */
  made: boolean;
}

export type SignalStatus = "strong" | "ok" | "weak" | "na";

export interface Signal {
  key: string;
  label: string;
  value: string;
  status: SignalStatus;
  /** What the number is, in one sentence. */
  detail: string;
  /** The rule of thumb it is judged against. */
  bar: string;
}

export interface DayPoint {
  day: string;
  makers: string[];
  readers: string[];
}

export interface WeekPoint {
  start: string;
  end: string;
  active: string[];
  makers: string[];
  readers: string[];
  /** First week ever seen. Empty for the first tracked week (everyone is "new" there). */
  fresh: string[];
  retained: string[];
  resurrected: string[];
  /** Active the week before, not this week. */
  lost: string[];
}

export interface Cohort {
  start: string;
  size: number;
  names: string[];
  /** Share (0–1) of the cohort active k weeks after its first week; index 0 is 1. */
  cells: number[];
}

export interface FeatureUse {
  key: FeatureKey;
  label: string;
  group: FeatureGroup;
  what: string;
  people: string[];
  uses: number;
  /** People using it in each week, oldest first, lined up with `weeks`. */
  weekly: number[];
}

export interface PersonRow {
  id: string;
  name: string;
  role: string;
  joined: string;
  kind: "both" | "makes" | "reads" | "other" | "quiet" | "never";
  activeDays: number;
  /** One cell per day for the last 42 days, oldest first: 0 none, 1 active, 2 made something. */
  strip: number[];
  views: number;
  made: number;
  topFeatures: string[];
  lastSeen: string | null;
}

export interface PmfReport {
  today: string;
  /** First day counted. */
  start: string;
  accounts: number;
  days: DayPoint[];
  weeks: WeekPoint[];
  headline: {
    wau: number;
    wauPrev: number;
    mau: number;
    /** Mean people active per weekday over the last 28 days (today left out). */
    dauAvg: number;
    stickiness: number | null;
    makers: string[];
    readers: string[];
  };
  /** The last 28 days, by what people do. */
  segments: { both: string[]; makes: string[]; reads: string[]; other: string[] };
  cohorts: Cohort[];
  /** Across cohorts: of people who could have come back k weeks later, the share who did. */
  pooled: { week: number; rate: number; base: number }[];
  power: { label: string; note: string; people: string[] }[];
  features: FeatureUse[];
  funnel: { label: string; note: string; n: number }[];
  people: PersonRow[];
  /** Median number of features an active person used in 28 days. */
  medianFeatures: number;
}

const DAY_MS = 86_400_000;

export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}

function isWeekday(day: string): boolean {
  const d = new Date(`${day}T00:00:00Z`).getUTCDay();
  return d !== 0 && d !== 6;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

const POWER_BUCKETS: ReadonlyArray<{ label: string; note: string; min: number; max: number }> = [
  { label: "1", note: "one day", min: 1, max: 1 },
  { label: "2–4", note: "about once a week", min: 2, max: 4 },
  { label: "5–9", note: "a couple of days a week", min: 5, max: 9 },
  { label: "10–14", note: "most weekdays, half the time", min: 10, max: 14 },
  { label: "15–19", note: "nearly every weekday", min: 15, max: 19 },
  { label: "20+", note: "every weekday and then some", min: 20, max: 28 },
];

export const MAX_WEEKS = 13;

export function buildReport(input: {
  people: PmfPerson[];
  rows: ActivityRow[];
  /** YYYY-MM-DD, UTC. */
  today: string;
  /** First day with tracking. Rows before it are ignored. */
  start: string;
}): PmfReport {
  const { people, today } = input;
  const known = new Map(people.map((p) => [p.id, p]));
  const nameOf = (id: string) => known.get(id)?.name ?? "Unknown";
  const names = (ids: Iterable<string>) => [...ids].map(nameOf).sort((a, b) => a.localeCompare(b));

  // Whole rolling weeks that fit since tracking began, at least one.
  const span = Math.max(0, daysBetween(input.start, today)) + 1;
  const weekCount = Math.min(MAX_WEEKS, Math.max(1, Math.floor(span / 7)));
  const start = span >= 7 ? addDays(today, -(weekCount * 7 - 1)) : input.start;
  // Week index of a day: 0 = oldest tracked week.
  const weekOf = (day: string) => weekCount - 1 - Math.floor(daysBetween(day, today) / 7);

  const rows = input.rows.filter((r) => known.has(r.userId) && r.day >= start && r.day <= today);

  const activeByDay = new Map<string, Set<string>>();
  const madeByDay = new Map<string, Set<string>>();
  const daysOf = new Map<string, Set<string>>();
  const madeDaysOf = new Map<string, Set<string>>();
  const add = (m: Map<string, Set<string>>, k: string, v: string) => {
    let s = m.get(k);
    if (!s) m.set(k, (s = new Set()));
    s.add(v);
  };
  for (const r of rows) {
    add(activeByDay, r.day, r.userId);
    add(daysOf, r.userId, r.day);
    if (r.made) {
      add(madeByDay, r.day, r.userId);
      add(madeDaysOf, r.userId, r.day);
    }
  }

  const days: DayPoint[] = [];
  for (let d = start; d <= today; d = addDays(d, 1)) {
    const active = activeByDay.get(d) ?? new Set<string>();
    const made = madeByDay.get(d) ?? new Set<string>();
    days.push({ day: d, makers: names(made), readers: names([...active].filter((id) => !made.has(id))) });
  }

  // People per week.
  const weekActive = Array.from({ length: weekCount }, () => new Set<string>());
  const weekMade = Array.from({ length: weekCount }, () => new Set<string>());
  for (const [id, set] of daysOf) for (const d of set) weekActive[weekOf(d)].add(id);
  for (const [id, set] of madeDaysOf) for (const d of set) weekMade[weekOf(d)].add(id);
  const firstWeek = new Map<string, number>();
  weekActive.forEach((set, i) => set.forEach((id) => !firstWeek.has(id) && firstWeek.set(id, i)));

  const weeks: WeekPoint[] = weekActive.map((active, i) => {
    const prev = i > 0 ? weekActive[i - 1] : new Set<string>();
    const ids = [...active];
    return {
      start: addDays(start, i * 7),
      end: addDays(start, i * 7 + 6),
      active: names(ids),
      makers: names(weekMade[i]),
      readers: names(ids.filter((id) => !weekMade[i].has(id))),
      fresh: i === 0 ? [] : names(ids.filter((id) => firstWeek.get(id) === i)),
      retained: i === 0 ? names(ids) : names(ids.filter((id) => prev.has(id))),
      resurrected: names(ids.filter((id) => i > 0 && !prev.has(id) && (firstWeek.get(id) ?? i) < i)),
      lost: names([...prev].filter((id) => !active.has(id))),
    };
  });

  // The last 28 days.
  const monthStart = addDays(today, -27) < start ? start : addDays(today, -27);
  const inMonth = (d: string) => d >= monthStart;
  const monthActive = new Set<string>();
  const monthMade = new Set<string>();
  const monthDays = new Map<string, number>();
  for (const [id, set] of daysOf) {
    const n = [...set].filter(inMonth).length;
    if (n > 0) {
      monthActive.add(id);
      monthDays.set(id, n);
    }
  }
  for (const [id, set] of madeDaysOf) if ([...set].some(inMonth)) monthMade.add(id);

  // Feature use in the last 28 days + per week.
  const featPeople = new Map<FeatureKey, Set<string>>();
  const featUses = new Map<FeatureKey, number>();
  const featWeekly = new Map<FeatureKey, Set<string>[]>();
  const perPersonFeat = new Map<string, Map<FeatureKey, number>>();
  const views = new Map<string, number>();
  const made = new Map<string, number>();
  for (const r of rows) {
    if (inMonth(r.day)) {
      const tally = r.made ? made : views;
      tally.set(r.userId, (tally.get(r.userId) ?? 0) + r.n);
    }
    if (!r.feature) continue;
    let w = featWeekly.get(r.feature);
    if (!w) featWeekly.set(r.feature, (w = Array.from({ length: weekCount }, () => new Set<string>())));
    w[weekOf(r.day)].add(r.userId);
    if (!inMonth(r.day)) continue;
    let s = featPeople.get(r.feature);
    if (!s) featPeople.set(r.feature, (s = new Set()));
    s.add(r.userId);
    featUses.set(r.feature, (featUses.get(r.feature) ?? 0) + r.n);
    let pf = perPersonFeat.get(r.userId);
    if (!pf) perPersonFeat.set(r.userId, (pf = new Map()));
    pf.set(r.feature, (pf.get(r.feature) ?? 0) + r.n);
  }
  const features: FeatureUse[] = FEATURES.map((f) => ({
    key: f.key,
    label: f.label,
    group: f.group,
    what: f.what,
    people: names(featPeople.get(f.key) ?? []),
    uses: featUses.get(f.key) ?? 0,
    weekly: (featWeekly.get(f.key) ?? []).map((s) => s.size).concat(featWeekly.has(f.key) ? [] : Array(weekCount).fill(0)),
  })).sort((a, b) => b.people.length - a.people.length || b.uses - a.uses);

  const readsReports = (id: string) =>
    [...(perPersonFeat.get(id)?.keys() ?? [])].some((k) => FEATURE_BY_KEY.get(k)?.group === "reporting");
  const kindOf = (id: string): PersonRow["kind"] => {
    if (!monthActive.has(id)) return daysOf.has(id) ? "quiet" : "never";
    const makes = monthMade.has(id);
    const reads = readsReports(id);
    return makes && reads ? "both" : makes ? "makes" : reads ? "reads" : "other";
  };
  const segIds = { both: [] as string[], makes: [] as string[], reads: [] as string[], other: [] as string[] };
  for (const id of monthActive) {
    const k = kindOf(id);
    if (k === "both" || k === "makes" || k === "reads" || k === "other") segIds[k].push(id);
  }

  // Stickiness: people on a typical weekday against people in the month.
  const weekdays: string[] = [];
  for (let d = monthStart; d < today; d = addDays(d, 1)) if (isWeekday(d)) weekdays.push(d);
  const dauAvg = weekdays.length
    ? weekdays.reduce((sum, d) => sum + (activeByDay.get(d)?.size ?? 0), 0) / weekdays.length
    : 0;

  // Retention by the week a person was first seen.
  const cohorts: Cohort[] = [];
  for (let c = 0; c < weekCount; c++) {
    const ids = [...firstWeek].filter(([, w]) => w === c).map(([id]) => id);
    if (ids.length === 0) continue;
    const cells: number[] = [];
    for (let k = 0; c + k < weekCount; k++) {
      cells.push(ids.filter((id) => weekActive[c + k].has(id)).length / ids.length);
    }
    cohorts.push({ start: addDays(start, c * 7), size: ids.length, names: names(ids), cells });
  }
  const pooled: PmfReport["pooled"] = [];
  for (let k = 0; k < weekCount; k++) {
    let base = 0;
    let back = 0;
    for (const [id, c] of firstWeek) {
      if (c + k >= weekCount) continue;
      base += 1;
      if (weekActive[c + k].has(id)) back += 1;
    }
    if (base > 0) pooled.push({ week: k, rate: back / base, base });
  }

  const power = POWER_BUCKETS.map((b) => ({
    label: b.label,
    note: b.note,
    people: names([...monthDays].filter(([, n]) => n >= b.min && n <= b.max).map(([id]) => id)),
  }));

  const last = weekCount - 1;
  const habit = [...monthActive].filter((id) =>
    [0, 1, 2, 3].every((back) => last - back >= 0 && weekActive[last - back].has(id)),
  );
  const funnel = [
    { label: "Have an account", note: "everyone invited, minus deactivated", n: people.length },
    { label: "Opened it at all", note: "since tracking began", n: daysOf.size },
    { label: "Active this month", note: "any of the last 28 days", n: monthActive.size },
    { label: "Active this week", note: "any of the last 7 days", n: weekActive[last].size },
    { label: "Weekly habit", note: "active in each of the last 4 weeks", n: weekCount >= 4 ? habit.length : 0 },
    { label: "Made content this month", note: "at least one making action", n: monthMade.size },
  ];

  const stripStart = addDays(today, -41);
  const peopleRows: PersonRow[] = people
    .map((p) => {
      const mine = daysOf.get(p.id) ?? new Set<string>();
      const mineMade = madeDaysOf.get(p.id) ?? new Set<string>();
      const strip: number[] = [];
      for (let d = stripStart; d <= today; d = addDays(d, 1)) strip.push(mineMade.has(d) ? 2 : mine.has(d) ? 1 : 0);
      const top = [...(perPersonFeat.get(p.id) ?? [])]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([k]) => FEATURE_BY_KEY.get(k)?.label ?? k);
      return {
        id: p.id,
        name: p.name,
        role: p.contentRole ? `${p.role} · ${p.contentRole}` : p.role,
        joined: p.joined,
        kind: kindOf(p.id),
        activeDays: monthDays.get(p.id) ?? 0,
        strip,
        views: views.get(p.id) ?? 0,
        made: made.get(p.id) ?? 0,
        topFeatures: top,
        lastSeen: mine.size ? [...mine].sort().at(-1)! : null,
      };
    })
    .sort(
      (a, b) =>
        b.activeDays - a.activeDays ||
        (b.lastSeen ?? "").localeCompare(a.lastSeen ?? "") ||
        a.name.localeCompare(b.name),
    );

  const mau = monthActive.size;
  return {
    today,
    start,
    accounts: people.length,
    days,
    weeks,
    headline: {
      wau: weekActive[last].size,
      wauPrev: last > 0 ? weekActive[last - 1].size : 0,
      mau,
      dauAvg,
      stickiness: mau > 0 && weekdays.length > 0 ? dauAvg / mau : null,
      makers: names(monthMade),
      readers: names([...monthActive].filter((id) => !monthMade.has(id))),
    },
    segments: {
      both: names(segIds.both),
      makes: names(segIds.makes),
      reads: names(segIds.reads),
      other: names(segIds.other),
    },
    cohorts,
    pooled,
    power,
    features,
    funnel,
    people: peopleRows,
    medianFeatures: median([...monthActive].map((id) => perPersonFeat.get(id)?.size ?? 0)),
  };
}

const pct = (v: number) => `${Math.round(v * 100)}%`;
const grade = (v: number | null, strong: number, ok: number): SignalStatus =>
  v === null ? "na" : v >= strong ? "strong" : v >= ok ? "ok" : "weak";

/**
 * The scorecard: six behaviours that separate a product people need from one
 * they were told to try. The bars are rules of thumb for a team work tool,
 * not laws; the page says so.
 */
export function buildSignals(report: PmfReport, madeHereShare: number | null): Signal[] {
  const { headline, accounts, pooled, power, weeks } = report;
  const week4 = pooled.find((p) => p.week === 4) ?? null;
  const powerUsers = power.filter((b) => ["10–14", "15–19", "20+"].includes(b.label)).flatMap((b) => b.people).length;
  const powerShare = headline.mau > 0 ? powerUsers / headline.mau : null;
  const activation = accounts > 0 ? headline.mau / accounts : null;
  return [
    {
      key: "retention",
      label: "They come back",
      value: week4 ? pct(week4.rate) : "—",
      status: grade(week4?.rate ?? null, 0.7, 0.4),
      detail: week4
        ? `${Math.round(week4.rate * week4.base)} of ${week4.base} people were active again 4 weeks after their first tracked week.`
        : `Needs 5 weeks of tracking; there are ${weeks.length}.`,
      bar: "70%+ strong, under 40% weak",
    },
    {
      key: "stickiness",
      label: "It is a daily tool",
      value: headline.stickiness === null ? "—" : pct(headline.stickiness),
      status: grade(headline.stickiness, 0.4, 0.2),
      detail: `${headline.dauAvg.toFixed(1)} people on a typical weekday, of ${headline.mau} active this month.`,
      bar: "40%+ strong, under 20% weak",
    },
    {
      key: "power",
      label: "It has power users",
      value: powerShare === null ? "—" : pct(powerShare),
      status: grade(powerShare, 0.3, 0.15),
      detail: `${powerUsers} of ${headline.mau} active people used it 10 or more of the last 28 days.`,
      bar: "30%+ strong, under 15% weak",
    },
    {
      key: "activation",
      label: "The team is on it",
      value: activation === null ? "—" : pct(activation),
      status: grade(activation, 0.7, 0.4),
      detail: `${headline.mau} of ${accounts} accounts were active in the last 28 days.`,
      bar: "70%+ strong, under 40% weak",
    },
    {
      key: "breadth",
      label: "They use more than one thing",
      value: `${report.medianFeatures}`,
      status: grade(headline.mau > 0 ? report.medianFeatures : null, 6, 3),
      detail: `The median active person used ${report.medianFeatures} of ${report.features.length} features this month.`,
      bar: "6+ strong, under 3 weak",
    },
    {
      key: "made-here",
      label: "The work happens here",
      value: madeHereShare === null ? "—" : pct(madeHereShare),
      status: grade(madeHereShare, 0.5, 0.25),
      detail: "Share of posts published in the last 28 days that were made in Hub & Spoke, not just pulled in from a feed.",
      bar: "50%+ strong, under 25% weak",
    },
  ];
}
