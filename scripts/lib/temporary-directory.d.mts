/** A temporary directory removed on exit, SIGINT and SIGTERM. */
export type TemporaryDirectory = {
  readonly path: string;
  /** Removes the directory now; safe to call twice. */
  readonly remove: () => void;
};

/**
 * Makes a directory named `prefix` plus six random characters and registers
 * its removal on exit, SIGINT and SIGTERM.
 * @param prefix An absolute path prefix, such as `/tmp/maia-web-`.
 * @returns The directory and its removal.
 */
export declare const makeTemporaryDirectory: (
  prefix: string,
) => TemporaryDirectory;
