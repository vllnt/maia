import { classifyClientError, MaiaClientError } from "@maiaos/sdk";

/**
 * Why a command did not complete, in the words a screen shows.
 *
 * - `denied`: the credential or role may not do this.
 * - `unavailable`: this Node does not offer the operation. `code` is the
 *   Node's answer: `unsupported_method` for a Node that lacks the method,
 *   `command_not_implemented` for one that names it and has not built it, so
 *   a screen can word the two apart.
 * - `offline`: the Node did not answer, so the command may or may not have
 *   run; sending it again with the same command ID is safe, and the Node
 *   answers the first run's receipt if there was one.
 * - `conflict`: the target changed or no longer exists, or a preview is no
 *   longer valid; read again, then ask again.
 * - `invalid`: the input failed validation. `code` is the protocol error code
 *   and each screen words its codes itself. `message` is the SDK's audited
 *   text and is absent for any other; the Node's own text never reaches a
 *   screen, because it can name a path or a host.
 * - `busy`: the Node answered that the machine (`host`, short of the
 *   `resource` it names) or an account (`account`) has no room now. Nothing
 *   ran, and asking again helps once the person frees room or a limit
 *   resets, not before, so a screen names it and never retries on its own.
 * - `unknown`: any other failure. `code` is the Node's code when there is one;
 *   a screen words the codes it knows and shows none for the rest.
 */
export type CommandFailure =
  | {
      readonly code: string;
      readonly message?: string;
      readonly reason: "invalid";
    }
  | { readonly code?: string; readonly reason: "unavailable" | "unknown" }
  | {
      readonly reason: "busy";
      readonly resource?: "cpu" | "disk" | "memory";
      readonly saturation: "account" | "host";
    }
  | {
      readonly reason: "conflict" | "denied" | "offline";
    };

const RESOURCE_WORDS = {
  cpu: "CPU",
  disk: "disk space",
  memory: "memory",
} as const;

/**
 * The words every screen shows for a `busy` failure: what has no room, and
 * that nothing ran.
 *
 * @param failure - the `busy` failure.
 * @returns the sentence to show.
 * @example busyText({ reason: "busy", resource: "disk", saturation: "host" })
 */
export const busyText = (
  failure: Extract<CommandFailure, { readonly reason: "busy" }>,
): string => {
  if (failure.saturation === "account")
    return "This account is at its Session limit or its vendor limit, so nothing ran. Try again once a Session ends or the limit resets.";
  const short =
    failure.resource === undefined
      ? "disk space, memory or CPU"
      : RESOURCE_WORDS[failure.resource];
  return `The Node's machine is low on ${short}, so nothing ran. Try again once it has room.`;
};

/**
 * The Node's codes for an input it refuses, from its runtime error codes: a
 * path, a repository, or a routine schedule or event kind the person gave.
 * Any other code is `unknown`, even when its name says `invalid`:
 * `receipt_invalid` and `protocol_invalid` name a fault of the Node or of the
 * protocol, not of the input.
 */
const VALIDATION_CODES: ReadonlySet<string> = new Set([
  "path_invalid",
  "repository_invalid",
  "routine_event_unknown",
  "routine_interval_too_short",
  "routine_schedule_invalid",
]);

const coded = (
  reason: "unavailable" | "unknown",
  code?: string,
): CommandFailure => (code === undefined ? { reason } : { code, reason });

const unknown = (code?: string): CommandFailure => coded("unknown", code);

const invalid = (code: string, message: string | undefined): CommandFailure =>
  message === undefined
    ? { code, reason: "invalid" }
    : { code, message, reason: "invalid" };

/** A refusal of the Node: `invalid` for a code of the allow-list, `unknown` for any other. */
const refusal = (
  code: string | undefined,
  message: string | undefined,
): CommandFailure =>
  code !== undefined && VALIDATION_CODES.has(code)
    ? invalid(code, message)
    : unknown(code);

/**
 * The screen's word for a failed command. The SDK classifies it as a
 * mutation: an answer that never arrived may have committed, so the failure
 * is `offline` and a retry reuses the command ID. A refusal the Node marks
 * retryable is `offline` too: nothing ran, and a retry may. That holds for a
 * request the SDK held back at a connection or shell limit, for the Node's
 * request slots (`saturation: "admission"`) and for a `saturated` answer of
 * no kind. A machine or an account with no room (`saturation: "host"` or
 * `"account"`) is `busy`, never `offline` (D-398). A refusal with a code of
 * the allow-list above is `invalid`; any other refusal
 * (`storage_failed`, `internal_error`) is `unknown` and keeps its code, as an
 * `unavailable` answer does. `protocol_incompatible` is `unknown` with no message: the host's skew watch already replaces the
 * screen with the reload notice. A failure the SDK did not raise is a defect
 * of the caller and is `unknown`.
 */
export const failureOf = (error: unknown): CommandFailure => {
  if (!(error instanceof MaiaClientError)) return unknown();
  const { code, kind, message, resource, retryable, saturation } =
    classifyClientError(error, { mutation: true });
  if (saturation === "account" || saturation === "host")
    return resource === undefined
      ? { reason: "busy", saturation }
      : { reason: "busy", resource, saturation };
  switch (kind) {
    case "denied":
      return { reason: kind };
    case "unavailable":
      return coded(kind, code);
    case "conflict":
    case "not_found":
      return { reason: "conflict" };
    case "offline":
    case "outcome_unknown":
      return { reason: "offline" };
    case "invalid":
      return code === undefined ? unknown() : invalid(code, message);
    case "refused":
      return retryable ? { reason: "offline" } : refusal(code, message);
    case "cancelled":
    case "declined":
      return unknown(code);
  }
};
