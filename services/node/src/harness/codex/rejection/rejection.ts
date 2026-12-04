import type { FailureDetail } from "@maiaos/protocol";
import { Effect } from "effect";

import { NodeRuntimeError } from "../../../runtime/errors/index.js";

/** How much vendor text Maia classifies, which bounds the pattern's work. */
const MAXIMUM_INPUT_CHARACTERS = 2048;
const MAXIMUM_CODE_NAME_CHARACTERS = 40;

/** JSON-RPC's reserved error codes, its server-error block included. */
const JSON_RPC_CODES = { maximum: -32_000, minimum: -32_768 };

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const vendorMessage = (error: unknown): string =>
  isObject(error) && typeof error.message === "string" ? error.message : "";

/**
 * Codex's error code inside JSON-RPC's reserved range (`-32603`), `none`
 * without one and `other` for any other value, which Maia never repeats.
 */
const vendorCode = (error: unknown): string => {
  const code = isObject(error) ? error.code : undefined;
  if (code === undefined) return "none";
  return typeof code === "number" &&
    Number.isInteger(code) &&
    code >= JSON_RPC_CODES.minimum &&
    code <= JSON_RPC_CODES.maximum
    ? String(code)
    : "other";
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

/** Codex could not start Maia's worker MCP server, which every Session requires. */
const WORKER_MCP_FAILURE =
  /required MCP servers? failed to initiali[sz]e:[^:]{0,80}\bmaia_worker\b/iu;

/** A rejection's cause class, read from vendor text Maia never repeats. */
const rejectionCause = (vendor: string) => {
  const message = vendor.slice(0, MAXIMUM_INPUT_CHARACTERS);
  if (WORKER_MCP_FAILURE.test(message)) return "worker_mcp";
  return SANDBOX_HELPER_FAILURE.test(message)
    ? "sandbox_helper"
    : "unrecognised";
};

/** What failed by cause class, and what to check for it, in Maia's words. */
const rejectionFailure = (
  method: string,
  cause: ReturnType<typeof rejectionCause>,
): FailureDetail => ({
  code: codexRejectionCode(method),
  message: {
    ["sandbox_helper"]: `Codex rejected ${method}. Its sandbox helper (bubblewrap) failed on this host: check that bwrap is installed and allowed to create user namespaces, and that Maia is up to date.`,
    ["unrecognised"]: `Codex rejected ${method} for a reason Maia does not recognise, and Maia keeps no copy of Codex's message: run 'maia doctor' to check Codex's account, executable and worker.`,
    ["worker_mcp"]: `Codex rejected ${method} because Maia's worker MCP server did not start. The maia it runs, the first one on the Node's PATH, may be broken: run 'maia doctor' to check it.`,
  }[cause],
});

/**
 * The failure to store when Codex answers `method` with a JSON-RPC error: a
 * code naming the method (`codex_thread_start_rejected`) and a sentence Maia
 * wrote. The Node log gets the method, the cause class, the JSON-RPC code and
 * the message's length, never vendor text, because it can echo a key or a
 * path with no label to find it by. The log line runs each time the returned
 * effect runs, so once per await of the response.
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
  const cause = rejectionCause(message);
  const failure = rejectionFailure(method, cause);
  const log = options.quiet === true ? Effect.logDebug : Effect.logWarning;
  return log(
    "maia.node.codex_request_rejected",
    new Map<string, unknown>([
      ["cause", cause],
      ["method", method],
      ["vendorCode", vendorCode(error)],
      ["vendorMessageLength", message.length],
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
