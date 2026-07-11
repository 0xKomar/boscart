const base = process.env.BASE_URL ?? "http://localhost:3000";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function post(path, body) {
  const response = await fetch(`${base}${path}`, {
    method: "POST",
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  return { status: response.status, data };
}

const passed = [];
const mark = (name) => passed.push(name);

const search = await post("/api/products/search", {
  query: "wireless mouse under 200 PLN",
  country: "PL",
});
assert(search.status === 200, `search returned ${search.status}`);
assert(search.data.offers?.length > 0, "search returned no offers");
const offer = search.data.offers[0];
assert(Number.isSafeInteger(offer.price.amountMinor) && offer.price.amountMinor > 0, "invalid price");
mark("catalog search");

assert((await post("/api/products/search", { query: "mouse", country: "POL" })).status === 400, "invalid country accepted");
assert((await post("/api/products/search", { query: "x".repeat(241), country: "PL" })).status === 400, "long query accepted");
mark("input validation");

const selected = offer.options
  .map((option) => ({
    name: option.name,
    label: offer.selectedOptions?.find((item) => item.name === option.name)?.label ?? option.values?.[0],
  }))
  .filter((option) => option.label);

const details = await post("/api/products/details", {
  productId: offer.productId,
  variantId: offer.variantId,
  selected,
  country: "PL",
});
assert(details.status === 200, `details returned ${details.status}: ${details.data.error ?? ""}`);
mark("fresh variant details");

const tamper = await post("/api/purchase/prepare", {
  offer: {
    ...offer,
    price: { ...offer.price, amountMinor: 1 },
    checkoutUrl: "https://evil.example/checkout",
  },
  quantity: 1,
});
assert(tamper.status === 400, "client-supplied price or URL accepted");
mark("tamper rejection");

const prepared = await post("/api/purchase/prepare", {
  productId: offer.productId,
  variantId: offer.variantId,
  selected,
  quantity: 1,
  country: "PL",
});
assert(prepared.status === 200, `prepare returned ${prepared.status}: ${prepared.data.error ?? ""}`);
const approvalId = prepared.data.approval?.approvalId;
assert(approvalId, "prepare returned no approval");
assert((await post("/api/purchase/execute", { approvalId })).status === 409, "checkout executed before approval");
assert((await post("/api/purchase/approve", { approvalId })).status === 200, "approval failed");
assert((await post("/api/purchase/approve", { approvalId })).status === 409, "approval accepted twice");
const executed = await post("/api/purchase/execute", { approvalId });
assert(executed.status === 200, `execute returned ${executed.status}: ${executed.data.error ?? ""}`);
assert(executed.data.approval?.usedAt, "approval not consumed");
assert((await post("/api/purchase/execute", { approvalId })).status === 409, "approval executed twice");
mark("one-use approval flow");

const realtime = await post("/api/realtime-token");
assert(realtime.status === 200, `Realtime token returned ${realtime.status}: ${realtime.data.error ?? ""}`);
assert(Boolean(realtime.data.value), "Realtime client secret missing");
mark("Realtime client secret");

console.log(`Smoke suite passed (${passed.length}/${passed.length}): ${passed.join(", ")}`);
