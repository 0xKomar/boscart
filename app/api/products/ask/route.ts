import { NextResponse } from "next/server";
import {
  answerProductQuestion,
  type ProductAnswerSource,
  type ProductConversationTurn,
  type ProductQuestionInput,
} from "@/lib/openai-shopping";
import type { RankedOffer } from "@/lib/types";

export const runtime = "nodejs";
export const maxDuration = 45;

function money(amountMinor: number, currency: string) {
  return `${(amountMinor / 100).toFixed(2)} ${currency}`;
}

function factSheet(offer: RankedOffer): ProductQuestionInput {
  return {
    title: offer.title,
    description: offer.description,
    seller: offer.seller?.name ?? "Unknown seller",
    productUrl: offer.productUrl,
    priceMinor: offer.price?.amountMinor ?? 0,
    currency: offer.price?.currency ?? "PLN",
    availability: offer.availability ?? "unknown",
    rating: offer.rating ?? 0,
    reviewCount: offer.reviewCount ?? 0,
    shippingEstimate: offer.shippingEstimate ?? "Not listed",
    source: offer.source ?? "unknown",
    options: Array.isArray(offer.options) ? offer.options.slice(0, 8) : [],
    selectedOptions: Array.isArray(offer.selectedOptions) ? offer.selectedOptions.slice(0, 8) : [],
  };
}

function fallbackAnswer(offer: RankedOffer) {
  return `${offer.title} from ${offer.seller?.name ?? "the listed seller"} is ${money(
    offer.price?.amountMinor ?? 0,
    offer.price?.currency ?? "PLN",
  )}, ${offer.shippingEstimate ?? "shipping not listed"}. Anything else here isn't in the listing yet — ask the seller to confirm.`;
}

export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as {
    question?: string;
    offer?: RankedOffer;
    history?: ProductConversationTurn[];
    country?: string;
  };
  const question = String(body.question ?? "").trim();
  const offer = body.offer;
  const country = /^[A-Z]{2}$/.test(String(body.country ?? "").toUpperCase())
    ? String(body.country).toUpperCase()
    : "PL";
  const history: ProductConversationTurn[] = Array.isArray(body.history)
    ? body.history
        .filter((turn) => turn && (turn.role === "user" || turn.role === "assistant") && typeof turn.text === "string")
        .map((turn) => ({
          role: turn.role,
          text: turn.text.slice(0, 1200),
          ...(typeof turn.offerTitle === "string" ? { offerTitle: turn.offerTitle.slice(0, 200) } : {}),
        }))
        .slice(-8)
    : [];
  if (question.length < 2 || question.length > 400) {
    return NextResponse.json({ error: "Ask a question between 2 and 400 characters" }, { status: 400 });
  }
  if (!offer || !offer.title) {
    return NextResponse.json({ error: "No product is selected" }, { status: 400 });
  }
  try {
    const result = await answerProductQuestion(factSheet(offer), question, history, country);
    return NextResponse.json({
      answer: result.answer || fallbackAnswer(offer),
      sources: result.sources,
    });
  } catch (error) {
    console.error("Product question failed", error instanceof Error ? error.message : error);
    return NextResponse.json({ answer: fallbackAnswer(offer), sources: [] satisfies ProductAnswerSource[] });
  }
}
