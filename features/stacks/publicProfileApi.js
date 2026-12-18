import { hasNonAnonymousUser } from "@src/lib/authState";
import { supabase } from "@src/lib/supabase";

const PUBLIC_PROFILES_TABLE = "public_profiles";
const STACKS_TABLE = "stacks";
const PREVIEW_STACK_FUNCTION = "preview_public_stack_items";
const USERNAME_AVAILABLE_FUNCTION = "is_username_available";
// The username is the only public identity; profiles.name is never read here.
const PUBLIC_PROFILE_COLUMNS =
  "user_id, public_id, username, username_changed_at, profile_visibility, stack_visibility, community_terms_accepted_at";

// Writes are tied to the account they were prepared for; if the session has
// switched in the meantime, nothing is sent.
async function assertSignedInAs(accountId) {
  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;

  const user = data?.session?.user ?? null;
  if (!hasNonAnonymousUser(user) || user.id !== accountId) {
    const mismatch = new Error("The signed-in account changed.");
    mismatch.code = "session_mismatch";
    throw mismatch;
  }
}

export async function fetchOwnPublicStackState(accountId) {
  const [profileResult, stackResult] = await Promise.all([
    supabase
      .from(PUBLIC_PROFILES_TABLE)
      .select(PUBLIC_PROFILE_COLUMNS)
      .eq("user_id", accountId)
      .maybeSingle(),
    supabase
      .from(STACKS_TABLE)
      .select("updated_at")
      .eq("user_id", accountId)
      .maybeSingle(),
  ]);

  if (profileResult.error) throw profileResult.error;
  if (stackResult.error) throw stackResult.error;

  return {
    profile: profileResult.data ?? null,
    stackUpdatedAt: stackResult.data?.updated_at ?? null,
  };
}

// true, false, or null when the server didn't answer (asked too often).
// Throws when it can't be reached or doesn't have the check yet. Only ever a
// hint: createPublicProfile is what decides who gets a username.
export async function fetchUsernameAvailability(username) {
  const { data, error } = await supabase.rpc(USERNAME_AVAILABLE_FUNCTION, {
    p_username: username,
  });
  if (error) throw error;
  return typeof data === "boolean" ? data : null;
}

export async function createPublicProfile(accountId, { username }) {
  await assertSignedInAs(accountId);

  const { data, error } = await supabase
    .from(PUBLIC_PROFILES_TABLE)
    .insert({ user_id: accountId, username })
    .select(PUBLIC_PROFILE_COLUMNS)
    .single();

  if (error) throw error;
  return data;
}

export async function updatePublicProfile(accountId, patch) {
  await assertSignedInAs(accountId);

  const { data, error } = await supabase
    .from(PUBLIC_PROFILES_TABLE)
    .update(patch)
    .eq("user_id", accountId)
    .select(PUBLIC_PROFILE_COLUMNS)
    .single();

  if (error) throw error;
  return data;
}

export async function publishStack(accountId, items) {
  await assertSignedInAs(accountId);

  const { data, error } = await supabase
    .from(STACKS_TABLE)
    .upsert({ user_id: accountId, items }, { onConflict: "user_id" })
    .select("updated_at")
    .single();

  if (error) throw error;
  return { updatedAt: data?.updated_at ?? null };
}

export async function previewPublicStack(items) {
  if (!Array.isArray(items) || items.length === 0) return [];

  const { data, error } = await supabase.rpc(PREVIEW_STACK_FUNCTION, {
    p_items: items,
  });

  if (error) throw error;
  return Array.isArray(data) ? data : [];
}
