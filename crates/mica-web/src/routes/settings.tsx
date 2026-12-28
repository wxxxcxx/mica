import { createFileRoute } from "@tanstack/react-router";
import { SettingsView } from "@/pages/SettingsView";

export const Route = createFileRoute("/settings")({
  component: SettingsView,
});
