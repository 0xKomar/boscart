import type { User } from "@supabase/supabase-js";
import type { AccountSnapshot, BuyerProfile, PaymentSummary } from "./types";
import { stripeConfigured, stripeMode } from "./stripe";
import { createAdminSupabase } from "./supabase/admin";
import { createServerSupabase } from "./supabase/server";

// Profile, Stripe ids, and payment summary are persisted in Supabase Auth
// user_metadata, so login and onboarding survive restarts without a custom
// table. The signed-in Supabase user id replaces the old cookie account id.
export type AccountRecord = {
  id: string;
  email: string;
  profile: BuyerProfile | null;
  stripeCustomerId?: string;
  stripePaymentMethodId?: string;
  payment: PaymentSummary;
};

type AccountMeta = {
  profile?: BuyerProfile | null;
  stripeCustomerId?: string;
  stripePaymentMethodId?: string;
  payment?: PaymentSummary;
};

function emptyPayment(): PaymentSummary {
  return { connected: false, provider: "none" };
}

function toAccount(user: User): AccountRecord {
  const meta = (user.user_metadata ?? {}) as AccountMeta;
  return {
    id: user.id,
    email: user.email ?? meta.profile?.email ?? "",
    profile: meta.profile ?? null,
    stripeCustomerId: meta.stripeCustomerId,
    stripePaymentMethodId: meta.stripePaymentMethodId,
    payment: meta.payment ?? emptyPayment(),
  };
}

// Returns the signed-in account, or null when no valid Supabase session exists.
export async function getAccount(): Promise<AccountRecord | null> {
  const supabase = await createServerSupabase();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return user ? toAccount(user) : null;
}

async function patchMeta(userId: string, patch: AccountMeta): Promise<AccountRecord> {
  const admin = createAdminSupabase();
  const current = await admin.auth.admin.getUserById(userId);
  if (current.error || !current.data.user) throw new Error("Account session not found");
  const merged = { ...(current.data.user.user_metadata ?? {}), ...patch };
  const updated = await admin.auth.admin.updateUserById(userId, { user_metadata: merged });
  if (updated.error || !updated.data.user) throw new Error(updated.error?.message ?? "Could not save account");
  return toAccount(updated.data.user);
}

export function updateAccountProfile(accountId: string, profile: BuyerProfile) {
  return patchMeta(accountId, { profile });
}

export function setStripeCustomer(accountId: string, stripeCustomerId: string) {
  return patchMeta(accountId, { stripeCustomerId });
}

export function setStripePayment(input: {
  accountId: string;
  customerId: string;
  paymentMethodId: string;
  brand?: string;
  last4?: string;
  funding?: string;
  mode: "test" | "live";
}) {
  return patchMeta(input.accountId, {
    stripeCustomerId: input.customerId,
    stripePaymentMethodId: input.paymentMethodId,
    payment: {
      connected: true,
      provider: "stripe",
      brand: input.brand,
      last4: input.last4,
      funding: input.funding,
      mode: input.mode,
    },
  });
}

export function snapshot(account: AccountRecord | null): AccountSnapshot {
  const testMode = stripeMode() === "test";
  return {
    profile: account?.profile ?? null,
    payment: account?.payment ?? emptyPayment(),
    capabilities: {
      stripeSetup: stripeConfigured(),
      stripeMode: stripeMode() ?? "none",
      autonomousTestPurchase: Boolean(testMode && process.env.ENABLE_STRIPE_TEST_PURCHASES === "true"),
      delegatedCheckout: false,
      googleShopping: Boolean(process.env.SERPAPI_API_KEY),
      onlineSearch: Boolean(process.env.OPENAI_API_KEY),
    },
  };
}
