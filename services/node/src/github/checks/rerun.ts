import { createHash } from "node:crypto";

import {
  type PrChecksRerunConfirmParameters,
  type PrChecksRerunConfirmResult,
  type PrChecksRerunPreviewParameters,
  type PrChecksRerunPreviewResult,
  prChecksRerunPreviewResultSchema,
} from "@maiaos/protocol";
import { Clock, Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import { previewProofBinding } from "../../session/preview-proof/index.js";

import {
  type CheckedLink,
  checksFailure,
  headChecksOf,
  nameOf,
  type PrChecksServices,
  pullKeyOf,
  saturated,
} from "./application.js";
import { type CodeHostChecks, type HeadChecks, isFailed } from "./code-host.js";
import type { GithubReadFailure } from "./read-failure.js";
import { CHECK_RERUNS_PER_HEAD, type RerunHead } from "./storage.js";

/** The code host reruns a job with every job that depends on it. */
const RERUN_SCOPE = "job-and-dependents";
/** How long a rerun preview stays confirmable. */
const CHECK_RERUN_PREVIEW_TTL_MS = 120_000;

/** The head's failed runs, each marked whether the code host reruns it. */
const failedRunsOf = (head: HeadChecks) =>
  head.runs.filter(isFailed).map((run) => ({
    checkRunId: run.id,
    name: nameOf(run),
    rerun: run.fromActions ? ("supported" as const) : ("unsupported" as const),
  }));

/** What a confirmation must still find: the actor, its command, the link, its head and the failed runs a rerun takes. */
const rerunDigest = (
  actorId: string,
  request: { readonly commandId: string; readonly linkId: string },
  head: HeadChecks,
): { readonly digest: string; readonly jobs: readonly number[] } => {
  const jobs = failedRunsOf(head)
    .filter(({ rerun }) => rerun === "supported")
    .map(({ checkRunId }) => checkRunId)
    .toSorted((left, right) => left - right);
  const digest = createHash("sha256")
    .update(
      JSON.stringify([
        "maia.github/checks-rerun-preview/v3",
        actorId,
        request.commandId,
        request.linkId,
        head.headSha,
        jobs,
        RERUN_SCOPE,
      ]),
    )
    .digest("hex");
  return { digest: `sha256:${digest}`, jobs };
};

const requireRoom = <TLink extends CheckedLink>(
  services: PrChecksServices<TLink>,
  head: RerunHead,
) =>
  services.store
    .rerunCount(head)
    .pipe(
      Effect.flatMap((count) =>
        count < CHECK_RERUNS_PER_HEAD
          ? Effect.void
          : Effect.fail(
              saturated(
                `A head commit takes ${String(CHECK_RERUNS_PER_HEAD)} reruns at most; push a new commit to rerun again.`,
              ),
            ),
      ),
    );

const nothingToRerun = () =>
  makeNodeRuntimeError(
    "resource_not_found",
    "The pull request has no failed check run at its head that the code host reruns.",
  );

/** The link's head, its failed jobs and their digest for this actor and command. */
const rerunPlan = <TLink extends CheckedLink>(
  services: PrChecksServices<TLink>,
  actorId: string,
  parameters: PrChecksRerunPreviewParameters,
) =>
  Effect.gen(function* () {
    const watched = yield* services.store.readableLink(parameters.linkId);
    const { checks, head, repository } = yield* headChecksOf(services, watched);
    const { digest, jobs } = rerunDigest(actorId, parameters, head);
    const rerunHead = { headSha: head.headSha, pull: pullKeyOf(watched.link) };
    return { checks, digest, head, jobs, repository, rerunHead };
  });

/**
 * Previews a rerun of the head's failed check runs; a run no Actions job ran
 * shows as unsupported. It changes nothing and spends no code host write:
 * the proof it returns lets a person confirm within two minutes.
 */
export const previewRerun = <TLink extends CheckedLink>(
  services: PrChecksServices<TLink>,
  actorId: string,
  parameters: PrChecksRerunPreviewParameters,
): Effect.Effect<PrChecksRerunPreviewResult, NodeRuntimeError> =>
  Effect.gen(function* () {
    const { digest, head, jobs, rerunHead } = yield* rerunPlan(
      services,
      actorId,
      parameters,
    );
    if (jobs.length === 0) return yield* Effect.fail(nothingToRerun());
    yield* requireRoom(services, rerunHead);
    const now = yield* Clock.currentTimeMillis;
    const validUntil = new Date(now + CHECK_RERUN_PREVIEW_TTL_MS).toISOString();
    return prChecksRerunPreviewResultSchema.parse({
      actorId,
      commandId: parameters.commandId,
      headSha: head.headSha,
      inputDigest: digest,
      linkId: parameters.linkId,
      method: "pr.checks.rerun.preview",
      proof: services.previewProofs.seal(
        previewProofBinding(digest, validUntil),
      ),
      runs: failedRunsOf(head),
      scope: RERUN_SCOPE,
      validUntil,
    });
  });

const stale = (message: string) =>
  makeNodeRuntimeError("storage_conflict", message);

/** This Node's preview minted the proof for this digest, and it has not expired. */
const requireMinted = <TLink extends CheckedLink>(
  services: PrChecksServices<TLink>,
  parameters: PrChecksRerunConfirmParameters,
) =>
  Effect.flatMap(Clock.currentTimeMillis, (now) =>
    services.previewProofs.matches(
      previewProofBinding(parameters.inputDigest, parameters.validUntil),
      parameters.proof,
    ) && now < Date.parse(parameters.validUntil)
      ? Effect.void
      : Effect.fail(
          stale(
            "The rerun confirmation no longer matches its preview or has expired; preview it again.",
          ),
        ),
  );

type RerunProgress = {
  readonly accepted: readonly number[];
  readonly refused?: GithubReadFailure;
};

const NO_RERUN: RerunProgress = { accepted: [] };

/** Asks the code host to rerun each job in turn, and stops at the first it refuses. */
const rerunJobs = (
  checks: CodeHostChecks,
  repository: string,
  jobs: readonly number[],
): Effect.Effect<readonly number[], NodeRuntimeError> =>
  Effect.reduce(
    jobs,
    () => NO_RERUN,
    (progress, job) =>
      progress.refused === undefined
        ? checks.rerun(repository, job).pipe(
            Effect.match({
              onFailure: (refused): RerunProgress => ({ ...progress, refused }),
              onSuccess: (): RerunProgress => ({
                accepted: [...progress.accepted, job],
              }),
            }),
          )
        : Effect.succeed(progress),
  ).pipe(
    Effect.flatMap(({ accepted, refused }) => {
      if (refused === undefined) return Effect.succeed(accepted);
      if (accepted.length === 0) return Effect.fail(checksFailure(refused));
      return Effect.logWarning(
        "maia.node.github_rerun_partial",
        new Map<string, unknown>([["reason", refused.reason]]),
      ).pipe(Effect.as(accepted));
    }),
  );

/**
 * A command that claimed a rerun and has no receipt never asks the code host
 * again: the Node may have lost an accepted answer, and a second request
 * would run the jobs twice. The person reads the checks and previews again.
 */
const requireNoEarlierAttempt = <TLink extends CheckedLink>(
  services: PrChecksServices<TLink>,
  actorId: string,
  commandId: string,
) =>
  Effect.flatMap(services.store.rerunClaim(actorId, commandId), (claim) => {
    if (claim.state === "none") return Effect.void;
    const jobs =
      claim.jobs === undefined ? "its jobs" : `jobs ${claim.jobs.join(", ")}`;
    return Effect.fail(
      stale(
        claim.state === "refused"
          ? "The code host refused this rerun; preview it again."
          : `An earlier attempt of this command asked the code host to rerun ${jobs}, and the Node did not record the answer; read the pull request's checks, then preview again.`,
      ),
    );
  });

/**
 * Claims the rerun, then asks the code host for each job, then journals the
 * receipt. An outright refusal marks the claim; an interruption leaves it.
 */
const dispatchRerun = <TLink extends CheckedLink>(
  services: PrChecksServices<TLink>,
  {
    actorId,
    parameters,
    plan,
  }: {
    readonly actorId: string;
    readonly parameters: PrChecksRerunConfirmParameters;
    readonly plan: Effect.Success<ReturnType<typeof rerunPlan>>;
  },
) =>
  Effect.gen(function* () {
    const { checks, head, jobs, repository, rerunHead } = plan;
    yield* services.store.claimRerun(actorId, parameters, {
      head: rerunHead,
      jobs,
    });
    const rerun = yield* rerunJobs(checks, repository, jobs).pipe(
      Effect.tapError(() =>
        services.store.refuseRerun(actorId, parameters.commandId),
      ),
    );
    return yield* services.store.recordRerun(actorId, parameters, {
      headSha: head.headSha,
      linkId: parameters.linkId,
      rerun,
    });
  });

/**
 * Reruns what a preview showed, once, one confirmation at a time across the
 * Node. A retried command id returns its first receipt before anything else
 * runs, a concurrent retry included, and a command that claimed a rerun
 * without a receipt never asks again. A new one needs this Node's unexpired
 * proof of its own command, link and actor, then reads the head again: a new
 * head or a run that is no longer failed voids the preview. Within the
 * head's rerun bound, the Node claims the rerun, asks the code host to rerun
 * each job, with the jobs that depend on it, and journals a receipt of the
 * ones it accepted.
 */
export const confirmRerun = <TLink extends CheckedLink>(
  services: PrChecksServices<TLink>,
  actorId: string,
  parameters: PrChecksRerunConfirmParameters,
): Effect.Effect<PrChecksRerunConfirmResult, NodeRuntimeError> =>
  services.rerunLock.withPermits(1)(
    Effect.gen(function* () {
      const replayed = yield* services.store.replayRerun(actorId, parameters);
      if (replayed !== undefined) return replayed;
      yield* requireNoEarlierAttempt(services, actorId, parameters.commandId);
      yield* requireMinted(services, parameters);
      const plan = yield* rerunPlan(services, actorId, parameters);
      if (plan.digest !== parameters.inputDigest)
        return yield* Effect.fail(
          stale(
            "The pull request's head or failed checks changed since the preview, or the confirmation is not the preview's; preview the rerun again.",
          ),
        );
      if (plan.jobs.length === 0) return yield* Effect.fail(nothingToRerun());
      yield* requireRoom(services, plan.rerunHead);
      return yield* dispatchRerun(services, { actorId, parameters, plan });
    }),
  );
