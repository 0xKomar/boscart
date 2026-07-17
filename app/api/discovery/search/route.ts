import { searchGoogleShopping } from "@/lib/google-shopping";
import { mockOffers } from "@/lib/mock-products";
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
import type { ClarifyAnswer, Offer, SearchEvent } from "@/lib/types";
import { getAccount, rememberForAccount } from "@/lib/account-store";

export const runtime = "nodejs";
export const maxDuration = 60;

function dedupeOffers(offers: Offer[]) {
  const seen = new Set<string>();
  return offers.filter((offer) => {
    const key = `${offer.title.toLowerCase().replace(/\W/g, "").slice(0, 60)}:${offer.seller.domain}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// True when an offer's seller host belongs to a scouted storefront domain —
// either the bare domain itself or a subdomain of it (www.x-kom.pl → x-kom.pl).
// Deliberately one-directional: the scouted domain must be a suffix of the host,
// never the reverse (the old `domain.endsWith(host)` check mis-attributed hosts
// like kom.pl to x-kom.pl).
function hostMatchesDomain(host: string, domain: string) {
  const h = host.toLowerCase();
  const d = domain.toLowerCase();
  return h === d || h.endsWith(`.${d}`);
}

// Count how many returned offers came from each scouted storefront, so the UI
// can mark which sites actually yielded matches.
function matchesBySite(offers: Offer[], sites: string[]) {
  const counts: Record<string, number> = {};
  for (const domain of sites) counts[domain] = 0;
  for (const offer of offers) {
    const hit = sites.find((domain) => hostMatchesDomain(offer.seller.domain, domain));
    if (hit) counts[hit] += 1;
  }
  return counts;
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
  const memoryContext = account
    ? `Recent searches: ${account.memory.recentSearches.join("; ") || "none"}. Recent purchases: ${account.memory.recentPurchases.join("; ") || "none"}.`
    : "No previous shopping history.";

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

      // Leave enough time for the terminal events to flush before the route's
      // 60-second platform limit. Individual provider calls also carry their own
      // shorter timeouts and fall back when possible.
      deadlineTimer = setTimeout(() => {
        if (closed) return;
        send({ type: "error", message: "Search took too long. Try again with a more specific request." });
        send({ type: "done" });
        finish();
      }, 52_000);

      try {
        // Agent 1 — understand and reframe the request.
        send({ type: "stage", id: "understand", status: "active" });
        const refined = await understandQuery(query, answers, country, memoryContext);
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

        // Discovery agents — scan the web (biased to the scouted sites) plus
        // Google Shopping when configured.
        send({ type: "stage", id: "scan", status: "active" });
        const siteDomains = sites.map((s) => s.domain);
        const webPromise = process.env.OPENAI_API_KEY
          ? searchOpenWeb(refined, country, siteDomains).catch((error) => {
              console.error("Online shopping agent failed", error instanceof Error ? error.message : error);
              return [] as Offer[];
            })
          : Promise.resolve([] as Offer[]);
        const googlePromise = process.env.SERPAPI_API_KEY
          ? searchGoogleShopping(refined.searchQuery, country).catch((error) => {
              console.error("Google Shopping discovery failed", error instanceof Error ? error.message : error);
              return [] as Offer[];
            })
          : Promise.resolve([] as Offer[]);
        const [online, google] = await Promise.all([webPromise, googlePromise]);
        if (closed) return;
        let candidates = dedupeOffers([...online, ...google]);

        // Relevance gates (no network) before the availability probe:
        //  • drop model-flagged out-of-stock offers;
        //  • drop offers that blow the budget — same currency only (no FX), with
        //    a 10% tolerance so a marginally-over listing still competes;
        //  • hard-bias to the scouted storefronts: if enough offers come from
        //    vetted domains, keep only those, otherwise fall back to all so the
        //    result set is never starved.
        candidates = candidates.filter((offer) => offer.availability !== "out_of_stock");
        if (refined.maxPriceMinor && refined.maxPriceMinor > 0) {
          const cap = Math.round(refined.maxPriceMinor * 1.1);
          candidates = candidates.filter(
            (offer) => offer.price.currency.toUpperCase() !== refined.currency.toUpperCase() || offer.price.amountMinor <= cap,
          );
        }
        const onScouted = candidates.filter((offer) => siteDomains.some((domain) => hostMatchesDomain(offer.seller.domain, domain)));
        if (onScouted.length >= 5) candidates = onScouted;

        // Demo fallback — only when NO live search source is configured. In
        // that pure-demo case the local catalog keeps the flow visible. When a
        // live source IS configured but came back empty (transient web-search
        // miss), do NOT swap in the demo catalog: showing mock mice for, say, a
        // headphones query is exactly the "weird result" we want to avoid. Emit
        // an honest empty result with a retry hint instead (handled below).
        const liveConfigured = Boolean(process.env.OPENAI_API_KEY || process.env.SERPAPI_API_KEY);
        let usedFallback = false;
        if (candidates.length === 0 && !liveConfigured) {
          candidates = dedupeOffers(mockOffers);
          usedFallback = true;
        }

        // Availability + image validation in a single product-page pass: dead
        // listings (404/410) are dropped and missing photos backfilled at once,
        // so this stays within the route's response deadline. When enough
        // working photos exist, placeholder-only candidates do not enter final
        // selection.
        const prioritized = await prioritizeOffersWithImages(candidates);
        if (closed) return;
        candidates = prioritized.offers;
        const droppedStale = prioritized.removed;

        send({ type: "matches", matched: matchesBySite(candidates, siteDomains) });
        const selectionPool = prioritized.withImages >= 5
          ? prioritized.offers.slice(0, prioritized.withImages)
          : prioritized.offers;
        send({
          type: "stage",
          id: "scan",
          status: "done",
          detail: `${candidates.length} in-stock products${droppedStale > 0 ? ` · ${droppedStale} stale removed` : ""} · ${prioritized.withImages} verified photos`,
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
        const offers = await auditOffers(withSimilarity, refined, 10);
        if (closed) return;
        send({ type: "stage", id: "audit", status: "done" });

        send({
          type: "offers",
          offers,
          intent: refined,
          sources: {
            shopify: 0,
            googleShopping: google.length,
            onlineAgent: online.length,
            sitesScanned: sites.length,
            model: configuredShoppingModel,
          },
        });
        if (offers.length === 0) {
          const message = liveConfigured
            ? "Live search came back empty this time — try again, or rephrase a bit more specifically."
            : "No verified offers found. Try broader wording.";
          send({ type: "warning", message });
        } else if (usedFallback) {
          const message = process.env.OPENAI_API_KEY
            ? "Live search hit a snag — showing demo catalog. Try again for live offers."
            : "Showing demo catalog — connect a search key for live web offers.";
          send({ type: "warning", message });
        }
        send({ type: "done" });
        finish();
      } catch (error) {
        if (closed) return;
        console.error("Discovery pipeline failed", error instanceof Error ? error.message : error);
        send({ type: "error", message: error instanceof Error ? error.message : "Search failed" });
        send({ type: "done" });
        finish();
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
