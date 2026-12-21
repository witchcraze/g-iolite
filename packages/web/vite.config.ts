import { defineConfig } from "vite";

export default defineConfig({
  server: {
    host: true,
    port: 5173,
    strictPort: true,
  },
  preview: {
    host: true,
    port: 4173,
    strictPort: true,
  },
  worker: {
    format: "es",
  },
  build: {
    outDir: "dist/app",
    emptyOutDir: true,
    sourcemap: true,
  },
});
