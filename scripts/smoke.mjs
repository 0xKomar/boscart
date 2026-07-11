const base = process.env.BASE_URL ?? "http://localhost:3000";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

let cookie = "";

async function request(path, options = {}) {
  const headers = new Headers(options.headers);
  if (cookie) headers.set("cookie", cookie);
  const response = await fetch(`${base}${path}`, { ...options, headers });
  const setCookie = response.headers.get("set-cookie");
  if (setCookie) cookie = setCookie.split(";", 1)[0];
  const data = await response.json().catch(() => ({}));
  return { status: response.status, data };
}

function post(path, body) {
  return request(path, {
    method: "POST",
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const passed = [];
const mark = (name) => passed.push(name);

const firstAccount = await request("/api/account");
assert(firstAccount.status === 200, `account returned ${firstAccount.status}`);
assert(firstAccount.data.account?.profile === null, "new session unexpectedly has a profile");
assert(cookie.startsWith("parcel_account_id="), "account cookie missing");
if (firstAccount.data.account?.capabilities?.stripeMode === "live") {
  assert(firstAccount.data.account.capabilities.stripeSetup === false, "live Stripe setup is not safety locked");
}
mark("account bootstrap and live-key safety lock");

const invalidProfile = await post("/api/account", { profile: { fullName: "Test" } });
assert(invalidProfile.status === 400, "incomplete profile accepted");

const profile = await post("/api/account", {
  profile: {
    fullName: "Smoke Test Buyer",
    email: "smoke@example.com",
    phone: "+48123456789",
    addressLine1: "1 Test Street",
    addressLine2: "",
    city: "Warsaw",
    postalCode: "00-001",
    country: "PL",
  },
});
assert(profile.status === 200, `profile save returned ${profile.status}`);
assert(profile.data.account?.profile?.city === "Warsaw", "profile was not normalized or stored");
const persisted = await request("/api/account");
assert(persisted.data.account?.profile?.email === "smoke@example.com", "account cookie did not preserve profile");
mark("profile validation and session persistence");

assert((await post("/api/discovery/search", { query: "x", country: "PL" })).status === 400, "short query accepted");
assert((await post("/api/discovery/search", { query: "wireless mouse", country: "POL" })).status === 400, "invalid country accepted");
mark("discovery input validation");

const discovery = await post("/api/discovery/search", {
  query: "quiet wireless mouse under 200 PLN available in Poland",
  country: "PL",
});
assert(discovery.status === 200, `discovery returned ${discovery.status}: ${discovery.data.error ?? ""}`);
assert(Array.isArray(discovery.data.offers), "discovery offers missing");
assert(discovery.data.offers.length <= 5, "discovery returned more than five offers");
assert(discovery.data.intent?.searchQuery, "structured shopping intent missing");
for (const [index, offer] of discovery.data.offers.entries()) {
  assert(offer.rank === index + 1, "offer ranks are not contiguous");
  assert(Number.isSafeInteger(offer.price?.amountMinor) && offer.price.amountMinor > 0, "invalid offer price");
  assert(/^https:\/\//.test(offer.productUrl), "unverified product URL scheme");
}
mark(`live discovery and ranking (${discovery.data.offers.length} offers)`);

const selected = discovery.data.offers[0] ?? {
  productId: "web-smoke-example.com",
  variantId: "web-smoke-example.com",
  source: "openai_web",
  selectedOptions: [],
};
const vague = await post("/api/purchase/autonomous", {
  productId: selected.productId,
  variantId: selected.variantId,
  source: selected.source,
  selected: selected.selectedOptions,
  command: "yes",
});
assert(vague.status === 400 && vague.data.code === "confirmation_required", "vague purchase command accepted");

const explicit = await post("/api/purchase/autonomous", {
  productId: selected.productId,
  variantId: selected.variantId,
  source: selected.source,
  selected: selected.selectedOptions,
  command: "buy this one",
});
assert(explicit.status === 409, "purchase proceeded without a connected payment method");
assert(["payment_required", "delegated_payment_required"].includes(explicit.data.code), "unexpected purchase safety result");
mark("purchase confirmation and no-charge guard");

const noAudio = await post("/api/transcribe");
assert(noAudio.status === 400, "transcription accepted a missing recording");
mark("dictation input guard");

console.log(`Smoke suite passed (${passed.length}/${passed.length}): ${passed.join(", ")}`);
