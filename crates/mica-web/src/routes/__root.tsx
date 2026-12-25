import { createRootRoute } from "@tanstack/react-router";
import { AppLayout } from "@/app/layout";

// The root route renders the application layout (sidebar, top bar, right
// panel, modals); the matched page route renders in its Outlet.
export const Route = createRootRoute({
  component: AppLayout,
});
