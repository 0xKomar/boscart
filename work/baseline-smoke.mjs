const base = "http://localhost:3000";

async function post(path, body) {
  const response = await fetch(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  return { status: response.status, data };
}

const search = await post("/api/products/search", {
  query: "wireless mouse under 200 PLN",
  country: "PL",
});
const first = search.data.offers?.[0];
console.log("search", {
  status: search.status,
  mode: search.data.mode,
  count: search.data.offers?.length ?? 0,
  firstPrice: first ? `${first.price.amountMinor} ${first.price.currency}` : null,
});

if (first) {
  const selected = first.options?.map((option) => ({
    name: option.name,
    label: option.values?.[0],
  })).filter((option) => option.label) ?? [];
  const details = await post("/api/products/details", {
    productId: first.productId,
    selected,
  });
  console.log("details", {
    status: details.status,
    mode: details.data.mode,
    variantId: details.data.offer?.variantId ?? null,
  });

  const tampered = await post("/api/purchase/prepare", {
    offer: {
      ...first,
      price: { ...first.price, amountMinor: 1 },
      checkoutUrl: "https://evil.example/checkout",
    },
    quantity: 1,
  });
  console.log("tamperedPrepare", {
    status: tampered.status,
    acceptedTotal: tampered.data.approval?.totalMinor ?? null,
    acceptedHost: tampered.data.approval?.checkoutUrl
      ? new URL(tampered.data.approval.checkoutUrl).hostname
      : null,
  });
}

const realtime = await post("/api/realtime-token");
console.log("realtime", {
  status: realtime.status,
  hasClientSecret: Boolean(realtime.data.value),
  error: realtime.data.error ?? null,
});
