import type { Offer } from "./types";

const PLACEHOLDER = "/product-placeholder.svg";

function absoluteHttps(candidate: string, base: string) {
  try {
    const normalized = candidate.startsWith("//") ? `https:${candidate}` : candidate;
    const url = new URL(normalized, base);
    return url.protocol === "https:" ? url.toString() : "";
  } catch {
    return "";
  }
}

// Fetch a product page and pull its social-preview image (og:image / twitter:image).
// Used to give non-Shopify offers a real photo when the search result lacked one.
export async function fetchOgImage(pageUrl: string): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const response = await fetch(pageUrl, {
      signal: controller.signal,
      redirect: "follow",
      headers: {
        "user-agent": "Mozilla/5.0 (compatible; ParcelBot/1.0; +https://parcel.app)",
        accept: "text/html,application/xhtml+xml",
      },
      cache: "no-store",
    });
    if (!response.ok) return "";
    const html = (await response.text()).slice(0, 250_000);
    const patterns = [
      /<meta[^>]+(?:property|name)=["']og:image(?::secure_url)?["'][^>]+content=["']([^"']+)["']/i,
      /<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']og:image(?::secure_url)?["']/i,
      /<meta[^>]+name=["']twitter:image(?::src)?["'][^>]+content=["']([^"']+)["']/i,
    ];
    for (const pattern of patterns) {
      const match = html.match(pattern);
      const resolved = match?.[1] ? absoluteHttps(match[1].trim(), pageUrl) : "";
      if (resolved) return resolved;
    }
    return "";
  } catch {
    return "";
  } finally {
    clearTimeout(timer);
  }
}

function needsImage(offer: Offer) {
  return !offer.imageUrl || offer.imageUrl.endsWith(PLACEHOLDER) || !offer.imageUrl.startsWith("https://");
}

// Enrich offers that are missing a usable image by scraping the product page.
// Shopify offers already carry catalog media, so they are skipped.
export async function enrichOfferImages<T extends Offer>(offers: T[]): Promise<T[]> {
  return Promise.all(
    offers.map(async (offer) => {
      if (offer.source === "shopify_ucp" || !needsImage(offer) || !offer.productUrl) return offer;
      const image = await fetchOgImage(offer.productUrl);
      return image ? { ...offer, imageUrl: image } : offer;
    }),
  );
}

async function imageIsReachable(imageUrl: string) {
  if (!imageUrl.startsWith("https://")) return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const response = await fetch(imageUrl, {
      signal: controller.signal,
      redirect: "follow",
      headers: { accept: "image/*", range: "bytes=0-2047" },
      cache: "no-store",
    });
    const contentType = response.headers.get("content-type") ?? "";
    await response.body?.cancel();
    return response.ok && contentType.toLowerCase().startsWith("image/");
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

// Validate photos before selection. Offers with working images come first;
// broken images are retained as last-resort candidates with a local fallback.
export async function prioritizeOffersWithImages<T extends Offer>(offers: T[]) {
  const enriched = await enrichOfferImages(offers);
  const checked = await Promise.all(enriched.map(async (offer) => ({
    offer,
    valid: await imageIsReachable(offer.imageUrl),
  })));
  const withImages = checked.filter((item) => item.valid).map((item) => item.offer);
  const withoutImages = checked
    .filter((item) => !item.valid)
    .map((item) => ({ ...item.offer, imageUrl: PLACEHOLDER } as T));
  return { offers: [...withImages, ...withoutImages], withImages: withImages.length };
}
