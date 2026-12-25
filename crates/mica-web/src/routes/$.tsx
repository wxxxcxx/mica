import { createFileRoute, redirect } from "@tanstack/react-router";

// Unknown paths land on the home page, replacing the unknown entry so
// Back does not return to it.
export const Route = createFileRoute("/$")({
  beforeLoad: () => {
    throw redirect({ to: "/", replace: true });
  },
});
