# bosCart

**1st place · Boski challenge · OpenAI × START Warsaw Hackathon · July 2026**

Describe a product by voice or text. bosCart searches multiple stores, compares offers and shows the checkout process in a browser.

![Boscart personalized shopping home screen](docs/screenshots/boscart-home.png)

<details>
<summary>Onboarding &amp; account creation view</summary>

![Boscart account onboarding screen](docs/screenshots/boscart-onboarding.png)

</details>

## How it works

Online shopping still requires opening dozens of tabs, comparing inconsistent specs, and manually filling shipping and checkout forms on every merchant site. Built during the **Start Warsaw Hackathon (July 2026)**, **Boscart** (originally prototyped as *Parcel*) explores a mobile-first, conversational shopping agent with two core principles:

1. **Multi-agent discovery and accuracy auditing** — Instead of returning raw search links, a streaming pipeline understands user constraints, asks clarifying questions when a request is underspecified, scouts up to 20 candidate storefronts, ranks the top offers, and audits specification accuracy before presenting a focused card carousel.
2. **Honest two-track checkout architecture**:
   - **Track A (Protocol / Tokenized path):** Uses Stripe Checkout tokenized card onboarding (raw card numbers never touch the app) and supports autonomous Stripe test charges *strictly* for app-owned demo inventory. It blocks external autopay when delegated merchant credentials (such as Shop Pay/UCP or Stripe Shared Payment Tokens) are unavailable, never faking an order confirmation.
   - **Track B (Browser-agent fallback in `agent-harness/`):** A Python **Camoufox** (stealth Firefox / Playwright) + LLM vision/accessibility-tree agent running an `observe → decide → act → recover` loop with per-domain playbooks (`skills/`), cached trajectories, and placeholder-based vault substitution (`{{vault.*}}`). On arbitrary live merchants, it fills delivery details and reaches the payment/review step, then hands off cleanly to the human for payment, 3-D Secure/OTP, or CAPTCHA gates.

## Features

What is implemented and verified in this repository:

- **Next.js 15 / React 19 / TypeScript web application (`app/`, `lib/`):**
  - Account authentication and persistent buyer profile + shopping memory backed by Supabase Auth metadata (`/api/auth/*`, `/api/account`).
  - Personalized home screen with time-of-day greeting, recent-search memory context, typed input, audio dictation (`/api/transcribe`), and conversational voice mode (`/api/voice/*`, `/api/realtime-token`).
  - Streaming NDJSON multi-agent product discovery pipeline (`/api/discovery/search`) integrating OpenAI structured extraction/ranking, Shopify Global Catalog (UCP), optional SerpAPI Google Shopping, and OpenAI web-search fallback.
  - Snap-carousel offer results with spec-match audit badges, per-offer Q&A chat (`/api/products/ask`), and direct pasted product-URL checkout handoff.
  - Tokenized Stripe test-mode card setup (`/api/payment/setup`) with live-key safety locks and explicit cross-merchant payment boundaries.
- **Browser Checkout Agent (`agent-harness/`):**
  - Python Camoufox/Playwright execution harness (`runner.py`, `router.py`, `planner.py`, `vault.py`, `harness/*`) with live frame streaming into the web UI (`/api/purchase/browser-agent`), milestone tracking (`Cart → Address → Delivery → Payment → Review`), reusable domain skills (`skills/*.md`), and recorded trajectories (`trajectories/*.json`).
- **Automated Verification:**
  - TypeScript typechecking (`npm run typecheck`), production Next.js build (`npm run build`), and API safety smoke test suite (`scripts/smoke.mjs`).

> **Scope note:** Production authentication hardening, persistent order ledgers, delegated cross-merchant payment onboarding (UCP / Stripe SPT), and fulfillment webhooks remain out of hackathon scope.

## Running Locally

### Prerequisites

- **Node.js 20+** and `npm`
- **Python 3.11+** (only if running the optional `agent-harness/` browser checkout agent)

### 1. Configure environment

```bash
cp .env.example .env.local
```

Populate `.env.local` with your own local development keys (never commit `.env.local` or secrets):

- `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY` — Supabase Auth for signup/login and profile metadata.
- `OPENAI_API_KEY` — required for multi-agent discovery, offer ranking, and dictation.
- `STRIPE_SECRET_KEY` — optional Stripe **test** key (`sk_test_...`); leave `ALLOW_STRIPE_LIVE_SETUP=false`.
- `SERPAPI_API_KEY` — optional Google Shopping source (falls back to OpenAI web search when omitted).

### 2. Install and run the web app

```bash
npm ci
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

### 3. Verify build and checks

```bash
npm run typecheck
npm run build
# With the server running locally:
npm run test:smoke
```

### 4. Optional: Browser-agent checkout harness (`agent-harness/`)

```bash
cd agent-harness
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
python -m camoufox fetch
cp .env.example .env
cp vault.example.json vault.json
python runner.py --target saucedemo
```

See [`agent-harness/README.md`](agent-harness/README.md) and [`agent-harness/hackathon.md`](agent-harness/hackathon.md) for harness architecture and target configuration.
