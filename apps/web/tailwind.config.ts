import preset from "@vllnt/ui/tailwind-preset";
import type { Config } from "tailwindcss";

/**
 * The @vllnt/ui preset supplies the tokens; `app/theme.css` sets their values
 * and the roles the app adds: the sidebar surface, inline code (a pill)
 * and the composer's border. No component names a colour of its own.
 * `.code-pill` (inline code) is a class of `app/theme.css`.
 */
const config: Config = {
  // Tailwind 3 ignores a preset's `content` once a config sets its own, so
  // this list names the compiled components of the UI package too. Tests
  // stay out: a test's escaped regex reads as a class, and the at-rule
  // Tailwind makes of it never closes, so the browser drops every rule
  // after it (the whole of `app/theme.css`).
  content: [
    "./app/**/*.{ts,tsx}",
    "./src/**/*.{ts,tsx}",
    "!./{app,src}/**/*.test.{ts,tsx}",
    "./node_modules/@vllnt/ui/dist/**/*.js",
  ],
  presets: [preset],
  theme: {
    extend: {
      colors: {
        composer: "oklch(var(--composer-border) / <alpha-value>)",
        pill: "oklch(var(--pill) / <alpha-value>)",
        ["pill-border"]: "oklch(var(--pill-border) / <alpha-value>)",
        sidebar: "oklch(var(--sidebar) / <alpha-value>)",
      },
    },
  },
};

export default config;
