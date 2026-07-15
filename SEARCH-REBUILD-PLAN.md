# Boscart Search Engine Rebuild — Implementation Plan

Work order for Claude Opus 4.8 (high reasoning). This document is self-contained: it describes the current implementation, the target architecture, every new module, every tool, the user-profile fixture, and a phased task list with acceptance criteria. Execute phases in order; each phase leaves the app runnable.

---

## 1. Current state (what exists today)

| Area | File | State |
|---|---|---|
| Search pipeline | `app/api/discovery/search/route.ts` | Linear NDJSON stream: understand → clarify → scout 20 sites → one `web_search` call → embed shortlist → rank → audit. Single discovery lane, no trust/dropship/shipping/price-compare. |
| Agent prompts | `lib/openai-shopping.ts` | All agents (intent, clarifier, scout, web search, rank, audit, product Q&A, voice summary/Q&A) in one 900-line file. Model `gpt-5.4-mini` everywhere, `reasoning: low`. |
| Voice | `app/voice.tsx` | Hand-rolled half-duplex loop: TTS mp3 → VAD-recorded webm → `/api/transcribe` → regex YES/NO gates. No barge-in, no interruptions, robotic turn taking. |
| Realtime scaffold | `app/api/realtime-token/route.ts` | Mints a `gpt-realtime-2.1-mini` client secret with 3 stub tools. **Never referenced by any client code** — dead scaffold to be revived. |
| Voice helper routes | `app/api/voice/{plan,ask,summary,speak}/route.ts`, `app/api/transcribe/route.ts` | Serve the half-duplex loop. Keep only as text-mode fallback. |
| Profile | `lib/types.ts` `BuyerProfile`, `lib/account-store.ts` | Name/address/payment only. No family, calendar, preferences, delivery logic. |
| Checkout | `lib/browser-agent.ts` + `agent-harness/` (Python, Camoufox) | Works. Reaches payment page, stops before pay. **Do not change.** |
| Previous SERP lane | deleted `lib/google-shopping.ts` (git HEAD has it) | SerpAPI Google Shopping integration existed; restore behind an env key. |

Core problems: one fragile discovery lane; no small-shop coverage; zero seller validation; no dropshipping detection; no transport cost; no "cheapest / best value / best quality" picks; no pre-checkout price sweep; no user context (profile/calendar); voice is turn-based and stiff.

---

## 2. Target architecture

Two layers, cleanly separated:

1. **The Brain** — a server-side typed state graph ("search graph") that runs the whole shopping pipeline and streams progress events. Deterministic node order, LLM inside nodes. One implementation serves both text UI and voice.
2. **The Mouth** — OpenAI Realtime API (`gpt-realtime-2.1`, WebRTC) as the conversational layer. Native semantic VAD, barge-in interruptions, spoken preambles during tool calls. It never sees raw offer JSON; every tool returns a `spokenBriefing` string plus `ui` payload.

No graph framework dependency (repo has zero agent deps; keep it that way). The graph is a hand-rolled async node runner with an event emitter — same NDJSON protocol the UI already consumes, extended.

### 2.1 Graph flow

```
user prompt (voice or text)
        │
        ▼
┌──────────────┐   not enough info    ┌───────────────┐
│  UNDERSTAND   │────────────────────▶│    CLARIFY     │◀─── loops with user
│ intent agent  │                     │ ask price/spec │     until ready OR
└──────┬───────┘◀────answers──────────│ questions      │     user opts out →
       │ ready                        └───────────────┘     skip_clarification tool
       ▼
┌──────────────┐
│ PLAN_SEARCH   │  smart model writes 3-5 query variants (PL+EN),
└──────┬───────┘  category, brand terms, tiered site targets
       ▼
┌─────────────────────────────────────────────────────┐
│ DISCOVER — parallel fan-out (Promise.allSettled)     │
│  Lane A: web_search → major marketplaces/retailers   │
│  Lane B: web_search → mid-size + niche shops         │
│  Lane C: web_search → ceneo.pl price-comparison      │
│           (harvests small-shop offers + shipping)    │
│  Lane D: SerpAPI Google Shopping (if key present)    │
└──────┬──────────────────────────────────────────────┘
       ▼
┌──────────────┐
│ NORMALIZE     │ dedupe, currency, drop broken URLs
└──────┬───────┘
       ▼
┌─────────────────────────────────────────────┐
│ VALIDATE — per unique domain, parallel        │
│  trust: allowlist / RDAP age / Safe Browsing  │
│         / review search → trustScore 0-100    │
│  dropship: price-vs-AliExpress ratio, ship    │
│         time, domain age → dropshipRisk 0-100 │
└──────┬───────────────────────────────────────┘
       ▼
┌──────────────┐
│ SHIPPING      │ per surviving offer: delivery cost + ETA to
└──────┬───────┘ buyer postal code → landedCostMinor
       ▼
┌──────────────┐
│ RANK          │ three named picks: cheapest / bestValue /
└──────┬───────┘ bestQuality + top-10 list, badges, reasons
       ▼
   results shown / spoken
       │  user picks an offer
       ▼
┌──────────────┐        ┌──────────────────┐
│ PRICE_CHECK   │        │ RESEARCH_PRODUCT  │ on-demand Q&A tool
│ pre-checkout  │        │ web deep-dive when │
│ sweep: same   │        │ agent lacks a fact │
│ item, landed  │        └──────────────────┘
│ cost, savings │
└──────┬───────┘
       ▼
┌──────────────┐
│ PLAN_DELIVERY │ ETA window × calendar → who is home?
└──────┬───────┘ propose: home / wife receives / dad / paczkomat / delay
       ▼
┌──────────────┐
│ CHECKOUT      │ existing browser-agent harness (unchanged)
└──────────────┘
```

### 2.2 Session model

A search is a **session** (`SearchSession`) held in a server-side store (in-memory `Map` + 30 min TTL — fine for MVP; keyed `searchId`). The graph runner mutates the session and emits events. Both interfaces attach to it:

- Text UI: `POST /api/search/stream` returns the NDJSON event stream (replaces `/api/discovery/search` internals; keep the old path as an alias).
- Voice: realtime tools call `POST /api/search/act` (start / answer / skip / focus / price-check / delivery) and `GET /api/search/state?searchId=` — each returns `{ spokenBriefing, ui }`.

This is the key design move: **voice and text are two clients of one graph**, not two pipelines.

---

## 3. Models

Create `lib/models.ts` — single source of truth, env-overridable:

```ts
export const MODELS = {
  // Decisions that need brains: intent, plan_search, rank, delivery reasoning.
  orchestrator: process.env.OPENAI_ORCHESTRATOR_MODEL ?? "gpt-5.4",       // reasoning: medium
  // Bulk parallel extraction: discovery lanes, trust, dropship, shipping parse.
  worker: process.env.OPENAI_SHOPPING_MODEL ?? "gpt-5.4-mini",            // reasoning: low
  // Voice conversation layer.
  realtime: process.env.OPENAI_REALTIME_MODEL ?? "gpt-realtime-2.1",      // full, not mini
  embedding: process.env.OPENAI_EMBEDDING_MODEL ?? "text-embedding-3-small",
} as const;
```

Rationale: `gpt-realtime-2.1` (released July 2026) adds reliable barge-in interruption handling, spoken preambles while tools run, and configurable reasoning effort — exactly the "natural, chill, never goes silent" behavior required. The orchestrator gets the full `gpt-5.4` because ranking trade-offs and delivery reasoning are where "the AI is really smart" must show; workers stay mini for cost/latency across ~15 parallel calls.

Move the retry/JSON-schema helper `responseJson` out of `lib/openai-shopping.ts` into `lib/openai.ts` and reuse everywhere.

---

## 4. User profile & calendar fixture

New file `lib/profile.ts`. For the MVP this is a hardcoded fixture merged over the Supabase `BuyerProfile` at read time (`getUserContext()`); real onboarding fields come later.

### 4.1 Persona — Michał Kowalczyk

```ts
export const DEMO_PROFILE: UserProfile = {
  fullName: "Michał Kowalczyk",
  dateOfBirth: "1988-03-12",
  occupation: "Senior Data Engineer at a large bank (mBank HQ, ul. Prosta 18, Warszawa)",
  workPattern: "hybrid — office Tue/Wed/Thu 9:00-17:00, remote Mon/Fri",
  interests: ["gym (strength training)", "running along Wisła", "home audio", "grilling"],
  gym: { name: "Zdrofit Mokotów", schedule: "Mon/Wed/Fri 18:30-20:00" },
  home: {
    label: "home",
    line1: "ul. Bukowińska 12 m. 34",
    city: "Warszawa", district: "Mokotów", postalCode: "02-703", country: "PL",
    notes: "Block of flats, intercom code 34K, no reception desk",
  },
  family: {
    wife: {
      name: "Anna 'Ania' Kowalczyk", age: 36,
      occupation: "UX researcher",
      workPattern: "office Tue/Thu, home-office Mon/Wed/Fri",
      canReceivePackages: true,
    },
    children: [
      { name: "Zofia", age: 7, notes: "school starts 2026-09-01, swimming Tue 17:00" },
      { name: "Stanisław", age: 4, notes: "przedszkole, pickup 16:30 (usually Ania)" },
    ],
    father: {
      name: "Andrzej Kowalczyk", relation: "dad", age: 67, retired: true,
      address: { label: "dad", line1: "ul. Kościuszki 8", city: "Piaseczno", postalCode: "05-500", country: "PL" },
      notes: "Retired, almost always home, happy to receive packages",
      canReceivePackages: true,
    },
  },
  delivery: {
    preference: "direct",              // "direct" | "pickup_point" | "ask"
    preferredPickupPoint: { provider: "InPost Paczkomat", id: "WAW123M", address: "ul. Bukowińska 8, Warszawa" },
    altRecipients: ["wife", "dad"],
  },
  shopping: {
    currency: "PLN",
    attitude: "value-conscious but pays for quality on tools he uses daily; hates scammy shops and fake discounts",
  },
};
```

### 4.2 Calendar — 2026-07-15 → 2026-09-15 (two months)

Generate in `lib/profile.ts` as `DEMO_CALENDAR: CalendarEvent[]` (`{ id, title, start, end, location, allDay?, attendees: ("me"|"wife"|"kids"|"family")[], awayFromHome: boolean }`).

Recurring:
- Weekday standup 09:15–09:30 (me, remote/office per work pattern).
- Gym Mon/Wed/Fri 18:30–20:00, Zdrofit Mokotów (me).
- Office days Tue/Wed/Thu 08:30–17:30, mBank Prosta 18 (me, `awayFromHome: true` daytime).
- Zofia swimming Tue 17:00–18:00 (wife drives).
- Ania office days Tue/Thu 08:30–17:00.
- Sunday dinner at dad's in Piaseczno, biweekly 13:00–17:00 starting 2026-07-19 (family, away).

One-offs (the load-bearing ones):
- **2026-07-20 08:00 → 2026-07-24 21:30 — "Client onsite, Kraków" (me only, awayFromHome all 5 days).** This is "next week, not in Warsaw for 5 days". Ania + kids stay home.
- 2026-07-28 18:00 dentist (me).
- 2026-08-02 all day — Ania's birthday (family home, dinner out 19:00).
- **2026-08-08 → 2026-08-16 — family vacation, Mazury (WHOLE family away — nobody home).**
- 2026-08-21 16:00 — car service (me).
- 2026-09-01 — Zofia first day of school; 2026-09-03 14:00 — my performance review; 2026-09-12 10:00 — Staś birthday party prep (family home).

### 4.3 Availability tools

```ts
getProfile(): UserProfile
getCalendar(fromISO, toISO): CalendarEvent[]
whoIsHome(fromISO, toISO): {
  date: string;
  me: "home" | "office" | "away";
  wife: "home" | "office" | "away";
  anyoneHome: boolean;
  note: string;          // "You're in Kraków; Ania works from home Mon/Wed/Fri"
}[]
```

`whoIsHome` is pure deterministic TS over the fixture (no LLM). The delivery planner and the realtime agent both call it.

---

## 5. Type additions (`lib/types.ts`)

```ts
export type TrustReport = {
  domain: string;
  trustScore: number;            // 0-100
  verdict: "trusted" | "ok" | "caution" | "avoid";
  signals: string[];             // "allowlisted PL retailer", "domain registered 2003", "Opineo 4.6/5"
  checkedAt: string;
};

export type DropshipReport = {
  domain: string;
  risk: number;                  // 0-100
  flagged: boolean;              // risk >= 60
  evidence: string[];            // "identical item on AliExpress at 31 PLN (4.2x markup)", "delivery 15-30 days"
};

export type ShippingQuote = {
  costMinor: number | null;      // null = unknown, treat as worst-in-set for ranking
  currency: string;
  methods: Array<{ kind: "courier" | "pickup_point" | "in_store"; costMinor: number; etaDays: [number, number] }>;
  freeShippingOverMinor: number | null;
  etaDays: [number, number];     // best method window
  source: "shop_policy" | "ceneo" | "estimate";
};

export type EnrichedOffer = RankedOffer & {
  trust?: TrustReport;
  dropship?: DropshipReport;
  shipping?: ShippingQuote;
  landedCostMinor?: number;      // price + cheapest acceptable shipping
  badges: Array<"cheapest" | "best_value" | "best_quality" | "small_shop" | "verified_seller" | "dropship_risk">;
};

export type PickSet = {
  cheapest: string | null;       // offerId
  bestValue: string | null;
  bestQuality: string | null;
  explanation: string;           // one paragraph, buyer-facing
};

export type PriceCheckResult = {
  offerId: string;
  betterDeals: Array<{ seller: string; domain: string; landedCostMinor: number; url: string; savingsMinor: number }>;
  verdict: "best_deal_confirmed" | "better_found" | "unverified";
  spokenBriefing: string;
};

export type DeliveryPlan = {
  etaWindow: [string, string];   // ISO dates
  userHome: boolean;
  options: Array<{
    id: "home" | "wife_receives" | "dad" | "pickup_point" | "delay";
    label: string; address?: string; recommended: boolean; reason: string;
  }>;
  chosen?: string;
  spokenBriefing: string;
};

export type CalendarEvent = { /* as §4.2 */ };
export type UserProfile = { /* as §4.1 */ };

export type SearchSession = {
  searchId: string;
  status: "understanding" | "clarifying" | "searching" | "results" | "price_check" | "delivery" | "checkout" | "error";
  query: string;
  intent: RefinedIntent | null;
  pendingQuestions: ClarifyQuestion[];
  answers: ClarifyAnswer[];
  clarifySkipped: boolean;
  offers: EnrichedOffer[];
  picks: PickSet | null;
  focusedOfferId: string | null;
  priceCheck: PriceCheckResult | null;
  deliveryPlan: DeliveryPlan | null;
  events: SearchEvent[];         // replayable for late-attaching clients
  createdAt: number;
};
```

Extend `SearchEvent` with: `{type:"trust"; reports: TrustReport[]}`, `{type:"dropship"; reports: DropshipReport[]}`, `{type:"shipping"; quotes: Record<string, ShippingQuote>}`, `{type:"picks"; picks: PickSet}`, `{type:"price_check"; result: PriceCheckResult}`, `{type:"delivery"; plan: DeliveryPlan}`.

Extend `ClarifyQuestion` with `importance: "high" | "nice_to_have"` and make the clarifier ALWAYS consider budget: if the user gave no price constraint and price plausibly matters for the category, one question must be a budget question ("Any budget in mind — rough range or a max?") with chips scaled to the category's realistic price span.

---

## 6. The search graph — module by module

### `lib/graph/runner.ts` (new)
- `createSession(query, source: "text"|"voice") → SearchSession` (store in module-level Map, TTL sweep).
- `runGraph(session, emit)` — executes nodes sequentially, fan-out inside nodes via `Promise.allSettled`. Every node: `emit({type:"stage", id, status:"active"})` → work → `emit(...done, detail)`. Never throws past the runner; a failed lane degrades, a failed node falls back (keep the existing retailer-fallback behavior as final safety net).
- All emitted events are appended to `session.events` so `GET /api/search/state` can replay/summarize for the voice agent.

### `lib/graph/nodes/understand.ts`
Port `understandQuery` from `lib/openai-shopping.ts`, upgrades:
- Model: orchestrator, `reasoning: medium`.
- Input adds `getProfile()` digest (city, currency, attitude, interests) — "incorporate user profile": e.g. "gym gloves" → knows he strength-trains Mon/Wed/Fri; "present for my wife" → knows Ania, her birthday 2026-08-02.
- Output `RefinedIntent` plus `missingInfo: string[]` (feeds clarifier) and `hardConstraints`/`softPreferences` split.

### `lib/graph/nodes/clarify.ts`
Port `clarifyingQuestions`, upgrades:
- Generates 1-3 questions ranked by information value; budget rule from §5.
- **Loop contract**: session stays in `clarifying`; each `submit_clarification` re-runs understand with answers; ready when the orchestrator judges enough OR `clarifySkipped` (user said "just search", "whatever", "no more questions" — the realtime agent detects this intent and calls `skip_clarification`; the text UI keeps the "Skip & search" button). Hard cap: 2 rounds voice, 1 round text (current behavior).

### `lib/graph/nodes/plan-search.ts` (new)
Orchestrator writes a `SearchPlan`: `{ queries: string[] (3-5, PL+EN, one broad + one exact-model + one long-tail), category, brandTerms, tieredSites: { major: string[], mid: string[], niche: string[] } }`. Replaces the flat 20-site scout: ask for 10 major + 10 mid-popularity + 10 niche/specialist shops relevant to the category and country, explicitly instructing "include smaller specialist Polish shops that a price-focused buyer would find on Ceneo, not only the top marketplaces".

### `lib/discovery/openai-web.ts` (rework of `searchOpenWeb`)
`searchLane(intent, country, lane: {name, siteHints, prompt}) → Offer[]` — same JSON-schema extraction as today, but three parallel calls:
- **Lane A "major"**: prompt biased to marketplaces + big retail, `search_context_size: "medium"`.
- **Lane B "long-tail"**: prompt biased to `tieredSites.mid + niche`, explicitly "prefer smaller specialist stores; skip amazon/allegro results", `search_context_size: "high"`.
- **Lane C "ceneo"**: query pattern `"<product> site:ceneo.pl"` + instruction to extract the shops listed on Ceneo offer pages (shop name, price, shipping if shown) — Ceneo is the densest source of small-shop PL offers.

### `lib/discovery/serp-shopping.ts` (restore from git: `git show HEAD:lib/google-shopping.ts`)
Lane D, unchanged logic, behind `SERPAPI_API_KEY`; `gl=pl`, maps into `Offer`. Optional — plan must not depend on the key existing.

### `lib/graph/nodes/discover.ts`
Runs lanes A-D with `Promise.allSettled`, 25 s per-lane timeout; merge → `dedupeOffers` (existing) extended to also collapse same product across sellers only at RANK time, not here (we want multi-seller for price compare). Emit `matches` per site as today.

### `lib/trust.ts` (new)
`assessDomains(domains: string[]) → TrustReport[]`, per-domain concurrency 6, module-level cache `Map<domain, TrustReport>` TTL 24 h.
1. **Allowlist** `lib/data/trusted-domains.json` (~60 seeds: allegro.pl, amazon.pl, mediaexpert.pl, x-kom.pl, morele.net, empik.com, zalando.pl, ceneo.pl shops top brands, decathlon.pl, ikea.pl, …) → instant `trusted/95`.
2. Deterministic checks (all free, best-effort, 4 s timeouts): RDAP `https://rdap.org/domain/<d>` → registration age; Google Safe Browsing v4 lookup if `GOOGLE_SAFE_BROWSING_KEY` set; HTTPS reachability of homepage.
3. LLM verdict (worker + `web_search`): "search '<domain> opinie', Opineo/Trustpilot/Google reviews, company info (NIP), complaints" → structured `{trustScore, verdict, signals}`.
Blend: allowlist wins; Safe Browsing hit → `avoid/5`; else LLM score adjusted ±10 by domain age (<6 months → -25). Offers on `avoid` domains are dropped; `caution` kept with badge.

### `lib/dropship.ts` (new)
`detectDropshipping(offers: EnrichedOffer[]) → DropshipReport[]` — only for domains NOT allowlisted (cost control).
Signals (worker model + one `web_search` per suspicious domain, batched):
- Search `"<product title>" site:aliexpress.com` → if near-identical item found, compute price ratio; ratio ≥ 3 → +40 risk.
- Shipping/ETA ≥ 10 days → +20. Domain age < 12 months → +15. Generic SEO title / stock-photo phrasing / "-70% today only" pattern → +15. No company info found in trust step → +10.
`flagged = risk ≥ 60` → badge `dropship_risk` + rank penalty; risk ≥ 85 → drop offer.

### `lib/shipping.ts` (new)
`quoteShipping(offer, profile) → ShippingQuote`:
1. If Lane C already captured shipping from Ceneo → use it (`source:"ceneo"`).
2. Else worker + `web_search`: `"<domain> koszt dostawy czas dostawy"` → extract courier/paczkomat prices, free-shipping threshold, ETA days (`source:"shop_policy"`).
3. Else category-default estimate table (PL domestic: courier 15-20 PLN, paczkomat 9-14 PLN, 1-3 days; bulky: 40-80 PLN) (`source:"estimate"`).
Compute `landedCostMinor = price + min(acceptable method cost)` honoring `profile.delivery.preference`. Cache per domain+category. Run only for the ~15 offers that survive validation.

### `lib/rank.ts` (new — replaces `rankOffers` + `auditOffers` merge)
Input: enriched offers + intent + profile. Keep the embedding shortlist (`matchByEmbedding`, unchanged) as pre-filter to 20.
Orchestrator model (`reasoning: medium`) returns per-offer `{matchScore, qualityScore, reason}`; deterministic TS then computes:
- `cheapest` = min `landedCostMinor` where `trust ≥ ok` and `!dropship.flagged`.
- `bestQuality` = max `qualityScore` (brand reputation, rating×log(reviews), spec completeness) where trust ≥ ok.
- `bestValue` = max `qualityScore / landedCost` normalized — the default headline pick.
Also keep the accuracy audit fields (fold the old auditor prompt into the same orchestrator call — one call instead of two). Emit `{type:"picks"}` + top-10 `offers` with `badges`.

### `lib/graph/nodes/price-check.ts` (new, on-demand)
`priceCheck(session, offerId)`: orchestrator plans 2 targeted searches for the EXACT model (worker + web_search: once broad, once `site:ceneo.pl`), extract seller/price/shipping, compute landed costs, compare vs chosen offer → `PriceCheckResult`. Triggered by voice tool or automatically when the user says "buy this" (before the confirm sheet renders, budget 12 s, skip on timeout with `verdict:"unverified"`).

### `lib/graph/nodes/delivery.ts` (new)
`planDelivery(session, offerId)`:
1. ETA window = order date + `shipping.etaDays`.
2. `whoIsHome(etaWindow)` from `lib/profile.ts`.
3. Deterministic option builder + orchestrator one-liner reasons:
   - All home → `home` recommended.
   - Me away, Ania home (e.g. Kraków week 07-20→24: Ania home Mon/Wed/Fri) → `home` recommended with "Ania will be home to receive it — should I send it home anyway?"
   - Nobody home (Mazury 08-08→16) → recommend `pickup_point` (paczkomat holds 48 h+… actually recommend `delay` or `dad`), offer `dad` (Andrzej, Piaseczno, always home) and `delay`.
   - Respect `profile.delivery.preference`: if `"direct"`, never auto-pick paczkomat — offer it, don't default to it. If the user says "send it to my dad", resolve `dad` address from profile.
4. Chosen option feeds `buyerFromProfile()` override before the browser-agent checkout (swap address fields for dad / paczkomat code line).

### `lib/graph/nodes/research-product.ts` (new, on-demand)
`researchProduct(offer, question)`: worker + `web_search` restricted to the exact product (manufacturer page, reviews, spec sheets) → grounded answer + source domains. Replaces the current dead-end "that detail isn't listed". Wire into BOTH `/api/products/ask` (text chat) and the realtime `research_product` tool. Keep the old fast path: try `answerProductQuestion` on cached facts first; if it answers "not listed", auto-escalate to research.

---

## 7. API routes

| Route | Method | Purpose |
|---|---|---|
| `app/api/search/stream/route.ts` (new) | POST `{query, answers?, searchId?}` | Creates/continues a session, runs the graph, streams NDJSON events. `app/api/discovery/search/route.ts` becomes a 3-line re-export alias (UI keeps working mid-migration). |
| `app/api/search/act/route.ts` (new) | POST `{searchId, action, params}` | Voice-tool bridge. Actions: `start_search`, `submit_clarification`, `skip_clarification`, `focus_offer`, `compare_offers`, `price_check`, `plan_delivery`, `choose_delivery`, `research_product`, `start_checkout`. Each returns `{spokenBriefing, ui}`. `start_search` kicks `runGraph` without awaiting; the voice agent polls `get_search_state`. |
| `app/api/search/state/route.ts` (new) | GET `?searchId=` | `{status, stageSummary, spokenBriefing, picks?, focusedOffer?}` — briefing computed from `session.events` delta since last poll. |
| `app/api/context/route.ts` (new) | GET | `{profile digest, next 14 days calendar digest}` for the realtime agent's `get_user_context` tool. Never returns full address strings to the model beyond city/district (addresses go only to the checkout harness, as today). |
| `app/api/realtime-token/route.ts` | rewrite | See §8. |
| `app/api/voice/{plan,summary,ask}/route.ts` | keep, thin | Re-point at graph helpers; used only by the non-realtime fallback flag. `speak` + `transcribe` stay for dictation + fallback. |

---

## 8. Voice agent — `gpt-realtime-2.1` over WebRTC

### 8.1 Session config (`app/api/realtime-token/route.ts` rewrite)

- `model: MODELS.realtime` (`gpt-realtime-2.1`), `output_modalities: ["audio"]`, voice **`marin`** (fallback `cedar`), `audio.input.turn_detection: { type: "semantic_vad", eagerness: "medium", create_response: true, interrupt_response: true }` (native barge-in — user can interrupt mid-sentence and the model stops), transcription `gpt-4o-mini-transcribe`.
- `reasoning: { effort: "low" }` for snappy turns (2.1 supports it; bump per-response when comparing offers).

### 8.2 Persona (new `lib/voice/persona.ts`, injected as `instructions`)

```
You are Bosky — a sharp, laid-back shopping buddy. Voice and vibe:
- Talk like a friend who happens to be great at finding deals: casual, warm,
  a little playful. Contractions always. Short sentences. Never corporate.
  Never say "I have found 10 offers matching your criteria."
- NEVER read offers, prices lists, or JSON aloud. Tools give you a
  `spokenBriefing` — riff on it naturally in 1-3 sentences, like telling a
  friend what you found. Details live on screen; point there: "full list's
  on your screen".
- Say prices like a human: "around three hundred zloty", "two-forty".
- Before a slow tool call, say a short preamble ("gimme a sec, checking a
  few shops…") and keep the user posted if it takes long.
- Ask clarifying questions ONE at a time, conversationally. If the user
  didn't mention budget and it matters, ask casually ("any budget in mind,
  or should I just find the best deal?"). The moment the user signals they
  don't care or wants to move ("whatever", "just search", "you pick") —
  call skip_clarification and go.
- Use get_user_context to be personal: his gym schedule, his kids, his
  Kraków trip next week — but never be creepy about it; mention context
  only when it helps the purchase.
- Safety: never ask for or accept card numbers, CVV, OTPs. Checkout always
  stops at the review page for the user to approve. Purchases only via
  start_checkout after an explicit verbal confirmation of the exact item.
- Speak English (demo). Polish product names are fine.
```

### 8.3 Tools (defined once in `lib/voice/tools.ts`, used by token route; executed client-side → `fetch /api/search/act` → `conversation.item.create` with `function_call_output`)

| Tool | Params | Returns (spokenBriefing examples) |
|---|---|---|
| `get_user_context` | — | profile + 14-day calendar digest |
| `start_search` | `query` | "Searching across the big stores and the small shops now." |
| `get_search_state` | `searchId` | stage progress → "Found 23 so far, checking which shops are legit…" |
| `submit_clarification` | `searchId, question, answer` | next question or "got everything I need" |
| `skip_clarification` | `searchId` | acknowledges, starts search |
| `focus_offer` | `searchId, target: position \| "cheapest" \| "best_value" \| "best_quality"` | scrolls carousel via UI event; returns that offer's one-liner |
| `compare_offers` | `searchId, offerIds?` | grounded comparison briefing |
| `research_product` | `searchId, offerId, question` | web-researched fact with source ("the manufacturer page says 40 h battery") |
| `price_check` | `searchId, offerId` | "Best deal confirmed" / "Hold up — same thing 38 zloty cheaper at Morele with free shipping. Want me to switch?" |
| `plan_delivery` | `searchId, offerId` | "It'd land Tuesday or Wednesday — you're in Kraków then, but Ania's home. Send it home, or your dad / a paczkomat?" |
| `choose_delivery` | `searchId, option, notes?` | confirms address on file |
| `start_checkout` | `searchId, offerId` | kicks existing browser-agent flow; narrates milestones |
| `end_session` | — | closes voice |

### 8.4 Client hook (`app/voice-realtime.tsx`, new; `app/voice.tsx` kept behind `NEXT_PUBLIC_VOICE_ENGINE=legacy`)

- `getUserMedia` → `RTCPeerConnection` → SDP to `https://api.openai.com/v1/realtime/calls?model=…` with the ephemeral secret; remote track → `<audio>`; events on data channel.
- Handle `response.function_call_arguments.done` → run executor → post `function_call_output` → `response.create`.
- Executor also dispatches UI sync: `window.dispatchEvent(new CustomEvent("bosky", {detail}))`; `app/page.tsx` listens and mirrors state (start searching view, focus carousel card, open delivery sheet, open confirm sheet). Voice and screen always agree.
- Interruptions: semantic VAD handles barge-in server-side; on `input_audio_buffer.speech_started` also pause any local UI narration animations. No code needed to "resume" — model handles truncation natively.
- Status surface: reuse the existing orb/pill UI (`voice-ask-pill`, captions from transcription deltas).

---

## 9. UI changes (`app/page.tsx`, `app/globals.css`)

1. **Picks row** above the carousel: three tappable chips — 🏷 Cheapest (landed) / ⚖ Best value / ⭐ Best quality — from `{type:"picks"}`; tap = scroll carousel to that offer.
2. **Offer card badges**: `verified_seller` (shield, trust ≥ 80), `small_shop` (Lane B/C origin), `dropship_risk` (amber warning + evidence tooltip), landed cost line: "349 zł + 12 zł shipping → **361 zł total**, 1-2 days".
3. **Pipeline view**: add stages `validate` ("Checking shops are safe"), `shipping` ("Pricing delivery to Mokotów"), rename rank stage "Picking cheapest / best value / best quality".
4. **Pre-checkout**: on `buy` intent, run `price_check`; render savings banner inside the confirm sheet ("Same item 38 zł cheaper at morele.net — Switch / Keep").
5. **Delivery sheet**: after confirm, before browser-agent launch: ETA + `whoIsHome` note + option cards (home / Ania note / dad / paczkomat / delay), preselect recommendation, pass choice into `buyerFromProfile` override.
6. Clarify tiles: render `importance`, keep skip button (calls same `skip_clarification` semantics).

---

## 10. Env additions (`.env.example`)

```bash
OPENAI_ORCHESTRATOR_MODEL=gpt-5.4
OPENAI_SHOPPING_MODEL=gpt-5.4-mini
OPENAI_REALTIME_MODEL=gpt-realtime-2.1
OPENAI_REALTIME_VOICE=marin
# Optional lanes / checks (all degrade gracefully when unset):
SERPAPI_API_KEY=
GOOGLE_SAFE_BROWSING_KEY=
NEXT_PUBLIC_VOICE_ENGINE=realtime   # realtime | legacy
```

---

## 11. Task breakdown (execute in order)

### Phase 0 — Foundations (½ day)
- [ ] `lib/models.ts`, `lib/openai.ts` (move `responseJson`, add `runJson(model, …)` variant with model param).
- [ ] `lib/types.ts` extensions (§5). `npm run typecheck` green.
- [ ] `lib/profile.ts`: persona, calendar generator, `whoIsHome`. Unit-test the three key windows: 2026-07-21 (me away, Ania home Mon/Wed/Fri), 2026-08-10 (nobody), 2026-07-17 (normal).
- **Accept**: `node -e` smoke prints correct availability for those dates.

### Phase 1 — Graph runner + parity port (1 day)
- [ ] `lib/graph/runner.ts` + session store; nodes `understand`, `clarify`, `plan-search` (ported + profile-aware, orchestrator model).
- [ ] `app/api/search/stream` + alias from `discovery/search`. UI unchanged and working.
- **Accept**: existing text search flow identical or better; clarifier asks budget when missing.

### Phase 2 — Discovery fan-out (1 day)
- [ ] `lib/discovery/openai-web.ts` lanes A/B/C; restore `lib/discovery/serp-shopping.ts` from git; `nodes/discover.ts` with allSettled + timeouts.
- **Accept**: query "cichy wentylator biurkowy do 150 zł" returns offers from ≥1 non-top-tier shop; one lane failing doesn't kill the search; total discover ≤ 30 s.

### Phase 3 — Validation + shipping (1 day)
- [ ] `lib/data/trusted-domains.json`, `lib/trust.ts`, `lib/dropship.ts`, `lib/shipping.ts`; `nodes/validate.ts`, `nodes/shipping.ts`; events + caches.
- **Accept**: allowlisted domains skip LLM checks; a fabricated sketchy domain (young RDAP age, no reviews) lands `caution/avoid`; every surviving offer has `landedCostMinor`; pipeline ≤ 45 s worst case.

### Phase 4 — Rank picks, price check, delivery (1 day)
- [ ] `lib/rank.ts` (merge audit), `nodes/price-check.ts`, `nodes/delivery.ts`; `/api/search/act` + `/api/search/state` + `/api/context`.
- **Accept**: picks are distinct and justified; price_check on a popular SKU (e.g. "Logitech MX Master 3S") finds cross-shop landed prices; delivery plan for an order today recommends correctly around the Kraków trip; "send it to my dad" resolves Piaseczno address.

### Phase 5 — Realtime voice (1-1.5 days)
- [ ] `lib/voice/tools.ts`, `lib/voice/persona.ts`, rewrite `realtime-token`, new `app/voice-realtime.tsx`, executor + UI event bridge, wire into `page.tsx` behind `NEXT_PUBLIC_VOICE_ENGINE`.
- **Accept**: full voice journey — greet → clarify (budget) → "whatever, just find me something" triggers skip → search with spoken progress → picks briefed naturally (no list reading) → "what's the battery life?" triggers research_product → "buy the best value one" → price check spoken → delivery negotiation referencing Kraków trip → checkout handoff. Barge-in works mid-sentence.

### Phase 6 — UI polish + hardening (½-1 day)
- [ ] Picks row, badges, landed cost, savings banner, delivery sheet, new pipeline stages.
- [ ] `scripts/smoke.mjs`: add graph-node unit smokes (profile availability, rank determinism with mocked offers, trust allowlist path).
- [ ] README + `.env.example` updates. Delete dead code only after voice-realtime is default (`app/voice.tsx` legacy path stays one release).
- **Accept**: `npm run typecheck && npm run test:smoke && npm run build` green; demo script (§12) runs end-to-end.

---

## 12. Demo script (what the MVP must show)

1. Voice: "yo I need wireless earbuds for the gym" → Bosky: "nice — any budget in mind, or just find the best bang for the buck?" → "under 300 zloty I guess" → searches (spoken progress) → "okay so the smart pick is the Soundcore Sport X20 at two-sixty from x-kom — sweat-proof, stays put. Cheapest legit one is two-ten from a smaller shop, Sportowy-Sklep, checked them out, they're solid. Screen's got the full list."
2. "what about that cheaper one, is it a dropship thing?" → dropship report spoken plainly.
3. "buy the best value one" → price check: "hold on… yep, best deal confirmed, nobody beats it with shipping counted." → delivery: "it lands Tuesday-ish — you're in Kraków all next week, but Ania's home Monday, Wednesday, Friday. Ship it home? Or your dad, or a paczkomat?" → "home is fine" → checkout runs, stops at pay page, user approves.

---

## 13. Non-goals / guardrails (unchanged)

- No card data ever touches the app; browser agent stops before pay (keep `stopBeforePay: true`).
- No fake order confirmations; keep honest `handoff` state.
- Full addresses go to the checkout harness only, never into LLM search prompts (city/district digest only).
- Keep the retailer-backup fallback as the terminal safety net of the graph runner.
