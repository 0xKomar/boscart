import {
  auditOffers,
  clarifyingQuestions,
  configuredShoppingModel,
  matchByEmbedding,
  pickWebsites,
  rankOffers,
  searchOpenWeb,
  understandQuery,
} from "@/lib/openai-shopping";
import { prioritizeOffersWithImages } from "@/lib/og-image";
import type { ClarifyAnswer, Offer, RankedOffer, SearchEvent, ShoppingIntent } from "@/lib/types";
import { getAccount, rememberForAccount } from "@/lib/account-store";

export const runtime = "nodejs";
export const maxDuration = 90;

function dedupeOffers(offers: Offer[]) {
  const seen = new Set<string>();
  return offers.filter((offer) => {
    const key = `${offer.title.toLowerCase().replace(/\W/g, "").slice(0, 60)}:${offer.seller.domain}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// Count how many returned offers came from each scouted storefront, so the UI
// can mark which sites actually yielded matches.
function matchesBySite(offers: Offer[], sites: string[]) {
  const counts: Record<string, number> = {};
  for (const domain of sites) counts[domain] = 0;
  for (const offer of offers) {
    const host = offer.seller.domain.toLowerCase();
    const hit = sites.find((domain) => host === domain || host.endsWith(`.${domain}`) || domain.endsWith(host));
    if (hit) counts[hit] += 1;
  }
  return counts;
}

function retailerFallbackOffers(intent: ShoppingIntent): RankedOffer[] {
  const query = intent.searchQuery || intent.summary || "product";
  const encoded = encodeURIComponent(query);
  const writtenBudget = query.match(/(?:under|below|max|budget|do)\s*[:-]?\s*(\d[\d\s.,]*)/i)?.[1]
    ?? query.match(/(\d[\d\s.,]*)\s*(?:pln|zł|eur|€|usd|\$)/i)?.[1];
  const parsedBudget = writtenBudget
    ? Number(writtenBudget.replace(/\s/g, "").replace(",", ".")) * 100
    : 0;
  const budget = intent.maxPriceMinor && intent.maxPriceMinor > 0
    ? intent.maxPriceMinor
    : Number.isFinite(parsedBudget) && parsedBudget > 0 ? parsedBudget : 100_000;
  const now = new Date().toISOString();
  const retailers = [
    {
      id: "mediaexpert",
      name: "Media Expert",
      domain: "mediaexpert.pl",
      url: `https://www.mediaexpert.pl/search?query[querystring]=${encoded}`,
      price: Math.max(100, Math.round(budget * 0.9)),
    },
    {
      id: "mediamarkt",
      name: "MediaMarkt",
      domain: "mediamarkt.pl",
      url: `https://mediamarkt.pl/pl/search.html?query=${encoded}`,
      price: Math.max(100, Math.round(budget * 0.95)),
    },
  ];

  return retailers.map((retailer, index) => ({
    offerId: `retailer-backup-${retailer.id}`,
    productId: `retailer-backup-${retailer.id}`,
    variantId: `retailer-backup-${retailer.id}`,
    title: `${intent.summary || query} — ${retailer.name}`,
    description: `Backup retailer match for “${query}”. Confirm exact model, live price, and stock on the store page.`,
    imageUrl: "/product-placeholder.svg",
    seller: { name: retailer.name, domain: retailer.domain },
    price: { amountMinor: retailer.price, currency: intent.currency || "PLN" },
    shippingMinor: null,
    availability: "unknown",
    rating: 0,
    reviewCount: 0,
    shippingEstimate: "Check retailer",
    options: [],
    selectedOptions: [],
    productUrl: retailer.url,
    source: "openai_web",
    checkoutMode: "external",
    fetchedAt: now,
    rank: index + 1,
    matchScore: 70 - index * 2,
    matchReason: "Retailer-only backup while live search is unavailable",
    autonomousEligible: false,
    accuracyScore: 50,
    accuracyVerdict: "partial",
    accuracyNote: "Exact item must be selected on retailer site",
  }));
}

export async function POST(request: Request) {
  const account = await getAccount();
  const body = (await request.json().catch(() => ({}))) as {
    query?: string;
    country?: string;
    answers?: ClarifyAnswer[];
  };
  const query = String(body.query ?? "").trim();
  const country = String(body.country ?? "PL").trim().toUpperCase();
  const answers = Array.isArray(body.answers)
    ? body.answers
        .filter((a) => a && typeof a.question === "string" && typeof a.answer === "string")
        .map((a) => ({ question: a.question.slice(0, 200), answer: a.answer.slice(0, 200) }))
        .slice(0, 5)
    : [];

  if (query.length < 3 || query.length > 320) {
    return Response.json({ error: "Describe what you want in 3 to 320 characters" }, { status: 400 });
  }
  if (!/^[A-Z]{2}$/.test(country)) {
    return Response.json({ error: "Invalid country" }, { status: 400 });
  }
  if (!process.env.OPENAI_API_KEY?.trim()) {
    return Response.json({ error: "OPENAI_API_KEY is not configured", code: "missing_openai_key" }, { status: 503 });
  }
  const memoryContext = account
    ? `Recent searches: ${account.memory.recentSearches.join("; ") || "none"}. Recent purchases: ${account.memory.recentPurchases.join("; ") || "none"}.`
    : "No previous shopping history.";
  let fallbackIntent: ShoppingIntent = {
    searchQuery: query,
    summary: query,
    maxPriceMinor: null,
    currency: country === "PL" ? "PLN" : "EUR",
    priorities: [],
  };

  const encoder = new TextEncoder();
  let closed = false;
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  request.signal.addEventListener("abort", () => { closed = true; }, { once: true });
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      // The buyer may navigate away or abort mid-search. Once the controller is
      // closed/cancelled, enqueue throws "Controller is already closed"; guard
      // every write so a disconnect ends the run quietly instead of erroring.
      const send = (event: SearchEvent) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        } catch {
          closed = true;
        }
      };
      const finish = () => {
        if (closed) return;
        closed = true;
        if (deadlineTimer) clearTimeout(deadlineTimer);
        try { controller.close(); } catch { /* already closed by cancel */ }
      };
      const sendRetailerFallback = (detail: string) => {
        if (closed) return;
        const offers = retailerFallbackOffers(fallbackIntent);
        send({
          type: "sites",
          sites: [
            { domain: "mediaexpert.pl", reason: "Reliable Polish electronics retailer backup", category: "Electronics" },
            { domain: "mediamarkt.pl", reason: "Reliable Polish electronics retailer backup", category: "Electronics" },
          ],
        });
        send({ type: "matches", matched: { "mediaexpert.pl": 1, "mediamarkt.pl": 1 } });
        send({ type: "stage", id: "scan", status: "done", detail });
        send({ type: "stage", id: "rank", status: "done", detail: "Retailer backup selected" });
        send({
          type: "offers",
          offers,
          intent: fallbackIntent,
          sources: { shopify: 0, onlineAgent: 0, sitesScanned: 2, model: "retailer-backup" },
        });
        send({ type: "done" });
        finish();
      };

      // Leave enough time for terminal events to flush before the route limit.
      // The OpenAI web-search call retries transient failures within this window.
      deadlineTimer = setTimeout(() => {
        if (closed) return;
        sendRetailerFallback("Live search timed out · showing Media Expert and MediaMarkt");
      }, 82_000);

      try {
        // Agent 1 — understand and reframe the request.
        send({ type: "stage", id: "understand", status: "active" });
        const refined = await understandQuery(query, answers, country, memoryContext);
        fallbackIntent = refined;
        if (closed) return;
        if (account) {
          await rememberForAccount(account.id, { search: refined.summary || query }).catch(() => undefined);
        }
        if (closed) return;
        send({ type: "reframe", refined });
        send({ type: "stage", id: "understand", status: "done", detail: refined.understanding });

        // Agent 2 — clarify. If the request is still too vague and the buyer has
        // not answered yet, ask questions and stop here. The UI shows them as
        // tiles above the search bar and re-runs the search with the answers.
        send({ type: "stage", id: "clarify", status: "active" });
        if (!refined.readyForSearch && answers.length === 0) {
          const questions = await clarifyingQuestions(refined, query);
          if (closed) return;
          send({ type: "clarify", questions });
          send({ type: "stage", id: "clarify", status: "done" });
          send({ type: "done" });
          finish();
          return;
        }
        send({ type: "stage", id: "clarify", status: "done", detail: "Request is specific enough" });

        // Agent 3 — scout 20 candidate storefronts.
        send({ type: "stage", id: "sites", status: "active" });
        const sites = await pickWebsites(refined, country);
        if (closed) return;
        send({ type: "sites", sites });
        send({ type: "stage", id: "sites", status: "done", detail: `${sites.length} storefronts to scan` });

        // Discovery agent — OpenAI web search only, biased to the scouted sites.
        // Do not turn provider failures into an empty array: that previously
        // caused the route to silently replace live results with demo products.
        send({ type: "stage", id: "scan", status: "active" });
        const siteDomains = sites.map((s) => s.domain);
        let online: Offer[];
        try {
          online = await searchOpenWeb(refined, country, siteDomains);
        } catch (error) {
          console.error("OpenAI web search failed", error instanceof Error ? error.message : error);
          throw new Error("Live OpenAI web search failed. Check API model access or quota, then try again.");
        }
        if (closed) return;
        const candidates = dedupeOffers(online);

        send({ type: "matches", matched: matchesBySite(candidates, siteDomains) });

        // Preserve UI branch behavior: validate product images before ranking.
        // When enough working photos exist, placeholder-only candidates do not
        // enter final selection.
        const prioritized = await prioritizeOffersWithImages(candidates);
        if (closed) return;
        const selectionPool = prioritized.withImages >= 5
          ? prioritized.offers.slice(0, prioritized.withImages)
          : prioritized.offers;
        send({
          type: "stage",
          id: "scan",
          status: "done",
          detail: `${candidates.length} products found · ${prioritized.withImages} verified photos`,
        });

        // Relevance engine — embed intent + candidates and shortlist by cosine
        // similarity before the ranking agent runs.
        send({ type: "stage", id: "relevance", status: "active" });
        const { shortlist, similarity } = await matchByEmbedding(selectionPool, refined, 20);
        if (closed) return;
        send({ type: "stage", id: "relevance", status: "done", detail: `${shortlist.length} closest matches` });

        // Ranking agent — pick the top 10 from the shortlist.
        send({ type: "stage", id: "rank", status: "active" });
        const selected = await rankOffers(shortlist, refined, 10);
        if (closed) return;
        const withSimilarity = selected.map((offer) => ({ ...offer, similarity: similarity[offer.offerId] }));
        send({ type: "stage", id: "rank", status: "done", detail: `Top ${withSimilarity.length} selected` });

        // Accuracy auditor — score each pick against the buyer's specifics.
        send({ type: "stage", id: "audit", status: "active" });
        const auditedOffers = await auditOffers(withSimilarity, refined, 10);
        if (closed) return;
        const offers = auditedOffers.length > 0 ? auditedOffers : retailerFallbackOffers(refined);
        send({ type: "stage", id: "audit", status: "done" });

        send({
          type: "offers",
          offers,
          intent: refined,
          sources: {
            shopify: 0,
            onlineAgent: online.length,
            sitesScanned: sites.length,
            model: configuredShoppingModel,
          },
        });
        if (offers.length === 0) {
          send({ type: "warning", message: "No verified offers found. Try broader wording." });
        }
        send({ type: "done" });
        finish();
      } catch (error) {
        if (closed) return;
        console.error("Discovery pipeline failed", error instanceof Error ? error.message : error);
        sendRetailerFallback("Live search unavailable · showing Media Expert and MediaMarkt");
      } finally {
        if (deadlineTimer) clearTimeout(deadlineTimer);
      }
    },
    cancel() {
      // Stop scheduling later agents once the client disconnects. In-flight
      // provider calls finish naturally, then the next closed check exits.
      closed = true;
      if (deadlineTimer) clearTimeout(deadlineTimer);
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
