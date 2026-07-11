import type { Offer, SelectedOption } from "./types";

const endpoint = "https://catalog.shopify.com/api/ucp/mcp";
const profile =
  process.env.SHOPIFY_UCP_AGENT_PROFILE ??
  "https://shopify.dev/ucp/agent-profiles/2026-04-08/valid-with-capabilities.json";

type JsonRpcResponse = {
  result?: { structuredContent?: unknown; isError?: boolean; content?: unknown };
  error?: unknown;
};

export async function ucpCall(toolName: string, args: Record<string, unknown>) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: crypto.randomUUID(),
      method: "tools/call",
      params: {
        name: toolName,
        arguments: {
          meta: { "ucp-agent": { profile } },
          ...args,
        },
      },
    }),
    cache: "no-store",
  });

  const payload = (await response.json()) as JsonRpcResponse;
  if (!response.ok || payload.error || payload.result?.isError) {
    throw new Error(`Shopify UCP request failed: ${JSON.stringify(payload.error ?? payload.result)}`);
  }
  return payload.result?.structuredContent ?? payload.result?.content ?? payload;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function firstString(...values: unknown[]) {
  return values.find((value): value is string => typeof value === "string" && value.length > 0) ?? "";
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function textValue(value: unknown) {
  const record = asRecord(value);
  return firstString(value, record?.plain, record?.label, record?.name, record?.title);
}

function amountMinor(value: unknown) {
  if (typeof value === "number") return Math.round(value);
  if (typeof value === "string") return Math.round(Number(value));
  const record = asRecord(value);
  if (typeof record?.amount === "number") return Math.round(record.amount);
  if (typeof record?.amount === "string") return Math.round(Number(record.amount));
  if (typeof record?.value === "number") return Math.round(record.value);
  return 0;
}

function mediaUrl(value: unknown) {
  if (!value || typeof value !== "object") return "";
  const record = value as Record<string, unknown>;
  return firstString(record.url, record.src, record.original_url, record.image_url);
}

function optionSelections(value: unknown): SelectedOption[] {
  return asArray(value).flatMap((option) => {
    const record = asRecord(option);
    const name = firstString(record?.name);
    const label = textValue(record?.label ?? record?.value);
    return name && label ? [{ name, label }] : [];
  });
}

function variantMatches(variant: Record<string, unknown>, selected: SelectedOption[]) {
  if (selected.length === 0) return true;
  const variantOptions = optionSelections(variant.options);
  return selected.every((selection) =>
    variantOptions.some(
      (option) => option.name.toLowerCase() === selection.name.toLowerCase() && option.label === selection.label,
    ),
  );
}

function normalizeCandidate(candidate: Record<string, unknown>, index: number, selected: SelectedOption[] = []): Offer | null {
  const variants = asArray(candidate.variants)
    .map(asRecord)
    .filter((variant): variant is Record<string, unknown> => Boolean(variant));
  const variant = variants.find((item) => variantMatches(item, selected)) ?? variants[0] ?? {};
  const title = firstString(candidate.title, candidate.name, candidate.product_title);
  const productId = firstString(candidate.id, candidate.product_id, candidate.productId);
  const priceRange = asRecord(candidate.price_range);
  const priceSource = variant.price ?? candidate.price ?? priceRange?.min ?? candidate.min_price;
  const priceRecord = asRecord(priceSource);
  const price = amountMinor(priceSource);
  if (!title || !productId || !price) return null;

  const media = asArray(candidate.media ?? candidate.images);
  const seller = asRecord(candidate.seller) ?? asRecord(variant.seller) ?? {};
  const checkoutUrl = firstString(variant.checkout_url, variant.checkoutUrl, candidate.checkout_url, candidate.checkoutUrl);
  const productUrl = firstString(candidate.product_url, candidate.productUrl, candidate.url, variant.url, checkoutUrl);
  const availability = asRecord(variant.availability ?? candidate.availability);
  const rating = asRecord(variant.rating ?? candidate.rating);
  const eligible = asRecord(variant.eligible ?? candidate.eligible);
  const selectedOptions = optionSelections(variant.options);
  const variantId = firstString(variant.id, variant.variant_id, candidate.variant_id, productId);

  return {
    offerId: `shopify-${productId}-${variantId || index}`,
    productId,
    variantId,
    title,
    description: firstString(textValue(candidate.description), textValue(candidate.summary)),
    imageUrl: firstString(mediaUrl(media[0]), mediaUrl(candidate.image), "https://images.unsplash.com/photo-1527814050087-3793815479db?auto=format&fit=crop&w=900&q=85"),
    seller: {
      name: firstString(seller.name, seller.title, candidate.vendor, "Shopify merchant"),
      domain: firstString(seller.domain, seller.url, candidate.domain, "shopify.com"),
    },
    price: { amountMinor: price, currency: firstString(priceRecord?.currency, variant.currency, candidate.currency, "USD") },
    shippingMinor: null,
    availability:
      candidate.available === false || variant.available === false || availability?.available === false || candidate.availability === "out_of_stock"
        ? "out_of_stock"
        : "in_stock",
    rating: Number(rating?.value ?? candidate.rating ?? 0),
    reviewCount: Number(rating?.count ?? candidate.review_count ?? candidate.reviewCount ?? 0),
    shippingEstimate: firstString(candidate.shipping_estimate, candidate.delivery_estimate, "Shipping calculated at checkout"),
    options: asArray(candidate.options).flatMap((option) => {
      const record = asRecord(option);
      if (!record) return [];
      return [{
        name: firstString(record.name, "Option"),
        values: asArray(record.values).map(textValue).filter(Boolean),
      }];
    }),
    selectedOptions: selectedOptions.length > 0 ? selectedOptions : selected,
    productUrl,
    checkoutUrl: checkoutUrl || undefined,
    source: "shopify_ucp",
    checkoutMode: checkoutUrl && eligible?.native_checkout !== false ? "agentic_ready" : "external",
    fetchedAt: new Date().toISOString(),
  };
}

function collectCandidates(value: unknown): Record<string, unknown>[] {
  if (!value || typeof value !== "object") return [];
  if (Array.isArray(value)) return value.flatMap(collectCandidates);
  const record = value as Record<string, unknown>;
  const own = firstString(record.title, record.name) && (record.id || record.product_id) ? [record] : [];
  const nested = Object.values(record).flatMap((child) => (Array.isArray(child) || (child && typeof child === "object") ? collectCandidates(child) : []));
  return [...own, ...nested];
}

export function normalizeSearchResults(value: unknown, selected: SelectedOption[] = []): Offer[] {
  const root = asRecord(value);
  const directProducts = asArray(root?.products).filter(
    (candidate): candidate is Record<string, unknown> => Boolean(asRecord(candidate)),
  );
  const candidates = directProducts.length > 0 ? directProducts : collectCandidates(value);
  const seen = new Set<string>();
  return candidates
    .map((candidate, index) => normalizeCandidate(candidate, index, selected))
    .filter((offer): offer is Offer => Boolean(offer))
    .filter((offer) => {
      if (seen.has(offer.productId)) return false;
      seen.add(offer.productId);
      return true;
    })
    .slice(0, 12);
}

export async function searchCatalog(query: string, country = "PL") {
  return ucpCall("search_catalog", {
    catalog: {
      query,
      filters: { available: true, ships_to: { country } },
      context: { address_country: country, currency: country === "PL" ? "PLN" : "USD", language: "en" },
      pagination: { limit: 12 },
    },
  });
}

export async function getProduct(productId: string, selected: SelectedOption[] = [], country = "PL") {
  return ucpCall("get_product", {
    catalog: {
      id: productId,
      ...(selected.length > 0 ? { selected, preferences: selected.map((option) => option.name) } : {}),
      filters: { available: true, ships_to: { country } },
      context: { address_country: country, currency: country === "PL" ? "PLN" : "USD", language: "en" },
    },
  });
}

export async function lookupCatalog(ids: string[], country = "PL") {
  return ucpCall("lookup_catalog", {
    catalog: {
      ids,
      context: { address_country: country, currency: country === "PL" ? "PLN" : "USD", language: "en" },
    },
  });
}
