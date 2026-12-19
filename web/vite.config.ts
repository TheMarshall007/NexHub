import { fileURLToPath } from "node:url";
import path from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const root = path.dirname(fileURLToPath(import.meta.url));
const apiTarget = process.env.NEXHOST_WEB_API_TARGET ?? "http://127.0.0.1:3210";

export default defineConfig({
  root,
  plugins: [react(), tailwindcss()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy: { "/api": { target: apiTarget, changeOrigin: true } },
  },
  build: { outDir: path.join(root, "dist"), emptyOutDir: true },
});
