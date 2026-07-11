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

async function postNdjson(path, body) {
  const headers = new Headers({ "content-type": "application/json" });
  if (cookie) headers.set("cookie", cookie);
  const response = await fetch(`${base}${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(90_000),
  });
  const setCookie = response.headers.get("set-cookie");
  if (setCookie) cookie = setCookie.split(";", 1)[0];

  const events = [];
  const decoder = new TextDecoder();
  let buffer = "";
  const parseLine = (line) => {
    try {
      events.push(JSON.parse(line));
    } catch {
      throw new Error(`invalid discovery NDJSON: ${line.slice(0, 200)}`);
    }
  };

  if (response.body) {
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (line) parseLine(line);
      }
    }
  }
  const trailing = `${buffer}${decoder.decode()}`.trim();
  if (trailing) parseLine(trailing);

  return {
    status: response.status,
    contentType: response.headers.get("content-type") ?? "",
    events,
  };
}

const passed = [];
const mark = (name) => passed.push(name);

const firstAccount = await request("/api/account");
assert(firstAccount.status === 200, `account returned ${firstAccount.status}`);
assert(firstAccount.data.account === null, "unauthenticated smoke session unexpectedly has an account");
if (firstAccount.data.account?.capabilities?.stripeMode === "live") {
  assert(firstAccount.data.account.capabilities.stripeSetup === false, "live Stripe setup is not safety locked");
}
mark("account auth boundary");

const invalidProfile = await post("/api/account", { profile: { fullName: "Test" } });
assert(invalidProfile.status === 401 && invalidProfile.data.code === "auth_required", "profile write bypassed auth");
mark("profile write auth guard");

assert((await post("/api/discovery/search", { query: "x", country: "PL" })).status === 400, "short query accepted");
assert((await post("/api/discovery/search", { query: "wireless mouse", country: "POL" })).status === 400, "invalid country accepted");
mark("discovery input validation");

const discoveryStream = await postNdjson("/api/discovery/search", {
  query: "new Logitech MX Master 3S wireless mouse in graphite under 500 PLN with official warranty in Poland",
  country: "PL",
});
const streamError = discoveryStream.events.find((event) => event?.type === "error");
assert(discoveryStream.status === 200, `discovery returned ${discoveryStream.status}`);
assert(/^application\/x-ndjson\b/i.test(discoveryStream.contentType), `unexpected discovery content type: ${discoveryStream.contentType}`);
assert(discoveryStream.events.length > 0, "discovery stream was empty");
assert(!streamError, `discovery stream failed: ${streamError?.message ?? "unknown error"}`);
assert(discoveryStream.events.at(-1)?.type === "done", "discovery stream did not end with done");

const allowedEventTypes = new Set(["stage", "reframe", "clarify", "sites", "matches", "offers", "warning", "error", "done"]);
for (const event of discoveryStream.events) {
  assert(event && allowedEventTypes.has(event.type), `unknown discovery event: ${JSON.stringify(event)}`);
}
assert(discoveryStream.events.some((event) => event.type === "reframe"), "structured shopping intent missing");
assert(!discoveryStream.events.some((event) => event.type === "clarify"), "specific discovery query unexpectedly required clarification");
const discovery = discoveryStream.events.filter((event) => event.type === "offers").at(-1);
assert(discovery, "discovery offers event missing");
assert(Array.isArray(discovery.offers), "discovery offers missing");
assert(discovery.offers.length <= 10, "discovery returned more than ten offers");
assert(discovery.intent?.searchQuery, "structured shopping intent missing from offers event");
for (const [index, offer] of discovery.offers.entries()) {
  assert(offer.rank === index + 1, "offer ranks are not contiguous");
  assert(Number.isSafeInteger(offer.price?.amountMinor) && offer.price.amountMinor > 0, "invalid offer price");
  assert(/^https:\/\//.test(offer.productUrl), "unverified product URL scheme");
}
mark(`streaming discovery and ranking (${discovery.offers.length} offers)`);

const selected = discovery.offers[0] ?? {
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
assert(vague.status === 401 && vague.data.code === "auth_required", "purchase bypassed auth");

const explicit = await post("/api/purchase/autonomous", {
  productId: selected.productId,
  variantId: selected.variantId,
  source: selected.source,
  selected: selected.selectedOptions,
  command: "buy this one",
});
assert(explicit.status === 401 && explicit.data.code === "auth_required", "explicit purchase bypassed auth");
mark("purchase auth and no-charge guard");

const browserCheckout = await post("/api/purchase/browser-agent", {
  url: "https://example.com/products/smoke",
  title: "Smoke product",
});
assert(
  browserCheckout.status === 401 && browserCheckout.data.code === "auth_required",
  "browser checkout bypassed auth",
);
const invalidFrame = await request("/api/purchase/browser-agent/frames?id=../bad");
assert(invalidFrame.status === 400, "browser checkout frame id traversal accepted");
const emptyFrame = await request("/api/purchase/browser-agent/frames?id=smoke-missing-run");
assert(emptyFrame.status === 200 && emptyFrame.data.frame === null, "missing checkout frame did not return empty state");
mark("browser checkout auth and frame guards");

const noAudio = await post("/api/transcribe");
assert([400, 503].includes(noAudio.status), `transcription guard returned ${noAudio.status}`);
mark("dictation input guard");

console.log(`Smoke suite passed (${passed.length}/${passed.length}): ${passed.join(", ")}`);
