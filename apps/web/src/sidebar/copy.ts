/** The words `ThemeToggle` needs, in English: the app has no other language yet. */
export const THEME_DICTIONARY = {
  theme: {
    dark: "Dark",
    light: "Light",
    system: "System",
    // The key is the UI package's own spelling, so a computed key keeps it.
    ["toggle_theme"]: "Toggle theme",
  },
} as const;

/** Why "New Session" does nothing yet. */
export const NEW_SESSION_HINT =
  "Starting a Session from the app arrives in a later version.";
