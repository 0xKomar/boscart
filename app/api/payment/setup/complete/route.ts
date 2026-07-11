import { NextResponse } from "next/server";
import { getAccount, setStripePayment } from "@/lib/account-store";
import { stripeMode, stripeRequest } from "@/lib/stripe";

type StripeSession = {
  status: string;
  customer: string | { id: string } | null;
  setup_intent: string | { id: string } | null;
  metadata?: Record<string, string>;
};
type StripeSetupIntent = { status: string; payment_method: string | { id: string } | null };
type StripePaymentMethod = {
  id: string;
  type: string;
  card?: { brand?: string; last4?: string; funding?: string };
};

function objectId(value: string | { id: string } | null) {
  return typeof value === "string" ? value : value?.id ?? "";
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const sessionId = url.searchParams.get("session_id") ?? "";
  const account = await getAccount();
  if (!account) return NextResponse.redirect(`${url.origin}/?payment=failed`);
  if (!sessionId.startsWith("cs_")) return NextResponse.redirect(`${url.origin}/?payment=failed`);

  try {
    const session = await stripeRequest<StripeSession>(`/v1/checkout/sessions/${encodeURIComponent(sessionId)}`);
    if (session.status !== "complete" || session.metadata?.parcel_account_id !== account.id) {
      throw new Error("Card setup session does not match this account");
    }
    const setupIntentId = objectId(session.setup_intent);
    const customerId = objectId(session.customer);
    const setupIntent = await stripeRequest<StripeSetupIntent>(`/v1/setup_intents/${encodeURIComponent(setupIntentId)}`);
    if (setupIntent.status !== "succeeded") throw new Error("Card setup is incomplete");
    const paymentMethodId = objectId(setupIntent.payment_method);
    const paymentMethod = await stripeRequest<StripePaymentMethod>(`/v1/payment_methods/${encodeURIComponent(paymentMethodId)}`);
    if (paymentMethod.type !== "card") throw new Error("Connected payment method is not a card");
    await setStripePayment({
      accountId: account.id,
      customerId,
      paymentMethodId: paymentMethod.id,
      brand: paymentMethod.card?.brand,
      last4: paymentMethod.card?.last4,
      funding: paymentMethod.card?.funding,
      mode: stripeMode() ?? "test",
    });
    return NextResponse.redirect(`${url.origin}/?payment=connected`);
  } catch (error) {
    console.error("Stripe setup completion failed", error instanceof Error ? error.message : error);
    return NextResponse.redirect(`${url.origin}/?payment=failed`);
  }
}
