import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import {
  createProfileAvatarHandler,
  PROFILE_AVATAR_BUCKET,
} from "../_shared/profile-avatar-policy.js";
import { enforceEdgeFunctionQuota } from "../_shared/quota.ts";
import { authenticateSupabaseUser } from "../_shared/revenuecat.ts";

// A member's own profile picture: view, upload/replace and remove. Free for
// every signed-in (non-anonymous) member. The private profile-pictures bucket
// has no client policies, so this function and stacks-discovery are the only
// ways in. See supabase/migrations/202611160001_add_stacks_profile_pictures.sql.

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

function bucket() {
  if (!adminSupabase) throw new Error("Missing Supabase service configuration.");
  return adminSupabase.storage.from(PROFILE_AVATAR_BUCKET);
}

const handler = createProfileAvatarHandler({
  authenticate: (authHeader: string | null) =>
    authenticateSupabaseUser({ adminSupabase, authHeader }),
  enforceQuota: (policyKey: string, userId: string) =>
    enforceEdgeFunctionQuota({ adminSupabase, policyKey, userId }),
  callRpc: async (functionName: string, args: Record<string, unknown>) => {
    if (!adminSupabase) throw new Error("Missing Supabase service configuration.");
    const { data, error } = await adminSupabase.rpc(functionName, args);
    if (error) throw error;
    return data;
  },
  storage: {
    upload: async (path: string, bytes: Uint8Array) => {
      const { error } = await bucket().upload(path, bytes, {
        contentType: "image/jpeg",
        cacheControl: "300",
        upsert: false,
      });
      if (error) throw error;
    },
    remove: async (paths: string[]) => {
      const { error } = await bucket().remove(paths);
      if (error) throw error;
    },
    list: async (folder: string) => {
      const { data, error } = await bucket().list(folder, { limit: 100 });
      if (error) throw error;
      return data ?? [];
    },
    createSignedUrl: async (path: string, expiresIn: number) => {
      const { data, error } = await bucket().createSignedUrl(path, expiresIn);
      if (error) throw error;
      return data?.signedUrl ?? null;
    },
  },
  createObjectId: () => crypto.randomUUID(),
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
