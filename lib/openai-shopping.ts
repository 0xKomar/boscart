import type {
  CandidateSite,
  ClarifyAnswer,
  ClarifyQuestion,
  Offer,
  ProductResearch,
  ProductResearchPick,
  RankedOffer,
  RecommendationKind,
  RefinedIntent,
  ShoppingIntent,
} from "./types";

type ResponseOutput = {
  type?: string;
  content?: Array<{ type?: string; text?: string }>;
};

type OpenAIResponse = {
  model?: string;
  output?: ResponseOutput[];
  error?: { message?: string; code?: string };
};

const shoppingModel = process.env.OPENAI_SHOPPING_MODEL ?? "gpt-5.6-luna";
const embeddingModel = process.env.OPENAI_EMBEDDING_MODEL ?? "text-embedding-3-small";

function outputText(response: OpenAIResponse) {
  for (const item of response.output ?? []) {
    for (const content of item.content ?? []) {
      if (content.type === "output_text" && content.text) return content.text;
    }
  }
  return "";
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Whether a failed attempt is worth retrying. Transient upstream problems —
// rate limits (429), server/gateway errors (5xx), and non-JSON HTML error
// pages the API sometimes returns — succeed on a retry. Auth/quota (401/403)
// and client errors (4xx) will not, so fail fast on those.
function isTransientStatus(status: number) {
  return status === 429 || status === 408 || status >= 500;
}

class NonRetryableResponseError extends Error {}

async function responseJson<T>(
  body: Record<string, unknown>,
  options: { attempts?: number; timeoutMs?: number } = {},
): Promise<T> {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error("OpenAI is not configured");
  const attempts = options.attempts ?? 2;
  const timeoutMs = options.timeoutMs ?? 15_000;

  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const response = await fetch("https://api.openai.com/v1/responses", {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: JSON.stringify(body),
        cache: "no-store",
        signal: AbortSignal.timeout(timeoutMs),
      });

      // Read the raw body first. The API occasionally returns an HTML error
      // page (Cloudflare, gateway) instead of JSON; parsing that blindly threw
      // "Unexpected token '<'" and failed the whole agent.
      const raw = await response.text();
      let payload: OpenAIResponse;
      try {
        payload = JSON.parse(raw) as OpenAIResponse;
      } catch {
        const message = `OpenAI returned non-JSON (${response.status})`;
        if (!response.ok && !isTransientStatus(response.status)) {
          throw new NonRetryableResponseError(message);
        }
        if (isTransientStatus(response.status) || response.ok) {
          lastError = new Error(message);
          if (attempt < attempts - 1) { await sleep(400 * (attempt + 1)); continue; }
        }
        throw new Error(message);
      }

      if (!response.ok || payload.error) {
        const message = payload.error?.message ?? `OpenAI request failed (${response.status})`;
        if (isTransientStatus(response.status) && attempt < attempts - 1) {
          lastError = new Error(message);
          await sleep(400 * (attempt + 1));
          continue;
        }
        if (!isTransientStatus(response.status)) throw new NonRetryableResponseError(message);
        throw new Error(message);
      }

      const text = outputText(payload);
      if (!text) throw new Error("OpenAI returned no structured output");
      return JSON.parse(text) as T;
    } catch (error) {
      if (error instanceof NonRetryableResponseError) throw error;
      // Network-level throw (fetch reject). Retry, then rethrow.
      lastError = error;
      if (attempt < attempts - 1) { await sleep(400 * (attempt + 1)); continue; }
      throw error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("OpenAI request failed");
}

// ---------------------------------------------------------------------------
// Agent 1 — query understanding. Reframes the raw buyer request into a concrete
// search intent and decides whether it is specific enough to search yet.
// ---------------------------------------------------------------------------

function heuristicRefine(query: string, answers: ClarifyAnswer[], country: string): RefinedIntent {
  const words = query.trim().split(/\s+/).filter(Boolean);
  const hasNumber = /\d/.test(query);
  const specificProduct = /\b(?=[a-z0-9-]*[a-z])(?=[a-z0-9-]*\d)[a-z0-9-]{3,}\b/i.test(query)
    || /\b(?:nano s plus|playstation 5|xbox series [sx]|iphone \d+|galaxy s\d+)\b/i.test(query);
  // With clarifying answers in hand we always proceed. Otherwise a very short,
  // detail-free request is treated as too vague to search well.
  const readyForSearch = answers.length > 0 || words.length >= 5 || hasNumber;
  return {
    searchQuery: query,
    summary: query,
    maxPriceMinor: null,
    currency: country === "PL" ? "PLN" : country === "GB" ? "GBP" : country === "DE" ? "EUR" : "USD",
    priorities: ["request match", "price-to-quality", "best available price"],
    readyForSearch,
    understanding: `Looking for ${query}.`,
    specificProduct,
    productCategory: words.slice(-3).join(" ") || "product",
  };
}

export async function understandQuery(
  query: string,
  answers: ClarifyAnswer[],
  country: string,
  memoryContext = "No previous shopping history.",
  referenceImage = "",
): Promise<RefinedIntent> {
  if (!process.env.OPENAI_API_KEY) return heuristicRefine(query, answers, country);
  try {
    const answerText = answers.length
      ? `\nBuyer answered clarifying questions:\n${answers.map((a) => `- ${a.question} → ${a.answer}`).join("\n")}`
      : "";
    const requestText = `Buyer country: ${country}\nAccount memory: ${memoryContext}\nRequest: ${query}${answerText}${referenceImage ? "\nA reference image is attached. Use it as a soft visual target unless the buyer asks for an exact match." : ""}`;
    return await responseJson<RefinedIntent>({
      model: shoppingModel,
      reasoning: { effort: "low" },
      max_output_tokens: 800,
      input: [
        {
          role: "system",
          content:
            "You are the intent agent. Reframe the buyer's raw request into a precise product search intent. Preserve concrete constraints; prices are in minor currency units. When a reference image is attached, identify the likely product category and useful visible attributes such as shape, material, color, style, features, and clearly readable brand/model text. Fuse those visual attributes with the buyer's words into a web-search-ready searchQuery. Treat the image as a soft visual reference unless the buyer explicitly requests an exact match. Use account memory only as a soft preference when relevant; the current request always wins. Set specificProduct=true only when the buyer names an exact, identifiable make and model or exact product line (for example Ledger Nano S Plus or LG GBV7280). Brand plus a generic category such as LG fridge, or a descriptive category such as mid-size fridge, is not specific. Set productCategory to a short generic English category. Set readyForSearch=false ONLY when the request is too vague to return good matches; an identifiable reference image counts as meaningful detail. If clarifying answers are provided, set readyForSearch=true. 'understanding' is one buyer-facing sentence describing what you will search for. Always write searchQuery, summary, productCategory, and understanding in English, even when the buyer writes in another language. Do not infer private or sensitive traits.",
        },
        {
          role: "user",
          content: referenceImage
            ? [
                { type: "input_text", text: requestText },
                { type: "input_image", image_url: referenceImage },
              ]
            : requestText,
        },
      ],
      text: {
        format: {
          type: "json_schema",
          name: "refined_intent",
          strict: true,
          schema: {
            type: "object",
            additionalProperties: false,
            properties: {
              searchQuery: { type: "string" },
              summary: { type: "string" },
              maxPriceMinor: { type: ["integer", "null"] },
              currency: { type: "string" },
              priorities: { type: "array", items: { type: "string" }, maxItems: 5 },
              readyForSearch: { type: "boolean" },
              understanding: { type: "string" },
              specificProduct: { type: "boolean" },
              productCategory: { type: "string" },
            },
            required: ["searchQuery", "summary", "maxPriceMinor", "currency", "priorities", "readyForSearch", "understanding", "specificProduct", "productCategory"],
          },
        },
      },
    }, { attempts: 1, timeoutMs: 8_000 });
  } catch (error) {
    console.error("Intent agent failed", error instanceof Error ? error.message : error);
    return heuristicRefine(query, answers, country);
  }
}

// ---------------------------------------------------------------------------
// Agent 2 — clarifier. When the request is too vague, generate a short set of
// questions (with tappable suggested answers) to fill the missing context.
// ---------------------------------------------------------------------------

function heuristicQuestions(refined: RefinedIntent): ClarifyQuestion[] {
  return [
    { id: "budget", question: "What is your budget?", hint: "Helps rank by price fit", chips: ["Under 100", "100–300", "300–600", "No limit"] },
    { id: "priority", question: "What matters most?", hint: "We weight matches toward this", chips: ["Lowest price", "Best quality", "Fast delivery", "Top rated"] },
    { id: "use", question: `Where will you use "${refined.searchQuery}"?`, hint: "Narrows the product type", chips: ["Home", "Work", "Travel", "Gift"] },
  ];
}

export async function clarifyingQuestions(refined: RefinedIntent, query: string): Promise<ClarifyQuestion[]> {
  if (!process.env.OPENAI_API_KEY) return heuristicQuestions(refined);
  try {
    const result = await responseJson<{ questions: ClarifyQuestion[] }>({
      model: shoppingModel,
      reasoning: { effort: "low" },
      max_output_tokens: 900,
      input: [
        {
          role: "system",
          content:
            "You are the clarifier agent. The buyer's request is too vague to search well. Ask 2 to 3 short questions that would most improve the search — cover the biggest gaps (budget, use case, size/spec, brand, must-have features). For each question give 3 to 4 tappable suggested answers ('chips') plus a very short hint. Always write every question, hint, and chip in English, even when the buyer writes in another language. Never ask for private or sensitive information. Questions must be answerable in a tap.",
        },
        { role: "user", content: `Raw request: ${query}\nReframed: ${refined.summary}` },
      ],
      text: {
        format: {
          type: "json_schema",
          name: "clarify_questions",
          strict: true,
          schema: {
            type: "object",
            additionalProperties: false,
            properties: {
              questions: {
                type: "array",
                maxItems: 3,
                items: {
                  type: "object",
                  additionalProperties: false,
                  properties: {
                    id: { type: "string" },
                    question: { type: "string" },
                    hint: { type: "string" },
                    chips: { type: "array", items: { type: "string" }, maxItems: 4 },
                  },
                  required: ["id", "question", "hint", "chips"],
                },
              },
            },
            required: ["questions"],
          },
        },
      },
    });
    return result.questions.length ? result.questions : heuristicQuestions(refined);
  } catch (error) {
    console.error("Clarifier agent failed", error instanceof Error ? error.message : error);
    return heuristicQuestions(refined);
  }
}

// ---------------------------------------------------------------------------
// Agent 3 — site scout. Picks the storefronts most likely to carry the product,
// which the discovery agents then scan for matching offers.
// ---------------------------------------------------------------------------

// The site scout (LLM or fallback) can list the same storefront twice. Keep the
// first occurrence only — duplicate domains otherwise collide as React keys in
// the scan UI (chips render off a domain key) and waste scan slots.
function dedupeByDomain<T extends { domain: string }>(sites: T[]): T[] {
  const seen = new Set<string>();
  return sites.filter((site) => {
    if (seen.has(site.domain)) return false;
    seen.add(site.domain);
    return true;
  });
}

export function defaultShoppingSites(country: string): CandidateSite[] {
  const global = [
    { domain: "amazon.com", category: "Marketplace" },
    { domain: "ebay.com", category: "Marketplace" },
    { domain: "aliexpress.com", category: "Marketplace" },
    { domain: "walmart.com", category: "Retailer" },
    { domain: "bestbuy.com", category: "Electronics" },
    { domain: "target.com", category: "Retailer" },
    { domain: "etsy.com", category: "Marketplace" },
    { domain: "newegg.com", category: "Electronics" },
  ];
  const byCountry: Record<string, Array<{ domain: string; category: string }>> = {
    PL: [
      { domain: "allegro.pl", category: "Marketplace" },
      { domain: "amazon.pl", category: "Marketplace" },
      { domain: "ceneo.pl", category: "Price compare" },
      { domain: "mediaexpert.pl", category: "Electronics" },
      { domain: "rtveuroagd.pl", category: "Electronics" },
      { domain: "morele.net", category: "Electronics" },
      { domain: "x-kom.pl", category: "Electronics" },
      { domain: "empik.com", category: "Retailer" },
      { domain: "komputronik.pl", category: "Electronics" },
      { domain: "olx.pl", category: "Marketplace" },
      { domain: "zalando.pl", category: "Fashion" },
      { domain: "castorama.pl", category: "Home" },
    ],
    GB: [
      { domain: "amazon.co.uk", category: "Marketplace" },
      { domain: "argos.co.uk", category: "Retailer" },
      { domain: "currys.co.uk", category: "Electronics" },
      { domain: "johnlewis.com", category: "Retailer" },
      { domain: "very.co.uk", category: "Retailer" },
    ],
    DE: [
      { domain: "amazon.de", category: "Marketplace" },
      { domain: "otto.de", category: "Retailer" },
      { domain: "mediamarkt.de", category: "Electronics" },
      { domain: "saturn.de", category: "Electronics" },
      { domain: "idealo.de", category: "Price compare" },
    ],
  };
  const local = byCountry[country] ?? [];
  const merged = dedupeByDomain([...local, ...global]);
  return merged.slice(0, 20).map((site) => ({ ...site, reason: `Likely to stock this and ship to ${country}` }));
}

export async function pickWebsites(intent: ShoppingIntent, country: string): Promise<CandidateSite[]> {
  if (!process.env.OPENAI_API_KEY) return defaultShoppingSites(country);
  try {
    const result = await responseJson<{ sites: CandidateSite[] }>({
      model: shoppingModel,
      reasoning: { effort: "low" },
      max_output_tokens: 1400,
      input: [
        {
          role: "system",
          content:
            "You are the site scout. Given a shopping intent and buyer country, list exactly 20 real online storefronts most likely to carry the product and ship to that country. Prefer reputable retailers, brand stores, and marketplaces relevant to the category and country. Return bare domains (e.g. allegro.pl). One short reason each. Never invent domains.",
        },
        { role: "user", content: JSON.stringify({ intent, country }) },
      ],
      text: {
        format: {
          type: "json_schema",
          name: "candidate_sites",
          strict: true,
          schema: {
            type: "object",
            additionalProperties: false,
            properties: {
              sites: {
                type: "array",
                maxItems: 20,
                items: {
                  type: "object",
                  additionalProperties: false,
                  properties: {
                    domain: { type: "string" },
                    reason: { type: "string" },
                    category: { type: "string" },
                  },
                  required: ["domain", "reason", "category"],
                },
              },
            },
            required: ["sites"],
          },
        },
      },
    });
    const clean = dedupeByDomain(
      result.sites
        .map((site) => ({ ...site, domain: site.domain.replace(/^https?:\/\//, "").replace(/\/.*$/, "").trim().toLowerCase() }))
        .filter((site) => /\.[a-z]{2,}$/.test(site.domain)),
    );
    return clean.length >= 6 ? clean.slice(0, 20) : defaultShoppingSites(country);
  } catch (error) {
    console.error("Site scout failed", error instanceof Error ? error.message : error);
    return defaultShoppingSites(country);
  }
}

function productResearchSchema(maxItems = 6, minItems = 1) {
  return {
    type: "object",
    additionalProperties: false,
    properties: {
      category: { type: "string" },
      summary: { type: "string" },
      picks: {
        type: "array",
        minItems,
        maxItems,
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            id: { type: "string" },
            model: { type: "string" },
            kind: {
              type: "string",
              enum: ["expert_pick", "alternative"],
            },
            reason: { type: "string" },
            searchQuery: { type: "string" },
            estimatedPriceMinor: { type: "integer" },
            currency: { type: "string" },
            referenceUrl: { type: "string" },
          },
          required: ["id", "model", "kind", "reason", "searchQuery", "estimatedPriceMinor", "currency", "referenceUrl"],
        },
      },
    },
    required: ["category", "summary", "picks"],
  };
}

function cleanResearch(result: ProductResearch, intent: ShoppingIntent): ProductResearch {
  const seen = new Set<string>();
  let expertAssigned = false;
  const picks = (result.picks ?? []).flatMap((pick, index) => {
    const model = String(pick.model ?? "").trim();
    const key = model.toLowerCase().replace(/\W/g, "");
    if (!model || !key || seen.has(key)) return [];
    seen.add(key);
    const kind: RecommendationKind = pick.kind === "expert_pick" && !expertAssigned ? "expert_pick" : "alternative";
    if (kind === "expert_pick") expertAssigned = true;
    const referenceUrl = safeHttps(pick.referenceUrl)
      || `https://www.google.com/search?${new URLSearchParams({ q: `${model} buy` }).toString()}`;
    return [{
      id: String(pick.id || `pick-${index + 1}`).slice(0, 80),
      model: model.slice(0, 180),
      kind,
      reason: String(pick.reason || "Promising match for the request.")
        .replace(/\(\[[^\]]+\]\(https?:\/\/[^)]+\)\)/gi, "")
        .replace(/\[([^\]]+)\]\(https?:\/\/[^)]+\)/gi, "$1")
        .replace(/\s{2,}/g, " ")
        .trim()
        .slice(0, 360),
      searchQuery: String(pick.searchQuery || `${model} best price`).trim().slice(0, 240),
      estimatedPriceMinor: Number.isSafeInteger(pick.estimatedPriceMinor) && pick.estimatedPriceMinor > 0
        ? pick.estimatedPriceMinor
        : 0,
      currency: normalizedCurrency(pick.currency, intent.currency),
      referenceUrl,
    } satisfies ProductResearchPick];
  });
  if (!expertAssigned && picks[0]) picks[0] = { ...picks[0], kind: "expert_pick" };
  return {
    category: String(result.category || "Product").trim().slice(0, 120),
    summary: String(result.summary || "Researched models matching the request.").trim().slice(0, 400),
    picks: picks.slice(0, 6),
  };
}

export async function researchProductModels(intent: RefinedIntent, country: string): Promise<ProductResearch> {
  if (!process.env.OPENAI_API_KEY) {
    return { category: intent.productCategory || "Product", summary: "Product research was unavailable.", picks: [] };
  }
  try {
    const result = await responseJson<ProductResearch>({
      model: shoppingModel,
      reasoning: { effort: "low" },
      max_output_tokens: 1800,
      tools: [{
        type: "web_search",
        search_context_size: "low",
        user_location: { type: "approximate", country },
      }],
      tool_choice: "required",
      input: [
        {
          role: "system",
          content:
            "You are a lean product researcher. Research current products and return 5 to 6 distinct exact make-and-model options satisfying the buyer's request and budget. Never return fewer than 5 distinct models. If the buyer named an exact model, include it and add at least 4 relevant alternative models for comparison. Mark exactly one model expert_pick: the model most consistently recommended by credible expert comparisons for this buyer's constraints. Mark every other model alternative. Do not pre-classify models as budget, value, premium, quality, cheapest, or best price; live store prices will determine cheapest later. Explain each model using concrete fit, features, and tradeoffs without category labels. Do not evaluate merchants, scams, seller reliability, checkout, or delivery. estimatedPriceMinor is only a market estimate in requested currency. referenceUrl must support the recommendation. searchQuery must target that exact model plus best price. Write all fields in concise English and never put Markdown links inside reason or summary. Never invent a model.",
        },
        { role: "user", content: JSON.stringify({ country, intent }) },
      ],
      text: {
        format: {
          type: "json_schema",
          name: "product_model_research",
          strict: true,
          schema: productResearchSchema(6, 5),
        },
      },
    }, { attempts: 1, timeoutMs: 21_000 });
    return cleanResearch(result, intent);
  } catch (error) {
    console.error("Product research failed", error instanceof Error ? error.message : error);
    return { category: intent.productCategory || "Product", summary: "Product research was unavailable.", picks: [] };
  }
}

export async function suggestProductModels(intent: RefinedIntent): Promise<ProductResearch> {
  if (!process.env.OPENAI_API_KEY) {
    return { category: intent.productCategory || "Product", summary: "Suggested search based on the request.", picks: [] };
  }
  try {
    const result = await responseJson<ProductResearch>({
      model: shoppingModel,
      reasoning: { effort: "low" },
      max_output_tokens: 1600,
      input: [
        {
          role: "system",
          content:
            "You are a shopping fallback. Return 5 to 6 distinct, plausible exact product models for the buyer's request from your knowledge; never return fewer than 5. If the buyer specified one exact product, include it and add at least 4 relevant alternatives. Mark exactly one model expert_pick and every other model alternative. Do not label anything budget, value, premium, quality, cheapest, or best price. Do not claim current prices or availability. estimatedPriceMinor may be 0 when uncertain. Use an empty referenceUrl; the application will create a search link. Never invent model names.",
        },
        { role: "user", content: JSON.stringify(intent) },
      ],
      text: {
        format: {
          type: "json_schema",
          name: "fallback_product_suggestions",
          strict: true,
          schema: productResearchSchema(6, 5),
        },
      },
    }, { attempts: 1, timeoutMs: 6_000 });
    return cleanResearch(result, intent);
  } catch (error) {
    console.error("Fallback product suggestions failed", error instanceof Error ? error.message : error);
    return { category: intent.productCategory || "Product", summary: "Suggested search based on the request.", picks: [] };
  }
}

type WebOffer = {
  targetId: string;
  title: string;
  description: string;
  merchant: string;
  priceMinor: number;
  currency: string;
  productUrl: string;
  imageUrl: string;
  rating: number;
  reviewCount: number;
  availability: "in_stock" | "out_of_stock" | "unknown";
  whyMatch: string;
};

function safeHttps(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.toString() : "";
  } catch {
    return "";
  }
}

function normalizedCurrency(value: string, fallback: string) {
  for (const candidate of [value, fallback, "USD"]) {
    const code = candidate.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(code)) continue;
    try {
      new Intl.NumberFormat("en", { style: "currency", currency: code }).format(1);
      return code;
    } catch {
      // Try the next known currency.
    }
  }
  return "USD";
}

export async function searchOpenWeb(
  intent: ShoppingIntent,
  country: string,
  sites: string[] = [],
  research?: ProductResearch,
): Promise<Offer[]> {
  const siteHint = sites.length
    ? ` Check these storefronts first when they carry it: ${sites.slice(0, 20).join(", ")}. You may also use other merchants.`
    : "";
  const targets = research?.picks.length
    ? research.picks.map((pick) => ({ id: pick.id, model: pick.model, query: pick.searchQuery }))
    : [{ id: "specific", model: intent.searchQuery, query: `${intent.searchQuery} best price` }];
  const result = await responseJson<{ offers: WebOffer[] }>({
    model: shoppingModel,
    reasoning: { effort: "low" },
    max_output_tokens: 3600,
    tools: [{
      type: "web_search",
      search_context_size: "low",
      user_location: { type: "approximate", country },
    }],
    tool_choice: "required",
    input: `Find the lowest current prices from multiple online stores for these exact product targets: ${JSON.stringify(targets)}. Buyer request: ${intent.searchQuery}. Buyer country: ${country}.${siteHint} Return directly purchasable product pages only. The offer must be the exact target model, not a similar substitute. Include only prices and URLs visible in search results. Do not spend time judging merchant reliability, scams, reviews, checkout, or delivery. Set targetId to the matching target. Find at least one offer for every target before adding a second store for any target. Return up to 18 offers.`,
    text: {
      format: {
        type: "json_schema",
        name: "online_product_offers",
        strict: true,
        schema: {
          type: "object",
          additionalProperties: false,
          properties: {
            offers: {
              type: "array",
              maxItems: 18,
              items: {
                type: "object",
                additionalProperties: false,
                properties: {
                  targetId: { type: "string" },
                  title: { type: "string" },
                  description: { type: "string" },
                  merchant: { type: "string" },
                  priceMinor: { type: "integer" },
                  currency: { type: "string" },
                  productUrl: { type: "string" },
                  imageUrl: { type: "string" },
                  rating: { type: "number" },
                  reviewCount: { type: "integer" },
                  availability: { type: "string", enum: ["in_stock", "out_of_stock", "unknown"] },
                  whyMatch: { type: "string" },
                },
                required: ["targetId", "title", "description", "merchant", "priceMinor", "currency", "productUrl", "imageUrl", "rating", "reviewCount", "availability", "whyMatch"],
              },
            },
          },
          required: ["offers"],
        },
      },
    },
  }, { attempts: 1, timeoutMs: 22_000 });

  return result.offers.flatMap((item, index) => {
    const productUrl = safeHttps(item.productUrl);
    const imageUrl = safeHttps(item.imageUrl) || "/product-placeholder.svg";
    if (!productUrl || !item.title.trim() || !Number.isSafeInteger(item.priceMinor) || item.priceMinor <= 0) return [];
    const host = new URL(productUrl).hostname;
    const pick = research?.picks.find((candidate) => candidate.id === item.targetId);
    return [{
      offerId: `web-${crypto.randomUUID()}`,
      productId: `web-${index}-${host}`,
      variantId: `web-${index}-${host}`,
      title: item.title.trim(),
      description: item.description.trim(),
      imageUrl,
      seller: { name: item.merchant.trim() || host, domain: host },
      price: { amountMinor: item.priceMinor, currency: normalizedCurrency(item.currency, intent.currency) },
      shippingMinor: null,
      availability: item.availability,
      rating: Math.max(0, Math.min(5, item.rating)),
      reviewCount: Math.max(0, item.reviewCount),
      shippingEstimate: "Shipping confirmed by merchant",
      options: [],
      selectedOptions: [],
      productUrl,
      source: "openai_web" as const,
      checkoutMode: "external" as const,
      fetchedAt: new Date().toISOString(),
      recommendationKind: pick?.kind ?? "alternative",
      recommendationReason: pick?.reason ?? item.whyMatch.trim(),
      recommendationModel: pick?.model ?? intent.searchQuery,
      recommendationOrder: pick ? research?.picks.indexOf(pick) ?? index : index,
    }];
  });
}

export function fallbackSuggestionOffers(intent: RefinedIntent, research?: ProductResearch): Offer[] {
  const picks = research?.picks.length
    ? research.picks
    : [{
        id: "fallback-request",
        model: intent.searchQuery,
        kind: "alternative" as const,
        reason: "A suggested product search based on your request. Live price verification was unavailable.",
        searchQuery: `${intent.searchQuery} best price`,
        estimatedPriceMinor: 0,
        currency: intent.currency,
        referenceUrl: "",
      }];
  return picks.slice(0, 6).map((pick, index) => {
    const productUrl = safeHttps(pick.referenceUrl)
      || `https://www.google.com/search?${new URLSearchParams({ q: pick.searchQuery || `${pick.model} buy` }).toString()}`;
    return {
      offerId: `suggestion-${crypto.randomUUID()}`,
      productId: `suggestion-${pick.id}-${index}`,
      variantId: `suggestion-${pick.id}-${index}`,
      title: pick.model,
      description: pick.reason,
      imageUrl: "/product-placeholder.svg",
      seller: { name: "Research recommendation", domain: new URL(productUrl).hostname },
      price: {
        amountMinor: Math.max(0, pick.estimatedPriceMinor),
        currency: normalizedCurrency(pick.currency, intent.currency),
      },
      shippingMinor: null,
      availability: "unknown" as const,
      rating: 0,
      reviewCount: 0,
      shippingEstimate: "Open search to check live availability",
      options: [],
      selectedOptions: [],
      productUrl,
      source: "ai_suggestion" as const,
      checkoutMode: "external" as const,
      fetchedAt: new Date().toISOString(),
      recommendationKind: pick.kind,
      recommendationReason: pick.reason,
      recommendationModel: pick.model,
      recommendationOrder: index,
      priceIsEstimate: true,
    };
  });
}

export type ProductQuestionInput = {
  title: string;
  description: string;
  seller: string;
  productUrl: string;
  priceMinor: number;
  currency: string;
  availability: string;
  rating: number;
  reviewCount: number;
  shippingEstimate: string;
  source: string;
  options: Array<{ name: string; values: string[] }>;
  selectedOptions: Array<{ name: string; label: string }>;
};

export type ProductConversationTurn = {
  role: "user" | "assistant";
  text: string;
  offerTitle?: string;
};

export type ProductAnswerSource = { title: string; url: string };
export type ProductAnswer = { answer: string; sources: ProductAnswerSource[] };

function plainProductAnswer(value: string) {
  return value
    .replace(/\(\[[^\]]+\]\(https?:\/\/[^)]+\)\)/gi, "")
    .replace(/\[([^\]]+)\]\(https?:\/\/[^)]+\)/gi, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export async function answerProductQuestion(
  offer: ProductQuestionInput,
  question: string,
  history: ProductConversationTurn[] = [],
  country = "PL",
): Promise<ProductAnswer> {
  const result = await responseJson<ProductAnswer>({
    model: shoppingModel,
    reasoning: { effort: "low" },
    max_output_tokens: 1200,
    tools: [{
      type: "web_search",
      search_context_size: "medium",
      user_location: { type: "approximate", country },
    }],
    tool_choice: "required",
    input: [
      {
        role: "system",
        content:
          "You are Boscart's product research assistant. The current product is the anchor for this conversation. Answer follow-up questions naturally using the current product, recent conversation, and live web research. Search the web instead of refusing whenever the buyer asks to check, verify, compare, find current information, or asks about facts missing from the offer. Prefer the manufacturer's official product, support, security, and documentation pages; cross-check consequential claims with reputable independent sources when available. Never invent specifications, availability, incidents, guarantees, or prices. If sources conflict or a fact remains uncertain, say so clearly. For crypto or other financial-security questions, explain risks and operational safeguards without guaranteeing protection. Reply in the buyer's language. Give a useful direct answer, normally 2 to 6 short paragraphs. Answer must be plain text: no Markdown syntax, URLs, or inline citations. Put every link only in the structured sources field. Current product wins over older products in conversation unless the buyer explicitly refers back to one.",
      },
      {
        role: "user",
        content: JSON.stringify({
          currentProduct: offer,
          recentConversation: history.slice(-8),
          question,
        }),
      },
    ],
    text: {
      format: {
        type: "json_schema",
        name: "product_answer",
        strict: true,
        schema: {
          type: "object",
          additionalProperties: false,
          properties: {
            answer: { type: "string" },
            sources: {
              type: "array",
              maxItems: 5,
              items: {
                type: "object",
                additionalProperties: false,
                properties: {
                  title: { type: "string" },
                  url: { type: "string" },
                },
                required: ["title", "url"],
              },
            },
          },
          required: ["answer", "sources"],
        },
      },
    },
  }, { attempts: 2, timeoutMs: 30_000 });
  return {
    answer: plainProductAnswer(result.answer),
    sources: result.sources
      .flatMap((source) => {
        const url = safeHttps(source.url);
        return url && source.title.trim() ? [{ title: source.title.trim().slice(0, 120), url }] : [];
      })
      .slice(0, 5),
  };
}

// ---------------------------------------------------------------------------
// Matching engine (agent-adjacent): embed the buyer intent and each candidate,
// then rank by cosine similarity to shortlist before the selector agent runs.
// ---------------------------------------------------------------------------

async function embedTexts(texts: string[]): Promise<number[][]> {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error("OpenAI is not configured");
  const response = await fetch("https://api.openai.com/v1/embeddings", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ model: embeddingModel, input: texts }),
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  const payload = (await response.json()) as { data?: Array<{ embedding: number[] }>; error?: { message?: string } };
  if (!response.ok || payload.error) throw new Error(payload.error?.message ?? `Embedding request failed (${response.status})`);
  return (payload.data ?? []).map((item) => item.embedding);
}

function cosineSimilarity(a: number[], b: number[]) {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  return normA && normB ? dot / (Math.sqrt(normA) * Math.sqrt(normB)) : 0;
}

function intentText(intent: ShoppingIntent) {
  const budget = intent.maxPriceMinor ? `${(intent.maxPriceMinor / 100).toFixed(2)} ${intent.currency}` : "any budget";
  return `${intent.searchQuery}. ${intent.summary}. Priorities: ${intent.priorities.join(", ") || "none"}. Budget: ${budget}.`;
}

function offerText(offer: Offer) {
  return `${offer.title}. ${offer.description}. Seller ${offer.seller.name}. Price ${(offer.price.amountMinor / 100).toFixed(2)} ${offer.price.currency}. Availability ${offer.availability}.`;
}

// Returns a shortlist ranked by embedding similarity plus a similarity map by
// offerId. Falls back to the original order if embeddings are unavailable.
export async function matchByEmbedding(
  offers: Offer[],
  intent: ShoppingIntent,
  limit = 12,
): Promise<{ shortlist: Offer[]; similarity: Record<string, number> }> {
  if (offers.length === 0) return { shortlist: [], similarity: {} };
  try {
    const vectors = await embedTexts([intentText(intent), ...offers.map(offerText)]);
    const query = vectors[0];
    const scored = offers.map((offer, index) => ({ offer, score: cosineSimilarity(query, vectors[index + 1] ?? []) }));
    scored.sort((a, b) => b.score - a.score);
    const similarity: Record<string, number> = {};
    for (const { offer, score } of scored) similarity[offer.offerId] = Number(score.toFixed(4));
    return { shortlist: scored.slice(0, limit).map((item) => item.offer), similarity };
  } catch (error) {
    console.error("Embedding match failed", error instanceof Error ? error.message : error);
    return { shortlist: offers.slice(0, limit), similarity: {} };
  }
}

// ---------------------------------------------------------------------------
// Accuracy auditor agent: independently checks each shortlisted offer against
// the buyer's stated requirements and flags gaps.
// ---------------------------------------------------------------------------

type AuditResult = {
  offerId: string;
  accuracyScore: number;
  verdict: "strong" | "partial" | "risky";
  note: string;
};

export async function auditOffers(offers: RankedOffer[], intent: ShoppingIntent, limit = 10): Promise<RankedOffer[]> {
  if (offers.length === 0) return offers;
  try {
    const compact = offers.map((offer) => ({
      offerId: offer.offerId,
      title: offer.title,
      description: offer.description.slice(0, 240),
      priceMinor: offer.price.amountMinor,
      currency: offer.price.currency,
      availability: offer.availability,
      seller: offer.seller.name,
    }));
    const audit = await responseJson<{ audits: AuditResult[] }>({
      model: shoppingModel,
      reasoning: { effort: "low" },
      max_output_tokens: 900,
      input: [
        {
          role: "system",
          content:
            "You are an accuracy auditor. For each product, judge how well it matches the buyer's stated requirements: budget, requested features, constraints, availability, and ships-to country. Return accuracyScore 0-100. verdict: strong (meets specs), partial (meets most, minor gap), risky (missing or unverifiable key spec). Provide one short buyer-facing note naming any gap. Never invent specs; if a detail is not listed, treat it as unverified.",
        },
        { role: "user", content: JSON.stringify({ intent, offers: compact }) },
      ],
      text: {
        format: {
          type: "json_schema",
          name: "offer_audits",
          strict: true,
          schema: {
            type: "object",
            additionalProperties: false,
            properties: {
              audits: {
                type: "array",
                maxItems: limit,
                items: {
                  type: "object",
                  additionalProperties: false,
                  properties: {
                    offerId: { type: "string" },
                    accuracyScore: { type: "integer", minimum: 0, maximum: 100 },
                    verdict: { type: "string", enum: ["strong", "partial", "risky"] },
                    note: { type: "string" },
                  },
                  required: ["offerId", "accuracyScore", "verdict", "note"],
                },
              },
            },
            required: ["audits"],
          },
        },
      },
    });
    const byId = new Map(audit.audits.map((item) => [item.offerId, item]));
    return offers.map((offer) => {
      const result = byId.get(offer.offerId);
      return result
        ? { ...offer, accuracyScore: result.accuracyScore, accuracyVerdict: result.verdict, accuracyNote: result.note }
        : offer;
    });
  } catch (error) {
    console.error("Accuracy audit failed", error instanceof Error ? error.message : error);
    return offers;
  }
}

type RankResult = { offerId: string; score: number; reason: string };

export function rankOffersLocally(offers: Offer[], intent: ShoppingIntent, limit = 10): RankedOffer[] {
  const localCurrency = intent.currency.toUpperCase();
  const scored = offers
    .map((offer) => {
      let score = 55;
      if (offer.availability === "in_stock") score += 15;
      if (offer.price.currency === localCurrency) score += 8;
      if (offer.rating >= 4.5) score += 7;
      if (intent.maxPriceMinor && offer.price.currency === localCurrency && offer.price.amountMinor <= intent.maxPriceMinor) score += 7;
      if (offer.source === "ai_suggestion") score -= 12;
      const price = offer.price.amountMinor > 0 ? offer.price.amountMinor : Number.MAX_SAFE_INTEGER;
      return { offer, score: Math.max(20, Math.min(99, score)), price };
    });

  const groups = new Map<string, typeof scored>();
  for (const item of scored) {
    const key = (item.offer.recommendationModel || item.offer.title).toLowerCase().replace(/\W/g, "").slice(0, 100);
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  const representatives = [...groups.values()]
    .map((group) => {
      // A researched suggestion fills a missing model, but must never replace a
      // real store result for that same model just because its estimate is lower.
      const live = group.filter((item) => item.offer.source !== "ai_suggestion");
      const candidates = live.length ? live : group;
      const confirmed = candidates.filter((item) => item.offer.availability === "in_stock");
      const available = confirmed.length ? confirmed : candidates.filter((item) => item.offer.availability !== "out_of_stock");
      const pool = available.length ? available : candidates;
      return pool.sort((a, b) => a.price - b.price || b.score - a.score)[0];
    })
    .sort((a, b) => (a.offer.recommendationOrder ?? 99) - (b.offer.recommendationOrder ?? 99) || b.score - a.score || a.price - b.price);

  const selected = representatives.slice(0, limit);
  const cheapest = selected
    .filter((item) => item.offer.source !== "ai_suggestion"
      && !item.offer.priceIsEstimate
      && item.offer.price.currency.toUpperCase() === localCurrency
      && item.offer.price.amountMinor > 0
      && item.offer.availability !== "out_of_stock")
    .sort((a, b) => a.price - b.price)[0];

  return selected.map(({ offer, score }, index) => ({
      ...offer,
      offerBadges: [
        ...(offer.offerId === cheapest?.offer.offerId ? ["cheapest" as const] : []),
        ...(offer.recommendationKind === "expert_pick" ? ["most_recommended" as const] : []),
      ],
      rank: index + 1,
      matchScore: score,
      matchReason: offer.recommendationReason
        || (offer.source === "ai_suggestion"
          ? "Research suggestion — open it to check a current store price."
          : "Exact model match, ordered by current price and request fit."),
      autonomousEligible: false,
    }));
}

export async function rankOffers(offers: Offer[], intent: ShoppingIntent, limit = 10): Promise<RankedOffer[]> {
  if (offers.length === 0) return [];
  if (!process.env.OPENAI_API_KEY) return rankOffersLocally(offers, intent, limit);
  try {
    const compact = offers.slice(0, 30).map((offer) => ({
      offerId: offer.offerId,
      title: offer.title,
      seller: offer.seller.name,
      priceMinor: offer.price.amountMinor,
      currency: offer.price.currency,
      availability: offer.availability,
      rating: offer.rating,
      reviews: offer.reviewCount,
      checkoutMode: offer.checkoutMode,
      source: offer.source,
    }));
    const ranked = await responseJson<{ ranking: RankResult[] }>({
      model: shoppingModel,
      reasoning: { effort: "low" },
      max_output_tokens: 1000,
      input: [
        {
          role: "system",
          content: `You are the relevance engine. Rank offers against the buyer intent by how well they match the request, budget, and priorities. Never invent facts. Return at most ${limit} unique offer IDs, best first. Provide a short buyer-facing reason, not hidden chain-of-thought.`,
        },
        { role: "user", content: JSON.stringify({ intent, offers: compact }) },
      ],
      text: {
        format: {
          type: "json_schema",
          name: "offer_ranking",
          strict: true,
          schema: {
            type: "object",
            additionalProperties: false,
            properties: {
              ranking: {
                type: "array",
                maxItems: limit,
                items: {
                  type: "object",
                  additionalProperties: false,
                  properties: {
                    offerId: { type: "string" },
                    score: { type: "integer", minimum: 0, maximum: 100 },
                    reason: { type: "string" },
                  },
                  required: ["offerId", "score", "reason"],
                },
              },
            },
            required: ["ranking"],
          },
        },
      },
    });
    const byId = new Map(offers.map((offer) => [offer.offerId, offer]));
    const seen = new Set<string>();
    const result = ranked.ranking.flatMap((item, index) => {
      const offer = byId.get(item.offerId);
      if (!offer || seen.has(item.offerId)) return [];
      seen.add(item.offerId);
      return [{
        ...offer,
        rank: index + 1,
        matchScore: item.score,
        matchReason: item.reason,
        autonomousEligible: false,
      }];
    });
    return result.length > 0 ? result.slice(0, limit) : rankOffersLocally(offers, intent, limit);
  } catch (error) {
    console.error("AI offer ranking failed", error instanceof Error ? error.message : error);
    return rankOffersLocally(offers, intent, limit);
  }
}

export const configuredShoppingModel = shoppingModel;

// ---------------------------------------------------------------------------
// Voice summary agent. Turns the ranked offers into a warm, natural English
// blurb read aloud after a search — names the specific pick, spoken prices.
// ---------------------------------------------------------------------------

function currencyWord(currency: string) {
  const map: Record<string, string> = { PLN: "zloty", USD: "dollars", EUR: "euros", GBP: "pounds", CZK: "koruna" };
  return map[currency.toUpperCase()] ?? currency.toUpperCase();
}

function spokenPrice(amountMinor: number, currency: string) {
  const major = amountMinor / 100;
  const rounded = Number.isInteger(major) ? major.toString() : major.toFixed(2);
  return `${rounded} ${currencyWord(currency)}`;
}

// Trim noisy retail titles ("Logitech M330 Silent Plus czarna, 1000 DPI") down
// to a spoken-friendly name.
function friendlyName(title: string) {
  return title
    .replace(/\s*[—–-]\s*zestaw.*$/i, "")
    .split(/[,;|]/)[0]
    .replace(/\b(czarn[ay]|biał[ay]|szar[ay]|grafitow[ay]|różow[ay]|niebiesk[ai])\b/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

// Results Q&A agent. Answers a spoken buyer question using the full set of
// returned offers as context, with the currently focused offer highlighted, so
// it can compare the pick against the alternatives.
export async function answerOffersQuestion(
  offers: RankedOffer[],
  activeOfferId: string,
  question: string,
): Promise<string> {
  const context = offers.slice(0, 10).map((offer, index) => ({
    position: index + 1,
    focused: offer.offerId === activeOfferId,
    name: friendlyName(offer.title),
    seller: offer.seller.name,
    price: spokenPrice(offer.price.amountMinor, offer.price.currency),
    availability: offer.availability,
    rating: offer.rating || undefined,
    reviews: offer.reviewCount || undefined,
    delivery: offer.shippingEstimate,
    why: offer.matchReason,
    specNote: offer.accuracyNote || undefined,
    description: offer.description.slice(0, 200),
  }));

  const active = context.find((c) => c.focused) ?? context[0];
  const fallback = active
    ? `You're looking at the ${active.name} from ${active.seller}, at ${active.price}. What else would you like to know?`
    : "I don't have any offers loaded yet. Try a search first.";

  if (!process.env.OPENAI_API_KEY || context.length === 0) return fallback;
  try {
    const { answer } = await responseJson<{ answer: string }>({
      model: shoppingModel,
      reasoning: { effort: "low" },
      max_output_tokens: 500,
      input: [
        {
          role: "system",
          content:
            "You are a friendly shopping voice assistant helping the buyer compare their search results. Answer their question using ONLY the provided offers. The offer marked focused is the one they're currently viewing; the others are alternatives they can compare against. Recommend and compare by name and price when useful. Never invent specs, stock, or prices — if a detail isn't in the data, say it's not listed and suggest confirming with the seller. Reply in 1 to 3 short spoken English sentences: no markdown, no lists, no emojis, no currency symbols (prices are already spelled in words). Always speak English.",
        },
        { role: "user", content: JSON.stringify({ question, offers: context }) },
      ],
      text: {
        format: {
          type: "json_schema",
          name: "offer_answer",
          strict: true,
          schema: {
            type: "object",
            additionalProperties: false,
            properties: { answer: { type: "string" } },
            required: ["answer"],
          },
        },
      },
    });
    return answer.trim() || fallback;
  } catch (error) {
    console.error("Voice Q&A failed", error instanceof Error ? error.message : error);
    return fallback;
  }
}

export async function summarizeOffersForVoice(offers: RankedOffer[], intentSummary: string): Promise<string> {
  const top = offers.slice(0, 5).map((offer) => ({
    name: friendlyName(offer.title),
    seller: offer.seller.name,
    price: spokenPrice(offer.price.amountMinor, offer.price.currency),
    why: offer.matchReason,
    verdict: offer.accuracyVerdict ?? "",
  }));

  const fallback = () => {
    if (top.length === 0) return "I couldn't find any verified offers. Try describing it a little differently.";
    const first = top[0];
    const second = top[1];
    const alt = second ? ` If you want an alternative, there's the ${second.name} at ${second.price}.` : "";
    return `Here's what I found. My top pick is the ${first.name} from ${first.seller}, at ${first.price}.${alt} Your full results are on the screen.`;
  };

  if (!process.env.OPENAI_API_KEY || top.length === 0) return fallback();
  try {
    const { summary } = await responseJson<{ summary: string }>({
      model: shoppingModel,
      reasoning: { effort: "low" },
      max_output_tokens: 400,
      input: [
        {
          role: "system",
          content:
            "You are a friendly shopping voice assistant. In 2 to 3 short, natural spoken English sentences, tell the buyer your top pick by name with its price, say briefly why it fits, then mention one alternative by name and price. Warm and concise, like a helpful friend. This is read aloud: no markdown, no bullet points, no emojis, no currency symbols — spell prices in words as given. Always speak English.",
        },
        { role: "user", content: JSON.stringify({ request: intentSummary, offers: top }) },
      ],
      text: {
        format: {
          type: "json_schema",
          name: "voice_summary",
          strict: true,
          schema: {
            type: "object",
            additionalProperties: false,
            properties: { summary: { type: "string" } },
            required: ["summary"],
          },
        },
      },
    });
    return summary.trim() || fallback();
  } catch (error) {
    console.error("Voice summary failed", error instanceof Error ? error.message : error);
    return fallback();
  }
}
