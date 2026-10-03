import type { FailureDetail } from "@maiaos/protocol";
import { Effect } from "effect";

import { NodeRuntimeError } from "../../../runtime/errors/index.js";

/** How much vendor text Maia reads, so a cut never splits a secret. */
const MAXIMUM_INPUT_CHARACTERS = 2048;
const MAXIMUM_LOGGED_CHARACTERS = 400;

/**
 * Shapes of a secret in vendor text, most specific first: an authorization
 * value, a named secret and its value, a key or JWT, and any other long run
 * of token characters. A path (it holds `/` and `.`) stays readable.
 */
const SECRET_PATTERNS: readonly RegExp[] = [
  /\b(?:bearer|basic)\s+[\w.~+/=-]+/giu,
  /\b[\w-]*(?:authorization|credential|key|passwd|password|secret|token)[\w-]*\s*[:=]\s*\S+/giu,
  /\b(?:pk|rk|sk)-[\w-]{3,}/giu,
  /\beyJ[\w-]+\.[\w-]+\.[\w-]+/gu,
  /[\w+=-]{32,}/gu,
];

const REDACTED = "[redacted]";

/**
 * Vendor text for the Node log. Control characters, terminal color codes and
 * line breaks become spaces, secret-looking text becomes `[redacted]`, and the
 * result keeps a fixed length at most. It never reaches a stored failure.
 */
export const boundedVendorText = (text: string): string => {
  const input =
    text.length > MAXIMUM_INPUT_CHARACTERS
      ? text.slice(0, MAXIMUM_INPUT_CHARACTERS).replace(/\S+$/u, "")
      : text;
  const plain = input
    .replaceAll(/\p{Cc}\[[\d;]*[A-Za-z]/gu, " ")
    .replaceAll(/[\p{C}\p{Zl}\p{Zp}]+/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim();
  const scrubbed = SECRET_PATTERNS.reduce(
    (current, pattern) => current.replaceAll(pattern, REDACTED),
    plain,
  );
  return scrubbed.length > MAXIMUM_LOGGED_CHARACTERS
    ? `${scrubbed.slice(0, MAXIMUM_LOGGED_CHARACTERS).toWellFormed()}...`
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

/** The sandbox helper Codex starts for a thread failed on this host. */
const SANDBOX_HELPER_FAILURE = /bubblewrap|bwrap|execvp of|sandbox helper/iu;

/**
 * What Maia can say about a rejection by cause class, from vendor text it
 * never repeats; otherwise it points to the Node log.
 */
const rejectionHint = (message: string): string =>
  SANDBOX_HELPER_FAILURE.test(message)
    ? "Its sandbox helper failed on this host. See the Node log."
    : "See the Node log for Codex's message.";

/**
 * The failure to store when Codex answers `method` with a JSON-RPC error: a
 * code naming the method (`codex_thread_start_rejected`) and a sentence Maia
 * wrote. The vendor's code and text go to the Node log, bounded and scrubbed,
 * and nowhere else, because they can echo a key or a path.
 *
 * @param method - The JSON-RPC method Maia sent, a constant of Maia's own.
 * @param error - The `error` member of Codex's response.
 */
export const codexRejection = (
  method: string,
  error: unknown,
): Effect.Effect<never, NodeRuntimeError> => {
  const message = vendorMessage(error);
  const failure: FailureDetail = {
    code: `codex_${method.replaceAll(/[^a-z0-9]+/gu, "_")}_rejected`,
    message: `Codex rejected ${method}. ${rejectionHint(message.slice(0, MAXIMUM_INPUT_CHARACTERS))}`,
  };
  const code = vendorCode(error);
  return Effect.logWarning(
    "maia.node.codex_request_rejected",
    new Map<string, unknown>([
      ["method", method],
      ["vendorCode", code ?? "none"],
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
