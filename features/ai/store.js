import { create } from "zustand";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { persist } from "zustand/middleware";
import { MEMBER_CHAT_STORAGE_KEY } from "@src/lib/localDataCleanup";
let activeAccountId;
const makeId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
const isPlainObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const sanitizeChatStoreValue = (parsed) => {
    if (!isPlainObject(parsed) || !isPlainObject(parsed.state))
        return null;
    const state = {
        ownerAccountId: typeof parsed.state.ownerAccountId === "string" ? parsed.state.ownerAccountId : null,
        messages: Array.isArray(parsed.state.messages)
            ? parsed.state.messages.filter(isPlainObject)
            : [],
        status: "idle",
    };
    const value = { state };
    if (typeof parsed.version === "number") {
        value.version = parsed.version;
    }
    return value;
};
const safeChatStorage = {
    getItem: async (key) => {
        try {
            const raw = await AsyncStorage.getItem(key);
            if (!raw)
                return null;
            return sanitizeChatStoreValue(JSON.parse(raw));
        }
        catch {
            return null;
        }
    },
    setItem: async (key, value) => {
        await AsyncStorage.setItem(key, JSON.stringify(value));
    },
    removeItem: async (key) => {
        await AsyncStorage.removeItem(key);
    },
};
export const useChatStore = create()(persist((set) => ({
    messages: [],
    ownerAccountId: null,
    status: "idle",
    error: undefined,
    resetStore: () => set({ ownerAccountId: null, messages: [], status: "idle", error: undefined }),
    addMessage: (msg) => set((state) => ({
        messages: [
            ...(Array.isArray(state.messages) ? state.messages : []),
            {
                id: makeId(),
                role: msg.role,
                content: msg.content,
                createdAt: new Date().toISOString(),
            },
        ],
    })),
    setStatus: (status, error) => set({ status, error }),
    clearMessages: () => set({ messages: [], status: "idle", error: undefined }),
}), {
    name: MEMBER_CHAT_STORAGE_KEY,
    merge: (saved, current) => {
        if (saved?.ownerAccountId && (activeAccountId === undefined || saved.ownerAccountId === activeAccountId)) {
            return { ...current, ...saved, status: "idle" };
        }
        return { ...current, ownerAccountId: activeAccountId ?? null, messages: [], status: "idle" };
    },
    storage: safeChatStorage,
    // Persist messages + status; omit transient error if you prefer
    partialize: (state) => ({
        ownerAccountId: state.ownerAccountId,
        messages: state.messages,
        status: state.status,
    }),
}));

export function syncChatAccount(accountId) {
    activeAccountId = accountId || null;
    // An in-flight hydration uses the latest account in merge above.
    if (useChatStore.persist.hasHydrated() && useChatStore.getState().ownerAccountId !== activeAccountId) {
        useChatStore.setState({ ownerAccountId: activeAccountId, messages: [], status: "idle", error: undefined });
    }
}
