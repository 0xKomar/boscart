import { createClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const secretKey = process.env.SUPABASE_SECRET_KEY;

// Service-role client (secret key). Server-only. Bypasses RLS and can call the
// Auth admin API to create users and merge profile data into user_metadata.
export function createAdminSupabase() {
  if (!url || !secretKey) throw new Error("Supabase admin is not configured");
  return createClient(url, secretKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}
