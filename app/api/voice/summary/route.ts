import { NextResponse } from "next/server";
import { summarizeOffersForVoice } from "@/lib/openai-shopping";
import type { RankedOffer } from "@/lib/types";

export const runtime = "nodejs";

// Builds the warm, spoken English recap the voice agent reads after a search.
export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { offers?: RankedOffer[]; intent?: string };
  const offers = Array.isArray(body.offers) ? body.offers.slice(0, 10) : [];
  const intent = String(body.intent ?? "").slice(0, 300);
  const say = await summarizeOffersForVoice(offers, intent);
  return NextResponse.json({ say });
}
