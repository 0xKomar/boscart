import { NextResponse } from "next/server";
import { createServerSupabase, supabaseConfigured } from "@/lib/supabase/server";

export async function POST() {
  if (!supabaseConfigured()) return NextResponse.json({ ok: true });
  const supabase = await createServerSupabase();
  await supabase.auth.signOut();
  return NextResponse.json({ ok: true });
}
