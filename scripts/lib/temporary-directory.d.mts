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

/**
 * A folder for a test Node's root that lies outside `/tmp` on Linux, where
 * Codex's sandbox hides `/tmp` before it mounts Maia's read denials: the
 * first of `RUNNER_TEMP` and `XDG_RUNTIME_DIR` that lies outside `/tmp`,
 * else `~/.cache`. Other platforms keep `/tmp`.
 * @param environment The variables to read; `process.env` by default.
 * @param platform The platform; `process.platform` by default.
 * @returns The folder, made private when Maia makes it.
 */
export declare const nodeRootFolder: (
  environment?: NodeJS.ProcessEnv,
  platform?: NodeJS.Platform,
) => string;
