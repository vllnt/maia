/** One hardware key press, already resolved to the platform's `mod` key. */
export type KeyPress = {
  readonly alt: boolean;
  /** Whether a text field had focus when the key went down. */
  readonly editable: boolean;
  /** Whether the key went down inside an open dialog. */
  readonly inDialog: boolean;
  readonly key: string;
  readonly mod: boolean;
  /** Whether a button, link or other control had focus. */
  readonly onControl: boolean;
  readonly shift: boolean;
};

export type KeyboardPort = {
  readonly available: boolean;
  /** Whether `mod` is Command (macOS) rather than Control, for labels. */
  readonly mac: boolean;
  /** Returns the unsubscribe; the handler returns whether it used the key. */
  readonly subscribe: (handler: (press: KeyPress) => boolean) => () => void;
};
