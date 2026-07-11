import { NextResponse } from "next/server";
import { getAccount, snapshot } from "@/lib/account-store";
import { createServerSupabase, supabaseConfigured } from "@/lib/supabase/server";

export async function POST(request: Request) {
  if (!supabaseConfigured()) {
    return NextResponse.json({ error: "Authentication is not configured" }, { status: 503 });
  }
  const body = (await request.json().catch(() => ({}))) as { email?: string; password?: string };
  const email = String(body.email ?? "").trim().toLowerCase();
  const password = String(body.password ?? "");
  if (!email || !password) return NextResponse.json({ error: "Enter your email and password" }, { status: 400 });

  const supabase = await createServerSupabase();
  const signIn = await supabase.auth.signInWithPassword({ email, password });
  if (signIn.error) {
    return NextResponse.json({ error: "Incorrect email or password" }, { status: 401 });
  }
  const account = await getAccount();
  return NextResponse.json({ account: snapshot(account) });
}
