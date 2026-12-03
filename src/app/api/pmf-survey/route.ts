import { NextRequest, NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { requireSession } from "@/lib/auth-guards";
import { db } from "@/lib/db";
import { pmfSurveyResponses } from "@/lib/db/schema";
import { isSurveyAnswer, SURVEY_ROUND } from "@/lib/pmf/survey";

// The signed-in user's reply to the product-market-fit pop-up. Two shapes:
//   { answer: "very" | "somewhat" | "not" } — stored (or changed) for this round.
//   { dismiss: true } — closed without answering: snoozes the pop-up
//                       (src/lib/pmf/survey.ts → surveyDue). Never clears an answer.
export async function POST(request: NextRequest) {
  const guard = await requireSession();
  if (guard.response) return guard.response;
  const userId = guard.session.user.id;
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => ({}));
  const now = new Date();
  if (isSurveyAnswer(body?.answer)) {
    await db
      .insert(pmfSurveyResponses)
      .values({ userId, round: SURVEY_ROUND, answer: body.answer, answeredAt: now })
      .onConflictDoUpdate({
        target: [pmfSurveyResponses.userId, pmfSurveyResponses.round],
        set: { answer: body.answer, answeredAt: now },
      });
    return NextResponse.json({ ok: true });
  }
  if (body?.dismiss === true) {
    await db
      .insert(pmfSurveyResponses)
      .values({ userId, round: SURVEY_ROUND, dismissedAt: now, dismissCount: 1 })
      .onConflictDoUpdate({
        target: [pmfSurveyResponses.userId, pmfSurveyResponses.round],
        set: { dismissedAt: now, dismissCount: sql`${pmfSurveyResponses.dismissCount} + 1` },
      });
    return NextResponse.json({ ok: true });
  }
  return NextResponse.json({ error: "answer or dismiss required" }, { status: 400 });
}
