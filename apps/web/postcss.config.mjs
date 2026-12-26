/** Tailwind 3 runs as a PostCSS plugin; Next adds the vendor prefixes itself. */
export default {
  plugins: { tailwindcss: { config: "./config/tailwind.config.ts" } },
};
