# Parcel

Parcel is a mobile-first shopping agent prototype. It onboards delivery details and a tokenized card, accepts typed or dictated shopping requests, searches Shopify plus online stores, ranks the best five offers, keeps one offer centered in a snap carousel, and accepts a purchase command from the floating input.

## What is real

- OpenAI structured intent extraction and offer ranking
- OpenAI audio transcription with no talking voice agent
- Shopify Global Catalog discovery when enabled
- Google Shopping discovery through optional SerpAPI
- OpenAI web-search fallback when SerpAPI is absent
- Stripe-hosted card setup; raw card data never enters Parcel
- Fresh server-side offer checks and exact purchase-command validation
- Autonomous Stripe test payments for app-owned demo inventory only

## Important payment boundary

A Stripe PaymentMethod belongs to this app's Stripe merchant account. It cannot pay an unrelated Shopify or Google Shopping merchant. Charging that card in Parcel would transfer money to Parcel without purchasing or fulfilling the external product.

Real invisible cross-merchant purchase requires a merchant-compatible delegated payment credential and checkout API, such as an approved Shop Pay buyer token/UCP integration or a compatible Stripe Shared Payment Token seller integration. Until those platform permissions exist, Parcel blocks external autopay and states that no payment was created. It never fakes an order confirmation.

## Environment

Copy the template:

```bash
cp .env.example .env.local
```

Set these values directly in `.env.local`. Do not paste secrets into chat, source code, screenshots, or Git.

### OpenAI

Required for AI ranking, web fallback, and dictation.

1. Create a key at https://platform.openai.com/api-keys
2. Set `OPENAI_API_KEY`
3. Keep `OPENAI_SHOPPING_MODEL=gpt-5.6-luna`, or select another current Responses API model

### Shopify

Set `SHOPIFY_ENABLE_LIVE=true`. Global Catalog discovery uses the configured UCP agent profile and does not use a Shopify Admin API secret. A Shopify app secret such as `shpss_...` is not a buyer payment credential and should not be placed here.

### Google Shopping

Google does not provide a general public consumer-shopping search key through Merchant API. Parcel supports SerpAPI as an optional Google Shopping source:

1. Create a key at https://serpapi.com/manage-api-key
2. Set `SERPAPI_API_KEY`

If omitted, OpenAI web search supplies the online-store source.

### Stripe

Use test mode for this prototype:

1. Open https://dashboard.stripe.com/test/apikeys
2. Create or reveal a test secret beginning with `sk_test_`
3. Set `STRIPE_SECRET_KEY`
4. Leave `ALLOW_STRIPE_LIVE_SETUP=false`
5. Set `ENABLE_STRIPE_TEST_PURCHASES=true` only when testing app-owned demo inventory

Any secret pasted into chat is compromised. Revoke it in Stripe and create a replacement. The app safety-locks live card setup unless `ALLOW_STRIPE_LIVE_SETUP=true`, and it never creates live external-product charges.

`STRIPE_API_KEY` is accepted as a backward-compatible alias, but `STRIPE_SECRET_KEY` is the preferred name.

## Run

```bash
npm install
npm run dev
```

Open http://localhost:3000.

The account store is in memory for the hackathon and resets when the server restarts. Stripe stores the actual card and Parcel stores only Stripe IDs plus brand and last four digits.

## Verify

With the app running:

```bash
npm run typecheck
npm run test:smoke
npm run build
```

The smoke suite checks account validation, live discovery, the five-offer cap, invalid purchase commands, external-autopay blocking, and Stripe setup safety. It does not submit a card or create a charge.

## Production work still required

- Real authentication and encrypted persistent account storage
- CSRF protection and stricter abuse/rate controls
- Transactional approval/idempotency records
- Delegated Shop Pay/UCP or compatible seller payment onboarding
- Fulfillment, tax, shipping-total, refund, and confirmation webhooks
- Privacy policy, terms, PCI scope review, and merchant/payment-provider approval
