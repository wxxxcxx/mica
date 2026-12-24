# Web panel ships embedded in a single binary

The `mica` binary embeds the React + TypeScript SPA (Vite static build) via `rust-embed` and serves it alongside the JSON API from an axum server on localhost. This gives users one executable with no separate frontend deployment or Node runtime, at the cost of rebuilding the binary whenever the web assets change and coupling frontend releases to CLI releases.
