import { defineConfig } from "vite";

/**
 * A static build with relative asset URLs, so the Node can serve it under
 * `/panel/`. Every script and style is an external, content-hashed file: the
 * page carries no inline script, which a `default-src 'self'` policy requires.
 */
export default defineConfig({
  base: "./",
  build: {
    emptyOutDir: true,
    modulePreload: { polyfill: false },
    outDir: "dist",
    target: "es2023",
  },
});
