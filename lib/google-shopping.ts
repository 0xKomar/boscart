import type { Offer } from "./types";

type SerpShoppingResult = {
  title?: string;
  product_link?: string;
  link?: string;
  thumbnail?: string;
  source?: string;
  extracted_price?: number;
  rating?: number;
  reviews?: number;
  delivery?: string;
};

type SerpPayload = { shopping_results?: SerpShoppingResult[]; error?: string };

function safeHttps(value: string | undefined) {
  if (!value) return "";
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.toString() : "";
  } catch {
    return "";
  }
}

export async function searchGoogleShopping(query: string, country = "PL"): Promise<Offer[]> {
  const key = process.env.SERPAPI_API_KEY;
  if (!key) return [];
  const params = new URLSearchParams({
    engine: "google_shopping",
    q: query,
    api_key: key,
    gl: country.toLowerCase(),
    hl: "en",
  });
  const response = await fetch(`https://serpapi.com/search.json?${params}`, {
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  const payload = (await response.json()) as SerpPayload;
  if (!response.ok || payload.error) throw new Error(payload.error ?? "Google Shopping search failed");
  const currency = country === "PL" ? "PLN" : "USD";
  return (payload.shopping_results ?? []).slice(0, 12).flatMap((item, index) => {
    const productUrl = safeHttps(item.product_link ?? item.link);
    const imageUrl = safeHttps(item.thumbnail);
    const priceMinor = Math.round(Number(item.extracted_price ?? 0) * 100);
    if (!item.title || !productUrl || !imageUrl || !Number.isSafeInteger(priceMinor) || priceMinor <= 0) return [];
    const host = new URL(productUrl).hostname;
    return [{
      offerId: `google-${index}-${host}`,
      productId: `google-${index}-${host}`,
      variantId: `google-${index}-${host}`,
      title: item.title,
      description: "Live Google Shopping result.",
      imageUrl,
      seller: { name: item.source ?? host, domain: host },
      price: { amountMinor: priceMinor, currency },
      shippingMinor: null,
      availability: "unknown" as const,
      rating: Number(item.rating ?? 0),
      reviewCount: Number(item.reviews ?? 0),
      shippingEstimate: item.delivery ?? "Shipping confirmed by merchant",
      options: [],
      selectedOptions: [],
      productUrl,
      source: "google_shopping" as const,
      checkoutMode: "external" as const,
      fetchedAt: new Date().toISOString(),
    }];
  });
}
