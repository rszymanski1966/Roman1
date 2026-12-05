declare namespace App {
  interface Locals {
    user: import("@supabase/supabase-js").User | null;
    // The request's client, created by the middleware (src/lib/supabase.ts authenticateRequest); null without
    // SUPABASE_URL/SUPABASE_KEY and on the render of 500.astro.
    supabase: import("@supabase/supabase-js").SupabaseClient | null;
  }
}
