import { Effect, Option, Schema } from "effect";

import { MaiaClientError } from "../request/index.js";

import { ANSWER_DEADLINE } from "./lifecycle/index.js";
import { bridgeClientError } from "./transport/index.js";

/** The shell's three update commands, as the host's `invoke` offers them: the status read takes no parameter, the busy report and the apply one record each. */
export type ShellUpdateInvoke = (
  command: "page_busy_set" | "shell_update_apply" | "shell_update_status",
  parameters?: { readonly busy: boolean } | { readonly when: ShellUpdateWhen },
) => Promise<unknown>;

/** When the shell applies a ready update: at once, or once the page reports itself idle. */
export type ShellUpdateWhen = "idle" | "now";

/**
 * What the shell did with an apply: `restarting` onto the ready update,
 * `waiting_for_idle` until the page reports itself idle, or nothing,
 * because the page is `busy` (for an apply `now`) or no update is ready
 * (`nothing_ready`).
 */
export type ShellUpdateApplied =
  "busy" | "nothing_ready" | "restarting" | "waiting_for_idle";

/**
 * What the shell knows about updates of the page and of itself.
 * `bundleVersion` is the web bundle the shell loaded. `pendingBundle` names a
 * bundle the shell holds and has not made live, `nativeUpdate` a newer native
 * shell with its `ready` flag, and `fallback` a bundle the shell left for
 * another and why. Each of the three is `null` when the shell reported none.
 * Every string has 1 to 128 characters.
 */
export type ShellUpdateStatus = {
  readonly bundleVersion: string;
  readonly fallback: null | {
    readonly from: string;
    readonly reason: string;
    readonly to: string;
  };
  readonly nativeUpdate: null | {
    readonly ready: boolean;
    readonly version: string;
  };
  readonly pendingBundle: null | { readonly version: string };
};

const text = Schema.String.check(Schema.isBetweenLength(1, 128));

/** The shell's update status record. Decoding drops a field it does not list, so a newer shell may add one; a part may be absent or `null`. */
const statusSchema = Schema.Struct({
  bundleVersion: text,
  fallback: Schema.optional(
    Schema.NullOr(Schema.Struct({ from: text, reason: text, to: text })),
  ),
  nativeUpdate: Schema.optional(
    Schema.NullOr(Schema.Struct({ ready: Schema.Boolean, version: text })),
  ),
  pendingBundle: Schema.optional(
    Schema.NullOr(Schema.Struct({ version: text })),
  ),
});

const decodeStatus = Schema.decodeUnknownOption(statusSchema);

const decodeApplied = Schema.decodeUnknownOption(
  Schema.Struct({
    outcome: Schema.Literals([
      "busy",
      "nothing_ready",
      "restarting",
      "waiting_for_idle",
    ]),
  }),
);

/** A part of the record as the status holds it: `null` when the shell left it out or sent `null`. */
const partOf = <TPart extends object>(
  part: null | TPart | undefined,
): null | TPart => Option.getOrNull(Option.fromNullishOr(part));

/**
 * The shell's answer as an update status. A part the shell left out reads
 * `null`; a part that is present and not whole fails the record, because half
 * a part is no evidence that nothing is pending.
 */
const statusOf = (
  answer: unknown,
): Effect.Effect<ShellUpdateStatus, MaiaClientError> =>
  Option.match(decodeStatus(answer), {
    onNone: () =>
      Effect.fail(
        new MaiaClientError(
          "invalid_response",
          "The shell answered the update status with no status record.",
          { cause: answer },
        ),
      ),
    onSome: ({ bundleVersion, fallback, nativeUpdate, pendingBundle }) =>
      Effect.succeed({
        bundleVersion,
        fallback: partOf(fallback),
        nativeUpdate: partOf(nativeUpdate),
        pendingBundle: partOf(pendingBundle),
      }),
  });

/**
 * A rejected update command as the SDK's error. A bare string is the host's
 * own refusal, made before any handler of the shell ran: a shell that does
 * not list the command rejects with one. A caller tells it from a transport
 * failure by its code. Anything else maps as the transport maps it.
 */
const updateClientError = (error: unknown): MaiaClientError =>
  typeof error === "string"
    ? new MaiaClientError(
        "invalid_request",
        "The shell does not offer the update command.",
        { cause: error },
      )
    : bridgeClientError(error);

/** An update command the shell answers at once; a host that never settles fails as a transport failure. */
const answered = (send: () => Promise<unknown>) =>
  Effect.timeoutOrElse(
    Effect.tryPromise({ catch: updateClientError, try: () => send() }),
    {
      duration: ANSWER_DEADLINE,
      orElse: () =>
        Effect.fail(
          new MaiaClientError(
            "transport_failure",
            "The shell did not answer the update command.",
          ),
        ),
    },
  );

/** The status read, the busy report and the apply as Effect values; each Promise function below runs one once. */
export const shellUpdate = {
  apply: (invoke: ShellUpdateInvoke, when: ShellUpdateWhen) =>
    Effect.flatMap(
      answered(() => invoke("shell_update_apply", { when })),
      (answer) =>
        Option.match(decodeApplied(answer), {
          onNone: () =>
            Effect.fail(
              new MaiaClientError(
                "invalid_response",
                "The shell answered the update apply with no outcome.",
                { cause: answer },
              ),
            ),
          onSome: ({ outcome }) => Effect.succeed<ShellUpdateApplied>(outcome),
        }),
    ),
  pageBusy: (invoke: ShellUpdateInvoke, busy: boolean) =>
    Effect.flatMap(
      answered(() => invoke("page_busy_set", { busy })),
      (answer) =>
        answer === null
          ? Effect.void
          : Effect.fail(
              new MaiaClientError(
                "invalid_response",
                "The shell answered the busy report with a value.",
                { cause: answer },
              ),
            ),
    ),
  status: (invoke: ShellUpdateInvoke) =>
    Effect.flatMap(
      answered(() => invoke("shell_update_status")),
      statusOf,
    ),
};

/**
 * Reads what the shell knows about updates, through `shell_update_status`,
 * asking the shell once, with no retry and no cache. An answer that is not a
 * whole status record rejects with `invalid_response`. A shell without the
 * command rejects with `invalid_request`, as does one that denied this
 * window or origin; any other refusal, and a host that has not answered
 * after 6 seconds, rejects with `transport_failure`.
 *
 * @param invoke - The host's command call.
 * @returns The shell's update status, decoded.
 * @example
 * const { pendingBundle } = await readShellUpdateStatus(invoke);
 */
export const readShellUpdateStatus = (
  invoke: ShellUpdateInvoke,
): Promise<ShellUpdateStatus> => Effect.runPromise(shellUpdate.status(invoke));

/**
 * Tells the shell whether the page is busy, through `page_busy_set`. Every
 * call reaches the shell once, with no retry, no cache and no debounce: the
 * page owns when it calls. It resolves on the shell's `null` answer, rejects
 * any other with `invalid_response`, and rejects a refusal as
 * `readShellUpdateStatus` does.
 *
 * @param invoke - The host's command call.
 * @param busy - Whether the page is busy now.
 * @returns Nothing, once the shell answered `null`.
 * @example
 * await reportShellPageBusy(invoke, true);
 */
export const reportShellPageBusy = (
  invoke: ShellUpdateInvoke,
  busy: boolean,
): Promise<void> => Effect.runPromise(shellUpdate.pageBusy(invoke, busy));

/**
 * Asks the shell to apply its ready native update, through
 * `shell_update_apply`, once, with no retry. `now` restarts the app onto the
 * update unless the page reported itself busy; `idle` restarts it at once
 * when the page is idle, or as soon as the page reports itself idle.
 * An answer that is no outcome rejects with `invalid_response`; refusals
 * and a host that never answers reject as `readShellUpdateStatus` does.
 *
 * @param invoke - The host's command call.
 * @param when - `now` or `idle`.
 * @returns What the shell did.
 * @example
 * const outcome = await applyShellUpdate(invoke, "idle");
 */
export const applyShellUpdate = (
  invoke: ShellUpdateInvoke,
  when: ShellUpdateWhen,
): Promise<ShellUpdateApplied> =>
  Effect.runPromise(shellUpdate.apply(invoke, when));
