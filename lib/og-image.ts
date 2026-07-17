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

// Fetch a product page ONCE and read two things off it: whether the listing is
// gone (HTTP 404/410 — a discontinued item the search model still cited) and
// its social-preview image (og:image / twitter:image) to backfill offers that
// arrived without a usable photo. Doing both in a single request is what keeps
// the discovery pipeline under its response deadline — a separate liveness pass
// would double the number of product-page fetches.
//
// Conservative on "gone": only 404/410 count. 403 bot-walls, timeouts, 5xx, and
// redirects are treated as live, so a blocked-but-real retailer page is never
// dropped by mistake.
async function inspectProductPage(pageUrl: string, wantImage: boolean): Promise<{ gone: boolean; ogImage: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const response = await fetch(pageUrl, {
      signal: controller.signal,
      redirect: "follow",
      headers: {
        "user-agent": "Mozilla/5.0 (compatible; ParcelBot/1.0; +https://parcel.app)",
        accept: "text/html,application/xhtml+xml",
        // When the offer already has a photo we only need the status line, not
        // the page — ask for the first bytes so most of the body never transfers.
        ...(wantImage ? {} : { range: "bytes=0-2047" }),
      },
      cache: "no-store",
    });
    if (response.status === 404 || response.status === 410) {
      await response.body?.cancel();
      return { gone: true, ogImage: "" };
    }
    // Liveness-only path: offer keeps its own image, skip downloading/parsing.
    if (!response.ok || !wantImage) {
      await response.body?.cancel();
      return { gone: false, ogImage: "" };
    }
    const html = (await response.text()).slice(0, 250_000);
    const patterns = [
      /<meta[^>]+(?:property|name)=["']og:image(?::secure_url)?["'][^>]+content=["']([^"']+)["']/i,
      /<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']og:image(?::secure_url)?["']/i,
      /<meta[^>]+name=["']twitter:image(?::src)?["'][^>]+content=["']([^"']+)["']/i,
    ];
    for (const pattern of patterns) {
      const match = html.match(pattern);
      const resolved = match?.[1] ? absoluteHttps(match[1].trim(), pageUrl) : "";
      if (resolved) return { gone: false, ogImage: resolved };
    }
    return { gone: false, ogImage: "" };
  } catch {
    return { gone: false, ogImage: "" };
  } finally {
    clearTimeout(timer);
  }
}

function needsImage(offer: Offer) {
  return !offer.imageUrl || offer.imageUrl.endsWith(PLACEHOLDER) || !offer.imageUrl.startsWith("https://");
}

// Offers with no external page to probe: local demo catalog and Shopify catalog
// offers already carry trustworthy media and are always live for this flow.
function skipPageProbe(offer: Offer) {
  return offer.source === "shopify_ucp" || offer.source === "demo" || !offer.productUrl;
}

// A URL the browser can actually render: an https CDN image or a local app
// asset. We do NOT server-fetch to confirm it loads — retailer CDNs routinely
// block bot/hotlink fetches (403, wrong content-type) for images that display
// perfectly in the browser, and validating server-side threw those away, so
// most cards fell back to the placeholder. The card's <img onError> swaps in
// the placeholder if a URL genuinely fails to load client-side.
function hasUsableImage(offer: Offer) {
  const url = offer.imageUrl;
  if (!url || url.endsWith(PLACEHOLDER)) return false;
  return url.startsWith("https://") || url.startsWith("/");
}

// Single product-page pass over discovery offers: drop dead listings (404/410)
// and backfill a missing photo from og:image in the same request. Offers that
// end up with a usable image URL sort first; the rest keep the placeholder but
// are still retained. Returns the ordered offers, how many carry a real image,
// and how many dead listings were removed.
export async function prioritizeOffersWithImages<T extends Offer>(
  offers: T[],
): Promise<{ offers: T[]; withImages: number; removed: number }> {
  const inspected = await Promise.all(
    offers.map(async (offer) => {
      if (skipPageProbe(offer)) return { offer, gone: false };
      const wantImage = needsImage(offer);
      const { gone, ogImage } = await inspectProductPage(offer.productUrl, wantImage);
      if (gone) return { offer, gone: true };
      const enriched = wantImage && ogImage ? ({ ...offer, imageUrl: ogImage } as T) : offer;
      return { offer: enriched, gone: false };
    }),
  );

  const live = inspected.filter((item) => !item.gone).map((item) => item.offer);
  const removed = offers.length - live.length;

  const withImages = live.filter(hasUsableImage);
  const withoutImages = live
    .filter((offer) => !hasUsableImage(offer))
    .map((offer) => ({ ...offer, imageUrl: PLACEHOLDER } as T));
  return { offers: [...withImages, ...withoutImages], withImages: withImages.length, removed };
}
