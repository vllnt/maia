import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import vllntPreset from "@vllnt/ui/tailwind-preset";
import type { Config } from "tailwindcss";

const vllntUiDistribution = dirname(
  fileURLToPath(import.meta.resolve("@vllnt/ui")),
);

const config = {
  content: [
    join(vllntUiDistribution, "**/*.js"),
    "./app/**/*.{mdx,ts,tsx}",
    "./components/**/*.{ts,tsx}",
    "./content/**/*.{md,mdx}",
    "./mdx-components.tsx",
  ],
  darkMode: "media",
  presets: [vllntPreset],
  theme: {
    extend: {
      fontFamily: {
        display: [
          "var(--font-display)",
          "ui-sans-serif",
          "system-ui",
          "sans-serif",
        ],
        sans: ["var(--font-sans)", "ui-sans-serif", "system-ui", "sans-serif"],
      },
    },
  },
} satisfies Config;

export default config;
