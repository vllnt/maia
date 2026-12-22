import { REMOTE_NODE_SSH_HOST_PATTERN } from "@maiaos/protocol";
import { PATH_SEGMENT_PATTERN as SEGMENT_PATTERN } from "@maiaos/sdk/node/effect";

/**
 * Shell words for the remote install scripts. Maia checks every value it
 * places in a remote script against a strict pattern, then quotes it, and the
 * remote login shell never sees script text: the script travels
 * base64-encoded behind one fixed bootstrap.
 */

/** An SSH destination: a host alias, a name or `user@host`; never an option. */
export const SSH_HOST_PATTERN: RegExp = REMOTE_NODE_SSH_HOST_PATTERN;

/** A Maia profile name, as `maia-node --profile` accepts it. */
export const PROFILE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;

/** The user unit of one Maia profile. */
export const UNIT_NAME_PATTERN =
  /^maia-node-[A-Za-z0-9][A-Za-z0-9._-]{0,63}\.service$/u;

export const unitNameFor = (profile: string): string =>
  `maia-node-${profile}.service`;

/**
 * The user unit that owns a profile's process-host helpers. Its prefix differs
 * from the Node unit's, so no profile name makes the two collide.
 */
export const helperUnitNameFor = (profile: string): string =>
  `maia-helpers-${profile}.service`;

/** One path segment Maia creates or names on the host. */
export const PATH_SEGMENT_PATTERN: RegExp = SEGMENT_PATTERN;

/**
 * A Maia release version: the numbers of a local build (`0.0.0`),
 * `0.1.0-canary.2` or `0.1.0-nightly.20261023.1`, the forms
 * `scripts/release/publish/version.mjs` produces and nothing else.
 */
export const MAIA_VERSION_PATTERN =
  /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-nightly\.\d{8}\.\d{1,6}|-canary\.\d{1,6})?$/u;

/** A version directory, as `releaseIdFor` names it: the version, a dash, 12 hex digits. */
export const RELEASE_ID_PATTERN =
  /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-nightly\.\d{8}\.\d{1,6}|-canary\.\d{1,6})?-[a-f0-9]{12}$/u;

/** A runtime directory, as `runtimeIdFor` names it. */
export const RUNTIME_ID_PATTERN = /^node-[a-f0-9]{12}$/u;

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

export {
  bootstrapArguments,
  encodedScriptBytes,
  isPlainAbsolutePath,
  remoteCommandWords,
  shellQuote,
} from "@maiaos/sdk/node/effect";
