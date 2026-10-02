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

/** C0 (below 32), DEL (127) and C1 (128-159): controls a terminal may act on. */
/** U+200E, U+200F, U+202A-U+202E and U+2066-U+2069. */
const BIDI_CONTROLS = new Set([
  8206, 8207, 8234, 8235, 8236, 8237, 8238, 8294, 8295, 8296, 8297,
]);

/** Also the bidirectional controls, which can make text read as other text. */
const isControlCode = (code: number): boolean =>
  code < 32 || (code >= 127 && code <= 159) || BIDI_CONTROLS.has(code);

const TAB = 9;
const NEWLINE = 10;

/** Each position's code point; a pair's second half reads as a surrogate, never a control. */
const codeUnits = (text: string): readonly number[] =>
  Array.from(
    { length: text.length },
    (_, index) => text.codePointAt(index) ?? 0,
  );

/** True when `text` holds any C0, DEL or C1 control. */
export const hasControlCharacter = (text: string): boolean =>
  codeUnits(text).some((code) => isControlCode(code));

/**
 * One line of JSON with DEL, C1 and bidirectional controls escaped too; `JSON.stringify`
 * escapes C0 controls alone. It decodes to the same value.
 */
export const jsonLine = (value: unknown): string => {
  const json = JSON.stringify(value);
  const escaped = codeUnits(json)
    .map((code, index) =>
      code >= 127 && isControlCode(code)
        ? `\\u${code.toString(16).padStart(4, "0")}`
        : json.charAt(index),
    )
    .join("");
  return `${escaped}\n`;
};

/** `text` with every control but tab and newline replaced by `?`. */
export const withoutTerminalControls = (text: string): string =>
  codeUnits(text)
    .map((code, index) =>
      code !== TAB && code !== NEWLINE && isControlCode(code)
        ? "?"
        : text.charAt(index),
    )
    .join("");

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

/** The size of the base64 argument that carries `script`. */
export const encodedScriptBytes = (script: string): number =>
  Math.ceil(Buffer.byteLength(script, "utf8") / 3) * 4;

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
