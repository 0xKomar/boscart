import { NextResponse } from "next/server";
import { clarifyingQuestions, understandQuery } from "@/lib/openai-shopping";
import type { ClarifyAnswer } from "@/lib/types";

export const runtime = "nodejs";

// Voice agent planner. Given the running query and any answers collected so far,
// decides the next spoken turn: confirm & search, or ask a clarifying question.
// Wraps the same intent/clarifier agents the typed pipeline uses.
export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as {
    query?: string;
    country?: string;
    answers?: ClarifyAnswer[];
    round?: number;
  };
  const query = String(body.query ?? "").trim();
  const country = String(body.country ?? "PL").trim().toUpperCase();
  const round = Number.isInteger(body.round) ? Math.max(0, Number(body.round)) : 0;
  const answers = Array.isArray(body.answers)
    ? body.answers
        .filter((a) => a && typeof a.question === "string" && typeof a.answer === "string")
        .map((a) => ({ question: a.question.slice(0, 200), answer: a.answer.slice(0, 200) }))
        .slice(0, 6)
    : [];

  if (query.length < 2 || query.length > 320) {
    return NextResponse.json({ error: "Say what you'd like to shop for" }, { status: 400 });
  }

  const refined = await understandQuery(query, answers, country);

  // Ready, or we've already asked a full clarifying round — go search. Cap the
  // rounds so the agent never loops on the buyer.
  if (refined.readyForSearch || round >= 2) {
    const understanding = refined.understanding
      .replace(/^(?:I(?:['’]ll| will(?: now)?)?\s*search for|Looking for)\s*/i, "")
      .replace(/\.$/, "");
    return NextResponse.json({
      ready: true,
      refined,
      say: `Got it — searching for ${understanding} now.`,
    });
  }

  const questions = await clarifyingQuestions(refined, query);
  return NextResponse.json({
    ready: false,
    refined,
    questions,
    say: questions.length
      ? "I need a couple of details to find the best match."
      : `Searching for ${refined.searchQuery} now.`,
  });
}
