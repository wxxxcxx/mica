import path from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";

export default defineConfig({
  plugins: [
    // The router plugin must run before the React plugin so it can generate
    // the route tree and transform the file routes first. Code splitting is
    // explicitly off: the built assets are embedded into the Rust binary and
    // served as a PWA offline shell, so route chunks must not be loaded
    // dynamically at runtime.
    tanstackRouter({ target: "react", autoCodeSplitting: false }),
    react(),
    tailwindcss(),
  ],
  resolve: {
    alias: { "@": path.resolve(__dirname, "./src") },
  },
  server: {
    proxy: { "/api": "http://127.0.0.1:7717" },
  },
  build: { outDir: "dist", emptyOutDir: true },
});
