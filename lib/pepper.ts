import type { Offer } from "./types";

// Pepper runs one community-deals platform across many country sites. Each deal
// card in a search result embeds a JSON `thread` object inside a `data-vue3`
// attribute, so we can pull live, community-vetted discounts server-side with a
// single fetch — no API key required. This is the "find me discount links"
// source: every offer points at the Pepper deal page, which carries the
// outgoing merchant link and any voucher code.

type Site = { host: string; currency: string };

// Country -> Pepper network site. All sites share the same platform + markup.
const SITES: Record<string, Site> = {
  PL: { host: "www.pepper.pl", currency: "PLN" },
  US: { host: "www.pepper.com", currency: "USD" },
  DE: { host: "www.mydealz.de", currency: "EUR" },
  AT: { host: "www.preisjaeger.at", currency: "EUR" },
  GB: { host: "www.hotukdeals.com", currency: "GBP" },
  UK: { host: "www.hotukdeals.com", currency: "GBP" },
  FR: { host: "www.dealabs.com", currency: "EUR" },
  ES: { host: "www.chollometro.com", currency: "EUR" },
  IT: { host: "www.pepper.it", currency: "EUR" },
};

const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";

type PepperImage = { path?: string; name?: string };
type PepperMerchant = { merchantName?: string; merchantUrlName?: string };
type PepperThread = {
  threadId?: string | number;
  title?: string;
  titleSlug?: string;
  price?: number;
  nextBestPrice?: number;
  percentage?: number;
  temperature?: number;
  commentCount?: number;
  isExpired?: boolean;
  voucherCode?: string;
  link?: string;
  shareableLink?: string;
  merchant?: PepperMerchant;
  mainImage?: PepperImage;
  shipping?: { isFree?: number | boolean; price?: number };
};

// The attribute is single-quoted, so the encoder escapes only `'` and `&`.
// Decoding those yields valid JSON (structural quotes stay literal `"`).
function decodeAttr(value: string) {
  return value
    .replace(/&#0?39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function extractThreads(html: string): PepperThread[] {
  const threads: PepperThread[] = [];
  const pattern = /data-vue3='([^']*)'/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(html))) {
    const raw = match[1];
    if (!raw.includes('"thread"')) continue;
    let thread: PepperThread | undefined;
    for (const candidate of [raw, decodeAttr(raw)]) {
      try {
        const parsed = JSON.parse(candidate) as { props?: { thread?: PepperThread } };
        thread = parsed?.props?.thread;
        if (thread && thread.threadId != null) break;
        thread = undefined;
      } catch {
        thread = undefined;
      }
    }
    if (thread) threads.push(thread);
  }
  return threads;
}

function safeHttps(value: string | undefined) {
  if (!value) return "";
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.toString() : "";
  } catch {
    return "";
  }
}

function buildDescription(thread: PepperThread, currency: string, merchant: string): string {
  const parts: string[] = [];
  const price = Number(thread.price);
  const was = Number(thread.nextBestPrice);
  const percent = Number.isFinite(was) && was > price
    ? Math.round(100 - (price / was) * 100)
    : thread.percentage && thread.percentage > 0
      ? Math.round(thread.percentage)
      : 0;
  if (percent > 0 && Number.isFinite(was) && was > price) {
    parts.push(`${percent}% off — was ${was.toFixed(2)} ${currency}`);
  } else if (percent > 0) {
    parts.push(`${percent}% off`);
  }
  parts.push(merchant ? `Community deal via ${merchant}` : "Community deal");
  if (typeof thread.temperature === "number" && thread.temperature > 0) {
    parts.push(`${Math.round(thread.temperature)}° hot`);
  }
  const code = thread.voucherCode?.trim();
  if (code) parts.push(`Voucher code: ${code}`);
  if (thread.shipping && (thread.shipping.isFree === 1 || thread.shipping.isFree === true)) {
    parts.push("Free shipping");
  }
  return `${parts.join(". ")}.`;
}

function buildOffer(thread: PepperThread, site: Site): Offer | null {
  const threadId = String(thread.threadId ?? "").trim();
  const title = (thread.title ?? "").trim();
  const price = Number(thread.price);
  if (!threadId || !title || thread.isExpired || !Number.isFinite(price) || price <= 0) return null;

  const priceMinor = Math.round(price * 100);
  if (!Number.isSafeInteger(priceMinor) || priceMinor <= 0) return null;

  const merchantName = thread.merchant?.merchantName?.trim() || thread.merchant?.merchantUrlName?.trim() || "";
  const merchantDomain = thread.merchant?.merchantUrlName?.trim() || site.host;

  // The static CDN only serves preconfigured resize presets; 768x768/qt/60 is a
  // valid one across the network. `path` already includes `threads/raw/<slot>`.
  const staticHost = `static.${site.host.replace(/^www\./, "")}`;
  const image = thread.mainImage?.path && thread.mainImage?.name
    ? `https://${staticHost}/${thread.mainImage.path}/${thread.mainImage.name}/re/768x768/qt/60/${thread.mainImage.name}.jpg`
    : "/product-placeholder.svg";

  // Locale-stable deal URL: /share-deal/{id} redirects to the full deal page,
  // which exposes the outgoing merchant link and any voucher code.
  const productUrl = safeHttps(thread.shareableLink) || `https://${site.host}/share-deal/${threadId}`;

  const freeShipping = thread.shipping && (thread.shipping.isFree === 1 || thread.shipping.isFree === true);
  const shippingMinor = freeShipping
    ? 0
    : typeof thread.shipping?.price === "number" && thread.shipping.price > 0
      ? Math.round(thread.shipping.price * 100)
      : null;

  return {
    offerId: `pepper-${threadId}`,
    productId: `pepper-${threadId}`,
    variantId: `pepper-${threadId}`,
    title,
    description: buildDescription(thread, site.currency, merchantName),
    imageUrl: image,
    seller: { name: merchantName || merchantDomain, domain: merchantDomain },
    price: { amountMinor: priceMinor, currency: site.currency },
    shippingMinor,
    // Community deals are not stock-verified by the merchant, so stay honest.
    availability: "unknown",
    rating: 0,
    reviewCount: Math.max(0, Number(thread.commentCount ?? 0)),
    shippingEstimate: freeShipping ? "Free shipping" : "Shipping confirmed by merchant",
    options: [],
    selectedOptions: [],
    productUrl,
    source: "pepper",
    checkoutMode: "external",
    fetchedAt: new Date().toISOString(),
  };
}

// Scrape the Pepper deals site for the buyer's query and return live discount
// offers. Returns [] when disabled, unsupported for the country, or on failure.
export async function searchPepperDeals(query: string, country = "PL"): Promise<Offer[]> {
  if (process.env.PEPPER_ENABLE_LIVE === "false") return [];
  const q = query.trim();
  if (!q) return [];
  const site = SITES[country.toUpperCase()];
  if (!site) return [];

  const url = `https://${site.host}/search?q=${encodeURIComponent(q)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  let html: string;
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      redirect: "follow",
      headers: {
        "user-agent": USER_AGENT,
        accept: "text/html,application/xhtml+xml",
        "accept-language": "pl,en;q=0.8",
      },
      cache: "no-store",
    });
    if (!response.ok) throw new Error(`Pepper search failed (${response.status})`);
    html = await response.text();
  } finally {
    clearTimeout(timer);
  }

  const seen = new Set<string>();
  const offers: Offer[] = [];
  for (const thread of extractThreads(html)) {
    const offer = buildOffer(thread, site);
    if (!offer || seen.has(offer.offerId)) continue;
    seen.add(offer.offerId);
    offers.push(offer);
    if (offers.length >= 12) break;
  }
  return offers;
}
