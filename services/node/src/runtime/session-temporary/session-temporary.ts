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
 * Where the short fallback root lives: one 0700 folder per user directly in
 * `/tmp`, sticky on every Unix, so no other user can rename or remove a
 * folder we own. The launch refuses a link or another user's folder.
 */
const SHORT_PARENT = "/tmp";

/** Who owns the fallback folder: a user ID, or `none` for no Unix user, which keeps the root beside the runtime folder. */
type Owner = "none" | number;

/** The user the Node runs as, which names the fallback folder; `none` on Windows. */
const currentOwner = (): Owner => process.getuid?.() ?? "none";

const digest = (text: string, length: number): string =>
  createHash("sha256").update(text).digest("hex").slice(0, length);

/** The folder below the root: `<profile hash>/<12 hex of the Session ID>`. */
const sessionPart = (input: {
  readonly runtimeDirectory: string;
  readonly sessionId: string;
}): string =>
  join(basename(input.runtimeDirectory), digest(input.sessionId, 12));

const socketBytesUnder = (
  root: string,
  input: { readonly runtimeDirectory: string; readonly sessionId: string },
): number =>
  Buffer.byteLength(join(root, sessionPart(input), LONGEST_SANDBOX_SOCKET));

/** The short per-user folder the fallback root lives in: `/tmp/maia-<uid>`. */
export const shortTemporaryBase = (owner: number): string =>
  join(SHORT_PARENT, `maia-${String(owner)}`);

/**
 * The folder that holds every Session's temporary folder, across profiles of
 * one runtime root. A coding worker's sandbox denies it, then re-allows its
 * own Session's folder. The root is `<runtime root>/ct`, unless that would push
 * a sandbox socket past the Unix limit: then the root becomes
 * `/tmp/maia-<uid>/ct-<12 hex of the runtime root>`, short whatever the
 * runtime root, and still one per runtime root. `/tmp/maia-<uid>` is the
 * runtime root a Linux Node uses when `XDG_RUNTIME_DIR` is unset.
 * @param runtimeDirectory The profile runtime directory.
 * @param options.owner The user the Node runs as, the current one when absent; `none` keeps the root beside the runtime folder.
 * @returns The absolute root folder path.
 */
export const sessionTemporaryRoot = (
  runtimeDirectory: string,
  options: { readonly owner?: Owner } = {},
): string => {
  const owner = options.owner ?? currentOwner();
  const preferred = join(dirname(runtimeDirectory), "ct");
  const fits =
    socketBytesUnder(preferred, {
      runtimeDirectory,
      sessionId: "",
    }) <= UNIX_SOCKET_PATH_BYTES;
  return fits || owner === "none"
    ? preferred
    : join(
        shortTemporaryBase(owner),
        `ct-${digest(dirname(runtimeDirectory), 12)}`,
      );
};

type SessionTemporaryInput = {
  /** The user the Node runs as, the current one when absent; `none` keeps the root beside the runtime folder. */
  readonly owner?: Owner;
  readonly runtimeDirectory: string;
  readonly sessionId: string;
};

const rootOf = (input: SessionTemporaryInput): string =>
  sessionTemporaryRoot(
    input.runtimeDirectory,
    input.owner === undefined ? {} : { owner: input.owner },
  );

/**
 * A Session's own temporary folder: `<root>/<profile hash>/<12 hex of the
 * Session ID>`, under the root {@link sessionTemporaryRoot} picks. It sits
 * beside the profile's runtime directory, not inside it, because the Node
 * denies that directory to every worker. The folder is short because a
 * coding Session's Bash sandbox binds Unix sockets in it, and a digest of the
 * Session ID names it so a resume finds it again.
 * @param input.runtimeDirectory The profile runtime directory, `<runtime root>/<profile hash>`.
 * @param input.sessionId The Session whose folder this is.
 * @returns The absolute folder path; the call creates nothing.
 */
export const sessionTemporaryDirectory = (
  input: SessionTemporaryInput,
): string => join(rootOf(input), sessionPart(input));

/**
 * The folders a launch readies as private, outermost first: the fallback's
 * per-user folder when the root uses it, the root, the profile's folder and
 * the Session's.
 * @param input The same fields as {@link sessionTemporaryDirectory}.
 * @returns Absolute paths, each a parent of the next.
 */
export const sessionTemporaryFolders = (
  input: SessionTemporaryInput,
): readonly string[] => {
  const root = rootOf(input);
  const folder = join(root, sessionPart(input));
  const fallback = root !== join(dirname(input.runtimeDirectory), "ct");
  return [...(fallback ? [dirname(root)] : []), root, dirname(folder), folder];
};

/**
 * The byte length of the longest socket path a coding Session binds.
 * @param input The same fields as {@link sessionTemporaryDirectory}.
 * @returns UTF-8 bytes of the full socket path.
 */
export const sandboxSocketBytes = (input: SessionTemporaryInput): number =>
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
