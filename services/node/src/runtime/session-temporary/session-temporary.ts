import { createHash } from "node:crypto";
import { basename, dirname, join } from "node:path";

/**
 * The longest socket name Claude Code may bind in a Session's temporary
 * folder. Claude 2.1.302 binds `claude-http-<16 hex>.sock` (the longest seen,
 * 106 bytes in a 30-byte root) and `srt-mux-<pid>-0.sock`; this reference name
 * is one byte longer than the longest observed. Re-measure after a Claude
 * upgrade.
 */
const LONGEST_SANDBOX_SOCKET = `claude-socks-${"0".repeat(16)}.sock`;
/** A Unix socket path holds at most 107 bytes before its closing NUL. */
export const UNIX_SOCKET_PATH_BYTES = 107;

/**
 * The folder that holds every Session's temporary folder, across profiles of
 * one runtime root. A coding worker's sandbox denies it, then re-allows its
 * own Session's folder.
 * @param runtimeDirectory The profile runtime directory.
 * @returns The absolute `ct` folder path.
 */
export const sessionTemporaryRoot = (runtimeDirectory: string): string =>
  join(dirname(runtimeDirectory), "ct");

/**
 * A Session's own temporary folder: `<runtime root>/ct/<profile hash>/<12 hex
 * of the Session ID>`. It sits beside the profile's runtime directory, not
 * inside it, because the Node denies that directory to every worker. The
 * folder is short because a coding Session's Bash sandbox binds Unix sockets
 * in it, and a digest of the Session ID names it so a resume finds it again.
 * @param input.runtimeDirectory The profile runtime directory, `<runtime root>/<profile hash>`.
 * @param input.sessionId The Session whose folder this is.
 * @returns The absolute folder path; the call creates nothing.
 */
export const sessionTemporaryDirectory = (input: {
  readonly runtimeDirectory: string;
  readonly sessionId: string;
}): string =>
  join(
    sessionTemporaryRoot(input.runtimeDirectory),
    basename(input.runtimeDirectory),
    createHash("sha256").update(input.sessionId).digest("hex").slice(0, 12),
  );

/**
 * The byte length of the longest socket path a coding Session binds.
 * @param input The same fields as {@link sessionTemporaryDirectory}.
 * @returns UTF-8 bytes of the full socket path.
 */
export const sandboxSocketBytes = (input: {
  readonly runtimeDirectory: string;
  readonly sessionId: string;
}): number =>
  Buffer.byteLength(
    join(sessionTemporaryDirectory(input), LONGEST_SANDBOX_SOCKET),
  );

/**
 * The profile runtime directory a remote install gives the Node: its unit
 * sets `XDG_RUNTIME_DIR` to `<root>/run`, and the locator adds `maia/<16 hex>`.
 * @param root The install root.
 * @returns A path with the profile hash filled by sixteen zeros, the real length.
 */
export const installedRuntimeDirectory = (root: string): string =>
  `${root}/run/maia/${"0".repeat(16)}`;
