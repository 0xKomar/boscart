import { NextResponse } from "next/server";
import { answerOffersQuestion } from "@/lib/openai-shopping";
import type { RankedOffer } from "@/lib/types";

export const runtime = "nodejs";

// Answers a spoken results question using every offer as context, with the
// focused offer highlighted so the agent can compare picks and alternatives.
export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as {
    question?: string;
    offers?: RankedOffer[];
    activeOfferId?: string;
  };
  const question = String(body.question ?? "").trim().slice(0, 400);
  const offers = Array.isArray(body.offers) ? body.offers.slice(0, 10) : [];
  const activeOfferId = String(body.activeOfferId ?? "");
  if (question.length < 2) return NextResponse.json({ error: "No question heard" }, { status: 400 });

  const answer = await answerOffersQuestion(offers, activeOfferId, question);
  return NextResponse.json({ answer });
}
