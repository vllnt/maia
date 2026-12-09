import type { NodeHolding } from "@maiaos/client-core/cockpit";
import type { ProtocolError } from "@maiaos/sdk";
import type * as Effect from "effect/Effect";

import type {
  CliMutationRecovery,
  CliNodeResult,
} from "../../local-node/index.js";
import type {
  BoundedStdinRequest,
  CliArgumentError,
  PromptOptions,
} from "../input/index.js";

import { jsonLine } from "./json.js";
import { cell } from "./rows.js";

const EXIT_DATA_NOT_FOUND = 66;
const EXIT_USAGE = 64;
const EXIT_UNAVAILABLE = 69;
const EXIT_SOFTWARE = 70;
const EXIT_DEADLINE = 74;
const EXIT_TEMPORARY = 75;
const EXIT_OUTCOME_UNKNOWN = 76;
const EXIT_PERMISSION = 77;

export type CliIo = {
  /** Status words take their tone's colour: see `colorOn`. */
  readonly color?: boolean;
  /** The folder the command runs in; the process's own when absent. */
  readonly cwd?: string;
  /** A person is at the terminal and can answer prompts. */
  readonly interactive?: boolean;
  /** Asks one question; `undefined` when input ended or the question was withdrawn. */
  readonly prompt?: (
    question: string,
    options?: PromptOptions,
  ) => Effect.Effect<string | undefined>;
  readonly stderr: (text: string) => void;
  /** Reads standard input to its end within the request's bounds. */
  readonly stdin?: (
    request: BoundedStdinRequest,
  ) => Effect.Effect<string, CliArgumentError>;
  /** Standard input is a terminal, whatever `--no-input` says: a command that reads it unasked would wait for a person. */
  readonly stdinIsTerminal?: boolean;
  readonly stdout: (text: string) => void;
  /** Standard output is a terminal, not a pipe or a file. */
  readonly stdoutIsTerminal?: boolean;
};

/** One command's output: its name and what it reports. */
export type CliSuccessResult = { readonly command: string };

/**
 * One argument the CLI turned into an exact ID before it sent the command:
 * the option or positional placeholder that carried it, the ID and label,
 * how the Node found it (`path` and `selection` are defaults) and what was
 * typed, absent for a default.
 */
export type CliResolution = {
  readonly argument: string;
  readonly id: string;
  readonly kind: string;
  readonly label?: string;
  readonly match: "id" | "name" | "path" | "prefix" | "selection";
  readonly reference?: string;
};

export type CliSuccessOutput = {
  /** With `ok: false`, the first failure, so `.error.code` reads as it does for a refusal. */
  readonly error?: ProtocolError;
  /** With `error`, the next step that fixes it. */
  readonly hint?: string;
  /** `false` when the command ran but some of its work failed; the exit code says which. */
  readonly ok: boolean;
  /** The references and defaults the CLI resolved, when it resolved any. */
  readonly resolved?: readonly CliResolution[];
  readonly result: CliSuccessResult;
};

/** Where a usage error points: the command's usage lines and the next thing to run. */
export type CliUsageHint = {
  readonly hint: string;
  readonly usage: readonly string[];
};

export type CliErrorOutput = Partial<CliUsageHint> & {
  readonly error: ProtocolError;
  /** Each Node's answer, when no one Node could take an ID. */
  readonly nodes?: readonly NodeHolding[];
  readonly ok: false;
  readonly recovery?: CliMutationRecovery;
};

/** Where a leaf writes: its terminal, whether it prints JSON and what the CLI resolved for it. */
export type OutputContext = {
  /** A batch's or merged read's first failure, written beside `ok: false`. */
  readonly error?: ProtocolError;
  /** The next step the leaf names for this failure or refusal, written as `hint`. */
  readonly hint?: string;
  readonly io: CliIo;
  readonly json: boolean;
  /** `false` for a batch that ran with a failed item; its result still lists every item on stdout. */
  readonly ok?: boolean;
  readonly resolved?: readonly CliResolution[];
};

type ErrorContext = OutputContext & {
  readonly nodes?: readonly NodeHolding[];
  /** What a `resource_not_found` adds: names resolve on this Node while others exist. */
  readonly notFoundHint?: string;
  readonly recovery?: CliMutationRecovery;
  readonly usage?: CliUsageHint;
};

/** One command's output: its name and what it reports. */
export type CliCommandOutput = CliSuccessResult;

/** Writes one success: the JSON envelope, or the leaf's own human text. */
export const writeSuccess = <TResult extends CliCommandOutput>(
  result: TResult,
  { error, hint, io, json, ok = true, resolved = [] }: OutputContext,
  human: (result: TResult) => string,
): void => {
  const failed = ok || error === undefined ? undefined : error;
  const next = failed === undefined ? undefined : hint;
  if (json) {
    const output: CliSuccessOutput = {
      ...(failed === undefined ? {} : { error: failed }),
      ...(next === undefined ? {} : { hint: next }),
      ok,
      ...(resolved.length === 0 ? {} : { resolved }),
      result,
    };
    io.stdout(jsonLine(output));
    return;
  }
  io.stdout(human(result));
  if (next !== undefined) io.stderr(`${next}\n`);
};

const formatUsageHint = (
  error: ProtocolError,
  hint: CliUsageHint | undefined,
): string => {
  if (hint !== undefined)
    return `Usage:\n  ${hint.usage.join("\n  ")}\n${hint.hint}\n`;
  return error.code === "invalid_argument" ||
    error.code === "command_not_implemented"
    ? "Run 'maia --help' for usage.\n"
    : "";
};

const formatRecovery = ({ commandId, profile }: CliMutationRecovery): string =>
  profile === undefined
    ? `Outcome unknown. Recover with:\n  maia receipt show ${commandId}\n`
    : `Outcome unknown. Start the Node of profile ${profile}, then read the receipt:\n  maia-node --desktop --profile ${profile}\n  maia --profile ${profile} receipt show ${commandId}\n`;

const writeError = (error: ProtocolError, context: ErrorContext): void => {
  const { io, json, nodes, notFoundHint, recovery, usage: hint } = context;
  const leafHint =
    (error.code === "resource_not_found" ? notFoundHint : undefined) ??
    context.hint;
  if (json) {
    const output: CliErrorOutput = {
      error,
      ok: false,
      ...(nodes === undefined ? {} : { nodes }),
      ...(recovery === undefined ? {} : { recovery }),
      ...(leafHint === undefined ? {} : { hint: leafHint }),
      ...hint,
    };
    io.stderr(jsonLine(output));
    return;
  }
  const usage = formatUsageHint(error, hint);
  const recoveryHint = recovery === undefined ? "" : formatRecovery(recovery);
  const hintLine = leafHint === undefined ? "" : `${leafHint}\n`;
  io.stderr(`maia: ${cell(error.message)}\n${hintLine}${recoveryHint}${usage}`);
};

/**
 * `held` is the protocol's HOLD_ADMISSION_ERROR_CODE, the `guard_*` codes its
 * retryable SESSION_GUARD_ERROR_CODES and `spawn_concurrency_exceeded` the
 * retryable spawn cap (D-320); literals keep the SDK out of startup.
 * `guard_depth_exceeded`, `spawn_depth_exceeded` and `spawn_fan_out_exceeded`
 * are absent and not retryable: a person must raise the guard or cap, so they
 * exit 70 like a conflict.
 */
const TEMPORARY_ERROR_CODES: ReadonlySet<string> = new Set([
  "guard_leases_per_session_exceeded",
  "guard_live_children_exceeded",
  "guard_messages_per_minute_exceeded",
  "held",
  "saturated",
  "spawn_concurrency_exceeded",
]);

/**
 * `role_denied`: a Session credential asked for an operation outside its role.
 * `session_message_cross_project`: a Session messaged a Session of another
 * Project.
 * `session_spawn_wider`: a child asked for more host authority or a wider
 * permission mode than its parent holds.
 * `terminal_program_not_admitted`: the Node's Terminal policy does not list
 * the shell or program.
 */
const PERMISSION_ERROR_CODES: ReadonlySet<string> = new Set([
  "authentication_failed",
  "authorization_failed",
  "context_override_forbidden",
  "permission_denied",
  "role_denied",
  "session_command_refused",
  "session_message_cross_project",
  "session_spawn_wider",
  "terminal_program_not_admitted",
]);

/**
 * `node_ambiguous`: two Nodes hold the ID; `--node` settles it.
 * `turn_attachment_refused`: a file the Session's limits do not admit.
 */
const USAGE_ERROR_CODES: ReadonlySet<string> = new Set([
  "command_not_implemented",
  "invalid_argument",
  "node_ambiguous",
  "turn_attachment_refused",
]);

/**
 * The Node, or the platform or containment a command needs, is unavailable:
 * a Terminal the Node recorded as unavailable is one, and so is a Node that
 * does not serve this client's protocol version (`protocol_incompatible`: its
 * message is the update prompt), or a host that lacks what an executor's
 * sandbox needs (`host_*`: the owner fixes the host).
 */
const UNAVAILABLE_ERROR_CODES: ReadonlySet<string> = new Set([
  "host_bubblewrap_missing",
  "host_read_denial_in_tmp",
  "host_socat_missing",
  "host_user_namespaces_restricted",
  "node_context_unavailable",
  "node_unavailable",
  "platform_unsupported",
  "protocol_incompatible",
  "terminal_containment_unsupported",
]);

export const reportError = (
  error: ProtocolError,
  context: ErrorContext,
): number => {
  writeError(error, context);
  return exitCodeOf(error);
};

/** The exit code a command reports for `error`. */
export const exitCodeOf = (error: ProtocolError): number => {
  if (USAGE_ERROR_CODES.has(error.code)) return EXIT_USAGE;
  if (
    error.code === "resource_not_found" ||
    error.code === "port_lease_not_found"
  )
    return EXIT_DATA_NOT_FOUND;
  if (PERMISSION_ERROR_CODES.has(error.code)) return EXIT_PERMISSION;
  if (UNAVAILABLE_ERROR_CODES.has(error.code)) return EXIT_UNAVAILABLE;
  if (error.code === "deadline_exceeded") return EXIT_DEADLINE;
  if (error.code === "outcome_unknown") return EXIT_OUTCOME_UNKNOWN;
  if (TEMPORARY_ERROR_CODES.has(error.code)) return EXIT_TEMPORARY;
  if (error.retryable) return EXIT_TEMPORARY;
  return EXIT_SOFTWARE;
};

/** How a leaf presents a Node value: its result, and that result for a person. */
/** The next step a leaf names for a refusal, or none. */
type RefusalHint = (error: ProtocolError) => string | undefined;

export type NodeResultPresenter<TValue, TResult extends CliCommandOutput> = {
  readonly refusalHint?: RefusalHint;
  readonly toResult: (value: TValue) => TResult;
  readonly toText: (result: TResult) => string;
};

/** A Node result: its error with any recovery, or the leaf's success. */
export const writeNodeResult = <TValue, TResult extends CliCommandOutput>(
  result: CliNodeResult<TValue>,
  context: OutputContext,
  { refusalHint, toResult, toText }: NodeResultPresenter<TValue, TResult>,
): number => {
  if (!result.ok) {
    const hint = refusalHint?.(result.error);
    return reportError(result.error, {
      ...context,
      ...(hint === undefined ? {} : { hint }),
      ...(result.recovery === undefined ? {} : { recovery: result.recovery }),
    });
  }
  writeSuccess(toResult(result.value), context, toText);
  return 0;
};
