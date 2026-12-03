"use client";

import { useMemo, useState, type ReactNode } from "react";
import { ArrowDownRight, ArrowUpRight, Check, Clock, Minus, TrendingDown } from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { GROUP_LABEL, type FeatureGroup } from "@/lib/pmf/features";
import type { PmfData } from "@/lib/pmf/queries";
import type { PersonRow, SignalStatus } from "@/lib/pmf/report";
import { SEGMENT_MIN_ANSWERS, SURVEY_ANSWERS, SURVEY_BAR, SURVEY_MIN_ANSWERS, SURVEY_QUESTION, type SurveyTally } from "@/lib/pmf/survey";
import { cn } from "@/lib/utils";

// One colour per meaning, the same everywhere on the page.
const C = {
  making: "var(--viz-1)",
  looking: "var(--viz-2)",
  fresh: "var(--viz-3)",
  back: "var(--viz-4)",
  rest: "var(--viz-other)",
};
const AXIS_TICK = { fill: "var(--muted-foreground)", fontSize: 11 };

const fmtDay = (day: string, withYear = false) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(withYear ? { year: "numeric" } : {}),
    timeZone: "UTC",
  });
const fmtWeekday = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });
const pct = (v: number | null) => (v === null ? "—" : `${Math.round(v * 100)}%`);
const num = (n: number) => n.toLocaleString("en-US");
const people = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;

/** "Ann, Bo, Cy and 4 more" — names matter on a team this size. */
function nameList(names: string[], max = 8): string {
  if (names.length === 0) return "Nobody";
  if (names.length <= max) return names.join(", ");
  return `${names.slice(0, max).join(", ")} and ${names.length - max} more`;
}

function Section({ title, sub, children, id }: { title: string; sub?: ReactNode; children: ReactNode; id: string }) {
  return (
    <section aria-labelledby={id} className="space-y-3">
      <div>
        <h2 id={id} className="text-base font-semibold tracking-tight text-foreground">
          {title}
        </h2>
        {sub ? <p className="mt-0.5 max-w-3xl text-sm text-muted-foreground">{sub}</p> : null}
      </div>
      {children}
    </section>
  );
}

function Panel({ title, sub, children, className, action }: { title?: string; sub?: ReactNode; children: ReactNode; className?: string; action?: ReactNode }) {
  return (
    <div className={cn("rounded-xl bg-card p-4 ring-1 ring-foreground/10", className)}>
      {title ? (
        <div className="mb-3 flex items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-medium text-foreground">{title}</h3>
            {sub ? <p className="mt-0.5 text-xs text-muted-foreground">{sub}</p> : null}
          </div>
          {action}
        </div>
      ) : null}
      {children}
    </div>
  );
}

function Tip({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="max-w-72 rounded-md border border-border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md">
      <div className="mb-1 font-medium">{title}</div>
      <div className="space-y-1">{children}</div>
    </div>
  );
}

function TipRow({ color, label, value, names }: { color?: string; label: string; value: ReactNode; names?: string[] }) {
  return (
    <div>
      <div className="flex items-center gap-1.5">
        {color ? <span className="size-2 shrink-0 rounded-sm" style={{ background: color }} /> : null}
        <span className="text-muted-foreground">{label}</span>
        <span className="ml-auto pl-3 font-medium tabular-nums">{value}</span>
      </div>
      {names && names.length > 0 ? <div className="pl-3.5 text-[11px] leading-snug text-muted-foreground">{nameList(names)}</div> : null}
    </div>
  );
}

function Legend({ items }: { items: { color: string; label: string }[] }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {items.map((i) => (
        <span key={i.label} className="inline-flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm" style={{ background: i.color }} />
          {i.label}
        </span>
      ))}
    </div>
  );
}

const STATUS: Record<SignalStatus, { label: string; className: string; icon: ReactNode }> = {
  strong: { label: "Strong", className: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400", icon: <Check className="size-3" /> },
  ok: { label: "Okay", className: "bg-amber-500/10 text-amber-700 dark:text-amber-400", icon: <Minus className="size-3" /> },
  weak: { label: "Weak", className: "bg-red-500/10 text-red-700 dark:text-red-400", icon: <TrendingDown className="size-3" /> },
  na: { label: "Too early", className: "bg-muted text-muted-foreground", icon: <Clock className="size-3" /> },
};

function Stat({ label, value, sub, title }: { label: string; value: ReactNode; sub?: ReactNode; title?: string }) {
  return (
    <div className="rounded-xl bg-card p-4 ring-1 ring-foreground/10" title={title}>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums tracking-tight text-foreground">{value}</div>
      {sub ? <div className="mt-1 text-xs text-muted-foreground">{sub}</div> : null}
    </div>
  );
}

function Change({ now, before, unit }: { now: number; before: number; unit: string }) {
  const d = now - before;
  const Icon = d > 0 ? ArrowUpRight : d < 0 ? ArrowDownRight : Minus;
  return (
    <span className="inline-flex items-center gap-0.5">
      <Icon className="size-3" />
      {d === 0 ? "same as" : `${Math.abs(d)} ${d > 0 ? "more than" : "fewer than"}`} {unit}
    </span>
  );
}

/** A share bar: `value` of `total`, drawn in one colour on a muted track. */
function ShareBar({ value, total, color }: { value: number; total: number; color: string }) {
  const w = total > 0 ? Math.max(value > 0 ? 2 : 0, (value / total) * 100) : 0;
  return (
    <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
      <div className="h-full rounded-full" style={{ width: `${w}%`, background: color }} />
    </div>
  );
}

function Pills<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: { value: T; label: string }[]; label: string }) {
  return (
    <div role="group" aria-label={label} className="inline-flex rounded-md border border-border p-0.5 text-xs">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            "rounded px-2 py-1 transition-colors",
            value === o.value ? "bg-accent font-medium text-foreground" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

const KIND: Record<PersonRow["kind"], { label: string; className: string }> = {
  both: { label: "Makes + reads reports", className: "bg-[color-mix(in_oklab,var(--viz-1)_14%,transparent)] text-foreground" },
  makes: { label: "Makes content", className: "bg-[color-mix(in_oklab,var(--viz-1)_14%,transparent)] text-foreground" },
  reads: { label: "Reads reports", className: "bg-[color-mix(in_oklab,var(--viz-2)_16%,transparent)] text-foreground" },
  other: { label: "Looks around", className: "bg-muted text-muted-foreground" },
  quiet: { label: "Gone quiet", className: "bg-muted text-muted-foreground" },
  never: { label: "Never opened", className: "bg-muted text-muted-foreground" },
};

export function PmfDashboard({ data }: { data: PmfData }) {
  const { report, origin, signals, signIns, survey } = data;
  const { headline, weeks, segments } = report;
  const [grain, setGrain] = useState<"day" | "week">("day");
  const [group, setGroup] = useState<FeatureGroup | "all">("all");

  const activity = useMemo(
    () =>
      grain === "day"
        ? report.days.map((d, i) => ({
            i,
            label: fmtDay(d.day),
            title: `${fmtWeekday(d.day)}, ${fmtDay(d.day)}`,
            making: d.makers.length,
            looking: d.readers.length,
            makers: d.makers,
            readers: d.readers,
          }))
        : weeks.map((w, i) => ({
            i,
            label: fmtDay(w.end),
            title: `${fmtDay(w.start)} – ${fmtDay(w.end)}`,
            making: w.makers.length,
            looking: w.readers.length,
            makers: w.makers,
            readers: w.readers,
          })),
    [grain, report.days, weeks],
  );

  // The first tracked week has no "new" or "back": everyone was already there.
  const flow = weeks.slice(1).map((w, i) => ({
    i,
    label: fmtDay(w.end),
    title: `${fmtDay(w.start)} – ${fmtDay(w.end)}`,
    stayed: w.retained.length,
    fresh: w.fresh.length,
    back: w.resurrected.length,
    w,
  }));

  const curve = report.pooled.map((p) => ({ ...p, label: p.week === 0 ? "First week" : `+${p.week}w`, pct: Math.round(p.rate * 100) }));
  const maxCohortWeeks = Math.max(0, ...report.cohorts.map((c) => c.cells.length));
  const powerMax = Math.max(1, ...report.power.map((b) => b.people.length));
  const originWeeks = origin.weeks.map((w, i) => ({
    i,
    label: fmtDay(w.end),
    title: `${fmtDay(w.start)} – ${fmtDay(w.end)}`,
    made: w.made,
    pulled: w.pulled,
    share: w.share,
  }));
  const shownFeatures = report.features.filter((f) => group === "all" || f.group === group);
  const unused = report.features.filter((f) => f.people.length === 0);
  const funnelTop = Math.max(1, report.funnel[0]?.n ?? 1);
  const monthTotal = origin.month.made + origin.month.pulled;
  const noData = report.headline.mau === 0 && report.people.every((p) => p.kind === "never");

  return (
    <div className="space-y-8 pb-10" data-testid="pmf-dashboard">
      <header>
        <h1 className="text-xl font-semibold tracking-tight text-foreground">Analytics</h1>
        <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
          Who uses Hub &amp; Spoke, how often, for what, and how much of what gets published is made here. Counted from{" "}
          {fmtDay(report.start, true)} to today, {report.accounts} accounts. A week is the last 7 days, a month the last 28; days are UTC.
        </p>
      </header>

      {noData ? (
        <Panel>
          <p className="text-sm text-muted-foreground">No usage has been recorded yet. This page fills in as people open the app.</p>
        </Panel>
      ) : null}

      <Section
        id="pmf-signals"
        title="Is it working?"
        sub="Six behaviours that separate a tool people need from one they were asked to try. The bars are rules of thumb for a team work tool, not laws."
      >
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {signals.map((s) => (
            <div key={s.key} className="rounded-xl bg-card p-4 ring-1 ring-foreground/10" data-testid={`pmf-signal-${s.key}`}>
              <div className="flex items-center justify-between gap-2">
                <div className="text-sm font-medium text-foreground">{s.label}</div>
                <span className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium", STATUS[s.status].className)}>
                  {STATUS[s.status].icon}
                  {STATUS[s.status].label}
                </span>
              </div>
              <div className="mt-2 text-3xl font-semibold tabular-nums tracking-tight text-foreground">{s.value}</div>
              <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">{s.detail}</p>
              <p className="mt-1 text-[11px] text-muted-foreground/80">Bar: {s.bar}</p>
            </div>
          ))}
        </div>
      </Section>

      <Section
        id="pmf-survey"
        title="Would they miss it?"
        sub={
          <>
            Everyone is asked once, in a pop-up: &ldquo;{SURVEY_QUESTION}&rdquo; This is Sean Ellis&apos;s product-market-fit
            question. The number that matters is the share who say very disappointed; {Math.round(SURVEY_BAR * 100)}% is his bar.
            Answers are totals only, never names.{" "}
            <a href="/pmf?pmf-survey=1" className="underline underline-offset-2 hover:text-foreground">
              See the pop-up
            </a>
          </>
        }
      >
        <div className="grid gap-3 lg:grid-cols-3" data-testid="pmf-survey-results">
          <div className="rounded-xl bg-card p-4 ring-1 ring-foreground/10">
            <div className="flex items-center justify-between gap-2">
              <div className="text-sm font-medium text-foreground">Very disappointed</div>
              <span className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium", STATUS[survey.status].className)}>
                {STATUS[survey.status].icon}
                {survey.status === "na" ? "Too few answers" : STATUS[survey.status].label}
              </span>
            </div>
            <div className="mt-2 text-3xl font-semibold tabular-nums tracking-tight text-foreground" data-testid="pmf-survey-share">
              {pct(survey.veryShare)}
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
              {survey.answers === 0
                ? "Nobody has answered yet. The pop-up shows the next time each person opens the app."
                : `${survey.very} of ${survey.answers} ${survey.answers === 1 ? "answer" : "answers"}.`}{" "}
              {survey.answers > 0 && survey.answers < SURVEY_MIN_ANSWERS ? `Graded once ${SURVEY_MIN_ANSWERS} people have answered.` : ""}
            </p>
            <p className="mt-1 text-[11px] text-muted-foreground/80">
              {survey.answers} of {survey.asked} accounts answered
              {survey.skipped > 0 ? `, ${survey.skipped} closed it without answering` : ""}.
            </p>
          </div>

          <Panel title="All answers">
            <div className="space-y-2.5">
              {SURVEY_ANSWERS.map((a) => (
                <div key={a.value}>
                  <div className="flex items-baseline justify-between gap-3 text-sm">
                    <span className="text-foreground">{a.label}</span>
                    <span className="shrink-0 tabular-nums text-foreground">
                      <span className="font-medium">{survey[a.value]}</span>
                      {survey.answers > 0 ? (
                        <span className="ml-1.5 text-xs text-muted-foreground">{pct(survey[a.value] / survey.answers)}</span>
                      ) : null}
                    </span>
                  </div>
                  <div className="mt-1">
                    <ShareBar value={survey[a.value]} total={survey.answers} color={a.value === "very" ? C.making : C.rest} />
                  </div>
                </div>
              ))}
            </div>
          </Panel>

          <Panel title="By what they do" sub="Fit usually shows up in one group first.">
            <div className="space-y-2.5">
              {(
                [
                  ["People who make content", survey.bySegment.maker],
                  ["People who only look", survey.bySegment.reader],
                  ["Not active this month", survey.bySegment.inactive],
                ] as [string, SurveyTally][]
              ).map(([label, t]) => (
                <div key={label}>
                  <div className="flex items-baseline justify-between gap-3 text-sm">
                    <span className="text-foreground">{label}</span>
                    <span className="shrink-0 tabular-nums text-foreground">
                      {t.answers === 0 ? (
                        <span className="text-xs text-muted-foreground">No answers yet</span>
                      ) : t.hidden ? (
                        <span className="text-xs text-muted-foreground">
                          {t.answers} {t.answers === 1 ? "answer" : "answers"}, shown from {SEGMENT_MIN_ANSWERS} up
                        </span>
                      ) : (
                        <>
                          <span className="font-medium">{pct(t.veryShare)}</span>
                          <span className="ml-1.5 text-xs text-muted-foreground">
                            {t.very} of {t.answers} very disappointed
                          </span>
                        </>
                      )}
                    </span>
                  </div>
                  <div className="mt-1">
                    <ShareBar value={t.very} total={t.answers} color={C.making} />
                  </div>
                </div>
              ))}
            </div>
          </Panel>
        </div>
      </Section>

      <Section
        id="pmf-people"
        title="People using it"
        sub="Active means the person opened any page or did anything that day. Making means they changed content: an edit, a status move, a render, a cross-post, a comment."
      >
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <Stat
            label="Active this week"
            value={headline.wau}
            sub={<Change now={headline.wau} before={headline.wauPrev} unit="the week before" />}
          />
          <Stat label="Active this month" value={headline.mau} sub={`of ${report.accounts} accounts (${pct(report.accounts ? headline.mau / report.accounts : null)})`} />
          <Stat label="On a typical weekday" value={headline.dauAvg.toFixed(1)} sub="mean people active, last 28 days" />
          <Stat
            label="Make content"
            value={headline.makers.length}
            sub="made something this month"
            title={nameList(headline.makers, 40)}
          />
          <Stat
            label="Only look"
            value={headline.readers.length}
            sub="active this month, made nothing"
            title={nameList(headline.readers, 40)}
          />
        </div>

        <Panel
          title={grain === "day" ? "People active each day" : "People active each week"}
          sub="Each bar is split into people who made something and people who only looked."
          action={
            <Pills
              label="Bar size"
              value={grain}
              onChange={setGrain}
              options={[
                { value: "day", label: "Daily" },
                { value: "week", label: "Weekly" },
              ]}
            />
          }
        >
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={activity} margin={{ top: 4, right: 4, bottom: 0, left: 0 }} barCategoryGap={grain === "day" ? "18%" : "30%"}>
                <CartesianGrid vertical={false} stroke="var(--border)" />
                <XAxis dataKey="label" tickLine={false} axisLine={{ stroke: "var(--border)" }} tick={AXIS_TICK} interval="preserveStartEnd" minTickGap={28} dy={6} />
                <YAxis tickLine={false} axisLine={false} tick={AXIS_TICK} width={28} allowDecimals={false} />
                <Tooltip
                  cursor={{ fill: "var(--accent)", opacity: 0.5 }}
                  isAnimationActive={false}
                  content={({ active, payload }) => {
                    const p = payload?.[0]?.payload as (typeof activity)[number] | undefined;
                    if (!active || !p) return null;
                    return (
                      <Tip title={p.title}>
                        <TipRow color={C.making} label="Made something" value={p.making} names={p.makers} />
                        <TipRow color={C.looking} label="Only looked" value={p.looking} names={p.readers} />
                        <TipRow label="Active" value={p.making + p.looking} />
                      </Tip>
                    );
                  }}
                />
                <Bar dataKey="making" stackId="a" fill={C.making} stroke="var(--card)" strokeWidth={1} isAnimationActive={false} />
                <Bar dataKey="looking" stackId="a" fill={C.looking} stroke="var(--card)" strokeWidth={1} radius={[3, 3, 0, 0]} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <div className="mt-3">
            <Legend items={[{ color: C.making, label: "Made something" }, { color: C.looking, label: "Only looked" }]} />
          </div>
        </Panel>

        <div className="grid gap-3 lg:grid-cols-2">
          <Panel title="What people do here, this month" sub="Reading reports = opened the Dashboard, Content list, Formats, Winners or Coverage.">
            <div className="space-y-3">
              {(
                [
                  { key: "both", label: "Make content and read reports", names: segments.both, color: C.making },
                  { key: "makes", label: "Make content, never open reports", names: segments.makes, color: C.making },
                  { key: "reads", label: "Read reports, make nothing", names: segments.reads, color: C.looking },
                  { key: "other", label: "Open it, do neither", names: segments.other, color: C.rest },
                ] as const
              ).map((s) => (
                <div key={s.key} data-testid={`pmf-segment-${s.key}`}>
                  <div className="flex items-baseline justify-between gap-3 text-sm">
                    <span className="text-foreground">{s.label}</span>
                    <span className="font-medium tabular-nums text-foreground">{s.names.length}</span>
                  </div>
                  <div className="mt-1">
                    <ShareBar value={s.names.length} total={headline.mau} color={s.color} />
                  </div>
                  <div className="mt-1 text-xs text-muted-foreground">{nameList(s.names, 12)}</div>
                </div>
              ))}
            </div>
          </Panel>

          <Panel title="From invited to habit" sub="How far the team gets. Each bar is people, out of everyone with an account.">
            <div className="space-y-2.5">
              {report.funnel.map((f) => (
                <div key={f.label}>
                  <div className="flex items-baseline justify-between gap-3 text-sm">
                    <span className="text-foreground">
                      {f.label} <span className="text-xs text-muted-foreground">· {f.note}</span>
                    </span>
                    <span className="shrink-0 tabular-nums text-foreground">
                      <span className="font-medium">{f.n}</span>
                      <span className="ml-1.5 text-xs text-muted-foreground">{pct(f.n / funnelTop)}</span>
                    </span>
                  </div>
                  <div className="mt-1">
                    <ShareBar value={f.n} total={funnelTop} color={C.making} />
                  </div>
                </div>
              ))}
            </div>
            <p className="mt-3 text-xs text-muted-foreground">
              {signIns > 0 ? `${num(signIns)} sign-ins in the last 28 days. ` : "Sign-ins are recorded from today on. "}
              Sessions last weeks, so visits are counted from page views, not sign-ins.
            </p>
          </Panel>
        </div>
      </Section>

      <Section
        id="pmf-retention"
        title="Do they come back?"
        sub="The clearest sign of fit: people who start using it keep using it. A retention line that flattens instead of sliding to zero means it has become part of the job."
      >
        <div className="grid gap-3 lg:grid-cols-2">
          <Panel title="Still active, weeks after first seen" sub="Everyone pooled. The first tracked week is the team that was already here, not new sign-ups.">
            <div className="h-56">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={curve} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
                  <CartesianGrid vertical={false} stroke="var(--border)" />
                  <XAxis dataKey="label" tickLine={false} axisLine={{ stroke: "var(--border)" }} tick={AXIS_TICK} dy={6} />
                  <YAxis domain={[0, 100]} ticks={[0, 25, 50, 75, 100]} tickLine={false} axisLine={false} tick={AXIS_TICK} width={36} tickFormatter={(v: number) => `${v}%`} />
                  <Tooltip
                    cursor={{ stroke: "var(--muted-foreground)", strokeWidth: 1, strokeDasharray: "3 3" }}
                    isAnimationActive={false}
                    content={({ active, payload }) => {
                      const p = payload?.[0]?.payload as (typeof curve)[number] | undefined;
                      if (!active || !p) return null;
                      return (
                        <Tip title={p.week === 0 ? "First week" : `${p.week} week${p.week === 1 ? "" : "s"} later`}>
                          <TipRow color={C.making} label="Still active" value={`${p.pct}%`} />
                          <TipRow label="Out of" value={people(p.base)} />
                        </Tip>
                      );
                    }}
                  />
                  <Line type="monotone" dataKey="pct" stroke={C.making} strokeWidth={2} dot={{ r: 3, fill: C.making, stroke: "var(--card)", strokeWidth: 2 }} activeDot={{ r: 5 }} isAnimationActive={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </Panel>

          <Panel title="Each week's people" sub="Stayed from the week before, new this week, or back after a gap. Hover for who left.">
            <div className="h-56">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={flow} margin={{ top: 8, right: 4, bottom: 0, left: 0 }} barCategoryGap="30%">
                  <CartesianGrid vertical={false} stroke="var(--border)" />
                  <XAxis dataKey="label" tickLine={false} axisLine={{ stroke: "var(--border)" }} tick={AXIS_TICK} dy={6} />
                  <YAxis tickLine={false} axisLine={false} tick={AXIS_TICK} width={28} allowDecimals={false} />
                  <Tooltip
                    cursor={{ fill: "var(--accent)", opacity: 0.5 }}
                    isAnimationActive={false}
                    content={({ active, payload }) => {
                      const p = payload?.[0]?.payload as (typeof flow)[number] | undefined;
                      if (!active || !p) return null;
                      return (
                        <Tip title={p.title}>
                          <TipRow color={C.rest} label="Stayed" value={p.stayed} />
                          <TipRow color={C.fresh} label="New" value={p.fresh} names={p.w.fresh} />
                          <TipRow color={C.back} label="Back after a gap" value={p.back} names={p.w.resurrected} />
                          <TipRow label="Left since last week" value={p.w.lost.length} names={p.w.lost} />
                        </Tip>
                      );
                    }}
                  />
                  <Bar dataKey="stayed" stackId="a" fill={C.rest} stroke="var(--card)" strokeWidth={1} isAnimationActive={false} />
                  <Bar dataKey="fresh" stackId="a" fill={C.fresh} stroke="var(--card)" strokeWidth={1} isAnimationActive={false} />
                  <Bar dataKey="back" stackId="a" fill={C.back} stroke="var(--card)" strokeWidth={1} radius={[3, 3, 0, 0]} isAnimationActive={false} />
                </BarChart>
              </ResponsiveContainer>
            </div>
            <div className="mt-3">
              <Legend items={[{ color: C.rest, label: "Stayed" }, { color: C.fresh, label: "New" }, { color: C.back, label: "Back after a gap" }]} />
            </div>
          </Panel>
        </div>

        <div className="grid gap-3 lg:grid-cols-2">
          <Panel title="By the week they were first seen" sub="Each row is a group of people; each cell is the share of them active that many weeks later.">
            <div className="overflow-x-auto">
              <table className="w-full border-separate border-spacing-0.5 text-xs" data-testid="pmf-cohorts">
                <thead>
                  <tr className="text-muted-foreground">
                    <th className="px-1 py-1 text-left font-normal">First seen</th>
                    <th className="px-1 py-1 text-right font-normal">People</th>
                    {Array.from({ length: maxCohortWeeks }, (_, k) => (
                      <th key={k} className="px-1 py-1 text-center font-normal">
                        {k === 0 ? "Wk 0" : `+${k}`}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {report.cohorts.map((c) => (
                    <tr key={c.start}>
                      <td className="whitespace-nowrap px-1 py-1 text-foreground" title={nameList(c.names, 40)}>
                        Week of {fmtDay(c.start)}
                      </td>
                      <td className="px-1 py-1 text-right tabular-nums text-foreground">{c.size}</td>
                      {Array.from({ length: maxCohortWeeks }, (_, k) => {
                        const v = c.cells[k];
                        if (v === undefined) return <td key={k} />;
                        return (
                          <td
                            key={k}
                            className="rounded px-1 py-1 text-center tabular-nums text-foreground"
                            style={{ background: `color-mix(in oklab, var(--viz-1) ${Math.round(v * 45)}%, transparent)` }}
                            title={`${Math.round(v * c.size)} of ${c.size}`}
                          >
                            {Math.round(v * 100)}%
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>

          <Panel title="How many days they show up" sub="Days active out of the last 28. A hump on the right is a core of people who live in it; all on the left means casual check-ins.">
            <div className="flex h-44 items-end gap-2" data-testid="pmf-power">
              {report.power.map((b) => (
                <div key={b.label} className="group relative flex h-full flex-1 flex-col items-center justify-end" title={`${b.note}: ${nameList(b.people, 40)}`}>
                  <div className="mb-1 text-xs font-medium tabular-nums text-foreground">{b.people.length}</div>
                  <div
                    className="w-full max-w-16 rounded-t"
                    style={{ height: `${(b.people.length / powerMax) * 78}%`, minHeight: b.people.length ? 3 : 1, background: b.people.length ? C.making : "var(--border)" }}
                  />
                </div>
              ))}
            </div>
            <div className="mt-1 flex gap-2 border-t border-border pt-1">
              {report.power.map((b) => (
                <div key={b.label} className="flex-1 text-center text-[11px] text-muted-foreground">
                  {b.label}
                  <span className="hidden sm:inline">{b.label === "1" ? " day" : " days"}</span>
                </div>
              ))}
            </div>
            <p className="mt-3 text-xs text-muted-foreground">
              Most days: {nameList([...(report.power.at(-1)?.people ?? []), ...(report.power.at(-2)?.people ?? [])], 10)}.
            </p>
          </Panel>
        </div>
      </Section>

      <Section
        id="pmf-features"
        title="Which features get used"
        sub={`People who used each feature in the last 28 days, out of ${headline.mau} active. ${unused.length === 0 ? "Every feature was used by someone." : `${unused.length} of ${report.features.length} were used by nobody.`}`}
      >
        <Panel>
          <div className="mb-3">
            <Pills
              label="Feature group"
              value={group}
              onChange={setGroup}
              options={[
                { value: "all", label: "All" },
                { value: "reporting", label: GROUP_LABEL.reporting },
                { value: "making", label: GROUP_LABEL.making },
                { value: "shared", label: GROUP_LABEL.shared },
                { value: "setup", label: GROUP_LABEL.setup },
              ]}
            />
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm" data-testid="pmf-features">
              <thead>
                <tr className="border-b border-border text-left text-xs text-muted-foreground">
                  <th className="py-2 pr-3 font-normal">Feature</th>
                  <th className="py-2 pr-3 font-normal">Kind</th>
                  <th className="w-[28%] py-2 pr-3 font-normal">People this month</th>
                  <th className="py-2 pr-3 text-right font-normal">Uses</th>
                  <th className="py-2 pr-3 font-normal">People per week</th>
                  <th className="py-2 font-normal">Who</th>
                </tr>
              </thead>
              <tbody>
                {shownFeatures.map((f) => {
                  const peak = Math.max(1, ...f.weekly);
                  return (
                    <tr key={f.key} className={cn("border-b border-border/60 align-middle last:border-0", f.people.length === 0 && "text-muted-foreground")}>
                      <td className="py-2 pr-3">
                        <div className={cn("font-medium", f.people.length ? "text-foreground" : "text-muted-foreground")}>{f.label}</div>
                        <div className="text-xs text-muted-foreground">{f.what}</div>
                      </td>
                      <td className="whitespace-nowrap py-2 pr-3 text-xs text-muted-foreground">{GROUP_LABEL[f.group]}</td>
                      <td className="py-2 pr-3">
                        <div className="flex items-center gap-2">
                          <span className="w-14 shrink-0 tabular-nums text-foreground">
                            {f.people.length}
                            <span className="ml-1 text-xs text-muted-foreground">{headline.mau ? pct(f.people.length / headline.mau) : ""}</span>
                          </span>
                          <ShareBar value={f.people.length} total={headline.mau} color={f.group === "reporting" ? C.looking : f.group === "making" ? C.making : C.rest} />
                        </div>
                      </td>
                      <td className="py-2 pr-3 text-right tabular-nums">{num(f.uses)}</td>
                      <td className="py-2 pr-3">
                        <div className="flex h-6 items-end gap-0.5" title={f.weekly.map((n, i) => `${fmtDay(weeks[i]?.end ?? report.today)}: ${n}`).join("  ·  ")}>
                          {f.weekly.map((n, i) => (
                            <span key={i} className="w-2 rounded-sm" style={{ height: `${Math.max(n ? 12 : 4, (n / peak) * 100)}%`, background: n ? "var(--muted-foreground)" : "var(--border)" }} />
                          ))}
                        </div>
                      </td>
                      <td className="max-w-64 py-2 text-xs text-muted-foreground">{f.people.length ? nameList(f.people, 5) : "Nobody in 28 days"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Panel>
      </Section>

      <Section
        id="pmf-origin"
        title="Is content made here?"
        sub="Every published post either started life in Hub & Spoke (an idea, a clip, a cross-post, a repost, a draft) or was posted somewhere else and pulled in by a feed sync. Long-form videos are always pulled in, so 100% is not the goal."
      >
        <div className="grid gap-3 sm:grid-cols-3">
          <Stat
            label="Made in Hub & Spoke, last 28 days"
            value={<span data-testid="pmf-made-share">{pct(origin.month.share)}</span>}
            sub={`${num(origin.month.made)} of ${num(monthTotal)} published posts`}
          />
          <Stat label="The 28 days before" value={pct(origin.prevMonth.share)} sub={`${num(origin.prevMonth.made)} of ${num(origin.prevMonth.made + origin.prevMonth.pulled)} published posts`} />
          <Stat label="Pulled in from feeds, last 28 days" value={num(origin.month.pulled)} sub="posted elsewhere, synced in" />
        </div>

        <Panel title="Published posts each week" sub="26 weeks. Hover for the share made here.">
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={originWeeks} margin={{ top: 4, right: 4, bottom: 0, left: 0 }} barCategoryGap="22%">
                <CartesianGrid vertical={false} stroke="var(--border)" />
                <XAxis dataKey="label" tickLine={false} axisLine={{ stroke: "var(--border)" }} tick={AXIS_TICK} interval="preserveStartEnd" minTickGap={28} dy={6} />
                <YAxis tickLine={false} axisLine={false} tick={AXIS_TICK} width={36} allowDecimals={false} />
                <Tooltip
                  cursor={{ fill: "var(--accent)", opacity: 0.5 }}
                  isAnimationActive={false}
                  content={({ active, payload }) => {
                    const p = payload?.[0]?.payload as (typeof originWeeks)[number] | undefined;
                    if (!active || !p) return null;
                    return (
                      <Tip title={p.title}>
                        <TipRow color={C.making} label="Made here" value={num(p.made)} />
                        <TipRow color={C.rest} label="Pulled in" value={num(p.pulled)} />
                        <TipRow label="Share made here" value={pct(p.share)} />
                      </Tip>
                    );
                  }}
                />
                <Bar dataKey="made" stackId="a" fill={C.making} stroke="var(--card)" strokeWidth={1} isAnimationActive={false} />
                <Bar dataKey="pulled" stackId="a" fill={C.rest} stroke="var(--card)" strokeWidth={1} radius={[3, 3, 0, 0]} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <div className="mt-3">
            <Legend items={[{ color: C.making, label: "Made in Hub & Spoke" }, { color: C.rest, label: "Pulled in from a feed" }]} />
          </div>
        </Panel>

        <div className="grid gap-3 lg:grid-cols-2">
          <Panel title="By brand, last 28 days" sub="Which brands run their content through Hub & Spoke.">
            <table className="w-full text-sm" data-testid="pmf-origin-brands">
              <thead>
                <tr className="border-b border-border text-left text-xs text-muted-foreground">
                  <th className="py-2 pr-3 font-normal">Brand</th>
                  <th className="w-[40%] py-2 pr-3 font-normal">Made here</th>
                  <th className="py-2 pr-3 text-right font-normal">Made</th>
                  <th className="py-2 text-right font-normal">Pulled in</th>
                </tr>
              </thead>
              <tbody>
                {origin.byBrand.map((b) => (
                  <tr key={b.brand} className="border-b border-border/60 last:border-0">
                    <td className="py-2 pr-3 text-foreground">{b.label}</td>
                    <td className="py-2 pr-3">
                      <div className="flex items-center gap-2">
                        <span className="w-10 shrink-0 tabular-nums text-foreground">{pct(b.share)}</span>
                        <ShareBar value={b.made} total={b.made + b.pulled} color={C.making} />
                      </div>
                    </td>
                    <td className="py-2 pr-3 text-right tabular-nums">{num(b.made)}</td>
                    <td className="py-2 text-right tabular-nums text-muted-foreground">{num(b.pulled)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Panel>

          <Panel title="How posts came to exist, last 28 days" sub="Every way a published post started.">
            <div className="space-y-2.5">
              {origin.byHow.map((h) => (
                <div key={h.label}>
                  <div className="flex items-baseline justify-between gap-3 text-sm">
                    <span className="text-foreground">
                      {h.label} <span className="text-xs text-muted-foreground">· {h.origin === "made" ? "made here" : "pulled in"}</span>
                    </span>
                    <span className="shrink-0 tabular-nums text-foreground">
                      <span className="font-medium">{num(h.n)}</span>
                      <span className="ml-1.5 text-xs text-muted-foreground">{pct(monthTotal ? h.n / monthTotal : null)}</span>
                    </span>
                  </div>
                  <div className="mt-1">
                    <ShareBar value={h.n} total={monthTotal} color={h.origin === "made" ? C.making : C.rest} />
                  </div>
                </div>
              ))}
            </div>
          </Panel>
        </div>
      </Section>

      <Section
        id="pmf-everyone"
        title="Everyone"
        sub="One row per account, most active first. The strip is the last 6 weeks, one square a day."
      >
        <Panel>
          <div className="mb-3">
            <Legend
              items={[
                { color: C.making, label: "Made something" },
                { color: "color-mix(in oklab, var(--viz-1) 35%, transparent)", label: "Active, only looked" },
                { color: "var(--muted)", label: "Not here" },
              ]}
            />
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm" data-testid="pmf-people">
              <thead>
                <tr className="border-b border-border text-left text-xs text-muted-foreground">
                  <th className="py-2 pr-3 font-normal">Person</th>
                  <th className="py-2 pr-3 font-normal">This month</th>
                  <th className="py-2 pr-3 text-right font-normal">Days of 28</th>
                  <th className="py-2 pr-3 font-normal">Last 6 weeks</th>
                  <th className="py-2 pr-3 text-right font-normal">Views &amp; clicks</th>
                  <th className="py-2 pr-3 text-right font-normal">Things made</th>
                  <th className="py-2 pr-3 font-normal">Uses most</th>
                  <th className="py-2 font-normal">Last seen</th>
                </tr>
              </thead>
              <tbody>
                {report.people.map((p) => (
                  <tr key={p.id} className={cn("border-b border-border/60 last:border-0", p.activeDays === 0 && "text-muted-foreground")}>
                    <td className="py-2 pr-3">
                      <div className={cn("font-medium", p.activeDays ? "text-foreground" : "text-muted-foreground")}>{p.name}</div>
                      <div className="text-xs text-muted-foreground">{p.role}</div>
                    </td>
                    <td className="py-2 pr-3">
                      <span className={cn("inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium", KIND[p.kind].className)}>{KIND[p.kind].label}</span>
                    </td>
                    <td className="py-2 pr-3 text-right tabular-nums">{p.activeDays}</td>
                    <td className="py-2 pr-3">
                      <div className="flex gap-px" aria-label={`${p.activeDays} active days in the last 28`}>
                        {p.strip.map((v, i) => (
                          <span
                            key={i}
                            className="h-4 w-1.5 rounded-[1px]"
                            style={{
                              background: v === 2 ? C.making : v === 1 ? "color-mix(in oklab, var(--viz-1) 35%, transparent)" : "var(--muted)",
                            }}
                          />
                        ))}
                      </div>
                    </td>
                    <td className="py-2 pr-3 text-right tabular-nums">{num(p.views)}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{num(p.made)}</td>
                    <td className="max-w-56 py-2 pr-3 text-xs text-muted-foreground">{p.topFeatures.join(", ") || "—"}</td>
                    <td className="whitespace-nowrap py-2 text-xs text-muted-foreground">
                      {p.lastSeen ? fmtDay(p.lastSeen) : `Not since ${fmtDay(report.start)}`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      </Section>
    </div>
  );
}
