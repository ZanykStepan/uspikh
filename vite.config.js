import { defineConfig } from "vite";

const target = process.env.VITE_API_TARGET || "http://127.0.0.1:4000";

export default defineConfig({
  esbuild: { jsx: "automatic" },
  server: { proxy: { "/api": { target, changeOrigin: false } } },
});
