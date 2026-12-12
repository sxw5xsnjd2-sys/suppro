import { Stack } from "expo-router";
import { appTheme } from "@/theme";
import { tapTimingTransitionListeners } from "@src/lib/tapTiming";

export default function ModalsLayout() {
  return (
    <Stack
      screenListeners={tapTimingTransitionListeners}
      screenOptions={{
        headerShown: false,
        presentation: "modal",
        contentStyle: { backgroundColor: appTheme.screen.background },
      }}
    >
      <Stack.Screen name="modal/supplement" options={{ presentation: "card" }} />
      <Stack.Screen name="modal/ai-chat" options={{ presentation: "card" }} />
    </Stack>
  );
}
