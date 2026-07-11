import { NextResponse } from "next/server";
import { mockOffers } from "@/lib/mock-products";
import { normalizeSearchResults, searchCatalog } from "@/lib/shopify";

export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { query?: string; country?: string };
  const query = body.query?.trim() || "wireless mouse";
  const country = (body.country || "PL").toUpperCase();
  if (query.length > 240) return NextResponse.json({ error: "Search query is too long" }, { status: 400 });
  if (!/^[A-Z]{2}$/.test(country)) return NextResponse.json({ error: "country must be a two-letter ISO code" }, { status: 400 });

  if (process.env.SHOPIFY_ENABLE_LIVE === "true") {
    try {
      const live = normalizeSearchResults(await searchCatalog(query, country));
      if (live.length > 0) {
        return NextResponse.json({ offers: live, mode: "live", query });
      }
      return NextResponse.json({ offers: [], mode: "live", query, warning: "No matching live products found." });
    } catch (error) {
      console.error("Shopify catalog search failed", error);
      return NextResponse.json({ offers: mockOffers, mode: "demo_fallback", query, warning: "Live catalog unavailable; showing demo offers." });
    }
  }

  const needle = query.toLowerCase();
  const filtered = needle.includes("mouse")
    ? mockOffers
    : mockOffers.filter((offer) => `${offer.title} ${offer.description}`.toLowerCase().includes(needle.split(" ")[0] ?? ""));
  return NextResponse.json({ offers: filtered.length > 0 ? filtered : mockOffers, mode: "demo", query });
}
