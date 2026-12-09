import type {
  LocalNodeRequestPayload,
  LocalNodeSuccessResult,
  SessionBackgroundJob,
} from "@maiaos/protocol";
import { Clock, Effect } from "effect";

import type { BackgroundJob } from "../../harness/conversation/background/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

import type { SessionBackgroundDatabaseOperations } from "./operations.js";

export type SessionBackgroundRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: `session.background.${string}` }
>;
type SessionBackgroundResult = Extract<
  LocalNodeSuccessResult,
  { readonly method: `session.background.${string}` }
>;

/** What the runtime hosting a Session offers for its background jobs; a runtime that tracks none offers nothing. */
export type BackgroundRuntime = {
  readonly listBackgroundJobs?: (sessionId: string) => Effect.Effect<
    | undefined
    | {
        readonly jobs: readonly BackgroundJob[];
        readonly stoppable: boolean;
      }
  >;
  readonly stopBackgroundJob?: (input: {
    readonly jobId: string;
    readonly sessionId: string;
  }) => Effect.Effect<void, NodeRuntimeError>;
  readonly wakeSession: (
    sessionId: string,
  ) => Effect.Effect<void, NodeRuntimeError>;
};

export type SessionBackgroundServices = {
  readonly database: SessionBackgroundDatabaseOperations;
  /** The runtime hosting the Session on this Node, if one does. */
  readonly runtimeOf: (
    sessionId: string,
  ) => Effect.Effect<BackgroundRuntime | undefined, NodeRuntimeError>;
};

const iso = (epochMs: number): string => new Date(epochMs).toISOString();

const publicJob = (
  job: BackgroundJob,
  marks: ReadonlySet<string>,
  stoppable: boolean,
): SessionBackgroundJob => ({
  ...(job.endedAt === undefined ? {} : { endedAt: iso(job.endedAt) }),
  id: job.id,
  kind: job.kind,
  label: job.label,
  marked: marks.has(job.id),
  startedAt: iso(job.startedAt),
  state: job.state,
  stoppable: stoppable && job.state === "running",
});

/** The Session's jobs as its live harness reports them, each with its mark; none observed when no harness of it runs here. */
const liveJobs = Effect.fn("SessionBackground.liveJobs")(function* (
  services: SessionBackgroundServices,
  sessionId: string,
) {
  const marks = yield* services.database.readBackgroundMarks(sessionId);
  const runtime = yield* services.runtimeOf(sessionId);
  const live = yield* runtime?.listBackgroundJobs?.(sessionId) ??
    Effect.undefined;
  return {
    jobs: (live?.jobs ?? []).map((job) =>
      publicJob(job, marks, live?.stoppable ?? false),
    ),
    observed: live !== undefined,
    runtime,
  };
});

const noSuchJob = () =>
  makeNodeRuntimeError(
    "resource_not_found",
    "This Session runs no such background job now.",
  );

const noStop = () =>
  makeNodeRuntimeError(
    "command_not_implemented",
    "This Session's harness offers no way to stop one background job; stop the Session instead.",
  );

/** The running job a stop names, which its harness can stop. */
const stoppableJob = Effect.fn("SessionBackground.stoppableJob")(function* (
  services: SessionBackgroundServices,
  input: { readonly jobId: string; readonly sessionId: string },
) {
  const { jobs, runtime } = yield* liveJobs(services, input.sessionId);
  const job = jobs.find(({ id }) => id === input.jobId);
  if (job?.state !== "running") return yield* Effect.fail(noSuchJob());
  if (!job.stoppable || runtime?.stopBackgroundJob === undefined)
    return yield* Effect.fail(noStop());
  return { job, stop: runtime.stopBackgroundJob };
});

const list = Effect.fn("SessionBackground.list")(function* (
  services: SessionBackgroundServices,
  sessionId: string,
) {
  const { jobs, observed } = yield* liveJobs(services, sessionId);
  const now = yield* Clock.currentTimeMillis;
  return {
    jobs,
    method: "session.background.list" as const,
    observed,
    observedAt: iso(now),
    sessionId,
  };
});

/**
 * Marks a running job, then wakes the Session's turn worker, which drops the
 * mark at once when the job ended between the check and the mark.
 */
const mark = Effect.fn("SessionBackground.mark")(function* (
  services: SessionBackgroundServices,
  actorId: string,
  parameters: Extract<
    SessionBackgroundRequest,
    { readonly method: "session.background.mark" }
  >["parameters"],
) {
  const { jobs, runtime } = yield* liveJobs(services, parameters.sessionId);
  const running = jobs.some(
    ({ id, state }) => id === parameters.jobId && state === "running",
  );
  const result = yield* services.database.markBackgroundJob(
    actorId,
    parameters,
    running,
  );
  if (runtime !== undefined)
    yield* runtime.wakeSession(parameters.sessionId).pipe(Effect.ignore);
  return result;
});

/**
 * A stop runs once: the confirmation must repeat a live preview, the harness
 * then stops that one job through its own per-job stop, and the receipt
 * records it. A repeated command answers its first receipt and stops nothing.
 */
const confirmCancel = Effect.fn("SessionBackground.confirmCancel")(function* (
  services: SessionBackgroundServices,
  actorId: string,
  parameters: Extract<
    SessionBackgroundRequest,
    { readonly method: "session.background.cancel.confirm" }
  >["parameters"],
) {
  const replay = yield* services.database.admitBackgroundCancel(
    actorId,
    parameters,
  );
  if (replay !== undefined) return replay;
  const { stop } = yield* stoppableJob(services, parameters);
  yield* stop({ jobId: parameters.jobId, sessionId: parameters.sessionId });
  return yield* services.database.recordBackgroundCancel(actorId, parameters);
});

/** Runs one background-job operation as `actorId`; the caller already checked who may run it on which Session. */
export const executeSessionBackgroundRequest = (
  services: SessionBackgroundServices,
  actorId: string,
  request: SessionBackgroundRequest,
): Effect.Effect<SessionBackgroundResult, NodeRuntimeError> => {
  switch (request.method) {
    case "session.background.list":
      return list(services, request.parameters.sessionId);
    case "session.background.mark":
      return mark(services, actorId, request.parameters);
    case "session.background.cancel.preview":
      return stoppableJob(services, request.parameters).pipe(
        Effect.flatMap(({ job }) =>
          services.database.previewBackgroundCancel(
            actorId,
            request.parameters,
            job,
          ),
        ),
      );
    case "session.background.cancel.confirm":
      return confirmCancel(services, actorId, request.parameters);
  }
};
