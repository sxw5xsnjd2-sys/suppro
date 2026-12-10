import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { resolveAccountTier } from "../_shared/access.ts";
import {
  createPremiumContentHandler,
  PREMIUM_CONTENT_ACTIONS,
} from "../_shared/premium-content-handler.js";
import { enforceEdgeFunctionQuota } from "../_shared/quota.ts";
import { authenticateSupabaseUser } from "../_shared/revenuecat.ts";

// Premium-only evidence and rankings. The app's anon/authenticated roles
// cannot read supplements.evidence, supplement_benefits or
// get_product_benefit_rankings(); this function reads them with the service
// role after verifying the caller's entitlement.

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

const LISTED_STATUSES = ["approved", "pending"];

async function unwrap(query: PromiseLike<{ data: unknown; error: any }>) {
  const { data, error } = await query;
  if (error) throw error;
  return data;
}

function runQuery(action: string, params: Record<string, any>) {
  if (!adminSupabase) throw new Error("Missing Supabase service configuration.");
  switch (action) {
    case PREMIUM_CONTENT_ACTIONS.RANKING_BENEFITS:
      return unwrap(
        adminSupabase
          .from("supplements")
          .select("supplement_benefits(label, icon)")
          .in("status", LISTED_STATUSES),
      );
    case PREMIUM_CONTENT_ACTIONS.BENEFIT_RANKING:
      return unwrap(
        adminSupabase
          .from("supplements")
          .select(
            "id, name, status, evidence_score, supplement_benefits!inner(id, supplement_name, label, icon, score, ranking_reason)",
          )
          .in("status", LISTED_STATUSES)
          .eq("supplement_benefits.label", params.benefitLabel),
      );
    case PREMIUM_CONTENT_ACTIONS.PRODUCT_BENEFIT_RANKINGS:
      return unwrap(
        adminSupabase.rpc("get_product_benefit_rankings", params.args),
      );
    case PREMIUM_CONTENT_ACTIONS.SUPPLEMENT_EVIDENCE:
      return unwrap(
        adminSupabase
          .from("supplements")
          .select("id, evidence, supplement_benefits(*)")
          .in("id", params.supplementIds),
      );
    case PREMIUM_CONTENT_ACTIONS.BENEFIT_LABEL_SCORES:
      return unwrap(
        adminSupabase
          .from("supplement_benefits")
          .select("id, label, score, icon")
          .in("label", params.labels),
      );
    case PREMIUM_CONTENT_ACTIONS.EVIDENCE_CATALOG:
      return unwrap(
        adminSupabase
          .from("supplements")
          .select(
            "id, name, status, evidence_score, supplement_benefits(label, supplement_name, score, icon)",
          )
          .in("status", LISTED_STATUSES)
          .limit(500),
      );
    default:
      throw new Error("Unknown action.");
  }
}

const handler = createPremiumContentHandler({
  authenticate: (authHeader: string | null) =>
    authenticateSupabaseUser({ adminSupabase, authHeader }),
  enforceQuota: (userId: string) =>
    enforceEdgeFunctionQuota({
      adminSupabase,
      policyKey: "premium-content",
      userId,
    }),
  resolveTier: (userId: string) =>
    resolveAccountTier({ adminSupabase, userId }),
  runQuery,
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
