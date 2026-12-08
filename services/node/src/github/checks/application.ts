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
import { Clock, Effect, Ref } from "effect";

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
import type { RerunDone } from "./storage.js";

/** Check log reads one link may make in an hour, whoever asks. */
const CHECK_LOG_READS_PER_LINK_HOUR = 10;
/** Reruns one head commit of a link may take. */
const CHECK_RERUNS_PER_HEAD = 3;
/** How long a rerun preview stays confirmable. */
const CHECK_RERUN_PREVIEW_TTL_MS = 120_000;

/** A live link the checks read: its pull request by repository and number. */
export type CheckedLink = {
  readonly link: { readonly number: number; readonly repository: string };
};

/** What the checks operations read and write in the Node's database. */
export type PrChecksStore<TLink extends CheckedLink = CheckedLink> = {
  readonly readableLink: (
    linkId: string,
  ) => Effect.Effect<TLink, NodeRuntimeError>;
  readonly recordRerun: (
    actorId: string,
    parameters: PrChecksRerunConfirmParameters,
    done: RerunDone,
  ) => Effect.Effect<PrChecksRerunConfirmResult, NodeRuntimeError>;
  readonly replayRerun: (
    actorId: string,
    parameters: PrChecksRerunConfirmParameters,
  ) => Effect.Effect<PrChecksRerunConfirmResult | undefined, NodeRuntimeError>;
  readonly rerunCount: (head: {
    readonly headSha: string;
    readonly linkId: string;
  }) => Effect.Effect<number, NodeRuntimeError>;
};

/** Each link's log reads in the last hour, by the time they started; a Node restart forgets them. */
export type CheckLogReads = Ref.Ref<ReadonlyMap<string, readonly number[]>>;

/** The link counts of the last hour's log reads, empty at the Node's start. */
export const makeCheckLogReads: Effect.Effect<CheckLogReads> = Ref.make<
  ReadonlyMap<string, readonly number[]>
>(new Map());

export type PrChecksServices<TLink extends CheckedLink = CheckedLink> = {
  /** The code host reader of a link: its App installation's, or the host's `gh`'s. */
  readonly checksFor: (
    link: TLink,
  ) => Effect.Effect<CodeHostChecks, NodeRuntimeError>;
  readonly logReads: CheckLogReads;
  /** The Node's one set of preview proofs, which a rerun preview seals with. */
  readonly previewProofs: PreviewProofs;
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

/** Counts a read of the link's logs, or refuses past ten in the last hour. */
const takeLogRead = (reads: CheckLogReads, linkId: string) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const allowed = yield* Ref.modify(
      reads,
      (known): readonly [boolean, ReadonlyMap<string, readonly number[]>] => {
        const recent = (known.get(linkId) ?? []).filter(
          (at) => now - at < HOUR_MS,
        );
        const room = recent.length < CHECK_LOG_READS_PER_LINK_HOUR;
        return [
          room,
          new Map(known).set(linkId, room ? [...recent, now] : recent),
        ];
      },
    );
    if (!allowed)
      return yield* Effect.fail(
        saturated(
          `A pull request's check logs are read ${String(CHECK_LOG_READS_PER_LINK_HOUR)} times an hour at most; try again later.`,
        ),
      );
  });

/** Code host text a client shows as a label: no control characters, 256 characters at most. */
const label = (text: string): string =>
  sanitizeStreamText(text).slice(0, MAX_CHECK_NAME_CHARS);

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
  parameters: PrChecksLogReadParameters,
): Effect.Effect<PrChecksLogReadResult, NodeRuntimeError> =>
  Effect.gen(function* () {
    const { checkRunId, linkId } = parameters;
    const watched = yield* services.store.readableLink(linkId);
    yield* takeLogRead(services.logReads, linkId);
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

/** What a confirmation must still find: the actor, the link, its head and the failed runs a rerun takes. */
const rerunDigest = (
  actorId: string,
  linkId: string,
  head: HeadChecks,
): { readonly digest: string; readonly jobs: readonly number[] } => {
  const jobs = failedRunsOf(head)
    .filter(({ rerun }) => rerun === "supported")
    .map(({ checkRunId }) => checkRunId)
    .toSorted((left, right) => left - right);
  const digest = createHash("sha256")
    .update(
      JSON.stringify([
        "maia.github/checks-rerun-preview/v1",
        actorId,
        linkId,
        head.headSha,
        jobs,
      ]),
    )
    .digest("hex");
  return { digest: `sha256:${digest}`, jobs };
};

const requireRoom = <TLink extends CheckedLink>(
  services: PrChecksServices<TLink>,
  head: { readonly headSha: string; readonly linkId: string },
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
    const { commandId, linkId } = parameters;
    const { head } = yield* headChecksOf(
      services,
      yield* services.store.readableLink(linkId),
    );
    const { digest, jobs } = rerunDigest(actorId, linkId, head);
    if (jobs.length === 0) return yield* Effect.fail(nothingToRerun());
    yield* requireRoom(services, { headSha: head.headSha, linkId });
    const now = yield* Clock.currentTimeMillis;
    const validUntil = new Date(now + CHECK_RERUN_PREVIEW_TTL_MS).toISOString();
    return prChecksRerunPreviewResultSchema.parse({
      actorId,
      commandId,
      headSha: head.headSha,
      inputDigest: digest,
      linkId,
      method: "pr.checks.rerun.preview",
      proof: services.previewProofs.seal(
        previewProofBinding(digest, validUntil),
      ),
      runs: failedRunsOf(head),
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
 * Reruns what a preview showed, once. A retried command id returns its
 * first receipt before anything else runs. A new one needs this Node's
 * unexpired proof, then reads the head again: a new head or a run that is no
 * longer failed voids the preview. Within the head's rerun bound, the Node
 * asks the code host to rerun each job and journals a receipt of the ones
 * it accepted.
 */
export const confirmRerun = <TLink extends CheckedLink>(
  services: PrChecksServices<TLink>,
  actorId: string,
  parameters: PrChecksRerunConfirmParameters,
): Effect.Effect<PrChecksRerunConfirmResult, NodeRuntimeError> =>
  Effect.gen(function* () {
    const replayed = yield* services.store.replayRerun(actorId, parameters);
    if (replayed !== undefined) return replayed;
    yield* requireMinted(services, parameters);
    const { inputDigest, linkId } = parameters;
    const { checks, head, repository } = yield* headChecksOf(
      services,
      yield* services.store.readableLink(linkId),
    );
    const { digest, jobs } = rerunDigest(actorId, linkId, head);
    if (digest !== inputDigest)
      return yield* Effect.fail(
        stale(
          "The pull request's head or failed checks changed since the preview; preview the rerun again.",
        ),
      );
    if (jobs.length === 0) return yield* Effect.fail(nothingToRerun());
    yield* requireRoom(services, { headSha: head.headSha, linkId });
    const rerun = yield* rerunJobs(checks, repository, jobs);
    return yield* services.store.recordRerun(actorId, parameters, {
      headSha: head.headSha,
      linkId,
      rerun,
    });
  });
