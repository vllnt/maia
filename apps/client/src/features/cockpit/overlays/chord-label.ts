const KEY_NAMES = new Map([
  ["arrowdown", "↓"],
  ["arrowup", "↑"],
  ["enter", "Enter"],
  ["escape", "Esc"],
]);

/** `mod+k` reads ⌘K on macOS and Ctrl+K elsewhere. */
export const chordLabel = (chord: string, mac: boolean): string =>
  chord
    .split("+")
    .map((part) => {
      if (part === "mod") return mac ? "⌘" : "Ctrl";
      if (part === "shift") return "Shift";
      if (part === "alt") return mac ? "⌥" : "Alt";
      return KEY_NAMES.get(part) ?? part.toUpperCase();
    })
    .join(mac ? "" : "+");
