import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import pkg from "./package.json" with { type: "json" };

export default defineConfig({
  define: { __MICA_VERSION__: JSON.stringify(pkg.version) },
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
    alias: { "@": new URL("./src", import.meta.url).pathname },
  },
  server: {
    proxy: {
      // changeOrigin must stay false: the Rust server enforces Host/Origin
      // same-origin on writes, and rewriting Host to the backend port makes
      // every mutation fail with 403.
      "/api": { target: "http://127.0.0.1:7717", changeOrigin: false },
    },
  },
  build: { outDir: "dist", emptyOutDir: true },
});
