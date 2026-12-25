import { createFileRoute } from "@tanstack/react-router";

// Placeholder page component; the next batch wires the real settings page here.
function SettingsPage() {
  return null;
}

export const Route = createFileRoute("/settings")({
  component: SettingsPage,
});
