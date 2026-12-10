import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { resolveAccountTier } from "../_shared/access.ts";
import { enforceEdgeFunctionQuota } from "../_shared/quota.ts";
import {
  assertActiveRevenueCatEntitlement,
  authenticateSupabaseUser,
} from "../_shared/revenuecat.ts";
import {
  DISCOVERY_AVATAR_URL_TTL_SECONDS,
  PROFILE_AVATAR_BUCKET,
} from "../_shared/profile-avatar-policy.js";
import { createStacksDiscoveryHandler } from "../_shared/stacks-discovery-policy.js";

// Discovery of other members' public profiles and Stacks (search and
// previews free; full Stacks metered for free members), plus blocking and
// reporting. Cross-user data is only reachable through the
// service-role-only database functions in
// supabase/migrations/202611150002_add_stacks_discovery.sql (profile pictures:
// 202611160001_add_stacks_profile_pictures.sql).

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

const handler = createStacksDiscoveryHandler({
  authenticate: (authHeader: string | null) =>
    authenticateSupabaseUser({ adminSupabase, authHeader }),
  verifyPremium: (userId: string) =>
    assertActiveRevenueCatEntitlement({ userId }),
  resolveTier: (userId: string) =>
    resolveAccountTier({ adminSupabase, userId }),
  enforceQuota: (policyKey: string, userId: string) =>
    enforceEdgeFunctionQuota({ adminSupabase, policyKey, userId }),
  callRpc: async (functionName: string, args: Record<string, unknown>) => {
    if (!adminSupabase) throw new Error("Missing Supabase service configuration.");
    const { data, error } = await adminSupabase.rpc(functionName, args);
    if (error) throw error;
    return data;
  },
  // Short-lived URLs for the private profile-pictures bucket, only for rows the
  // database functions above have just returned.
  signAvatarUrls: async (paths: string[]) => {
    if (!adminSupabase) throw new Error("Missing Supabase service configuration.");
    const { data, error } = await adminSupabase.storage
      .from(PROFILE_AVATAR_BUCKET)
      .createSignedUrls(paths, DISCOVERY_AVATAR_URL_TTL_SECONDS);
    if (error) throw error;
    const urls: Record<string, string> = {};
    for (const entry of data ?? []) {
      if (entry?.path && entry.signedUrl && !entry.error) {
        urls[entry.path] = entry.signedUrl;
      }
    }
    return urls;
  },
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
