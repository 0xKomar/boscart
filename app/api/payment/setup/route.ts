import { NextResponse } from "next/server";
import { getAccount, setStripeCustomer } from "@/lib/account-store";
import { stripeConfigured, stripeRequest } from "@/lib/stripe";

type StripeCustomer = { id: string };
type StripeSession = { id: string; url: string | null };

export async function POST(request: Request) {
  const account = await getAccount();
  if (!account) return NextResponse.json({ error: "Sign in first", code: "auth_required" }, { status: 401 });
  if (!stripeConfigured()) {
    return NextResponse.json({ error: "Stripe card setup is not configured" }, { status: 503 });
  }
  if (!account.profile) {
    return NextResponse.json({ error: "Save personal and delivery details first" }, { status: 409 });
  }

  try {
    let customerId = account.stripeCustomerId;
    if (!customerId) {
      const customerParams = new URLSearchParams({
        email: account.profile.email,
        name: account.profile.fullName,
        "metadata[parcel_account_id]": account.id,
      });
      if (account.profile.phone) customerParams.set("phone", account.profile.phone);
      customerParams.set("address[line1]", account.profile.addressLine1);
      if (account.profile.addressLine2) customerParams.set("address[line2]", account.profile.addressLine2);
      customerParams.set("address[city]", account.profile.city);
      customerParams.set("address[postal_code]", account.profile.postalCode);
      customerParams.set("address[country]", account.profile.country);
      const customer = await stripeRequest<StripeCustomer>("/v1/customers", customerParams, {
        idempotencyKey: `parcel-customer-${account.id}`,
      });
      customerId = customer.id;
      await setStripeCustomer(account.id, customerId);
    }

    const origin = new URL(request.url).origin;
    const params = new URLSearchParams({
      mode: "setup",
      customer: customerId,
      "payment_method_types[0]": "card",
      success_url: `${origin}/api/payment/setup/complete?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${origin}/?payment=cancelled`,
      "metadata[parcel_account_id]": account.id,
      "setup_intent_data[metadata][parcel_account_id]": account.id,
    });
    const session = await stripeRequest<StripeSession>("/v1/checkout/sessions", params, {
      idempotencyKey: `parcel-setup-${account.id}-${crypto.randomUUID()}`,
    });
    if (!session.url) throw new Error("Stripe did not return a setup URL");
    return NextResponse.json({ url: session.url });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not start card setup" },
      { status: 502 },
    );
  }
}
