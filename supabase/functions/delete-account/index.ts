import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { createAccountDeletionHandler } from "../_shared/account-deletion-policy.js";
import { PROFILE_AVATAR_BUCKET } from "../_shared/profile-avatar-policy.js";

// Permanently deletes the signed-in member's account. The order of the steps,
// and why a failure can't leave a half-deleted account, is described in
// _shared/account-deletion-policy.js.

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

const supabaseUrl = Deno.env.get("SUPABASE_URL");
const supabaseServiceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

if (!supabaseUrl || !supabaseServiceRoleKey) {
  throw new Error("Missing Supabase function environment configuration.");
}

const adminSupabase = createClient(supabaseUrl, supabaseServiceRoleKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const avatarBucket = adminSupabase.storage.from(PROFILE_AVATAR_BUCKET);

Deno.serve(createAccountDeletionHandler({
  getUser: async (token: string) => {
    const { data, error } = await adminSupabase.auth.getUser(token);
    return { user: data?.user ?? null, error };
  },
  getAvatarState: async (userId: string) => {
    const { data, error } = await adminSupabase
      .rpc("stacks_profile_avatar_state", { p_user: userId });
    if (error) throw error;
    return data;
  },
  avatarStorage: {
    list: async (folder: string) => {
      const { data, error } = await avatarBucket.list(folder, { limit: 100 });
      if (error) throw error;
      return data ?? [];
    },
    remove: async (paths: string[]) => {
      const { error } = await avatarBucket.remove(paths);
      if (error) throw error;
    },
  },
  deleteUser: async (userId: string) => {
    const { error } = await adminSupabase.auth.admin.deleteUser(userId);
    return error;
  },
  deleteQuotaRows: async (userId: string) => {
    const { error } = await adminSupabase
      .from("edge_function_quotas")
      .delete()
      .eq("user_id", userId);
    if (error) throw error;
  },
  corsHeaders,
}));
