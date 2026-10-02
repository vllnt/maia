/**
 * Shell words for the remote install scripts. Maia checks every value it
 * places in a remote script against a strict pattern, then quotes it, and the
 * remote login shell never sees script text: the script travels
 * base64-encoded behind one fixed bootstrap.
 */

/** An SSH destination: a host alias, a name or `user@host`; never an option. */
export const SSH_HOST_PATTERN = /^(?!-)[A-Za-z0-9._@-]{1,253}$/u;

/** A Maia profile name, as `maia-node --profile` accepts it. */
export const PROFILE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;

/** One path segment Maia creates or names on the host. */
export const PATH_SEGMENT_PATTERN = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,128}$/u;

/** A version or runtime directory name. */
export const RELEASE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;

const ABSOLUTE_PATH_PATTERN = /^\/[A-Za-z0-9._/-]{1,512}$/u;

/** POSIX single-quoting: the value becomes one literal word. */
export const shellQuote = (value: string): string =>
  `'${value.replaceAll("'", `'\\''`)}'`;

/** True for an absolute path whose segments are plain names (no `.`, `..` or `//`). */
export const isPlainAbsolutePath = (path: string): boolean =>
  ABSOLUTE_PATH_PATTERN.test(path) &&
  path
    .slice(1)
    .split("/")
    .every((segment) => PATH_SEGMENT_PATTERN.test(segment));

/**
 * The fixed remote command. Whatever the login shell (sh, bash, zsh, fish or
 * csh), it receives one single-quoted word and a base64 word, and cannot
 * reinterpret the script; `sh` decodes the script and runs it with the
 * caller's standard input.
 */
export const REMOTE_BOOTSTRAP = 'eval "$(printf %s "$1" | base64 -d)"';

const encodeScript = (script: string): string =>
  Buffer.from(script, "utf8").toString("base64");

/** Arguments that make a local `sh` run `script` through the bootstrap. */
export const bootstrapArguments = (script: string): readonly string[] => [
  "-c",
  REMOTE_BOOTSTRAP,
  "maia-remote",
  encodeScript(script),
];

/**
 * The words ssh joins into the remote command line: the login shell sees one
 * single-quoted bootstrap and a base64 word, whatever the script contains.
 */
export const remoteCommandWords = (script: string): readonly string[] => [
  "sh",
  "-c",
  shellQuote(REMOTE_BOOTSTRAP),
  "maia-remote",
  encodeScript(script),
];
