const profile = "https://shopify.dev/ucp/agent-profiles/2026-04-08/valid-with-capabilities.json";
const endpoint = "https://catalog.shopify.com/api/ucp/mcp";

async function call(name, catalog) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: crypto.randomUUID(),
      method: "tools/call",
      params: { name, arguments: { meta: { "ucp-agent": { profile } }, catalog } },
    }),
  });
  return response.json();
}

const search = await call("search_catalog", {
  query: "wireless mouse under 200 PLN",
  filters: { available: true, ships_to: { country: "PL" } },
  context: { address_country: "PL", currency: "PLN", language: "en" },
  pagination: { limit: 5 },
});

for (const product of search.result?.structuredContent?.products ?? []) {
  const result = await call("get_product", {
    id: product.id,
    context: { address_country: "PL", currency: "PLN", language: "en" },
  });
  console.log({
    id: product.id,
    title: product.title,
    hasProduct: Boolean(result.result?.structuredContent?.product),
    messages: result.result?.structuredContent?.messages ?? [],
  });
}
