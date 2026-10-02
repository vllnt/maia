/** One hardware key press, already resolved to the platform's `mod` key. */
export type KeyPress = {
  readonly alt: boolean;
  /** Whether a text field had focus when the key went down. */
  readonly editable: boolean;
  /** Control on macOS or Command elsewhere: a modifier no command uses. */
  readonly extraModifier: boolean;
  /** Whether the key went down inside a dialog other than the Work sheet. */
  readonly inDialog: boolean;
  /** Whether a terminal had focus; the terminal keeps every key. */
  readonly inTerminal: boolean;
  readonly key: string;
  readonly mod: boolean;
  /** Whether nothing had focus. */
  readonly nowhere: boolean;
  /** Whether a button, link or other control had focus. */
  readonly onControl: boolean;
  /** Whether a tab list, radio group, slider or scroll area owns the arrows. */
  readonly ownsArrows: boolean;
  readonly shift: boolean;
  /** The keyboard surface around the focus: the Work cockpit or its composer. */
  readonly surface?: "composer" | "work";
};

export type KeyboardPort = {
  readonly available: boolean;
  /** Whether `mod` is Command (macOS) rather than Control, for labels. */
  readonly mac: boolean;
  /** Returns the unsubscribe; the handler returns whether it used the key. */
  readonly subscribe: (handler: (press: KeyPress) => boolean) => () => void;
};

/** The element ID that marks a keyboard surface; the client mounts one of each. */
export const keyboardSurface = (surface: "composer" | "work"): string =>
  `keyboard-surface-${surface}`;
