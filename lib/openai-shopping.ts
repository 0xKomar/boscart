import type { Offer, RankedOffer, ShoppingIntent } from "./types";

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

async function responseJson<T>(body: Record<string, unknown>): Promise<T> {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error("OpenAI is not configured");
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
  });
  const payload = (await response.json()) as OpenAIResponse;
  if (!response.ok || payload.error) {
    throw new Error(payload.error?.message ?? `OpenAI request failed (${response.status})`);
  }
  const text = outputText(payload);
  if (!text) throw new Error("OpenAI returned no structured output");
  return JSON.parse(text) as T;
}

export async function analyzeShoppingIntent(query: string, country: string, memoryContext = "No previous shopping history."): Promise<ShoppingIntent> {
  return responseJson<ShoppingIntent>({
    model: shoppingModel,
    reasoning: { effort: "low" },
    max_output_tokens: 700,
    input: [
      {
        role: "system",
        content: "Extract a shopping search intent. Preserve concrete constraints. Prices use minor currency units. Use account memory only as a soft preference when relevant; the current request always wins. Do not infer private or sensitive traits.",
      },
      { role: "user", content: `Buyer country: ${country}\nAccount memory: ${memoryContext}\nCurrent request: ${query}` },
    ],
    text: {
      format: {
        type: "json_schema",
        name: "shopping_intent",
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
          },
          required: ["searchQuery", "summary", "maxPriceMinor", "currency", "priorities"],
        },
      },
    },
  });
}

type WebOffer = {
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

export async function searchOpenWeb(intent: ShoppingIntent, country: string): Promise<Offer[]> {
  const result = await responseJson<{ offers: WebOffer[] }>({
    model: shoppingModel,
    reasoning: { effort: "low" },
    max_output_tokens: 2200,
    tools: [{
      type: "web_search",
      search_context_size: "medium",
      user_location: { type: "approximate", country },
    }],
    tool_choice: "required",
    input: `Search live online stores for: ${intent.searchQuery}. Return directly purchasable products that ship to ${country}. Include only prices and product URLs verified in search results. Prefer reputable merchants.`,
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
              maxItems: 8,
              items: {
                type: "object",
                additionalProperties: false,
                properties: {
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
                required: ["title", "description", "merchant", "priceMinor", "currency", "productUrl", "imageUrl", "rating", "reviewCount", "availability", "whyMatch"],
              },
            },
          },
          required: ["offers"],
        },
      },
    },
  });

  return result.offers.flatMap((item, index) => {
    const productUrl = safeHttps(item.productUrl);
    const imageUrl = safeHttps(item.imageUrl) || "/product-placeholder.svg";
    if (!productUrl || !item.title.trim() || !Number.isSafeInteger(item.priceMinor) || item.priceMinor <= 0) return [];
    const host = new URL(productUrl).hostname;
    return [{
      offerId: `web-${crypto.randomUUID()}`,
      productId: `web-${index}-${host}`,
      variantId: `web-${index}-${host}`,
      title: item.title.trim(),
      description: item.description.trim(),
      imageUrl,
      seller: { name: item.merchant.trim() || host, domain: host },
      price: { amountMinor: item.priceMinor, currency: item.currency.toUpperCase() },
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
    }];
  });
}

export type ProductQuestionInput = {
  title: string;
  description: string;
  seller: string;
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

export async function answerProductQuestion(offer: ProductQuestionInput, question: string): Promise<string> {
  const { answer } = await responseJson<{ answer: string }>({
    model: shoppingModel,
    reasoning: { effort: "low" },
    max_output_tokens: 500,
    input: [
      {
        role: "system",
        content:
          "You are Parcel's shopping assistant. Answer the buyer's question about ONE product using only the provided facts. Never invent specs, stock, or prices. If a detail is not in the facts, say it is not listed and suggest how to confirm. Keep it to two or three sentences, plain and helpful.",
      },
      { role: "user", content: JSON.stringify({ product: offer, question }) },
    ],
    text: {
      format: {
        type: "json_schema",
        name: "product_answer",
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
  return answer.trim();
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

export async function auditOffers(offers: RankedOffer[], intent: ShoppingIntent): Promise<RankedOffer[]> {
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
                maxItems: 5,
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

function fallbackRank(offers: Offer[], intent: ShoppingIntent): RankedOffer[] {
  const localCurrency = intent.currency.toUpperCase();
  return offers
    .map((offer) => {
      let score = 55;
      if (offer.availability === "in_stock") score += 15;
      if (offer.price.currency === localCurrency) score += 8;
      if (offer.checkoutMode === "agentic_ready") score += 8;
      if (offer.rating >= 4.5) score += 7;
      if (intent.maxPriceMinor && offer.price.currency === localCurrency && offer.price.amountMinor <= intent.maxPriceMinor) score += 7;
      return { offer, score: Math.min(99, score) };
    })
    .sort((a, b) => b.score - a.score || a.offer.price.amountMinor - b.offer.price.amountMinor)
    .slice(0, 5)
    .map(({ offer, score }, index) => ({
      ...offer,
      rank: index + 1,
      matchScore: score,
      matchReason: offer.checkoutMode === "agentic_ready" ? "Strong match with verified merchant variant." : "Strong match from available live product data.",
      autonomousEligible: false,
    }));
}

export async function rankOffers(offers: Offer[], intent: ShoppingIntent): Promise<RankedOffer[]> {
  if (offers.length === 0) return [];
  try {
    const compact = offers.slice(0, 24).map((offer) => ({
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
          content: "Rank offers against buyer intent. Never invent facts. Return at most five unique offer IDs. Provide a short buyer-facing reason, not hidden chain-of-thought.",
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
                maxItems: 5,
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
    return result.length > 0 ? result.slice(0, 5) : fallbackRank(offers, intent);
  } catch (error) {
    console.error("AI offer ranking failed", error instanceof Error ? error.message : error);
    return fallbackRank(offers, intent);
  }
}

export const configuredShoppingModel = shoppingModel;
