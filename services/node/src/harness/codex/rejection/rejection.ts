import type { FailureDetail } from "@maiaos/protocol";
import { Effect } from "effect";

import { NodeRuntimeError } from "../../../runtime/errors/index.js";

/** How much vendor text Maia reads, so a cut never splits a secret. */
const MAXIMUM_INPUT_CHARACTERS = 2048;
const MAXIMUM_LOGGED_CHARACTERS = 400;
const MAXIMUM_CODE_NAME_CHARACTERS = 40;

const SECRET_NAME = "authorization|credential|key|passwd|password|secret|token";
const SECRET_VALUE = String.raw`(?:"[^"]*"|'[^']*'|\S+)`;

/**
 * Best-effort shapes of a secret in vendor text, most specific first: an
 * authorization value, credentials in a URL, a named secret with its value
 * (`key=v`, `"token": "v"`, `password v`), a key or JWT, and any other long run
 * of token characters. A path (it holds `/` and `.`) stays readable.
 */
const SECRET_PATTERNS: readonly RegExp[] = [
  /\b(?:bearer|basic)\s+[\w.~+/=-]+/giu,
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s/@]+@/giu,
  new RegExp(
    String.raw`\b[\w-]*(?:${SECRET_NAME})[\w-]*["']?\s*[:=]\s*${SECRET_VALUE}`,
    "giu",
  ),
  new RegExp(
    String.raw`\b(?:passwd|password|secret|token)\s+${SECRET_VALUE}`,
    "giu",
  ),
  /\b(?:pk|rk|sk)[-_][\w-]{3,}/giu,
  /\beyJ[\w-]+\.[\w-]+\.[\w-]+/gu,
  /[\w+=-]{32,}/gu,
];

const REDACTED = "[redacted]";

/** Cuts at a character boundary: a surrogate pair stays whole or leaves. */
const cut = (text: string, limit: number): string =>
  text.slice(
    0,
    (text.codePointAt(limit - 1) ?? 0) > 65_535 ? limit - 1 : limit,
  );

/**
 * Vendor text for the Node log. Terminal color codes and control or format
 * characters go (so none can split a secret), line breaks and runs of spaces
 * become one space, secret-looking text becomes `[redacted]`, and the result
 * keeps a fixed length at most. It never reaches a stored failure.
 */
export const boundedVendorText = (text: string): string => {
  const input =
    text.length > MAXIMUM_INPUT_CHARACTERS
      ? cut(text, MAXIMUM_INPUT_CHARACTERS).replace(/\S+$/u, "")
      : text;
  const plain = input
    .replaceAll(/\p{Cc}\[[\d;]*[A-Za-z]/gu, "")
    .replaceAll(/(?![\t\n\r])\p{C}/gu, "")
    .replaceAll(/\s+/gu, " ")
    .trim();
  const scrubbed = SECRET_PATTERNS.reduce(
    (current, pattern) => current.replaceAll(pattern, REDACTED),
    plain,
  );
  return scrubbed.length > MAXIMUM_LOGGED_CHARACTERS
    ? `${cut(scrubbed, MAXIMUM_LOGGED_CHARACTERS)}...`
    : scrubbed;
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const vendorMessage = (error: unknown): string =>
  isObject(error) && typeof error.message === "string" ? error.message : "";

const vendorCode = (error: unknown): string | undefined => {
  if (!isObject(error)) return;
  const { code } = error;
  if (typeof code === "number" && Number.isFinite(code)) return String(code);
  return typeof code === "string" ? boundedVendorText(code) : undefined;
};

/**
 * The failure code for a rejected method: `thread/start` gives
 * `codex_thread_start_rejected`, `account/rateLimits/read` gives
 * `codex_account_rate_limits_read_rejected`.
 *
 * @param method - A JSON-RPC method of Maia's own.
 */
export const codexRejectionCode = (method: string): string => {
  const name = method
    .replaceAll(/([a-z\d])([A-Z])/gu, "$1_$2")
    .toLowerCase()
    .replaceAll(/[^a-z\d]+/gu, "_")
    .replaceAll(/^_+|_+$/gu, "")
    .slice(0, MAXIMUM_CODE_NAME_CHARACTERS)
    .replaceAll(/_+$/gu, "");
  return name === "" ? "codex_request_rejected" : `codex_${name}_rejected`;
};

/** The sandbox helper Codex starts for a thread failed on this host. */
const SANDBOX_HELPER_FAILURE =
  /bubblewrap|bwrap|sandbox.*execvp|execvp.*sandbox/isu;

/**
 * What Maia can say about a rejection by cause class, from vendor text it
 * never repeats; otherwise it points to the Node log.
 */
const rejectionHint = (message: string): string =>
  SANDBOX_HELPER_FAILURE.test(message)
    ? "Its sandbox helper failed on this host. See the Node log."
    : "See the Node log for Codex's message.";

const rejectionFailure = (method: string, message: string): FailureDetail => ({
  code: codexRejectionCode(method),
  message: `Codex rejected ${method}. ${rejectionHint(message.slice(0, MAXIMUM_INPUT_CHARACTERS))}`,
});

/**
 * The failure to store when Codex answers `method` with a JSON-RPC error: a
 * code naming the method (`codex_thread_start_rejected`) and a sentence Maia
 * wrote. The vendor's code and text go to the Node log, bounded and scrubbed
 * as well as Maia can, and nowhere else, because they can echo a key or a
 * path. The log line runs each time the returned effect runs, so once per
 * await of the response.
 *
 * @param method - The JSON-RPC method Maia sent, a constant of Maia's own.
 * @param error - The `error` member of Codex's response.
 * @param options - `quiet` logs at debug level for a rejection the caller
 *   expects and tolerates, such as an optional read before every turn.
 */
export const codexRejection = (
  method: string,
  error: unknown,
  options: { readonly quiet?: boolean } = {},
): Effect.Effect<never, NodeRuntimeError> => {
  const message = vendorMessage(error);
  const failure = rejectionFailure(method, message);
  const log = options.quiet === true ? Effect.logDebug : Effect.logWarning;
  return log(
    "maia.node.codex_request_rejected",
    new Map<string, unknown>([
      ["method", method],
      ["vendorCode", vendorCode(error) ?? "none"],
      ["vendorMessage", boundedVendorText(message)],
    ]),
  ).pipe(
    Effect.andThen(
      Effect.fail(
        new NodeRuntimeError({
          code: "frame_invalid",
          failure,
          message: failure.message,
          retryable: false,
        }),
      ),
    ),
  );
};
