import { ByteSize, Effect, Ref, Schema, Stream } from "effect";

import { type GithubGetText, GithubReadFailure } from "./read-failure.js";

/** The Node reads a check log to this size at most and keeps its end; past it the log is `truncated`. */
export const MAX_CHECK_LOG_READ_BYTES = 8 * 1024 * 1024;
/** GitHub's largest page: a read sees the head's first 100 check runs. */
const CHECK_RUNS_PAGE_SIZE = 100;
const FAILED: ReadonlySet<string> = new Set(["failure", "timed_out"]);

/** A completed run that failed or timed out; a cancelled run is no failure. */
export const isFailed = (run: {
  readonly conclusion?: string;
  readonly status: string;
}): boolean =>
  run.status === "completed" &&
  run.conclusion !== undefined &&
  FAILED.has(run.conclusion);

/** A check run at the head, with what a log read and a rerun need to know of it. */
export type HeadCheckRun = {
  /** Absent until the run completes. */
  readonly conclusion?: string;
  /** Whether an Actions job ran it: its job has the run's ID, a log and a rerun. */
  readonly fromActions: boolean;
  readonly id: number;
  readonly name: string;
  /** The run's own title, summary and text: what a run no Actions job ran says. */
  readonly output: string;
  readonly status: string;
};

/** The head commit of a pull request and its check runs, read now. */
export type HeadChecks = {
  readonly headSha: string;
  readonly runs: readonly HeadCheckRun[];
};

/** The raw end of a log, and whether the Node stopped reading at its size bound. */
export type LogTail = { readonly raw: string; readonly truncated: boolean };

/** A pull request by repository and number. */
export type PullTarget = {
  readonly number: number;
  readonly repository: string;
};

/**
 * The checks of a pull request on its code host: the head's runs, an Actions
 * job's log, and a rerun of one job. The App installation and the host's
 * `gh` each provide one; a log or a rerun of a run no Actions job ran is
 * never asked for.
 */
export type CodeHostChecks = {
  readonly headChecks: (
    target: PullTarget,
  ) => Effect.Effect<HeadChecks, GithubReadFailure>;
  readonly readLog: (
    repository: string,
    jobId: number,
  ) => Effect.Effect<LogTail, GithubReadFailure>;
  readonly rerun: (
    repository: string,
    jobId: number,
  ) => Effect.Effect<void, GithubReadFailure>;
};

const ACTIONS_APP = "github-actions";
/** The raw end the Node keeps: four times a tail, so stripped escapes and masks still leave a full one. */
const KEPT_RAW_BYTES = 64 * 1024;

const text = Schema.optional(Schema.NullOr(Schema.String));
const headSchema = Schema.Struct({
  head: Schema.Struct({
    sha: Schema.String.check(Schema.isPattern(/^[0-9a-f]{40,64}$/u)),
  }),
});
const runsSchema = Schema.Struct({
  ["check_runs"]: Schema.Array(
    Schema.Struct({
      app: Schema.optional(Schema.NullOr(Schema.Struct({ slug: text }))),
      conclusion: Schema.NullOr(Schema.String),
      id: Schema.Int.check(
        Schema.isBetween({ maximum: Number.MAX_SAFE_INTEGER, minimum: 1 }),
      ),
      name: Schema.String,
      output: Schema.optional(
        Schema.NullOr(Schema.Struct({ summary: text, text, title: text })),
      ),
      status: Schema.String,
    }),
  ),
});

const decoded =
  <TType>(schema: Schema.Codec<TType, unknown>) =>
  (body: string) =>
    Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(body).pipe(
      Effect.mapError(() => new GithubReadFailure({ reason: "unavailable" })),
    );

const outputOf = (
  output: (typeof runsSchema.Type)["check_runs"][number]["output"],
): string =>
  [output?.title, output?.summary, output?.text]
    .filter((part): part is string => typeof part === "string" && part !== "")
    .join("\n\n");

/** The head commit and its check runs: two reads of the REST API. */
export const readHeadChecksWith = (
  getText: GithubGetText,
  target: PullTarget,
): Effect.Effect<HeadChecks, GithubReadFailure> =>
  Effect.gen(function* () {
    const base = `/repos/${target.repository}`;
    const pull = yield* getText(`${base}/pulls/${String(target.number)}`).pipe(
      Effect.flatMap(decoded(headSchema)),
    );
    const runs = yield* getText(
      `${base}/commits/${pull.head.sha}/check-runs?per_page=${String(CHECK_RUNS_PAGE_SIZE)}`,
    ).pipe(Effect.flatMap(decoded(runsSchema)));
    return {
      headSha: pull.head.sha,
      runs: runs.check_runs.map(({ app, conclusion, output, ...run }) => ({
        ...run,
        ...(typeof conclusion === "string" ? { conclusion } : {}),
        fromActions: app?.slug === ACTIONS_APP,
        output: outputOf(output),
      })),
    };
  });

const keepEnd = (kept: Uint8Array, chunk: Uint8Array): Uint8Array => {
  const joined = Buffer.concat([kept, chunk]);
  return joined.subarray(Math.max(0, joined.byteLength - KEPT_RAW_BYTES));
};

/**
 * Reads a log body to its end, or to 8 MiB and then no further, keeping
 * its last bytes: a long log never sits whole in the Node's memory.
 */
export const logTailOf = <TError>(
  body: Stream.Stream<Uint8Array, TError>,
): Effect.Effect<LogTail, TError> =>
  Effect.gen(function* () {
    const cut = yield* Ref.make(false);
    const atLimit = (): Stream.Stream<Uint8Array, TError> =>
      Stream.fromEffectDrain(Ref.set(cut, true));
    const kept = yield* Stream.limitBytes(
      body,
      ByteSize.bytes(MAX_CHECK_LOG_READ_BYTES),
      atLimit,
    ).pipe(Stream.runFold((): Uint8Array => new Uint8Array(0), keepEnd));
    return {
      raw: Buffer.from(kept).toString("utf8"),
      truncated: yield* Ref.get(cut),
    };
  });

/** The job paths a rerun and a log read may name: a repository and a positive job ID, nothing else. */
export const jobPath = (
  repository: string,
  jobId: number,
  action: "logs" | "rerun",
): string => `/repos/${repository}/actions/jobs/${String(jobId)}/${action}`;
