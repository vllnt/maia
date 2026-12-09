import { createHash } from "node:crypto";

import {
  MAX_PR_CHECK_LOG_TAIL_BYTES,
  MAX_PR_CHECK_LOG_TOTAL_BYTES,
  MAX_PR_CHECK_LOGS,
  type PrChecksLogReadParameters,
  type PrChecksLogReadResult,
  prChecksLogReadResultSchema,
  type PrChecksRerunConfirmParameters,
  type PrChecksRerunConfirmResult,
  type PrChecksRerunPreviewParameters,
  type PrChecksRerunPreviewResult,
  prChecksRerunPreviewResultSchema,
} from "@maiaos/protocol";
import { Clock, Effect, Ref, type Semaphore } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  previewProofBinding,
  type PreviewProofs,
} from "../../session/preview-proof/index.js";
import {
  sanitizeStreamText,
  utf8ByteLength,
  utf8Suffix,
} from "../../session/stream/index.js";

import {
  type CodeHostChecks,
  type HeadCheckRun,
  type HeadChecks,
  isFailed,
} from "./code-host.js";
import type { GithubReadFailure } from "./read-failure.js";
import { cleanLogTail } from "./redact.js";
import {
  CHECK_RERUNS_PER_HEAD,
  type RerunClaim,
  type RerunDone,
  type RerunHead,
} from "./storage.js";

/** Check log reads one pull request takes in an hour, through any link and whoever asks. */
const CHECK_LOG_READS_PER_PULL_HOUR = 10;
/** Check log reads one actor makes in an hour, across pull requests. */
const CHECK_LOG_READS_PER_ACTOR_HOUR = 30;
/** The code host reruns a job with every job that depends on it. */
const RERUN_SCOPE = "job-and-dependents";
/** How long a rerun preview stays confirmable. */
const CHECK_RERUN_PREVIEW_TTL_MS = 120_000;

/** A live link the checks read: its pull request by repository and number. */
export type CheckedLink = {
  readonly link: { readonly number: number; readonly repository: string };
};

/** What the checks operations read and write in the Node's database. */
export type PrChecksStore<TLink extends CheckedLink = CheckedLink> = {
  /** Claims a slot of the head's bound and the command's jobs, before the Node asks the code host; past the bound, `saturated`. */
  readonly claimRerun: (
    actorId: string,
    parameters: PrChecksRerunConfirmParameters,
    claim: { readonly head: RerunHead; readonly jobs: readonly number[] },
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly readableLink: (
    linkId: string,
  ) => Effect.Effect<TLink, NodeRuntimeError>;
  /** Journals the receipt of a claimed rerun: the runs the code host accepted. */
  readonly recordRerun: (
    actorId: string,
    parameters: PrChecksRerunConfirmParameters,
    done: RerunDone,
  ) => Effect.Effect<PrChecksRerunConfirmResult, NodeRuntimeError>;
  /** Marks a claim the code host refused outright. */
  readonly refuseRerun: (
    actorId: string,
    commandId: string,
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly replayRerun: (
    actorId: string,
    parameters: PrChecksRerunConfirmParameters,
  ) => Effect.Effect<PrChecksRerunConfirmResult | undefined, NodeRuntimeError>;
  /** What an earlier attempt of the command left without a receipt. */
  readonly rerunClaim: (
    actorId: string,
    commandId: string,
  ) => Effect.Effect<RerunClaim, NodeRuntimeError>;
  readonly rerunCount: (
    head: RerunHead,
  ) => Effect.Effect<number, NodeRuntimeError>;
};

/**
 * The last hour's log reads by the time they started, under `pull:` for each
 * pull request and `actor:` for each actor; a bucket with no read in the hour
 * leaves the map, and a Node restart forgets them all.
 */
export type CheckLogReads = Ref.Ref<ReadonlyMap<string, readonly number[]>>;

/** The last hour's log reads, empty at the Node's start. */
export const makeCheckLogReads: Effect.Effect<CheckLogReads> = Ref.make<
  ReadonlyMap<string, readonly number[]>
>(new Map());

/** A pull request whatever link names it: the repository in lower case, and its number. */
export const pullKeyOf = ({
  number,
  repository,
}: {
  readonly number: number;
  readonly repository: string;
}): string => `${repository.toLowerCase()}#${String(number)}`;

export type PrChecksServices<TLink extends CheckedLink = CheckedLink> = {
  /** The code host reader of a link: its App installation's, or the host's `gh`'s. */
  readonly checksFor: (
    link: TLink,
  ) => Effect.Effect<CodeHostChecks, NodeRuntimeError>;
  readonly logReads: CheckLogReads;
  /** The Node's one set of preview proofs, which a rerun preview seals with. */
  readonly previewProofs: PreviewProofs;
  /**
   * One confirmation at a time across the Node: its count, the code host's
   * rerun and the receipt run together, so concurrent confirmations cannot
   * pass the head's bound and a concurrent retry finds the first receipt.
   */
  readonly rerunLock: Semaphore.Semaphore;
  readonly store: PrChecksStore<TLink>;
};

const HOUR_MS = 3_600_000;
const MAX_CHECK_NAME_CHARS = 256;

const saturated = (message: string) =>
  makeNodeRuntimeError("saturated", message, true);

/** What a refused code host read means to the person, with the fix where one exists. */
export const checksFailure = ({
  reason,
}: GithubReadFailure): NodeRuntimeError => {
  switch (reason) {
    case "not_found":
      return makeNodeRuntimeError(
        "resource_not_found",
        "The code host has no such pull request, check run or log; an old job's log expires.",
      );
    case "rate_limited":
      return saturated(
        "The code host limited this reader's rate; try again after its rest.",
      );
    case "unauthorized":
      return makeNodeRuntimeError(
        "configuration_invalid",
        "The code host refused the reader: a GitHub App needs the actions: read permission for logs and actions: write for reruns, and the host's gh sign-in needs write access to rerun.",
      );
    case "unavailable":
      return makeNodeRuntimeError(
        "transport_failed",
        "The code host could not be read now.",
        true,
      );
  }
};

const headChecksOf = <TLink extends CheckedLink>(
  services: PrChecksServices<TLink>,
  watched: TLink,
) =>
  Effect.gen(function* () {
    const checks = yield* services.checksFor(watched);
    const { number, repository } = watched.link;
    const head = yield* checks
      .headChecks({ number, repository })
      .pipe(Effect.mapError(checksFailure));
    return { checks, head, repository };
  });

type LogReadBuckets = ReadonlyMap<string, readonly number[]>;

/** The buckets with the reads of the last hour alone; a bucket left empty goes. */
const recentReads = (known: LogReadBuckets, now: number): LogReadBuckets =>
  new Map(
    [...known].flatMap(([key, times]) => {
      const recent = times.filter((at) => now - at < HOUR_MS);
      return recent.length === 0 ? [] : [[key, recent] as const];
    }),
  );

/** Takes one read from every bucket at `now`, or none when any is full. */
const takeFromBuckets = (
  recent: LogReadBuckets,
  buckets: readonly (readonly [key: string, bound: number])[],
  now: number,
): readonly [boolean, LogReadBuckets] => {
  const room = buckets.every(
    ([key, bound]) => (recent.get(key)?.length ?? 0) < bound,
  );
  if (!room) return [false, recent];
  const taken = new Map(recent);
  buckets.forEach(([key]) => {
    taken.set(key, [...(recent.get(key) ?? []), now]);
  });
  return [true, taken];
};

/**
 * Counts a log read for the pull request and the actor, or refuses one past
 * either bound for the last hour; a refused read counts for neither.
 */
export const takeLogRead = (
  reads: CheckLogReads,
  { actorId, pull }: { readonly actorId: string; readonly pull: string },
): Effect.Effect<void, NodeRuntimeError> =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const buckets = [
      [`pull:${pull}`, CHECK_LOG_READS_PER_PULL_HOUR],
      [`actor:${actorId}`, CHECK_LOG_READS_PER_ACTOR_HOUR],
    ] as const;
    const allowed = yield* Ref.modify(reads, (known) =>
      takeFromBuckets(recentReads(known, now), buckets, now),
    );
    if (!allowed)
      return yield* Effect.fail(
        saturated(
          `Check logs are read ${String(CHECK_LOG_READS_PER_PULL_HOUR)} times an hour for a pull request and ${String(CHECK_LOG_READS_PER_ACTOR_HOUR)} for a reader at most; try again later.`,
        ),
      );
  });

/** Breaks a line or a cell could start at: tabs, line ends and the Unicode line and paragraph separators. */
const BREAKS = /[\t\n\v\f\r\u0085\u2028\u2029]+/gu;

/** Code host text a client shows as a label: one line with no control character, 256 characters at most. */
const label = (text: string): string =>
  sanitizeStreamText(text.replaceAll(BREAKS, " "))
    .trim()
    .slice(0, MAX_CHECK_NAME_CHARS);

const nameOf = (run: HeadCheckRun): string => label(run.name) || "check";

const logRunsOf = (
  head: HeadChecks,
  checkRunId: number | undefined,
): Effect.Effect<readonly HeadCheckRun[], NodeRuntimeError> => {
  if (checkRunId === undefined)
    return Effect.succeed(
      head.runs.filter(isFailed).slice(0, MAX_PR_CHECK_LOGS),
    );
  const named = head.runs.filter(({ id }) => id === checkRunId);
  return named.length === 0
    ? Effect.fail(
        makeNodeRuntimeError(
          "resource_not_found",
          "The check run is not one of the pull request's head commit.",
        ),
      )
    : Effect.succeed(named);
};

type RawLog = {
  readonly raw: string;
  readonly run: HeadCheckRun;
  readonly truncated: boolean;
};

type CheckLog = PrChecksLogReadResult["logs"][number];

const logOf = (
  run: HeadCheckRun,
  untrustedLogTail: string,
  truncated: boolean,
): CheckLog => ({
  checkRunId: run.id,
  ...(run.conclusion === undefined || label(run.conclusion) === ""
    ? {}
    : { conclusion: label(run.conclusion) }),
  name: nameOf(run),
  source: run.fromActions ? "actions" : "check_output",
  truncated,
  untrustedLogTail,
});

/** Each tail cleaned and cut to its share of the read's 64 KiB, in order. */
const boundedLogs = (raw: readonly RawLog[]): PrChecksLogReadResult["logs"] => {
  const shaped = raw.reduce<{
    readonly left: number;
    readonly logs: PrChecksLogReadResult["logs"];
  }>(
    ({ left, logs }, { raw: text, run, truncated }) => {
      const cleaned = cleanLogTail(text);
      const tail = utf8Suffix(
        cleaned.text,
        Math.min(left, MAX_PR_CHECK_LOG_TAIL_BYTES),
      );
      const cut = cleaned.cut || tail.length < cleaned.text.length;
      return {
        left: left - utf8ByteLength(tail),
        logs: [...logs, logOf(run, tail, truncated || cut)],
      };
    },
    { left: MAX_PR_CHECK_LOG_TOTAL_BYTES, logs: [] },
  );
  return shaped.logs;
};

/**
 * The end of the head's failed check runs' logs, or of one run by ID: an
 * Actions job's log, or a run's own output when no Actions job ran it. The
 * text leaves the Node cleaned and masked, labelled untrusted, and is never
 * stored, logged or put in an event.
 */
export const readCheckLogs = <TLink extends CheckedLink>(
  services: PrChecksServices<TLink>,
  actorId: string,
  parameters: PrChecksLogReadParameters,
): Effect.Effect<PrChecksLogReadResult, NodeRuntimeError> =>
  Effect.gen(function* () {
    const { checkRunId, linkId } = parameters;
    const watched = yield* services.store.readableLink(linkId);
    yield* takeLogRead(services.logReads, {
      actorId,
      pull: pullKeyOf(watched.link),
    });
    const { checks, head, repository } = yield* headChecksOf(services, watched);
    const runs = yield* logRunsOf(head, checkRunId);
    const raw = yield* Effect.forEach(runs, (run) =>
      run.fromActions
        ? checks.readLog(repository, run.id).pipe(
            Effect.mapError(checksFailure),
            Effect.map((tail) => ({ ...tail, run })),
          )
        : Effect.succeed({ raw: run.output, run, truncated: false }),
    );
    return prChecksLogReadResultSchema.parse({
      headSha: head.headSha,
      linkId,
      logs: boundedLogs(raw),
      method: "pr.checks.log.read",
    });
  });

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
