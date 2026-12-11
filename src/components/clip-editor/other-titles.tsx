"use client";

/**
 * "Other titles" (titles-learn M3): on a clip that opens with a short AI
 * title, the inspector lists that title and 3 others written for the same
 * section; one click puts a title where the clip's title is on screen
 * (undoable, autosaved like any edit). Titles written with the idea
 * (hook-v9) show at once; an older idea asks for them when the panel
 * mounts (POST editor/titles, written once and stored).
 */
import { useEffect, useState } from "react";
import { CheckIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import type { ClipEditDoc } from "@/lib/clip-editor/doc";
import { hookKey } from "@/lib/clip-editor/hook-rewrites";
import { titleLayers } from "@/lib/clip-editor/requested-title";
import { trackUsage } from "@/lib/usage/track";
import { commands, useEditor } from "./store";

/** One request per clip for the page's life: a remount (React dev, the
 *  dialog reopened) reuses it. A failure is forgotten so a reopen retries. */
const asked = new Map<string, Promise<string[] | null>>();
function askForTitles(clipIdeaId: string): Promise<string[] | null> {
  let p = asked.get(clipIdeaId);
  if (!p) {
    p = fetch(`/api/clip-ideas/${clipIdeaId}/editor/titles`, { method: "POST" })
      .then(async (res) => {
        const json = (await res.json().catch(() => ({}))) as { titles?: string[] };
        return res.ok && json.titles?.length ? json.titles : null;
      })
      .catch(() => null)
      .then((titles) => {
        if (!titles) asked.delete(clipIdeaId);
        return titles;
      });
    asked.set(clipIdeaId, p);
  }
  return p;
}

export function OtherTitles({ clipIdeaId, aiTitle, stored, doc, brand }: {
  clipIdeaId: string;
  aiTitle: string;
  stored: string[] | null;
  doc: ClipEditDoc;
  brand: string;
}) {
  const apply = useEditor((s) => s.apply);
  const [options, setOptions] = useState<string[] | null>(stored && stored.length ? stored : null);
  const [state, setState] = useState<"idle" | "loading" | "failed">(options ? "idle" : "loading");

  useEffect(() => {
    if (options) return;
    let gone = false;
    askForTitles(clipIdeaId).then((titles) => {
      if (gone) return;
      if (titles) {
        setOptions(titles);
        setState("idle");
      } else setState("failed");
    });
    return () => {
      gone = true;
    };
    // Once per clip (see askForTitles).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clipIdeaId]);

  const slot = titleLayers(doc);
  const onScreen = slot ? hookKey(slot[0].text) : null;
  const titles = [aiTitle, ...(options ?? [])].filter((t, i, all) => all.findIndex((x) => hookKey(x) === hookKey(t)) === i);

  return (
    <section className="rounded-lg border border-border bg-card p-3" data-testid="other-titles">
      <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Other titles</h3>
      <ul className="mt-2 flex flex-col gap-1">
        {titles.map((t, i) => {
          const current = onScreen !== null && hookKey(t) === onScreen;
          return (
            <li key={t}>
              <button
                type="button"
                disabled={current || !slot}
                onClick={() => {
                  trackUsage(i === 0 ? "clip-editor:other-titles:pick-ai" : "clip-editor:other-titles:pick", brand);
                  apply(commands.useTitle(t));
                }}
                className={cn(
                  "flex w-full items-start gap-1.5 rounded-md border px-2 py-1.5 text-left text-[13px] leading-snug transition-colors",
                  current ? "border-sky-400 bg-sky-50 text-foreground dark:bg-sky-950/40" : "border-border hover:bg-muted disabled:hover:bg-transparent",
                )}
              >
                <span className="min-w-0 flex-1">{t}</span>
                {current && <CheckIcon className="mt-0.5 size-3.5 shrink-0 text-sky-600" aria-label="On screen" />}
              </button>
            </li>
          );
        })}
        {state === "loading" && <li className="px-2 py-1 text-xs text-muted-foreground">Writing other titles…</li>}
        {state === "failed" && <li className="px-2 py-1 text-xs text-muted-foreground">Couldn&apos;t write other titles this time.</li>}
      </ul>
      {!slot && <p className="mt-1.5 text-xs text-muted-foreground">More than one text is on screen — type the title in its box below.</p>}
    </section>
  );
}
