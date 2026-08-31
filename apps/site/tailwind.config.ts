import vllntPreset from "@vllnt/ui/tailwind-preset";
import type { Config } from "tailwindcss";

const config = {
  content: [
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
