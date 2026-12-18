import React from "react";
import PrivacySettingsScreen from "@/features/privacy/PrivacySettingsScreen";

// Profile -> Settings -> Privacy (and "Open Privacy Settings" from a feature
// that needs a privacy permission).
export default function PrivacySettingsRoute() {
  return <PrivacySettingsScreen />;
}
