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

/** How much of the vendor's message Maia keeps, after redaction. */
const EXCERPT_CHARACTERS = 240;
const REDACTED = "[redacted]";

/** `NAME=value`: an environment assignment, whose value Maia never keeps. */
const ASSIGNMENT = /\b([A-Za-z_][\w.-]*)=\S+/gu;
/** A labelled secret: the label stays, the value after it goes. */
const LABELLED =
  /\b(api[_-]?key|authorization|bearer|cookie|credentials?|passw(?:or)?d|secret|session[_-]?key|token)(\s*[:=]\s*|\s+)(?:(?:basic|bearer)\s+)?\S+/giu;
/** A user's home folder, which names the account. */
const HOME = /\/(?:home|Users)\/[^/\s]+/gu;
/** A run long enough to be a key: 24 characters, or 12 that mix letters and digits. */
const LONG_RUN = /[\w+=-]{24,}/gu;
const MIXED_RUN = /[\w+=-]{12,}/gu;

const mixed = (run: string): boolean => /\d/u.test(run) && /[a-z]/iu.test(run);

/**
 * A short copy of the vendor's message that keeps its cause readable and
 * drops what could be a secret: terminal colour codes and other control
 * characters, environment values,
 * labelled credentials, home folder names and any key-like run, then a cap
 * of 240 characters. Empty when the vendor sent no text.
 *
 * @param message - The vendor's message, read up to 2048 characters.
 */
export const vendorExcerpt = (message: string): string => {
  const text = message
    .slice(0, MAXIMUM_INPUT_CHARACTERS)
    .replaceAll(/\p{Cc}\[[\d;?]*[a-z]/giu, "")
    .replaceAll(/\p{Cc}+/gu, " ")
    .replaceAll(ASSIGNMENT, `$1=${REDACTED}`)
    .replaceAll(LABELLED, `$1$2${REDACTED}`)
    .replaceAll(HOME, "~")
    .replaceAll(LONG_RUN, REDACTED)
    .replaceAll(MIXED_RUN, (run) => (mixed(run) ? REDACTED : run))
    .replaceAll(/\s+/gu, " ")
    .trim();
  return text.length <= EXCERPT_CHARACTERS
    ? text
    : `${text.slice(0, EXCERPT_CHARACTERS - 1)}…`;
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

/** The byte cap of a stored failure message. */
const FAILURE_MESSAGE_BYTES = 256;

/** The excerpt cut, on a character boundary, so the lead and quotes still fit the stored message. */
const fitted = (lead: string, excerpt: string): string => {
  const room = FAILURE_MESSAGE_BYTES - Buffer.byteLength(`${lead}""`);
  if (Buffer.byteLength(excerpt) <= room) return excerpt;
  const characters = Array.from(
    new Intl.Segmenter().segment(excerpt),
    (part) => part.segment,
  );
  const kept = characters.reduce(
    (text, character) =>
      Buffer.byteLength(`${text}${character}…`) <= room
        ? `${text}${character}`
        : text,
    "",
  );
  return `${kept}…`;
};

/**
 * What failed by cause class and where to look, in Maia's short words, then
 * the vendor's redacted excerpt, cut to fit a stored failure message.
 */
const rejectionFailure = (
  method: string,
  cause: ReturnType<typeof rejectionCause>,
  excerpt: string,
): FailureDetail => {
  const code = codexRejectionCode(method);
  if (excerpt === "")
    return {
      code,
      message: {
        ["sandbox_helper"]: `Codex rejected ${method}: its sandbox helper failed. 'maia status' shows whether this host gives it bubblewrap and user namespaces.`,
        ["unrecognised"]: `Codex rejected ${method} for a reason Maia does not recognise: run 'maia doctor' to check Codex's account, executable and worker.`,
        ["worker_mcp"]: `Codex rejected ${method} because Maia's worker MCP server did not start: run 'maia doctor' to check this Maia install.`,
      }[cause],
    };
  const lead = {
    ["sandbox_helper"]: `Codex rejected ${method}: its sandbox helper failed ('maia status' checks the host). It said: `,
    ["unrecognised"]: `Codex rejected ${method} ('maia doctor' checks its account, executable and worker). It said: `,
    ["worker_mcp"]: `Codex rejected ${method}: Maia's worker MCP server did not start ('maia doctor' checks this install). It said: `,
  }[cause];
  return { code, message: `${lead}"${fitted(lead, excerpt)}"` };
};

/**
 * The failure to store when Codex answers `method` with a JSON-RPC error: a
 * code naming the method (`codex_thread_start_rejected`), a sentence Maia
 * wrote and the vendor's redacted excerpt. The Node log gets the method, the
 * cause class, the JSON-RPC code, the excerpt and the message's length. The
 * whole message never leaves this function: it can echo a key or a path with
 * no label to find it by, so the redacted, capped excerpt goes in its place. The log line runs each time the returned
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
  const excerpt = vendorExcerpt(message);
  const failure = rejectionFailure(method, cause, excerpt);
  const log = options.quiet === true ? Effect.logDebug : Effect.logWarning;
  const fields: readonly (readonly [string, unknown])[] = [
    ["cause", cause],
    ["method", method],
    ["vendorCode", vendorCode(error)],
    ["vendorExcerpt", excerpt],
    ["vendorMessageLength", message.length],
  ];
  return log("maia.node.codex_request_rejected", new Map(fields)).pipe(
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
