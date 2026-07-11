import { NextResponse } from "next/server";
import { getAccount, rememberForAccount } from "@/lib/account-store";
import { OfferResolutionError, resolveFreshOffer } from "@/lib/offers";
import { stripeMode, stripeRequest } from "@/lib/stripe";
import type { Offer, SelectedOption } from "@/lib/types";

type StripePaymentIntent = { id: string; status: string; last_payment_error?: { message?: string } };

function explicitPurchaseCommand(value: string) {
  const raw = value.trim().toLowerCase();
  if (raw.includes("?")) return false;
  const normalized = raw.replace(/[^a-z\s]/g, " ").replace(/\s+/g, " ").trim();
  if (!normalized) return false;
  if (/^(how|where|can|could|is|are|does|do|what|why|which|should|would|will)\b/.test(normalized)) return false;
  return /\b(buy|purchase|order|checkout)\b/.test(normalized);
}

export async function POST(request: Request) {
  const account = await getAccount();
  if (!account) return NextResponse.json({ error: "Sign in first", code: "auth_required" }, { status: 401 });
  const body = (await request.json().catch(() => ({}))) as {
    productId?: string;
    variantId?: string;
    source?: Offer["source"];
    selected?: SelectedOption[];
    quantity?: number;
    country?: string;
    command?: string;
    productTitle?: string;
  };
  if (!explicitPurchaseCommand(String(body.command ?? ""))) {
    return NextResponse.json({ error: "Exact purchase command required", code: "confirmation_required" }, { status: 400 });
  }
  if (!account.profile) return NextResponse.json({ error: "Complete account setup first", code: "account_required" }, { status: 409 });
  if (!body.productId) return NextResponse.json({ error: "productId is required" }, { status: 400 });

  // Demo-only: simulate a completed order for ANY merchant (Shopify, Google
  // Shopping, or arbitrary web stores like the ranked online offers). No card is
  // charged and no fulfillment occurs. A connected card is not required so the
  // "buy this one" flow always mocks a successful payment on stage. Gated behind
  // an explicit env flag so the real payment boundary stays enforced by default.
  if (process.env.PARCEL_DEMO_AUTOPAY === "true") {
    const reference = `DEMO-${Math.random().toString(36).slice(2, 12).toUpperCase()}`;
    await rememberForAccount(account.id, { purchase: String(body.productTitle ?? body.productId) }).catch(() => undefined);
    return NextResponse.json({
      status: "completed",
      mode: "demo_simulated",
      orderReference: reference,
    });
  }

  if (!account.payment.connected || !account.stripeCustomerId || !account.stripePaymentMethodId) {
    return NextResponse.json({ error: "Connect a payment method first", code: "payment_required" }, { status: 409 });
  }

  if (
    body.source === "google_shopping" ||
    body.source === "openai_web" ||
    body.productId.startsWith("google-") ||
    body.productId.startsWith("web-")
  ) {
    return NextResponse.json({
      error: "This merchant does not expose delegated autonomous payment. Stripe card tokens cannot be sent to an unrelated merchant.",
      code: "delegated_payment_required",
    }, { status: 409 });
  }

  try {
    const requestedQuantity = Number(body.quantity ?? 1);
    if (!Number.isSafeInteger(requestedQuantity) || requestedQuantity < 1 || requestedQuantity > 5) {
      return NextResponse.json({ error: "Quantity must be a whole number from 1 to 5" }, { status: 400 });
    }
    const quantity = requestedQuantity;
    const { offer } = await resolveFreshOffer({
      productId: body.productId,
      variantId: body.variantId,
      selected: body.selected,
      country: body.country,
    });
    if (offer.availability !== "in_stock") {
      return NextResponse.json({ error: "Product is no longer available", code: "unavailable" }, { status: 409 });
    }

    const testPurchaseAllowed =
      offer.source === "demo" &&
      stripeMode() === "test" &&
      process.env.ENABLE_STRIPE_TEST_PURCHASES === "true";
    if (!testPurchaseAllowed) {
      return NextResponse.json({
        error: "This merchant does not expose delegated autonomous payment. Stripe card tokens cannot be sent to an unrelated merchant.",
        code: "delegated_payment_required",
      }, { status: 409 });
    }
    if (offer.shippingMinor === null) {
      return NextResponse.json({ error: "Final shipping total is unknown", code: "total_incomplete" }, { status: 409 });
    }

    const amount = offer.price.amountMinor * quantity + offer.shippingMinor;
    const params = new URLSearchParams({
      amount: String(amount),
      currency: offer.price.currency.toLowerCase(),
      customer: account.stripeCustomerId,
      payment_method: account.stripePaymentMethodId,
      confirm: "true",
      off_session: "true",
      description: `Parcel test purchase: ${offer.title}`,
      "metadata[parcel_account_id]": account.id,
      "metadata[offer_id]": offer.offerId,
      "metadata[mode]": "test_fulfillment",
    });
    const payment = await stripeRequest<StripePaymentIntent>("/v1/payment_intents", params, {
      idempotencyKey: `parcel-test-${account.id}-${offer.offerId}-${amount}`,
    });
    if (payment.status !== "succeeded") {
      return NextResponse.json({
        error: payment.last_payment_error?.message ?? "Payment requires buyer authentication",
        code: "payment_action_required",
      }, { status: 409 });
    }
    await rememberForAccount(account.id, { purchase: offer.title }).catch(() => undefined);
    return NextResponse.json({
      status: "completed",
      mode: "stripe_test",
      orderReference: `TEST-${payment.id.slice(-10).toUpperCase()}`,
      paymentIntentId: payment.id,
      amount,
      currency: offer.price.currency,
    });
  } catch (error) {
    const status = error instanceof OfferResolutionError ? error.status : 500;
    return NextResponse.json({ error: error instanceof Error ? error.message : "Purchase failed" }, { status });
  }
}
