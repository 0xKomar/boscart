import { NextResponse } from "next/server";
import { getAccount, snapshot } from "@/lib/account-store";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { createServerSupabase, supabaseConfigured } from "@/lib/supabase/server";

export async function POST(request: Request) {
  if (!supabaseConfigured()) {
    return NextResponse.json({ error: "Authentication is not configured" }, { status: 503 });
  }
  const body = (await request.json().catch(() => ({}))) as { email?: string; password?: string };
  const email = String(body.email ?? "").trim().toLowerCase();
  const password = String(body.password ?? "");
  if (!/^\S+@\S+\.\S+$/.test(email)) return NextResponse.json({ error: "Enter a valid email address" }, { status: 400 });
  if (password.length < 8) return NextResponse.json({ error: "Password must be at least 8 characters" }, { status: 400 });

  // Create a confirmed user with the admin key so there is no email step, then
  // sign in through the cookie-bound server client to open the session.
  const admin = createAdminSupabase();
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (created.error) {
    const message = /already/i.test(created.error.message)
      ? "An account with this email already exists. Sign in instead."
      : created.error.message;
    return NextResponse.json({ error: message }, { status: 400 });
  }

  const supabase = await createServerSupabase();
  const signIn = await supabase.auth.signInWithPassword({ email, password });
  if (signIn.error) return NextResponse.json({ error: signIn.error.message }, { status: 400 });

  const account = await getAccount();
  return NextResponse.json({ account: snapshot(account) });
}
