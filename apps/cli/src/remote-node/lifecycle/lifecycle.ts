import type { LocalNodeStatusResult, ProtocolError } from "@maiaos/sdk";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Data from "effect/Data";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";

import {
  discoveryError,
  discoveryFolderUnusable,
  discoveryReason,
  outcomeCanBeAmbiguous,
} from "../../local-node/index.js";
import type {
  NodeExit,
  StartLocalNode,
} from "../../local-node/launch/index.js";

/**
 * What `node start` needs of this machine: its Node's status through the SDK
 * and the launcher. The runner in `commands.ts` takes it from the command's
 * dependencies.
 */
export type LocalLifecycle = {
  readonly profile?: string;
  readonly readStatus: () => Effect.Effect<
    LocalNodeStatusResult,
    unknown,
    SecureRandom.SecureRandom
  >;
  readonly startLocalNode: StartLocalNode;
  /** This CLI's version: a start launches no `maia-node` of another. */
  readonly version: string;
};

/** How long a start waits for the Node to answer ready. */
export const START_DEADLINE = Duration.seconds(60);
const POLL = Schedule.spaced(Duration.millis(250));
/**
 * The exit code `maia-node` gives for a failure worth a retry, such as a
 * profile lock that another Node still holds: one that starts and has not
 * published its descriptor yet, or one that stops and has not released it.
 */
const EXIT_TEMPORARY_FAILURE = 75;
/** The wait before a relaunch: 0.5 s, doubled per launch, at most 5 s. */
const relaunchDelay = (launches: number) =>
  Duration.millis(Math.min(500 * 2 ** (launches - 1), 5000));

/** A Node failure that is already the protocol error the command reports. */
export class LifecycleError extends Data.TaggedError("LifecycleError")<{
  readonly error: ProtocolError;
}> {}

const fail = (code: string, message: string, retryable: boolean) =>
  new LifecycleError({ error: { code, message, retryable } });

const withProfile = (command: string, profile: string | undefined): string =>
  profile === undefined ? command : `${command} --profile ${profile}`;

const readStatus = (lifecycle: LocalLifecycle) =>
  Effect.suspend(() => lifecycle.readStatus());

/**
 * What a status read finds: a ready Node, nothing at all, or a Node that is
 * there but unsettled. A Node that refuses, or a profile this machine cannot
 * resolve, fails with the discovery's own error: a launch cannot fix it.
 */
type Presence =
  | { readonly status: LocalNodeStatusResult; readonly tag: "ready" }
  | { readonly tag: "absent" | "unsettled" };

/**
 * `transport_failed` means nothing answers: no descriptor, or a Node whose
 * process ended. A status read whose outcome is unknown also got no answer: the
 * SDK reports it for a request it sent to the endpoint of a crashed Node's
 * descriptor, which refuses the connection. Either way the start launches
 * `maia-node`, whose profile lock decides: it takes over the lock of a Node
 * whose process ended and refuses (exit 75) beside one that still runs, so
 * a live Node keeps its lock and the start looks again after a backoff.
 * `discovery_invalid` comes from a Node that answers with an identity that
 * does not check out yet (it starts or stops) or from a descriptor folder
 * that is unsafe; neither is a stale descriptor, so the start waits for it
 * to settle, within its deadline, and launches nothing beside it. A
 * descriptor folder that a file in its path keeps from ever existing is no
 * Node to wait for: the start refuses at once, naming the runtime root.
 */
const observe = (lifecycle: LocalLifecycle) =>
  readStatus(lifecycle).pipe(
    Effect.map((status): Presence =>
      status.lifecycle === "ready"
        ? { status, tag: "ready" }
        : { tag: "unsettled" },
    ),
    Effect.catch((error) => {
      const reason = discoveryReason(error);
      const refusal = discoveryError(error);
      if (discoveryFolderUnusable(error) && refusal !== undefined)
        return Effect.fail(
          new LifecycleError({ error: { ...refusal, retryable: false } }),
        );
      if (reason === "transport_failed" || outcomeCanBeAmbiguous(error))
        return Effect.succeed<Presence>({ tag: "absent" });
      if (reason !== "discovery_invalid" && refusal !== undefined)
        return Effect.fail(new LifecycleError({ error: refusal }));
      return Effect.succeed<Presence>({ tag: "unsettled" });
    }),
  );

/** Polls until the Node answers ready or nothing is there. */
const settled = (lifecycle: LocalLifecycle) =>
  observe(lifecycle).pipe(
    Effect.repeat({
      schedule: POLL,
      until: (presence) => presence.tag !== "unsettled",
    }),
  );

const notReady = () => fail("node_unavailable", "not ready", true);

/** Polls until the Node answers ready; discovery and status stay the SDK's. */
const answersReady = (lifecycle: LocalLifecycle) =>
  readStatus(lifecycle).pipe(
    Effect.mapError(notReady),
    Effect.flatMap((status) =>
      status.lifecycle === "ready"
        ? Effect.succeed(status)
        : Effect.fail(notReady()),
    ),
    Effect.retry({ schedule: POLL }),
  );

/** The Node a start ends with, and whether this command's own start brought it up. */
export type Started = {
  readonly launched: boolean;
  readonly status: LocalNodeStatusResult;
};

type Outcome =
  | { readonly exit: NodeExit; readonly tag: "exited" }
  | { readonly status: LocalNodeStatusResult; readonly tag: "ready" };

/** One start: a ready Node, or how a process that ended before readiness exited. */
const launchOnce = (lifecycle: LocalLifecycle) =>
  Effect.scoped(
    Effect.gen(function* () {
      const launched = yield* lifecycle
        .startLocalNode(lifecycle.profile, lifecycle.version)
        .pipe(
          Effect.mapError((error) =>
            fail("node_unavailable", error.message, false),
          ),
        );
      return yield* answersReady(lifecycle).pipe(
        Effect.map((status): Outcome => ({ status, tag: "ready" })),
        Effect.raceFirst(
          Effect.map(launched.exited, (exit): Outcome => ({
            exit,
            tag: "exited",
          })),
        ),
      );
    }),
  );

/** The longest message a protocol error holds (`protocolErrorSchema`). */
const MAX_MESSAGE = 1024;

/**
 * The reason a Node wrote, after the words that say it did not start. A
 * message past the protocol's limit keeps its start up to the limit, never
 * half of a surrogate pair, and ends in `...`, which tells the person the
 * rest is missing.
 */
const notStarted = (reason: string): string => {
  const message = `The Node did not start: ${reason}`;
  if (message.length <= MAX_MESSAGE) return message;
  const kept = message
    .slice(0, MAX_MESSAGE - 3)
    .replace(/[\uD800-\uDBFF]$/u, "");
  return `${kept}...`;
};

/**
 * A Node that ended before readiness: the reason it wrote, as `maia-node`
 * prints it (`notStarted`), or, when it wrote none, its exit code and where
 * to look.
 */
const exitedEarly = (profile: string | undefined, { code, error }: NodeExit) =>
  error === undefined
    ? fail(
        "node_unavailable",
        `The Node did not start: maia-node exited with code ${String(code)} before it was ready. Run '${withProfile("maia-node", profile)}' to see why.`,
        true,
      )
    : fail("node_unavailable", notStarted(error.message), error.retryable);

/**
 * A user's home folder at the start of a path: its last part names the
 * account.
 */
const HOME_FOLDER = /(?<=^|[\s'"=:(])\/(?:home|Users)\/[^/\s'"]+/gu;

/**
 * The failure for `--json` output, which programs keep and pass on: each
 * home folder in the relayed Node's sentence, such as the install path in a
 * `chmod` it names, reads `~`. Human output keeps the whole path, for the
 * person at the terminal to paste.
 */
export const withoutHomeFolder = (failure: LifecycleError): LifecycleError =>
  new LifecycleError({
    error: {
      ...failure.error,
      message: failure.error.message.replaceAll(HOME_FOLDER, "~"),
    },
  });

/**
 * One look and, while nothing is there, one launch: the Node it ends with, or
 * nothing once the backoff after a launch that lost the profile lock passed.
 */
const startOnce = (
  lifecycle: LocalLifecycle,
  launches: Ref.Ref<number>,
): Effect.Effect<
  Option.Option<Started>,
  LifecycleError,
  SecureRandom.SecureRandom
> =>
  Effect.gen(function* () {
    const presence = yield* settled(lifecycle);
    if (presence.tag === "ready")
      return Option.some({ launched: false, status: presence.status });
    const outcome = yield* launchOnce(lifecycle);
    if (outcome.tag === "ready")
      return Option.some({ launched: true, status: outcome.status });
    if (outcome.exit.code !== EXIT_TEMPORARY_FAILURE)
      return yield* exitedEarly(lifecycle.profile, outcome.exit);
    const launched = yield* Ref.updateAndGet(launches, (count) => count + 1);
    yield* Effect.sleep(relaunchDelay(launched));
    return Option.none();
  });

/**
 * Waits while a Node starts or stops, and starts one while nothing is there.
 * A launch that exits with a temporary failure lost the profile lock to a
 * Node that starts or stops, so the loop looks again after a backoff; a Node
 * that then answers counts as running, not as launched. Any other exit fails
 * at once. `launched` reports whether this command's own start was the one
 * that came up ready; when two starts race, both may say so.
 */
const startUntilReady = (
  lifecycle: LocalLifecycle,
): Effect.Effect<Started, LifecycleError, SecureRandom.SecureRandom> =>
  Ref.make(0).pipe(
    Effect.flatMap((launches) =>
      Effect.repeat(startOnce(lifecycle, launches), {
        until: (started): started is Option.Some<Started> =>
          Option.isSome(started),
      }),
    ),
    Effect.map((started) => started.value),
  );

/** The running Node unchanged, or one this command starts and waits for. */
export const ensureRunning = (lifecycle: LocalLifecycle) =>
  startUntilReady(lifecycle).pipe(
    Effect.timeoutOrElse({
      duration: START_DEADLINE,
      orElse: () =>
        Effect.fail(
          fail(
            "deadline_exceeded",
            `The Node did not answer ready within ${String(Duration.toSeconds(START_DEADLINE))} s; '${withProfile("maia", lifecycle.profile)} node status' shows where it stands.`,
            true,
          ),
        ),
    }),
  );

/** The fields of a Node status that `node start` reports. */
export const instanceOf = (status: LocalNodeStatusResult) => ({
  instanceId: status.instanceId,
  lifecycle: status.lifecycle,
  profile: status.profile,
  ...(status.version === undefined ? {} : { version: status.version }),
});
