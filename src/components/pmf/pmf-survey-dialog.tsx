"use client";

import { useEffect, useRef, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SURVEY_ANSWERS, SURVEY_QUESTION, type SurveyAnswer } from "@/lib/pmf/survey";

/**
 * The one-question product-market-fit pop-up. Opens when the layout says it
 * is due (`surveyDue`), or for anyone on a URL with `?pmf-survey=1` (a
 * preview: closing that one records nothing). Picking an answer saves it and
 * says thanks; closing without answering snoozes it for a week.
 */
export function PmfSurveyDialog({ due }: { due: boolean }) {
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState(false);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  // Focus starts on the question, not on the first answer: a focused "Very
  // disappointed" is one stray Enter away from a wrong (and flattering) vote.
  const questionRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const forced = new URLSearchParams(window.location.search).get("pmf-survey") === "1";
    setPreview(forced);
    if (due || forced) setOpen(true);
  }, [due]);

  const post = (body: object) =>
    fetch("/api/pmf-survey", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      keepalive: true,
    });

  async function answer(value: SurveyAnswer) {
    setBusy(true);
    try {
      const res = await post({ answer: value });
      if (res.ok) setDone(true);
    } finally {
      setBusy(false);
    }
  }

  function close() {
    setOpen(false);
    // Closed without answering: ask again in a week. A preview records nothing.
    if (!done && !preview) void post({ dismiss: true }).catch(() => {});
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && close()}>
      <DialogContent className="sm:max-w-md" data-testid="pmf-survey" initialFocus={questionRef}>
        {done ? (
          <>
            <DialogHeader>
              <DialogTitle>Thank you</DialogTitle>
              <DialogDescription>That is all. Your answer helps decide what gets built next.</DialogDescription>
            </DialogHeader>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="mt-1 w-full rounded-md border border-border px-3 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent"
            >
              Close
            </button>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle ref={questionRef} tabIndex={-1} className="outline-none">
                One quick question
              </DialogTitle>
              <DialogDescription>{SURVEY_QUESTION}</DialogDescription>
            </DialogHeader>
            <div className="flex flex-col gap-2">
              {SURVEY_ANSWERS.map((a) => (
                <button
                  key={a.value}
                  type="button"
                  disabled={busy}
                  onClick={() => void answer(a.value)}
                  className="w-full rounded-md border border-border px-3 py-2.5 text-left text-sm font-medium text-foreground transition-colors hover:bg-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
                >
                  {a.label}
                </button>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">
              One click and you are done. Answers are shown as totals only, never with your name.
            </p>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
