import { sectionOf } from "../navigation";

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

/** Why a row of the sidebar does nothing yet. */
export const LATER_VERSION_HINT = "Arrives in a later version.";

/** What the inspector says in each section until a person selects a Session. */
export const INSPECTOR_EMPTY = "Select a Session";

/** The sections of the inspector, in order. */
export const INSPECTOR_SECTIONS: readonly string[] = [
  "worktree / branch / base ref",
  "held tasks",
  "goal state",
  "lifecycle",
];

/** The actions of the top bar's overflow menu; each waits for the Sessions slice. */
export const SESSION_ACTIONS: readonly string[] = ["Stop", "Rename", "Archive"];

/** What the composer's field says until a later version lets a person reply. */
export const REPLY_PLACEHOLDER = "Reply…";

/** Why the composer is off. */
export const REPLY_HINT = "Replying to a Session arrives in a later version.";

/** The name of the page a path shows: its place in the app, else the app. */
export const pageTitle = (pathname: string): string =>
  sectionOf(pathname)?.title ?? "Maia";
