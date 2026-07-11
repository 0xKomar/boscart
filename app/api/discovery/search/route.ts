import { NextResponse } from "next/server";
import { searchGoogleShopping } from "@/lib/google-shopping";
import { searchPepperDeals } from "@/lib/pepper";
import {
  analyzeShoppingIntent,
  auditOffers,
  configuredShoppingModel,
  matchByEmbedding,
  rankOffers,
  searchOpenWeb,
} from "@/lib/openai-shopping";
import { enrichOfferImages } from "@/lib/og-image";
import type { Offer, ShoppingIntent } from "@/lib/types";

function dedupeOffers(offers: Offer[]) {
  const seen = new Set<string>();
  return offers.filter((offer) => {
    const key = `${offer.title.toLowerCase().replace(/\W/g, "").slice(0, 60)}:${offer.seller.domain}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function fallbackIntent(query: string, country: string): ShoppingIntent {
  return {
    searchQuery: query,
    summary: query,
    maxPriceMinor: null,
    currency: country === "PL" ? "PLN" : "USD",
    priorities: ["request match", "availability", "merchant confidence"],
  };
}

export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { query?: string; country?: string };
  const query = String(body.query ?? "").trim();
  const country = String(body.country ?? "PL").trim().toUpperCase();
  if (query.length < 3 || query.length > 320) {
    return NextResponse.json({ error: "Describe what you want in 3 to 320 characters" }, { status: 400 });
  }
  if (!/^[A-Z]{2}$/.test(country)) return NextResponse.json({ error: "Invalid country" }, { status: 400 });

  let intent = fallbackIntent(query, country);
  try {
    intent = await analyzeShoppingIntent(query, country);
  } catch (error) {
    console.error("Intent analysis failed", error instanceof Error ? error.message : error);
  }

  // Agent 1 — discovery. General OpenAI web search across the whole internet.
  // Shopify is intentionally not used. Google Shopping supplements when a
  // SerpAPI key is present.
  const webPromise = process.env.OPENAI_API_KEY
    ? searchOpenWeb(intent, country).catch((error) => {
      console.error("Online shopping agent failed", error instanceof Error ? error.message : error);
      return [] as Offer[];
    })
    : Promise.resolve([] as Offer[]);

  const googlePromise = process.env.SERPAPI_API_KEY
    ? searchGoogleShopping(intent.searchQuery, country).catch((error) => {
      console.error("Google Shopping discovery failed", error instanceof Error ? error.message : error);
      return [] as Offer[];
    })
    : Promise.resolve([] as Offer[]);

  // Deals agent — on-demand scrape of the Pepper community-deals network. Finds
  // live, discounted offers and their links. Needs no API key; on by default.
  const pepperPromise = searchPepperDeals(intent.searchQuery, country).catch((error) => {
    console.error("Pepper deals discovery failed", error instanceof Error ? error.message : error);
    return [] as Offer[];
  });

  const [online, google, pepper] = await Promise.all([webPromise, googlePromise, pepperPromise]);
  const candidates = dedupeOffers([...pepper, ...online, ...google]);

  // Matching engine — embed intent + candidates, shortlist by cosine similarity.
  const { shortlist, similarity } = await matchByEmbedding(candidates, intent, 12);
  // Agent 2 — selector. Chooses the five best from the shortlist.
  const selected = await rankOffers(shortlist, intent);
  const withSimilarity = selected.map((offer) => ({ ...offer, similarity: similarity[offer.offerId] }));
  // Agent 3 — accuracy auditor. Scores each pick against the buyer's specifics.
  const audited = await auditOffers(withSimilarity, intent);
  // Backfill product photos for non-Shopify offers that came back without one.
  const offers = await enrichOfferImages(audited);

  return NextResponse.json({
    offers,
    intent,
    sources: {
      shopify: 0,
      googleShopping: google.length,
      onlineAgent: online.length,
      pepper: pepper.length,
      model: configuredShoppingModel,
    },
    warning: offers.length === 0 ? "No verified offers found. Try broader wording." : undefined,
  });
}
