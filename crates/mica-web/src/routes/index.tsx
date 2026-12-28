import { createFileRoute } from "@tanstack/react-router";
import { HomeView } from "@/pages/HomeView";

export const Route = createFileRoute("/")({
  component: HomeView,
});
