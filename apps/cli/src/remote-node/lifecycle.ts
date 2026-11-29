import type {
  LocalNodeShutdownResult,
  LocalNodeStatusResult,
  ProtocolError,
} from "@maiaos/sdk";
import type * as Crypto from "effect/Crypto";
import * as Data from "effect/Data";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

import {
  type CliNodeEffect,
  discoveryError,
  discoveryReason,
} from "../local-node/index.js";
import type { StartLocalNode } from "../local-node/launch/index.js";

import { ACTIVE_SESSIONS_QUERY } from "./reading.js";

/**
 * What `node start` and `node restart` need of this machine: its Node's
 * status and active Sessions through the SDK, its shutdown, and the launcher.
 * The runners in `commands.ts` take it from the command's dependencies.
 */
export type LocalLifecycle = {
  readonly listSessions: (
    query: typeof ACTIVE_SESSIONS_QUERY,
  ) => CliNodeEffect<{
    readonly items: readonly CutSession[];
  }>;
  readonly profile?: string;
  readonly readStatus: () => Effect.Effect<
    LocalNodeStatusResult,
    unknown,
    Crypto.Crypto
  >;
  readonly shutdownNode: () => CliNodeEffect<LocalNodeShutdownResult>;
  readonly startLocalNode: StartLocalNode;
};

/** How long a start waits for the Node to answer ready, and a restart for the old one to go. */
const START_DEADLINE = Duration.seconds(60);
const STOP_DEADLINE = Duration.seconds(60);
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

/** A `maia` command for this profile, as a person types it. */
const nodeCommand = (profile: string | undefined, words: string): string =>
  `${profile === undefined ? "maia" : `maia --profile ${profile}`} ${words}`;

const nodeStart = (profile: string | undefined): string =>
  `maia-node${profile === undefined ? "" : ` --profile ${profile}`}`;

const readStatus = (lifecycle: LocalLifecycle) =>
  Effect.suspend(() => lifecycle.readStatus());

/**
 * What a status read finds: a ready Node, nothing at all, or a Node that is
 * there but unsettled (starting or stopping, so discovery cannot confirm its
 * identity yet). A Node that refuses, or a profile this machine cannot
 * resolve, fails with the discovery's own error: a launch cannot fix it.
 */
type Presence =
  | { readonly status: LocalNodeStatusResult; readonly tag: "ready" }
  | { readonly tag: "absent" | "unsettled" };

const observe = (lifecycle: LocalLifecycle) =>
  readStatus(lifecycle).pipe(
    Effect.map((status): Presence => ({ status, tag: "ready" })),
    Effect.catch((error) => {
      const reason = discoveryReason(error);
      const refusal = discoveryError(error);
      if (reason === "transport_failed")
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

/** The Node a start ends with, and whether this command's own launch came up. */
export type Started = {
  readonly launched: boolean;
  readonly status: LocalNodeStatusResult;
};

type Outcome =
  | { readonly code: number; readonly tag: "exited" }
  | { readonly status: LocalNodeStatusResult; readonly tag: "ready" };

/** One launch: a ready Node, or the exit code of a process that ended before readiness. */
const launchOnce = (lifecycle: LocalLifecycle) =>
  Effect.scoped(
    Effect.gen(function* () {
      const launched = yield* lifecycle
        .startLocalNode(lifecycle.profile)
        .pipe(
          Effect.mapError((error) =>
            fail("node_unavailable", error.message, false),
          ),
        );
      return yield* answersReady(lifecycle).pipe(
        Effect.map((status): Outcome => ({ status, tag: "ready" })),
        Effect.raceFirst(
          Effect.map(launched.exited, (code): Outcome => ({
            code,
            tag: "exited",
          })),
        ),
      );
    }),
  );

const exitedEarly = (profile: string | undefined, code: number) =>
  fail(
    "node_unavailable",
    `The Node did not start: maia-node exited with code ${String(code)} before it was ready. Run '${nodeStart(profile)}' to see why.`,
    true,
  );

/**
 * Waits while a Node starts or stops, and launches one while nothing is
 * there. A launch that exits with a temporary failure lost the profile lock
 * to a Node that starts or stops, so the loop looks again after a backoff; a
 * Node that then answers counts as running, not as launched. Any other exit
 * fails at once. `launched` reports whether this command's own launch was the
 * one that came up ready; when two starts race, both may say so.
 */
const startUntilReady = (
  lifecycle: LocalLifecycle,
  launches = 0,
): Effect.Effect<Started, LifecycleError, Crypto.Crypto> =>
  Effect.gen(function* () {
    const presence = yield* settled(lifecycle);
    if (presence.tag === "ready")
      return { launched: false, status: presence.status };
    const outcome = yield* launchOnce(lifecycle);
    if (outcome.tag === "ready")
      return { launched: true, status: outcome.status };
    if (outcome.code !== EXIT_TEMPORARY_FAILURE)
      return yield* exitedEarly(lifecycle.profile, outcome.code);
    yield* Effect.sleep(relaunchDelay(launches + 1));
    return yield* startUntilReady(lifecycle, launches + 1);
  });

/** The running Node unchanged, or one this command starts and waits for. */
export const ensureRunning = (lifecycle: LocalLifecycle) =>
  startUntilReady(lifecycle).pipe(
    Effect.timeoutOrElse({
      duration: START_DEADLINE,
      orElse: () =>
        Effect.fail(
          fail(
            "deadline_exceeded",
            `The Node did not answer ready within ${String(Duration.toSeconds(START_DEADLINE))} s; '${nodeCommand(lifecycle.profile, "node status")}' shows where it stands.`,
            true,
          ),
        ),
    }),
  );

/** The fields of a Node status that `node start` and `node restart` report. */
export const instanceOf = (status: LocalNodeStatusResult) => ({
  instanceId: status.instanceId,
  lifecycle: status.lifecycle,
  profile: status.profile,
  ...(status.version === undefined ? {} : { version: status.version }),
});

/** An active Session a restart cuts. */
export type CutSession = {
  readonly id: string;
  readonly projectId: string;
  readonly state: string;
};

/** What a restart would cut: the Node it stops and the Sessions that hold or wait for a runtime. */
export type RestartPreview = {
  readonly instanceId: string;
  readonly profile: string;
  readonly sessions: readonly CutSession[];
};

const notRunning = (profile: string | undefined) =>
  fail(
    "node_unavailable",
    `No Node of this profile answers ready, so nothing restarts. Start it: ${nodeCommand(profile, "node start")}`,
    true,
  );

/** The Node a restart would stop and the active Sessions it would cut. */
export const previewRestart = (lifecycle: LocalLifecycle) =>
  Effect.gen(function* () {
    const presence = yield* observe(lifecycle);
    if (presence.tag !== "ready") return yield* notRunning(lifecycle.profile);
    const { status } = presence;
    const listed = yield* lifecycle.listSessions(ACTIVE_SESSIONS_QUERY);
    if (!listed.ok) return yield* new LifecycleError({ error: listed.error });
    return {
      instanceId: status.instanceId,
      profile: status.profile,
      sessions: listed.value.items.map(({ id, projectId, state }) => ({
        id,
        projectId,
        state,
      })),
    } satisfies RestartPreview;
  });

const sessionKey = (sessions: readonly CutSession[]): string =>
  sessions
    .map(({ id }) => id)
    .toSorted()
    .join(",");

const changed = (profile: string | undefined) =>
  fail(
    "storage_conflict",
    `The Node or its active Sessions changed after the preview; nothing restarted. Preview again: ${nodeCommand(profile, "node restart --dry-run")}`,
    false,
  );

/** Polls until the previewed Node no longer answers, or another instance does. */
const awaitStopped = (lifecycle: LocalLifecycle, instanceId: string) =>
  readStatus(lifecycle).pipe(
    Effect.map((status) => status.instanceId === instanceId),
    Effect.orElseSucceed(() => false),
    Effect.repeat({ schedule: POLL, until: (serving) => !serving }),
    Effect.timeoutOrElse({
      duration: STOP_DEADLINE,
      orElse: () =>
        Effect.fail(
          fail(
            "deadline_exceeded",
            `The Node did not stop within ${String(Duration.toSeconds(STOP_DEADLINE))} s; '${nodeCommand(lifecycle.profile, "node status")}' shows where it stands.`,
            true,
          ),
        ),
    }),
  );

/**
 * Stops the previewed Node and starts it again while the Node and its active
 * Sessions match the preview; any change refuses before the stop.
 */
export const restart = (lifecycle: LocalLifecycle, preview: RestartPreview) =>
  Effect.gen(function* () {
    const now = yield* previewRestart(lifecycle);
    if (
      now.instanceId !== preview.instanceId ||
      sessionKey(now.sessions) !== sessionKey(preview.sessions)
    )
      return yield* changed(lifecycle.profile);
    const stopped = yield* lifecycle.shutdownNode();
    if (!stopped.ok) return yield* new LifecycleError({ error: stopped.error });
    yield* awaitStopped(lifecycle, preview.instanceId);
    const { status } = yield* ensureRunning(lifecycle);
    return {
      ...instanceOf(status),
      previousInstanceId: preview.instanceId,
      sessionsCut: preview.sessions.length,
    };
  });
