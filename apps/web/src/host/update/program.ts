import { MaiaClientError } from "@maiaos/sdk";
import {
  applyShellUpdate,
  readShellUpdateStatus,
  reportShellPageBusy,
  type ShellUpdateApplied,
  type ShellUpdateInvoke,
  type ShellUpdateStatus,
  type ShellUpdateWhen,
} from "@maiaos/sdk/shell";
import { Effect, Option, Ref, Schedule, SubscriptionRef } from "effect";

/** The shell's update commands, lifted into Effect; a refusal is the SDK's typed error. */
export type ShellUpdateCalls = {
  readonly apply: (
    when: ShellUpdateWhen,
  ) => Effect.Effect<ShellUpdateApplied, MaiaClientError>;
  readonly pageBusy: (busy: boolean) => Effect.Effect<void, MaiaClientError>;
  readonly status: Effect.Effect<ShellUpdateStatus, MaiaClientError>;
};

const clientError = (error: unknown) =>
  error instanceof MaiaClientError
    ? error
    : new MaiaClientError("transport_failure", "The shell did not answer.", {
        cause: error,
      });

/** The SDK's update calls over the host's `invoke`. */
export const shellUpdateCallsOf = (
  invoke: ShellUpdateInvoke,
): ShellUpdateCalls => ({
  apply: (when) =>
    Effect.tryPromise({
      catch: clientError,
      try: () => applyShellUpdate(invoke, when),
    }),
  pageBusy: (busy) =>
    Effect.tryPromise({
      catch: clientError,
      try: () => reportShellPageBusy(invoke, busy),
    }),
  status: Effect.tryPromise({
    catch: clientError,
    try: () => readShellUpdateStatus(invoke),
  }),
});

/**
 * What the update card shows:
 * - `none`: no update is ready, or the person chose Later for this version;
 * - `offer`: a ready update, and whether a running turn makes the page busy;
 * - `updating`: the shell installs the update and restarts;
 * - `waiting`: the shell restarts onto the update once the page is idle;
 * - `failed`: the install failed and the app keeps its version.
 */
export type UpdateCard =
  | { readonly busy: boolean; readonly kind: "offer"; readonly version: string }
  | { readonly kind: "failed"; readonly version: string }
  | { readonly kind: "none" }
  | { readonly kind: "updating"; readonly version: string }
  | { readonly kind: "waiting"; readonly version: string };

/** The card's program: its state, the reads that keep it current, and what the buttons do. */
export type ShellUpdate = {
  /** Updates now, or once the page is idle. */
  readonly apply: (when: ShellUpdateWhen) => Effect.Effect<void>;
  /** Reads the shell and the Node every `UPDATE_CHECK` until the shell turns out to lack the update commands. */
  readonly follow: Effect.Effect<void>;
  /** Hides the card until another version is ready. */
  readonly later: Effect.Effect<void>;
  readonly state: SubscriptionRef.SubscriptionRef<UpdateCard>;
};

/** How often the page reads the shell's update status and the Node's idle state. */
export const UPDATE_CHECK = "10 seconds";

const NONE: UpdateCard = { kind: "none" };

/** What one read found: the shell's status, whether the page is busy, and the version the person put off. */
type Reading = {
  readonly busy: boolean;
  readonly dismissed: Option.Option<string>;
  readonly status: ShellUpdateStatus;
};

/** The version of the update the shell holds ready, if any. */
const readyVersion = (status: ShellUpdateStatus): Option.Option<string> =>
  status.nativeUpdate?.ready === true
    ? Option.some(status.nativeUpdate.version)
    : Option.none();

/** The card after a read: a step the person started stays until the shell's answer ends it. */
const cardAfterRead = (card: UpdateCard, reading: Reading): UpdateCard => {
  const ready = readyVersion(reading.status);
  if (Option.isNone(ready)) return card.kind === "updating" ? card : NONE;
  const version = ready.value;
  if (Option.contains(reading.dismissed, version)) return NONE;
  const started = card.kind === "updating" || card.kind === "waiting";
  return started && card.version === version
    ? card
    : { busy: reading.busy, kind: "offer", version };
};

/** The card after the shell answered an apply of `version`. */
const cardAfterApply = (
  outcome: ShellUpdateApplied,
  version: string,
): UpdateCard =>
  (
    ({
      busy: { busy: true, kind: "offer", version },
      ["nothing_ready"]: NONE,
      restarting: { kind: "updating", version },
      ["waiting_for_idle"]: { kind: "waiting", version },
    }) as const satisfies Record<ShellUpdateApplied, UpdateCard>
  )[outcome];

/** What the program holds across reads. */
type Held = {
  readonly calls: ShellUpdateCalls;
  readonly dismissed: Ref.Ref<Option.Option<string>>;
  readonly nodeIdle: Effect.Effect<boolean, unknown>;
  /** The busy flag the shell last took. */
  readonly reported: Ref.Ref<Option.Option<boolean>>;
  readonly state: SubscriptionRef.SubscriptionRef<UpdateCard>;
};

/** Reads the Node's idle state and tells the shell a change; a Node that does not answer counts as busy. */
const reportBusy = ({ calls, nodeIdle, reported }: Held) =>
  Effect.gen(function* () {
    const idle = yield* Effect.option(nodeIdle);
    const last = yield* Ref.get(reported);
    const busy = Option.match(idle, {
      onNone: () => true,
      onSome: (value) => !value,
    });
    if (!Option.contains(last, busy)) {
      yield* calls
        .pageBusy(busy)
        .pipe(
          Effect.andThen(Ref.set(reported, Option.some(busy))),
          Effect.ignore,
        );
    }
    return busy;
  });

/** The shell's status, none on a failed read; a shell that lacks the command fails. */
const statusRead = (calls: ShellUpdateCalls) =>
  calls.status.pipe(
    Effect.map(Option.some),
    Effect.catch((error) =>
      error.code === "invalid_request"
        ? Effect.fail(error)
        : Effect.succeed(Option.none<ShellUpdateStatus>()),
    ),
  );

/**
 * One read: the shell's status, then, with an update ready, the Node's
 * idle state, so a page with nothing to update sends the Node nothing.
 * The read fails when the shell lacks the update commands.
 */
const check = (held: Held) =>
  Effect.gen(function* () {
    const status = yield* statusRead(held.calls);
    if (Option.isNone(status)) return;
    const busy = Option.isSome(readyVersion(status.value))
      ? yield* reportBusy(held)
      : false;
    const dismissed = yield* Ref.get(held.dismissed);
    yield* SubscriptionRef.update(held.state, (card) =>
      cardAfterRead(card, { busy, dismissed, status: status.value }),
    );
  });

/**
 * Applies the offered update `when`, after a fresh read of the Node's
 * idle state, so a turn that started since the last read is not cut; a
 * failed apply shows the app keeps its version.
 */
const applyOf = (held: Held) => (when: ShellUpdateWhen) =>
  Effect.gen(function* () {
    const { calls, state } = held;
    const card = yield* SubscriptionRef.get(state);
    if (card.kind !== "offer") return;
    const { version } = card;
    if (when === "now") {
      yield* SubscriptionRef.set(state, { kind: "updating", version });
    }
    yield* reportBusy(held);
    const next = yield* calls.apply(when).pipe(
      Effect.map((outcome) => cardAfterApply(outcome, version)),
      Effect.orElseSucceed((): UpdateCard => ({ kind: "failed", version })),
    );
    yield* SubscriptionRef.set(state, next);
  });

/** Hides the card's version until another is ready. */
const laterOf = ({ dismissed, state }: Held) =>
  Effect.gen(function* () {
    const card = yield* SubscriptionRef.get(state);
    if (card.kind === "none") return;
    yield* Ref.set(dismissed, Option.some(card.version));
    yield* SubscriptionRef.set(state, NONE);
  });

/**
 * Makes the update card's program over the shell's calls and the Node's
 * idle read. While an update is ready, the page counts as busy when the
 * Node reports a Session that an update would interrupt (a turn, an
 * approval it waits for, a start or a stop) or does not answer, and the
 * page tells the shell each change.
 */
export const makeShellUpdate = (
  calls: ShellUpdateCalls,
  nodeIdle: Effect.Effect<boolean, unknown>,
): Effect.Effect<ShellUpdate> =>
  Effect.gen(function* () {
    const held: Held = {
      calls,
      dismissed: yield* Ref.make(Option.none<string>()),
      nodeIdle,
      reported: yield* Ref.make(Option.none<boolean>()),
      state: yield* SubscriptionRef.make<UpdateCard>(NONE),
    };
    return {
      apply: applyOf(held),
      follow: check(held).pipe(
        Effect.repeat(Schedule.spaced(UPDATE_CHECK)),
        Effect.ignore,
      ),
      later: laterOf(held),
      state: held.state,
    };
  });
