import { NextResponse } from "next/server";
import { searchGoogleShopping } from "@/lib/google-shopping";
import {
  analyzeShoppingIntent,
  auditOffers,
  configuredShoppingModel,
  matchByEmbedding,
  rankOffers,
  searchOpenWeb,
} from "@/lib/openai-shopping";
import { prioritizeOffersWithImages } from "@/lib/og-image";
import type { Offer, ShoppingIntent } from "@/lib/types";
import { getAccount, rememberForAccount } from "@/lib/account-store";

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
  const account = await getAccount();
  const body = (await request.json().catch(() => ({}))) as { query?: string; country?: string };
  const query = String(body.query ?? "").trim();
  const country = String(body.country ?? "PL").trim().toUpperCase();
  if (query.length < 3 || query.length > 320) {
    return NextResponse.json({ error: "Describe what you want in 3 to 320 characters" }, { status: 400 });
  }
  if (!/^[A-Z]{2}$/.test(country)) return NextResponse.json({ error: "Invalid country" }, { status: 400 });

  let intent = fallbackIntent(query, country);
  const memoryContext = account
    ? `Recent searches: ${account.memory.recentSearches.join("; ") || "none"}. Recent purchases: ${account.memory.recentPurchases.join("; ") || "none"}.`
    : "No previous shopping history.";
  try {
    intent = await analyzeShoppingIntent(query, country, memoryContext);
  } catch (error) {
    console.error("Intent analysis failed", error instanceof Error ? error.message : error);
  }
  if (account) await rememberForAccount(account.id, { search: intent.summary || query }).catch(() => undefined);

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

  const [online, google] = await Promise.all([webPromise, googlePromise]);
  const candidates = dedupeOffers([...online, ...google]);

  // Prefer products whose image endpoint is actually reachable. If at least
  // five have photos, placeholder candidates never enter final selection.
  const prioritized = await prioritizeOffersWithImages(candidates);
  const selectionPool = prioritized.withImages >= 5
    ? prioritized.offers.slice(0, prioritized.withImages)
    : prioritized.offers;

  // Matching engine — embed intent + candidates, shortlist by cosine similarity.
  const { shortlist, similarity } = await matchByEmbedding(selectionPool, intent, 12);
  // Agent 2 — selector. Chooses the five best from the shortlist.
  const selected = await rankOffers(shortlist, intent);
  const withSimilarity = selected.map((offer) => ({ ...offer, similarity: similarity[offer.offerId] }));
  // Agent 3 — accuracy auditor. Scores each pick against the buyer's specifics.
  const audited = await auditOffers(withSimilarity, intent);
  const offers = audited;

  return NextResponse.json({
    offers,
    intent,
    sources: {
      shopify: 0,
      googleShopping: google.length,
      onlineAgent: online.length,
      model: configuredShoppingModel,
    },
    warning: offers.length === 0 ? "No verified offers found. Try broader wording." : undefined,
  });
}
