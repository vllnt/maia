import { Duration, Effect, Option, Schema } from "effect";

import { MaiaClientError } from "../request/index.js";

import { bridgeClientError, shellBridgePolicy } from "./transport.js";

/** The native names of the first host: its ready command, and itself as the owner of a Node it started. */
const HOST = { owner: "desktop", readyCommand: "desktop_ready" } as const;

/** The shell's three boot commands, as the host's `invoke` offers them; none takes a parameter. */
export type ShellLifecycleInvoke = (
  command:
    "node_lifecycle_start" | "node_lifecycle_status" | typeof HOST.readyCommand,
) => Promise<unknown>;

/**
 * Why the shell has no usable Node. The union lists the reasons the shell
 * declares and stays open, so a reason a newer shell adds reaches the caller
 * unchanged. `invalid_response` and `unknown` are the SDK's own: the answer
 * was no lifecycle record, or the record gave no reason of 1 to 128
 * characters.
 */
export type ShellNodeLifecycleReason =
  | "executable_invalid"
  | "exited_after_ready"
  | "exited_before_ready"
  | "identity_mismatch"
  | "invalid_response"
  | "node_not_running"
  | "platform_unsupported"
  | "profile_invalid"
  | "readiness_invalid"
  | "readiness_timeout"
  | "spawn_failed"
  | "unknown"
  | (string & Record<never, never>);

/**
 * What the shell knows about the Node on its machine. `ready` comes from the
 * shell alone, which authenticated that Node: `owner` is `shell` when the
 * shell started it and stops it on exit, `external` when another process
 * did. A page never infers readiness.
 */
export type ShellNodeLifecycle =
  | {
      readonly instanceId: string;
      readonly owner: "external" | "shell";
      readonly pid: number;
      readonly profile: string;
      readonly state: "ready";
    }
  | { readonly profile: string; readonly state: "starting" }
  | {
      readonly reason: ShellNodeLifecycleReason;
      readonly state: "failed" | "unavailable";
    }
  | { readonly state: "detecting" };

const text = Schema.String.check(Schema.isBetweenLength(1, 128));

/** The largest process ID the shell can report: an unsigned 32-bit integer. */
const MAXIMUM_PID = 4_294_967_295;

/** The shell's tagged record. Decoding drops a field it does not list, so a newer shell may add one. */
const recordSchema = Schema.Union([
  Schema.Struct({ state: Schema.Literal("detecting") }),
  Schema.Struct({ profile: text, state: Schema.Literal("starting") }),
  Schema.Struct({
    instanceId: text,
    owner: Schema.Literals([HOST.owner, "external"]),
    pid: Schema.Number.check(
      Schema.isInt(),
      Schema.isBetween({ maximum: MAXIMUM_PID, minimum: 0 }),
    ),
    profile: text,
    state: Schema.Literal("ready"),
  }),
  Schema.Struct({
    reason: Schema.optional(Schema.Unknown),
    state: Schema.Literals(["failed", "unavailable"]),
  }),
]);

const decodeRecord = Schema.decodeUnknownOption(recordSchema);
const decodeReason = Schema.decodeUnknownOption(text);

/**
 * The shell's answer as a lifecycle. Anything that is not a whole record is
 * `unavailable`, never `ready`: a `ready` lacking a field is no evidence.
 */
const lifecycleOf = (answer: unknown): ShellNodeLifecycle =>
  Option.match(decodeRecord(answer), {
    onNone: () => ({ reason: "invalid_response", state: "unavailable" }),
    onSome: (record): ShellNodeLifecycle => {
      if (record.state === "detecting" || record.state === "starting")
        return record;
      if (record.state === "ready")
        return {
          ...record,
          owner: record.owner === "external" ? "external" : "shell",
        };
      return {
        reason: Option.getOrElse(decodeReason(record.reason), () => "unknown"),
        state: record.state,
      };
    },
  });

/** One boot command; the shell's refusal becomes the SDK's error. */
const call = (
  invoke: ShellLifecycleInvoke,
  command: Parameters<ShellLifecycleInvoke>[0],
) =>
  Effect.tryPromise({
    catch: bridgeClientError,
    try: () => invoke(command),
  });

/** How long the page waits on a quick boot command: the bridge's deadline, then its cancellation deadline. */
const ANSWER_DEADLINE = Duration.sum(
  Duration.millis(shellBridgePolicy.deadlineMs),
  Duration.fromInputUnsafe(shellBridgePolicy.cancellationDeadline),
);

/** A boot command the shell answers at once or within its own short bound; a host that never settles fails as a transport failure. */
const answered = (
  invoke: ShellLifecycleInvoke,
  command: Parameters<ShellLifecycleInvoke>[0],
) =>
  Effect.timeoutOrElse(call(invoke, command), {
    duration: ANSWER_DEADLINE,
    orElse: () =>
      Effect.fail(
        new MaiaClientError(
          "transport_failure",
          "The shell did not answer the boot command.",
        ),
      ),
  });

/** The three boot calls as Effect values; each Promise function below runs one once. */
export const shellLifecycle = {
  read: (invoke: ShellLifecycleInvoke) =>
    Effect.map(answered(invoke, "node_lifecycle_status"), lifecycleOf),
  ready: (invoke: ShellLifecycleInvoke) =>
    Effect.flatMap(answered(invoke, HOST.readyCommand), (answer) =>
      answer === null
        ? Effect.void
        : Effect.fail(
            new MaiaClientError(
              "invalid_response",
              "The shell answered the ready report with a value.",
              { cause: answer },
            ),
          ),
    ),
  /** Not bounded here: the shell answers once its Node is ready or failed, which it bounds itself and may take far longer than a request. */
  start: (invoke: ShellLifecycleInvoke) =>
    Effect.map(call(invoke, "node_lifecycle_start"), lifecycleOf),
};

/**
 * Reads what the shell knows about its Node, through `node_lifecycle_status`.
 * The shell sends no event, so a page that waits for `ready` calls this
 * again. A refused call rejects with a `MaiaClientError`: `invalid_request`
 * when the shell denied this window or origin, `transport_failure` otherwise,
 * also when the host has not answered after 6 seconds.
 *
 * @param invoke - The host's command call.
 * @returns The shell's lifecycle record, decoded.
 * @example
 * const lifecycle = await readShellNodeLifecycle(invoke);
 */
export const readShellNodeLifecycle = (
  invoke: ShellLifecycleInvoke,
): Promise<ShellNodeLifecycle> =>
  Effect.runPromise(shellLifecycle.read(invoke));

/**
 * Asks the shell to start its Node, through `node_lifecycle_start`, and
 * answers the lifecycle the shell reports once it tried. It rejects as
 * `readShellNodeLifecycle` does, except that the page sets it no deadline:
 * the shell waits for its Node under a bound of its own.
 *
 * @param invoke - The host's command call.
 * @returns The shell's lifecycle record after the start, decoded.
 * @example
 * const lifecycle = await startShellNode(invoke);
 */
export const startShellNode = (
  invoke: ShellLifecycleInvoke,
): Promise<ShellNodeLifecycle> =>
  Effect.runPromise(shellLifecycle.start(invoke));

/**
 * Tells the shell that the page mounted. The shell records the report when
 * its launcher named a ready file, does nothing otherwise, and answers `null`
 * either way; any other answer rejects with `invalid_response`, and a
 * refusal or no answer after 6 seconds with `transport_failure`.
 *
 * @param invoke - The host's command call.
 * @returns Nothing, once the shell answered `null`.
 * @example
 * await reportShellReady(invoke);
 */
export const reportShellReady = (invoke: ShellLifecycleInvoke): Promise<void> =>
  Effect.runPromise(shellLifecycle.ready(invoke));
