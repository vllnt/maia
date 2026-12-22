/**
 * The shape of the one extra origin the local web panel admits: `https://`, a
 * host with an optional port, an optional single `/`, and no user, path, query
 * or fragment. The published JSON Schema of `config.toml` carries this pattern;
 * `normalizePanelOrigin` adds what a pattern cannot say (a host and port the
 * URL parser accepts, and no control character).
 */
export const PANEL_ORIGIN_PATTERN = /^https:\/\/[^/\\?#@\s]+\/?$/u;

const encoder = new TextEncoder();
const SPACE = 32;
const DELETE = 127;

/**
 * A C0 control or DEL. The URL parser strips a trailing one, so a text that
 * ends in one would read as another origin than the one it spells. This is a
 * check of the text, not of the pattern, which would need control characters
 * in a regular expression, and the lint rules refuse those. Every byte of a
 * multi-byte UTF-8 character is 128 or above, so a byte below 32, or 127, is
 * always a control.
 */
const hasControl = (text: string) =>
  encoder.encode(text).some((byte) => byte < SPACE || byte === DELETE);

/**
 * The origin a browser sends for that address, as `https://host[:port]`: the
 * host in lower case, the default port dropped. `undefined` when the text is
 * not one HTTPS origin. The Node and `maia panel open --origin` both decide
 * with this one function, and the Node compares what it returns, byte for byte,
 * with the Host and Origin of a request.
 */
export const normalizePanelOrigin = (text: string): string | undefined =>
  PANEL_ORIGIN_PATTERN.test(text) && !hasControl(text) && URL.canParse(text)
    ? new URL(text).origin
    : undefined;
