import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createRouter, RouterProvider } from "@tanstack/react-router";
// Single stylesheet entry: Tailwind + @utility definitions +
// retained unlayered globals (tokens/portal/keyframes) in index.css.
import "./index.css";
import { routeTree } from "./routeTree.gen";
import { parseSearchParams, stringifySearchParams } from "./lib/searchParams";

const router = createRouter({
  routeTree,
  // Literal search params: ?q=123 stays ?q=123 instead of the router
  // default's JSON-quoted ?q=%22123%22 (see lib/searchParams).
  stringifySearch: stringifySearchParams,
  parseSearch: parseSearchParams,
  scrollRestoration: true,
  // The application scrolls inside the main content container rather than
  // the window, so scroll restoration and scroll-to-top target it.
  scrollToTopSelectors: [".main-scroll"],
});

// Register the router instance type so route paths, parameters, and search
// parameters are type-checked across the application.
declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);

// PWA: register the offline-shell service worker in production builds.
// Requires a secure context (HTTPS or localhost); silently skipped otherwise.
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  });
}
