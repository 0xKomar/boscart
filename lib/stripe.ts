type StripeErrorPayload = { error?: { message?: string; code?: string } };

export function stripeSecret() {
  return process.env.STRIPE_SECRET_KEY ?? process.env.STRIPE_API_KEY ?? "";
}

export function stripeConfigured() {
  return stripeSecret().startsWith("sk_test_") || (
    stripeSecret().startsWith("sk_live_") && process.env.ALLOW_STRIPE_LIVE_SETUP === "true"
  );
}

export function stripeMode(): "test" | "live" | null {
  if (stripeSecret().startsWith("sk_test_")) return "test";
  if (stripeSecret().startsWith("sk_live_")) return "live";
  return null;
}

export async function stripeRequest<T>(
  path: string,
  params?: URLSearchParams,
  options?: { method?: "GET" | "POST"; idempotencyKey?: string },
) {
  const secret = stripeSecret();
  if (!secret) throw new Error("Stripe is not configured");
  const method = options?.method ?? (params ? "POST" : "GET");
  const response = await fetch(`https://api.stripe.com${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${secret}`,
      ...(params ? { "content-type": "application/x-www-form-urlencoded" } : {}),
      ...(options?.idempotencyKey ? { "idempotency-key": options.idempotencyKey } : {}),
    },
    body: params?.toString(),
    cache: "no-store",
  });
  const payload = (await response.json()) as T & StripeErrorPayload;
  if (!response.ok || payload.error) {
    throw new Error(payload.error?.message ?? `Stripe request failed (${response.status})`);
  }
  return payload;
}
