const base = "http://localhost:3000";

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

const checks = [];
function pass(name, detail = "ok") {
  checks.push({ name, detail });
}

const search = await post("/api/products/search", {
  query: "wireless mouse under 200 PLN",
  country: "PL",
});
assert(search.status === 200, `search returned ${search.status}`);
assert(search.data.mode === "live", `search mode was ${search.data.mode}`);
assert(search.data.offers?.length > 0, "search returned no offers");
const offer = search.data.offers[0];
assert(Number.isSafeInteger(offer.price.amountMinor) && offer.price.amountMinor > 0, "invalid price");
pass("live search", `${search.data.offers.length} offers`);

const badCountry = await post("/api/products/search", { query: "mouse", country: "POL" });
assert(badCountry.status === 400, "invalid country accepted");
const longQuery = await post("/api/products/search", { query: "x".repeat(241), country: "PL" });
assert(longQuery.status === 400, "oversized query accepted");
pass("search validation");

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
assert(details.data.offer?.productId, "details missing offer");
pass("fresh product details", details.data.offer.variantId);

const invalidQuantity = await post("/api/purchase/prepare", {
  productId: offer.productId,
  variantId: offer.variantId,
  selected,
  quantity: 1.5,
});
assert(invalidQuantity.status === 400, "fractional quantity accepted");

const legacyTamper = await post("/api/purchase/prepare", {
  offer: {
    ...offer,
    price: { ...offer.price, amountMinor: 1 },
    checkoutUrl: "https://evil.example/checkout",
  },
  quantity: 1,
});
assert(legacyTamper.status === 400, "client-supplied offer accepted");
pass("tamper rejection");

const prepared = await post("/api/purchase/prepare", {
  productId: offer.productId,
  variantId: offer.variantId,
  selected,
  quantity: 1,
  country: "PL",
});
assert(prepared.status === 200, `prepare returned ${prepared.status}: ${prepared.data.error ?? ""}`);
assert(prepared.data.approval?.status === "awaiting_approval", "approval state mismatch");
assert(prepared.data.approval?.totalMinor > 1, "server total not refreshed");
assert(new URL(prepared.data.approval.checkoutUrl).hostname !== "evil.example", "attacker host survived refresh");
pass("server-side preparation", `${prepared.data.approval.totalMinor} ${prepared.data.approval.currency}`);

const premature = await post("/api/purchase/execute", {
  approvalId: prepared.data.approval.approvalId,
});
assert(premature.status === 409, "checkout executed before approval");

const approved = await post("/api/purchase/approve", {
  approvalId: prepared.data.approval.approvalId,
});
assert(approved.status === 200, `approve returned ${approved.status}`);
assert(approved.data.approval?.status === "approved", "approve state mismatch");

const duplicateApproval = await post("/api/purchase/approve", {
  approvalId: prepared.data.approval.approvalId,
});
assert(duplicateApproval.status === 409, "approval accepted twice");

const executed = await post("/api/purchase/execute", {
  approvalId: prepared.data.approval.approvalId,
});
assert(executed.status === 200, `execute returned ${executed.status}: ${executed.data.error ?? ""}`);
assert(executed.data.approval?.usedAt, "execute did not consume approval");
assert(executed.data.checkoutUrl?.startsWith("https://"), "checkout URL is not HTTPS");

const duplicateExecution = await post("/api/purchase/execute", {
  approvalId: prepared.data.approval.approvalId,
});
assert(duplicateExecution.status === 409, "approval executed twice");
pass("approval state machine", "prepare → approve → consume once");

const realtime = await post("/api/realtime-token");
assert(realtime.status === 200, `Realtime token returned ${realtime.status}: ${realtime.data.error ?? ""}`);
assert(Boolean(realtime.data.value), "Realtime response missing client secret");
pass("OpenAI Realtime credentials", realtime.data.model);

console.log({ passed: checks.length, checks });
