import * as Crypto from "expo-crypto";
import { useAccountAccessStore } from "@/features/subscriptions/accountAccessStore";
import { fillMissingStackScores } from "@/features/stacks/stackEvidenceScores";
import { normalizePublicStackItems } from "@/features/stacks/stackPolicy";
import { invokeAccountFunction } from "@src/lib/invokeAccountFunction";

// Every call goes through the stacks-discovery Edge Function, which checks the
// session, the viewer's tier and the monthly Stack-view allowance
// server-side. Results are only kept in screen state: other members' profiles
// and Stacks are never persisted on this device.
const STACKS_DISCOVERY_FUNCTION = "stacks-discovery";

async function callStacksDiscovery(body, { signal } = {}) {
  return invokeAccountFunction(STACKS_DISCOVERY_FUNCTION, body, {
    fallbackMessage: "Discover People is unavailable.",
    signal,
  });
}

async function normalizeProfile(profile) {
  if (!profile) return null;
  return {
    publicId: profile.publicId,
    username: profile.username,
    isSelf: profile.isSelf === true,
    avatarUrl: typeof profile.avatarUrl === "string" ? profile.avatarUrl : null,
    stack: profile.stack
      ? {
          items: await fillMissingStackScores(
            normalizePublicStackItems(profile.stack.items)
          ),
        }
      : null,
  };
}

// One viewing session = one opening of one member's Stack screen.
export function createStackViewSessionId() {
  return Crypto.randomUUID();
}

export async function searchPeople(query, { signal } = {}) {
  const data = await callStacksDiscovery({ action: "search", query }, { signal });
  return Array.isArray(data.results) ? data.results : [];
}

// Who the member is and whether they share a Stack, without its contents.
// Free and never counted. Returns null for private, blocked and missing
// profiles alike.
export async function fetchPublicProfilePreview(publicId, { signal } = {}) {
  const data = await callStacksDiscovery(
    { action: "preview", publicId },
    { signal }
  );
  const preview = data.preview ?? null;
  if (!preview) return null;
  return {
    publicId: preview.publicId,
    username: preview.username,
    isSelf: preview.isSelf === true,
    avatarUrl: typeof preview.avatarUrl === "string" ? preview.avatarUrl : null,
    hasPublicStack: preview.hasPublicStack === true,
    stackItemCount: Number.isFinite(preview.stackItemCount) ? preview.stackItemCount : 0,
  };
}

// Opens the member's full Stack within a viewing session. A free member's
// first opening in a month uses their Stack view; refreshing within the same
// session doesn't. Resolves to { status: "ok" | "empty" | "unavailable",
// profile, charged }; throws stack_view_quota_exceeded (with error.body.preview)
// or stack_view_session_closed.
export async function viewPublicStack(publicId, sessionId, { signal } = {}) {
  try {
    const data = await callStacksDiscovery(
      { action: "view_stack", publicId, sessionId },
      { signal }
    );
    if (data.usage) {
      useAccountAccessStore.getState().applyUsage("stack_view", data.usage);
    }
    return {
      status: data.status ?? "unavailable",
      charged: data.charged === true,
      profile: await normalizeProfile(data.profile),
    };
  } catch (error) {
    if (error?.code === "stack_view_quota_exceeded") {
      useAccountAccessStore.getState().applyUsage("stack_view", error.body?.usage);
    }
    throw error;
  }
}

// Ends the viewing session when the member leaves the Stack. Best effort.
export function endPublicStackView(sessionId) {
  if (!sessionId) return Promise.resolve();
  return callStacksDiscovery({ action: "end_view", sessionId }).catch(() => {});
}

export async function reportPublicProfile(publicId, { reason, details }) {
  const data = await callStacksDiscovery({
    action: "report",
    publicId,
    reason,
    details: details || null,
  });
  return data.status ?? "unavailable";
}

export async function blockPublicProfile(publicId) {
  const data = await callStacksDiscovery({ action: "block", publicId });
  return data.status ?? "unavailable";
}

export async function unblockPublicProfile(publicId) {
  const data = await callStacksDiscovery({ action: "unblock", publicId });
  return data.status ?? "unavailable";
}

export async function listBlockedProfiles() {
  const data = await callStacksDiscovery({ action: "list_blocks" });
  return Array.isArray(data.blocks) ? data.blocks : [];
}
