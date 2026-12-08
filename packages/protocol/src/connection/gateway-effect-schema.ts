import * as Schema from "effect/Schema";

export const MAX_GATEWAY_BASE_URL_LENGTH = 2048;
export const MAX_CONNECTION_MODELS = 512;

/** Printable ASCII without spaces: no control characters, quotes stay literal. */
const printable = /^[!-~]+$/u;

const isLoopbackHost = (hostname: string): boolean =>
  hostname === "localhost" ||
  hostname === "[::1]" ||
  /^127(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/u.test(hostname);

/** The path of a base URL Maia accepts, `""` at the root; none for any other value. */
const endpointPath = (value: string): string | undefined => {
  if (
    value.length > MAX_GATEWAY_BASE_URL_LENGTH ||
    !printable.test(value) ||
    !URL.canParse(value)
  )
    return undefined;
  const url = new URL(value);
  const secure =
    url.protocol === "https:" ||
    (url.protocol === "http:" && isLoopbackHost(url.hostname));
  const path = url.pathname === "/" ? "" : url.pathname;
  return secure &&
    url.username === "" &&
    url.password === "" &&
    url.search === "" &&
    url.hash === "" &&
    !value.includes("?") &&
    !value.includes("#") &&
    !path.endsWith("/") &&
    `${url.origin}${path}` === value
    ? path
    : undefined;
};

/**
 * A model endpoint's base URL in canonical form: `https://`, or `http://` to
 * a loopback host; no credentials, query or fragment; at most 2048 printable
 * characters; no trailing slash. The canonical check also refuses dot
 * segments, upper-case hosts, default ports and anything else the WHATWG
 * parser would rewrite. A Claude Code worker takes its CLI's base URL in this
 * form alone.
 */
export const isEndpointBaseUrl = (value: string): boolean =>
  endpointPath(value) !== undefined;

/** A gateway's root URL: an endpoint base URL without the trailing `/v1` Maia appends itself. */
export const isGatewayBaseUrl = (value: string): boolean =>
  endpointPath(value)?.endsWith("/v1") === false;

/**
 * A gateway base URL on the Node's own loopback (`localhost`, `127.0.0.0/8`,
 * `[::1]`), over http or https: the kind a paired client may add, since
 * the Node sends the key to it (D-356).
 */
export const isLoopbackGatewayBaseUrl = (value: string): boolean =>
  isGatewayBaseUrl(value) && isLoopbackHost(new URL(value).hostname);

export const gatewayBaseUrlEffectSchema = Schema.String.check(
  Schema.makeFilter(isGatewayBaseUrl, {
    expected:
      "an https URL, or http to a loopback host, without credentials, query, fragment, trailing slash or trailing /v1",
  }),
);

/** A gateway API key: one line of printable ASCII, never echoed back. */
export const gatewayApiKeyEffectSchema = Schema.String.check(
  Schema.isBetweenLength(8, 4096),
  Schema.isPattern(printable),
);

/**
 * The name of the Node's environment variable that carries a gateway key: the
 * variable Maia reserves for it, `MAIA_GATEWAY_API_KEY`, or one suffixed for a
 * second gateway (`MAIA_GATEWAY_API_KEY_TEAM_B`). A Connection can name no
 * other variable of the Node's environment.
 */
export const gatewayKeyEnvironmentEffectSchema = Schema.String.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^MAIA_GATEWAY_API_KEY(?:_[A-Z0-9]+)*$/u),
);
export const isGatewayKeyEnvironment = Schema.is(
  gatewayKeyEnvironmentEffectSchema,
);

/**
 * A model identifier a gateway lists and an executor receives. The narrow
 * alphabet keeps it inert in TOML, JSON and environment values.
 */
export const connectionModelIdEffectSchema = Schema.String.check(
  Schema.isBetweenLength(1, 256),
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:/@-]*$/u),
);

/**
 * A model's display name as a gateway reports it: no control, format, line
 * or paragraph separator characters, so it cannot rewrite a terminal line or
 * reorder text.
 */
export const connectionModelDisplayNameEffectSchema = Schema.String.check(
  Schema.isBetweenLength(1, 256),
  Schema.isPattern(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u),
);
