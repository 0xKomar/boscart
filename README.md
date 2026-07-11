# Parcel — agentic shopping concierge

Parcel is a mock-safe hackathon build of the workflow described in the referenced conversation:

1. Type or speak a shopping request.
2. Normalize product results into comparable offer cards.
3. Pin an offer and select its exact variant.
4. Refresh product/variant data on the server and show a human-readable approval contract.
5. Confirm by button, exact typed phrase, or exact spoken phrase.
6. Hand off to the merchant-hosted checkout.
7. Keep a visible trust trail.

## Run immediately

```bash
npm install
cp .env.example .env.local
npm run dev
```

Open http://localhost:3000. With empty environment variables it uses demo offers, so the interface and approval flow are available without credentials.

## Enable live integrations

### OpenAI voice

1. Create an API key at https://platform.openai.com/api-keys.
2. Put it in `.env.local` as `OPENAI_API_KEY=...`.
3. Keep `OPENAI_REALTIME_MODEL=gpt-realtime-2.1-mini` unless you have a reason to use another Realtime model.
4. Restart `npm run dev`.

The browser receives only a short-lived client secret. The long-lived API key stays on the server. Realtime function tools can search products, pin a visible offer, and approve an already-visible contract when the buyer explicitly says “confirm purchase.” Vague phrases such as “yes” or “sounds good” do not approve.

### Account settings

Account settings store contact, shipping, billing preference, wallet preference, and confirmation preferences in this browser's local storage. Raw card number, CVV, wallet password, OTP, and 3DS data are never collected. This is a local hackathon profile, not a production account system.

### Shopify live discovery

1. Set `SHOPIFY_ENABLE_LIVE=true`.
2. Restart the dev server.

The Global Catalog MCP endpoint is public and called from server routes. No Shopify key is needed. Before approval, Parcel calls `get_product` and falls back to `lookup_catalog` when needed. Client-submitted prices and checkout URLs are ignored.

### Real payment

For a real purchase, use a known Shopify merchant and a low-value item. Parcel opens a verified merchant checkout only after server-side preparation and explicit approval. Approval expires after two minutes and can open checkout once. The buyer completes wallet, card, OTP, 3DS, CAPTCHA, or other merchant challenges on the merchant page. Parcel never accepts or stores payment credentials.

Stripe is not part of this flow. A Stripe secret cannot pay another Shopify merchant and must not be added to this app.

True invisible cross-merchant autopay requires a delegated merchant-compatible credential, such as a Shop Pay token, plus authenticated Shopify Checkout/UCP access. Until that platform onboarding and buyer identity-linking exist, the app clearly stops at secure merchant handoff. It never reports an order or payment as complete merely because the buyer confirmed.

## Verification

With the app running in another terminal:

```bash
npm run typecheck
npm run test:smoke
npm run build
```

The smoke suite checks live search, input validation, fresh variant lookup, tamper rejection, approval sequencing, duplicate-execution protection, and OpenAI Realtime client-secret creation. It never submits payment.

## Current scope

This is a single-session demo. Approval state is in-memory and resets on server restart. Shipping/tax are shown as unknown until merchant checkout when Shopify Catalog does not return them. Before production, move approvals to a transactional database and bind them to authenticated buyer sessions, merchant origin, cart hash, exact total, expiry, and an idempotency key.
