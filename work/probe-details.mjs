const base = "http://localhost:3000";
const searchResponse = await fetch(`${base}/api/products/search`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ query: "wireless mouse under 200 PLN", country: "PL" }),
});
const search = await searchResponse.json();
const offer = search.offers[0];
const selected = offer.options
  .map((option) => ({ name: option.name, label: option.values[0] }))
  .filter((option) => option.label);

const response = await fetch("https://catalog.shopify.com/api/ucp/mcp", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    jsonrpc: "2.0",
    id: "detail-probe",
    method: "tools/call",
    params: {
      name: "lookup_catalog",
      arguments: {
        meta: {
          "ucp-agent": {
            profile: "https://shopify.dev/ucp/agent-profiles/2026-04-08/valid-with-capabilities.json",
          },
        },
        catalog: {
          ids: [offer.variantId],
          context: { address_country: "PL", currency: "PLN", language: "en" },
        },
      },
    },
  }),
});
const payload = await response.json();
console.log({
  status: response.status,
  productId: offer.productId,
  variantId: offer.variantId,
  selected,
  error: payload.error ?? null,
  resultError: payload.result?.isError ?? false,
  contentKeys: Object.keys(payload.result?.structuredContent ?? {}),
  productKeys: Object.keys(payload.result?.structuredContent?.product ?? {}),
  lookupProductId: payload.result?.structuredContent?.products?.[0]?.id ?? null,
  lookupVariantIds: payload.result?.structuredContent?.products?.[0]?.variants?.map((variant) => variant.id) ?? [],
  messages: payload.result?.structuredContent?.messages ?? [],
});
