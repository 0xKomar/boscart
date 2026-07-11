import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

export function supabaseConfigured() {
  return Boolean(url && publishableKey);
}

// Server-side Supabase client bound to the request cookies. Reads the signed-in
// user and, on sign-in/sign-out, writes the auth session cookies.
export async function createServerSupabase() {
  if (!url || !publishableKey) throw new Error("Supabase is not configured");
  const cookieStore = await cookies();
  return createServerClient(url, publishableKey, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          cookiesToSet.forEach(({ name, value, options }) => cookieStore.set(name, value, options));
        } catch {
          // Called from a React Server Component render where cookies are read-only.
          // Route handlers and server actions (where we sign in/out) can still write.
        }
      },
    },
  });
}
