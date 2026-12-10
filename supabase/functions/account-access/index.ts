import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { createAccountAccessHandler } from "../_shared/account-access-handler.js";
import { buildAccountAccess, resolveAccountTier } from "../_shared/access.ts";
import { enforceEdgeFunctionQuota } from "../_shared/quota.ts";
import { authenticateSupabaseUser } from "../_shared/revenuecat.ts";

// The signed-in member's tier (verified with RevenueCat, briefly cached),
// capabilities and free monthly allowances. The app uses this for responsive
// UI only; every metered or Premium function re-checks on the server.

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const serviceRoleKey = Deno.env.get("INTERNAL_SERVICE_ROLE_KEY") ??
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const adminSupabase = supabaseUrl && serviceRoleKey
  ? createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  : null;

const handler = createAccountAccessHandler({
  authenticate: (authHeader: string | null) =>
    authenticateSupabaseUser({ adminSupabase, authHeader }),
  enforceQuota: (userId: string) =>
    enforceEdgeFunctionQuota({
      adminSupabase,
      policyKey: "account-access",
      userId,
    }),
  resolveTier: (userId: string, { forceRefresh }: { forceRefresh: boolean }) =>
    resolveAccountTier({ adminSupabase, userId, forceRefresh }),
  buildAccess: (userId: string, tier: "premium" | "free") =>
    buildAccountAccess(adminSupabase, { userId, tier }),
  corsHeaders,
});

Deno.serve((req) => {
  if (!adminSupabase && req.method !== "OPTIONS") {
    return new Response(
      JSON.stringify({ error: "Missing Supabase service configuration." }),
      {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      },
    );
  }
  return handler(req);
});
