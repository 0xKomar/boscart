import { searchGoogleShopping } from "@/lib/google-shopping";
import {
  clarifyingQuestions,
  configuredShoppingModel,
  defaultShoppingSites,
  fallbackSuggestionOffers,
  rankOffersLocally,
  researchProductModels,
  searchOpenWeb,
  suggestProductModels,
  understandQuery,
} from "@/lib/openai-shopping";
import type {
  ClarifyAnswer,
  Offer,
  ProductResearch,
  RankedOffer,
  RefinedIntent,
  SearchEvent,
  SearchSources,
} from "@/lib/types";
import { getAccount, rememberForAccount } from "@/lib/account-store";

export const runtime = "nodejs";
export const maxDuration = 60;

const MAX_REFERENCE_IMAGE_LENGTH = 5_000_000;
const CACHE_TTL_MS = 15 * 60_000;
const MAX_CACHE_ENTRIES = 40;

type SearchCacheEntry = {
  offers: RankedOffer[];
  intent: RefinedIntent;
  sources: SearchSources;
  storedAt: number;
};

const searchCache = new Map<string, SearchCacheEntry>();

function cacheKey(query: string, country: string) {
  return `${country}:${query.toLowerCase().replace(/\s+/g, " ").trim()}`;
}

function getCached(query: string, country: string) {
  const key = cacheKey(query, country);
  const cached = searchCache.get(key);
  if (!cached) return null;
  if (Date.now() - cached.storedAt > CACHE_TTL_MS) {
    searchCache.delete(key);
    return null;
  }
  return cached;
}

function storeCached(query: string, country: string, entry: SearchCacheEntry) {
  searchCache.set(cacheKey(query, country), entry);
  if (searchCache.size <= MAX_CACHE_ENTRIES) return;
  const oldest = [...searchCache.entries()].sort((a, b) => a[1].storedAt - b[1].storedAt)[0]?.[0];
  if (oldest) searchCache.delete(oldest);
}

function parseReferenceImage(value: unknown) {
  if (value === undefined || value === null || value === "") return "";
  if (typeof value !== "string" || value.length > MAX_REFERENCE_IMAGE_LENGTH) return null;
  return /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(value) ? value : null;
}

function dedupeOffers(offers: Offer[]) {
  const seen = new Set<string>();
  return offers.filter((offer) => {
    const key = `${offer.title.toLowerCase().replace(/\W/g, "").slice(0, 80)}:${offer.seller.domain}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function hostMatchesDomain(host: string, domain: string) {
  const h = host.toLowerCase();
  const d = domain.toLowerCase();
  return h === d || h.endsWith(`.${d}`);
}

function matchesBySite(offers: Offer[], sites: string[]) {
  const counts: Record<string, number> = {};
  for (const domain of sites) counts[domain] = 0;
  for (const offer of offers) {
    const hit = sites.find((domain) => hostMatchesDomain(offer.seller.domain, domain));
    if (hit) counts[hit] += 1;
  }
  return counts;
}

function defaultIntent(query: string, country: string): RefinedIntent {
  return {
    searchQuery: query,
    summary: query,
    maxPriceMinor: null,
    currency: country === "PL" ? "PLN" : country === "GB" ? "GBP" : country === "DE" ? "EUR" : "USD",
    priorities: ["request match", "price-to-quality", "best available price"],
    readyForSearch: true,
    understanding: `Looking for ${query}.`,
    specificProduct: false,
    productCategory: "Product",
  };
}

async function accountWithShortWait() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      getAccount().catch(() => null),
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 800); }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as {
    query?: string;
    country?: string;
    answers?: ClarifyAnswer[];
    referenceImage?: string;
  };
  const query = String(body.query ?? "").trim();
  const country = String(body.country ?? "PL").trim().toUpperCase();
  const referenceImage = parseReferenceImage(body.referenceImage);
  const answers = Array.isArray(body.answers)
    ? body.answers
        .filter((answer) => answer && typeof answer.question === "string" && typeof answer.answer === "string")
        .map((answer) => ({ question: answer.question.slice(0, 200), answer: answer.answer.slice(0, 200) }))
        .slice(0, 5)
    : [];

  if (query.length < 3 || query.length > 320) {
    return Response.json({ error: "Describe what you want in 3 to 320 characters" }, { status: 400 });
  }
  if (!/^[A-Z]{2}$/.test(country)) {
    return Response.json({ error: "Invalid country" }, { status: 400 });
  }
  if (referenceImage === null) {
    return Response.json({ error: "Reference image must be a JPG, PNG, or WebP under 5 MB." }, { status: 400 });
  }

  const account = await accountWithShortWait();
  const memoryContext = account
    ? `Recent searches: ${account.memory.recentSearches.join("; ") || "none"}. Recent purchases: ${account.memory.recentPurchases.join("; ") || "none"}.`
    : "No previous shopping history.";

  const encoder = new TextEncoder();
  let closed = false;
  request.signal.addEventListener("abort", () => { closed = true; }, { once: true });

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let finalized = false;
      let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
      let latestIntent = defaultIntent(query, country);
      let latestResearch: ProductResearch | undefined;
      let latestLive: Offer[] = [];
      let latestSources: SearchSources = {
        shopify: 0,
        googleShopping: 0,
        onlineAgent: 0,
        sitesScanned: 0,
        model: configuredShoppingModel,
        suggestions: 0,
      };
      const cached = getCached(query, country);

      const send = (event: SearchEvent) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        } catch {
          closed = true;
        }
      };
      const close = () => {
        if (closed) return;
        closed = true;
        if (deadlineTimer) clearTimeout(deadlineTimer);
        try { controller.close(); } catch { /* client already left */ }
      };
      const finishWithBest = () => {
        if (closed || finalized) return;
        finalized = true;
        let offers: RankedOffer[];
        let sources = latestSources;
        if (latestLive.length > 0) {
          offers = rankOffersLocally(latestLive, latestIntent, 10);
        } else if (cached?.offers.length) {
          offers = cached.offers;
          sources = cached.sources;
        } else {
          const suggestions = fallbackSuggestionOffers(latestIntent, latestResearch);
          offers = rankOffersLocally(suggestions, latestIntent, 10);
          sources = { ...latestSources, suggestions: suggestions.length };
        }
        send({ type: "offers", offers, intent: latestIntent, sources });
        send({ type: "done" });
        close();
      };

      // Vercel still enforces maxDuration=60. This is a graceful circuit breaker:
      // return live, cached, researched, or suggestion cards instead of an error.
      deadlineTimer = setTimeout(finishWithBest, 50_000);

      try {
        send({ type: "stage", id: "understand", status: "active" });
        latestIntent = await understandQuery(query, answers, country, memoryContext, referenceImage);
        if (closed) return;
        if (account) void rememberForAccount(account.id, { search: latestIntent.summary || query }).catch(() => undefined);
        send({ type: "reframe", refined: latestIntent });
        send({ type: "stage", id: "understand", status: "done", detail: latestIntent.understanding });

        send({ type: "stage", id: "clarify", status: "active" });
        if (!latestIntent.readyForSearch && answers.length === 0) {
          const questions = await clarifyingQuestions(latestIntent, query);
          if (closed) return;
          send({ type: "clarify", questions });
          send({ type: "stage", id: "clarify", status: "done" });
          send({ type: "done" });
          finalized = true;
          close();
          return;
        }
        send({ type: "stage", id: "clarify", status: "done", detail: "Enough detail to continue" });

        send({ type: "stage", id: "research", status: "active" });
        if (latestIntent.specificProduct) {
          latestResearch = { category: latestIntent.productCategory, summary: "Exact model supplied.", picks: [] };
          send({ type: "stage", id: "research", status: "done", detail: "Exact model supplied — researching its best price" });
        } else {
          latestResearch = await researchProductModels(latestIntent, country);
          if (closed) return;
          send({
            type: "stage",
            id: "research",
            status: "done",
            detail: latestResearch.picks.length
              ? `${latestResearch.picks.length} exact models selected by value and expert recommendations`
              : "Continuing with the strongest available product search",
          });
        }

        const sites = defaultShoppingSites(country);
        const siteDomains = sites.map((site) => site.domain);
        latestSources = { ...latestSources, sitesScanned: sites.length };
        send({ type: "sites", sites });

        send({ type: "stage", id: "scan", status: "active" });
        const googleQuery = latestResearch?.picks[0]?.searchQuery || latestIntent.searchQuery;
        const webPromise = process.env.OPENAI_API_KEY
          ? searchOpenWeb(latestIntent, country, siteDomains, latestResearch).catch((error) => {
              console.error("Online price search failed", error instanceof Error ? error.message : error);
              return [] as Offer[];
            })
          : Promise.resolve([] as Offer[]);
        const googlePromise = process.env.SERPAPI_API_KEY
          ? searchGoogleShopping(googleQuery, country).catch((error) => {
              console.error("Google Shopping search failed", error instanceof Error ? error.message : error);
              return [] as Offer[];
            })
          : Promise.resolve([] as Offer[]);
        const [online, rawGoogle] = await Promise.all([webPromise, googlePromise]);
        if (closed) return;

        const primaryPick = latestResearch?.picks[0];
        const google = rawGoogle.map((offer, index) => ({
          ...offer,
          recommendationKind: primaryPick?.kind ?? "alternative" as const,
          recommendationReason: primaryPick?.reason || "Live price match for the requested product.",
          recommendationModel: primaryPick?.model || latestIntent.searchQuery,
          recommendationOrder: primaryPick ? 0 : index,
        }));
        let candidates = dedupeOffers([...online, ...google]);

        const available = candidates.filter((offer) => offer.availability !== "out_of_stock");
        if (available.length > 0) candidates = available;
        if (latestIntent.maxPriceMinor && latestIntent.maxPriceMinor > 0) {
          const cap = Math.round(latestIntent.maxPriceMinor * 1.1);
          const withinBudget = candidates.filter(
            (offer) => offer.price.currency.toUpperCase() !== latestIntent.currency.toUpperCase()
              || offer.price.amountMinor <= cap,
          );
          if (withinBudget.length > 0) candidates = withinBudget;
        }

        latestLive = candidates;
        latestSources = {
          shopify: 0,
          googleShopping: google.length,
          onlineAgent: online.length,
          sitesScanned: sites.length,
          model: configuredShoppingModel,
          suggestions: 0,
        };
        send({ type: "matches", matched: matchesBySite(candidates, siteDomains) });
        send({
          type: "stage",
          id: "scan",
          status: "done",
          detail: candidates.length
            ? `${candidates.length} live prices found across stores`
            : "No live prices returned — preparing researched suggestions",
        });

        if (latestLive.length === 0 && !latestResearch?.picks.length) {
          latestResearch = await suggestProductModels(latestIntent);
          if (closed) return;
        }

        send({ type: "stage", id: "rank", status: "active" });
        const offers = latestLive.length
          ? rankOffersLocally(latestLive, latestIntent, 10)
          : rankOffersLocally(fallbackSuggestionOffers(latestIntent, latestResearch), latestIntent, 10);
        latestSources = { ...latestSources, suggestions: latestLive.length ? 0 : offers.length };
        send({ type: "stage", id: "rank", status: "done", detail: latestLive.length ? `Best prices for ${offers.length} picks` : `${offers.length} researched picks ready` });

        if (latestLive.length > 0) {
          const entry = { offers, intent: latestIntent, sources: latestSources, storedAt: Date.now() };
          storeCached(query, country, entry);
          if (latestIntent.searchQuery !== query) storeCached(latestIntent.searchQuery, country, entry);
        }
        finishWithBest();
      } catch (error) {
        console.error("Discovery pipeline recovered", error instanceof Error ? error.message : error);
        finishWithBest();
      } finally {
        if (deadlineTimer) clearTimeout(deadlineTimer);
      }
    },
    cancel() {
      closed = true;
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "application/x-ndjson; charset=utf-8",
      "cache-control": "no-store, no-transform",
      "x-accel-buffering": "no",
    },
  });
}
