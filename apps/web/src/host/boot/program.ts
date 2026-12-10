import { nextCompactId } from "@maiaos/client-core/id-generator";
import { MaiaClientError } from "@maiaos/sdk";
import {
  pairShellNode,
  readShellNodeLifecycle,
  reportShellReady,
  type ShellLifecycleInvoke,
  type ShellNodeLifecycle,
  type ShellPairInvoke,
  type ShellUnpairInvoke,
  startShellNode,
  unpairShellNode,
} from "@maiaos/sdk/shell";
import { Clock, Effect, Option, Ref, SubscriptionRef } from "effect";

/**
 * Where the boot screen stands:
 * - `looking` / `starting`: the shell is finding or starting the Node;
 * - `ready`: the shell authenticated the Node, and the page reads it;
 * - `missing`: no Node runs on this machine, so the screen offers a way to start one;
 * - `pairing`: the shell reaches a Node by pairing and holds no credential,
 *   so the screen offers pairing by code; `pending` while a pairing runs,
 *   `failure` when the last one failed;
 * - `failed` / `unavailable`: the shell names why, in its reason.
 */
export type BootState =
  | {
      readonly failure?: string;
      readonly pending?: true;
      readonly step: "pairing";
    }
  | { readonly instanceId: string; readonly step: "ready" }
  | { readonly reason: string; readonly step: "failed" }
  | { readonly reason: string; readonly step: "unavailable" }
  | { readonly step: "looking" }
  | { readonly step: "missing" }
  | { readonly step: "starting" };

/** What a person types to pair: the Node's origin and the one-time code. */
export type PairInput = { readonly code: string; readonly origin: string };

/** The shell's boot commands, lifted into Effect; a refusal is the SDK's typed error. */
export type BootLifecycle = {
  /** Pairs the shell by a one-time code; the shell keeps the credential. */
  readonly pair: (input: PairInput) => Effect.Effect<void, MaiaClientError>;
  readonly read: Effect.Effect<ShellNodeLifecycle, MaiaClientError>;
  /** Tells the shell the page mounted; once per page. */
  readonly ready: Effect.Effect<void, MaiaClientError>;
  readonly start: Effect.Effect<ShellNodeLifecycle, MaiaClientError>;
  /** Forgets the shell's pairing: the shell deletes the credential it keeps. */
  readonly unpair: Effect.Effect<void, MaiaClientError>;
};

const clientError = (error: unknown) =>
  error instanceof MaiaClientError
    ? error
    : new MaiaClientError("transport_failure", "The shell did not answer.", {
        cause: error,
      });

/** Fresh IDs for one pairing: the client the credential binds to, the command and the message. */
const pairingIds = Effect.all({
  clientId: nextCompactId("shell"),
  commandId: nextCompactId("command"),
  messageId: nextCompactId("message"),
});

/** The SDK's lifecycle calls over the host's `invoke`. */
export const shellLifecycleOf = (
  invoke: ShellLifecycleInvoke & ShellPairInvoke & ShellUnpairInvoke,
): BootLifecycle => ({
  pair: (input) =>
    pairingIds.pipe(
      Effect.flatMap((ids) =>
        Effect.tryPromise({
          catch: clientError,
          try: () => pairShellNode(invoke, { ...ids, ...input }),
        }),
      ),
      Effect.asVoid,
    ),
  read: Effect.tryPromise({
    catch: clientError,
    try: () => readShellNodeLifecycle(invoke),
  }),
  ready: Effect.tryPromise({
    catch: clientError,
    try: () => reportShellReady(invoke),
  }),
  start: Effect.tryPromise({
    catch: clientError,
    try: () => startShellNode(invoke),
  }),
  unpair: Effect.tryPromise({
    catch: clientError,
    try: () => unpairShellNode(invoke),
  }),
});

/** The pause between two status reads while the shell finds or starts the Node. */
export const BOOT_PAUSE = "250 millis";

/** How long the page waits on `looking` or `starting` before it calls the Node unavailable. */
export const BOOT_DEADLINE_MS = 60_000;

/** How often the page asks again once an answer settled. */
export const READY_RECHECK = "2 seconds";

/** The least time between two starts a person asks for with Retry. */
export const RETRY_SPACING_MS = 5000;

/** A lifecycle record as the screen's state. */
export const bootStateOf = (lifecycle: ShellNodeLifecycle): BootState => {
  switch (lifecycle.state) {
    case "detecting":
      return { step: "looking" };
    case "failed":
      return { reason: lifecycle.reason, step: "failed" };
    case "ready":
      return { instanceId: lifecycle.instanceId, step: "ready" };
    case "starting":
      return { step: "starting" };
    case "unavailable":
      if (lifecycle.reason === "node_not_running") return { step: "missing" };
      return lifecycle.reason === "not_paired"
        ? { step: "pairing" }
        : { reason: lifecycle.reason, step: "unavailable" };
  }
};

/** A refused boot command: the shell denied this window, or did not answer. */
const refusedState = (error: MaiaClientError): BootState => ({
  reason: error.code,
  step: "unavailable",
});

/**
 * The profile a lifecycle record names, else the one named before: `ready`
 * and `starting` always name one, `failed` and `unavailable` when the shell
 * reported it, and `detecting` never.
 */
const profileOf = (
  lifecycle: ShellNodeLifecycle,
  before: Option.Option<string>,
): Option.Option<string> =>
  lifecycle.state === "detecting"
    ? before
    : Option.orElse(Option.fromUndefinedOr(lifecycle.profile), () => before);

const waiting = (state: BootState) =>
  state.step === "looking" || state.step === "starting";

const TIMED_OUT: BootState = {
  reason: "readiness_timeout",
  step: "unavailable",
};

/** What the boot program keeps: the shell's calls, the screen's state, the last profile named and the last start. */
type BootReferences = {
  readonly lastStart: Ref.Ref<number>;
  readonly lifecycle: BootLifecycle;
  readonly profile: Ref.Ref<Option.Option<string>>;
  readonly state: SubscriptionRef.SubscriptionRef<BootState>;
};

/**
 * Shows `next`. A read that still finds the shell unpaired keeps the pairing
 * form as it stands, so a recheck never clears a pairing that runs or the
 * reason the last one failed.
 */
const show = (references: BootReferences, next: BootState) =>
  SubscriptionRef.modify(references.state, (now) => {
    const shown =
      now.step === "pairing" && next.step === "pairing" ? now : next;
    return [shown, shown] as const;
  });

/** One answer of the shell, shown; a refusal shows as unavailable, with the shell's code as the reason. */
const settle = (
  references: BootReferences,
  answer: Effect.Effect<ShellNodeLifecycle, MaiaClientError>,
): Effect.Effect<BootState> =>
  answer.pipe(
    Effect.flatMap((lifecycle) =>
      Ref.update(references.profile, (before) =>
        profileOf(lifecycle, before),
      ).pipe(Effect.as(bootStateOf(lifecycle))),
    ),
    Effect.catch((error: MaiaClientError) =>
      Effect.succeed(refusedState(error)),
    ),
    Effect.flatMap((next) => show(references, next)),
  );

const start = (references: BootReferences) =>
  Clock.currentTimeMillis.pipe(
    Effect.flatMap((now) => Ref.set(references.lastStart, now)),
    Effect.andThen(settle(references, references.lifecycle.start)),
  );

const followFrom = (
  references: BootReferences,
  now: BootState,
  since: number,
): Effect.Effect<BootState> =>
  waiting(now)
    ? Effect.sleep(BOOT_PAUSE).pipe(
        Effect.andThen(Clock.currentTimeMillis),
        Effect.flatMap((at) =>
          at - since >= BOOT_DEADLINE_MS
            ? show(references, TIMED_OUT)
            : settle(references, references.lifecycle.read).pipe(
                Effect.flatMap((next) => followFrom(references, next, since)),
              ),
        ),
      )
    : Effect.succeed(now);

/** Reads again every 250 ms while the shell looks or starts, until the page's deadline. */
const follow = (references: BootReferences, from: BootState) =>
  Clock.currentTimeMillis.pipe(
    Effect.flatMap((since) => followFrom(references, from, since)),
  );

/** The first read, and one start when no Node is ready. */
const bootOnce = (references: BootReferences) =>
  settle(references, references.lifecycle.read).pipe(
    Effect.flatMap((first) =>
      first.step === "ready" ? Effect.succeed(first) : start(references),
    ),
    Effect.flatMap((first) => follow(references, first)),
  );

/** A person's Retry: a start again, at most once per 5 s, since a start is idempotent but not free. */
const retryOf = (references: BootReferences) =>
  Effect.all([Clock.currentTimeMillis, Ref.get(references.lastStart)]).pipe(
    Effect.flatMap(([now, last]) =>
      now - last < RETRY_SPACING_MS
        ? Effect.void
        : show(references, { step: "starting" }).pipe(
            Effect.andThen(start(references)),
            Effect.flatMap((started) => follow(references, started)),
            Effect.asVoid,
          ),
    ),
  );

/** What the pairing form says when a pairing failed: the SDK's plain words. */
const pairingFailure = (error: MaiaClientError): BootState => ({
  failure: error.message,
  step: "pairing",
});

/**
 * A person's Pair: the shell redeems the code once, then the page reads its
 * status, which is `ready` when the shell now holds a credential. A pairing
 * that fails shows its reason on the form; a second Pair while one runs does
 * nothing.
 */
const pairOf =
  (references: BootReferences) =>
  (input: PairInput): Effect.Effect<void> =>
    SubscriptionRef.modify(references.state, (now) =>
      now.step === "pairing" && now.pending !== true
        ? ([true, { pending: true, step: "pairing" }] as const)
        : ([false, now] as const),
    ).pipe(
      Effect.flatMap((admitted) =>
        admitted
          ? references.lifecycle.pair(input).pipe(
              Effect.matchEffect({
                onFailure: (error) =>
                  SubscriptionRef.set(references.state, pairingFailure(error)),
                onSuccess: () =>
                  SubscriptionRef.set(references.state, {
                    step: "looking",
                  }).pipe(
                    Effect.andThen(
                      settle(references, references.lifecycle.read),
                    ),
                    Effect.asVoid,
                  ),
              }),
            )
          : Effect.void,
      ),
    );

/**
 * A sign-out on a shell that pairs: the shell forgets its pairing, then the
 * page reads its status at once, which is `not_paired`, so the pairing form
 * shows. A shell that could not forget it still holds it, and the read
 * shows that instead.
 */
const forgetOf = (references: BootReferences): Effect.Effect<void> =>
  references.lifecycle.unpair.pipe(
    Effect.ignore,
    Effect.andThen(settle(references, references.lifecycle.read)),
    Effect.asVoid,
  );

/**
 * Reads the status again every 2 s once an answer settled: a Node that
 * went away shows the screen again, keeping the page's drafts, and one
 * the person started from a terminal opens without a Retry.
 */
const recheckOf = (references: BootReferences): Effect.Effect<never> =>
  Effect.sleep(READY_RECHECK).pipe(
    Effect.andThen(SubscriptionRef.get(references.state)),
    Effect.flatMap((now) =>
      waiting(now)
        ? Effect.void
        : settle(references, references.lifecycle.read).pipe(
            Effect.flatMap((next) => follow(references, next)),
          ),
    ),
    Effect.andThen(Effect.suspend(() => recheckOf(references))),
  );

/**
 * The boot screen's program. `run` reads the shell's status and asks for a
 * start once when no Node is ready. While the shell looks or starts, it
 * reads again every 250 ms until an answer settles or the page's own
 * deadline passes, then rechecks every 2 s for the page's life. `retry`
 * asks for a start again, at most once per 5 s. `pair` pairs a shell that
 * reaches its Node by pairing, and `forget` makes it forget that pairing.
 * `refresh` reads the status once, after the shell's Nodes changed.
 * `profile` is the last profile the shell named, none before it named one.
 */
export const makeBoot = (lifecycle: BootLifecycle) =>
  Effect.gen(function* () {
    const references: BootReferences = {
      lastStart: yield* Ref.make(Number.NEGATIVE_INFINITY),
      lifecycle,
      profile: yield* Ref.make(Option.none<string>()),
      state: yield* SubscriptionRef.make<BootState>({ step: "looking" }),
    };
    return {
      forget: forgetOf(references),
      pair: pairOf(references),
      profile: Ref.get(references.profile).pipe(
        Effect.map(Option.getOrUndefined),
      ),
      refresh: Effect.asVoid(settle(references, references.lifecycle.read)),
      retry: retryOf(references),
      run: bootOnce(references).pipe(Effect.andThen(recheckOf(references))),
      state: references.state,
    };
  });

/** A boot program: its state, its run for the page's life, a person's Retry and the profile. */
export type Boot = Effect.Success<ReturnType<typeof makeBoot>>;
