import { createRootRoute } from "@tanstack/react-router";
import App from "@/App";

// Transitional root route for the TanStack Router migration: it renders the
// existing App shell unchanged, so routing behavior stays exactly as before
// while the file routes below are only a skeleton. The next batch replaces
// this with the application layout plus an Outlet for the page routes.
function RootRouteComponent() {
  return <App />;
}

export const Route = createRootRoute({
  component: RootRouteComponent,
});
