import { NextResponse } from "next/server";
import { getAccount, snapshot, updateAccountProfile } from "@/lib/account-store";
import type { BuyerProfile } from "@/lib/types";

function cleanProfile(value: Partial<BuyerProfile>): BuyerProfile {
  const profile: BuyerProfile = {
    fullName: String(value.fullName ?? "").trim(),
    email: String(value.email ?? "").trim().toLowerCase(),
    phone: String(value.phone ?? "").trim(),
    addressLine1: String(value.addressLine1 ?? "").trim(),
    addressLine2: String(value.addressLine2 ?? "").trim(),
    city: String(value.city ?? "").trim(),
    postalCode: String(value.postalCode ?? "").trim(),
    country: String(value.country ?? "PL").trim().toUpperCase(),
  };
  if (!profile.fullName || !profile.email || !profile.addressLine1 || !profile.city || !profile.postalCode) {
    throw new Error("Name, email, address, city, and postal code are required");
  }
  if (!/^\S+@\S+\.\S+$/.test(profile.email)) throw new Error("Enter a valid email address");
  if (!/^[A-Z]{2}$/.test(profile.country)) throw new Error("Country must use a two-letter code");
  return profile;
}

export async function GET() {
  const account = await getAccount();
  return NextResponse.json({ account: account ? snapshot(account) : null });
}

export async function POST(request: Request) {
  const account = await getAccount();
  if (!account) return NextResponse.json({ error: "Sign in first", code: "auth_required" }, { status: 401 });
  try {
    const body = (await request.json().catch(() => ({}))) as { profile?: Partial<BuyerProfile> };
    const updated = await updateAccountProfile(account.id, cleanProfile(body.profile ?? {}));
    return NextResponse.json({ account: snapshot(updated) });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not save account" },
      { status: 400 },
    );
  }
}
