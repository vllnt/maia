import { Effect, Redacted, Ref, type Schema } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";

import {
  type CodeHostChecks,
  type GithubGetText,
  type GithubReadFailure,
  jobPath,
  type LogTail,
  logTailOf,
  readHeadChecksWith,
} from "../checks/index.js";

import { GITHUB_API_BASE, READ_PAGE_SIZE } from "./policy.js";
import {
  accepted,
  type AppInstallation,
  checkRunsSchema,
  commentsOf,
  commentsSchema,
  decodeJson,
  failureOfStatus,
  forgetToken,
  type GithubAppClient,
  type GithubClient,
  headersFor,
  makeSend,
  type PrReading,
  type PrTarget,
  pullSchema,
  QUEUE_EVENTS,
  reviewsOf,
  reviewsSchema,
  type Send,
  timelineSchema,
  type Token,
  tokenFor,
  unavailable,
  webUrlOf,
  withDeadline,
} from "./transport.js";
export {
  type AppInstallation,
  type CheckRun,
  type GithubAppClient,
  type GithubClient,
  type PrComment,
  type PrReading,
  type PrReview,
  type PrTarget,
} from "./transport.js";

const getJson =
  (getText: GithubGetText) =>
  <TType>(schema: Schema.Codec<TType, unknown>, path: string) =>
    getText(path).pipe(Effect.flatMap(decodeJson(schema)));

type Written = {
  readonly issue: typeof commentsSchema.Type;
  readonly review: typeof commentsSchema.Type;
  readonly reviews: typeof reviewsSchema.Type;
};

/** Both comment lists since the link, and the first page of reviews (GitHub filters reviews by no time). */
const readWritten = (
  getText: GithubGetText,
  target: PrTarget,
): Effect.Effect<Written, GithubReadFailure> => {
  const get = getJson(getText);
  const pulls = `/repos/${target.repository}/pulls/${String(target.number)}`;
  const issues = `/repos/${target.repository}/issues/${String(target.number)}`;
  const page = `per_page=${String(READ_PAGE_SIZE)}`;
  const since = `${page}&since=${encodeURIComponent(target.since)}`;
  return Effect.all({
    issue: get(commentsSchema, `${issues}/comments?${since}`),
    review: get(commentsSchema, `${pulls}/comments?${since}`),
    reviews: get(reviewsSchema, `${pulls}/reviews?${page}`),
  });
};

const readingOf = (
  pull: typeof pullSchema.Type,
  runs: typeof checkRunsSchema.Type,
  written: Written,
): PrReading => ({
  checkRuns: runs.check_runs.map(({ conclusion, ...run }) => ({
    ...run,
    ...(typeof conclusion === "string" ? { conclusion } : {}),
  })),
  comments: [
    ...commentsOf("issue", written.issue),
    ...commentsOf("review", written.review),
  ],
  headSha: pull.head.sha,
  ...(typeof pull.mergeable === "boolean" ? { mergeable: pull.mergeable } : {}),
  ...(pull.mergeable_state === undefined
    ? {}
    : { mergeableState: pull.mergeable_state }),
  reviews: reviewsOf(written.reviews),
  state: pull.merged === true ? "merged" : pull.state,
  ...webUrlOf(pull.html_url),
});

/** The id of the merge queue's last event when that event removed the pull request; none after an addition or with no queue event. */
const queueRemovalOf = (
  timeline: typeof timelineSchema.Type,
): number | undefined => {
  const [last] = timeline
    .flatMap(({ created_at: at, event, id }) =>
      typeof event === "string" &&
      QUEUE_EVENTS.has(event) &&
      typeof id === "number" &&
      typeof at === "string"
        ? [{ at: Date.parse(at), event, id }]
        : [],
    )
    .toSorted((left, right) => right.at - left.at || right.id - left.id);
  return last?.event === "removed_from_merge_queue" ? last.id : undefined;
};

/** Reads the first page of the timeline for the merge queue's events: the id of a removal that came last. */
export const readQueueEvents = (
  getText: GithubGetText,
  target: Pick<PrTarget, "number" | "repository">,
): Effect.Effect<number | undefined, GithubReadFailure> =>
  getJson(getText)(
    timelineSchema,
    `/repos/${target.repository}/issues/${String(target.number)}/timeline?per_page=${String(READ_PAGE_SIZE)}`,
  ).pipe(Effect.map(queueRemovalOf));

/** Whether this poll reads the timeline: an open pull request, on a due poll or a new head. */
const readsQueue = (
  { queue }: PrTarget,
  pull: typeof pullSchema.Type,
): boolean =>
  queue !== undefined &&
  pull.state === "open" &&
  pull.merged !== true &&
  (queue.due || queue.lastHeadSha !== pull.head.sha);

/**
 * The five REST reads of one poll, decoded alike whichever way they travel:
 * the pull request, its head's check runs, both comment lists and its
 * reviews; and a sixth, the timeline, when the target asks for it.
 */
export const readPullRequestWith = (
  getText: GithubGetText,
  target: PrTarget,
): Effect.Effect<PrReading, GithubReadFailure> =>
  Effect.gen(function* () {
    const get = getJson(getText);
    const base = `/repos/${target.repository}`;
    const pull = yield* get(
      pullSchema,
      `${base}/pulls/${String(target.number)}`,
    );
    const runs = yield* get(
      checkRunsSchema,
      `${base}/commits/${pull.head.sha}/check-runs?per_page=${String(READ_PAGE_SIZE)}`,
    );
    const reading = readingOf(pull, runs, yield* readWritten(getText, target));
    if (!readsQueue(target, pull)) return reading;
    const queueRemovedId = yield* readQueueEvents(getText, target);
    return queueRemovedId === undefined
      ? reading
      : { ...reading, queueRemovedId };
  });

const getWith =
  (send: Send, token: Token): GithubGetText =>
  (path) =>
    send(
      HttpClientRequest.get(`${GITHUB_API_BASE}${path}`, {
        acceptJson: true,
        headers: headersFor(Redacted.value(token.value)),
      }),
    );

const REDIRECTS: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

/** A 2xx response, or the refusal its status names. */
const succeeded = (response: HttpClientResponse.HttpClientResponse) =>
  response.status >= 200 && response.status < 300
    ? Effect.succeed(response)
    : Effect.fail(failureOfStatus(response));

/** Redirects a log read follows past the API's own, as a blob store's signed address may hand on once more. */
const MAX_LOG_REDIRECTS = 3;

/** Each request of a log read redirects by hand, so the Node sees and checks every hop. */
const manualRedirects = Effect.provideService(FetchHttpClient.RequestInit, {
  redirect: "manual",
});

/**
 * Where GitHub keeps Actions logs: its own Actions hosts and the results
 * storage accounts its log redirect names. Nothing else serves a log.
 */
const LOG_HOSTS: readonly RegExp[] = [
  /^[a-z0-9-]+\.actions\.githubusercontent\.com$/u,
  /^productionresultssa\d+\.blob\.core\.windows\.net$/u,
];

/** An https address on the default port of a host that serves Actions logs. */
const isLogAddress = (location: string): boolean => {
  if (!URL.canParse(location)) return false;
  const { hostname, port, protocol } = new URL(location);
  return (
    protocol === "https:" &&
    port === "" &&
    LOG_HOSTS.some((host) => host.test(hostname))
  );
};

/**
 * The log a redirect points to, fetched with no token and by hand at every
 * hop: an address that is not an Actions log host over https, or a chain
 * past three hops, fails.
 */
const followLog = (
  http: HttpClient.HttpClient,
  response: HttpClientResponse.HttpClientResponse,
  hops = 0,
): Effect.Effect<HttpClientResponse.HttpClientResponse, GithubReadFailure> => {
  if (!REDIRECTS.has(response.status)) return succeeded(response);
  const location = response.headers.location;
  if (
    location === undefined ||
    !isLogAddress(location) ||
    hops >= MAX_LOG_REDIRECTS
  )
    return Effect.fail(unavailable());
  return http
    .execute(
      HttpClientRequest.get(location, {
        headers: { ["user-agent"]: "maia-node" },
      }),
    )
    .pipe(
      manualRedirects,
      Effect.mapError(unavailable),
      Effect.flatMap((next) => followLog(http, next, hops + 1)),
    );
};

/**
 * A job's log: the API answers with a redirect to a short-lived address of
 * the log, which the Node follows without the token, so the token never
 * leaves api.github.com. The body streams into the kept end.
 */
const readLogWith = (
  http: HttpClient.HttpClient,
  token: Token,
  path: string,
): Effect.Effect<LogTail, GithubReadFailure> =>
  http
    .execute(
      HttpClientRequest.get(`${GITHUB_API_BASE}${path}`, {
        headers: headersFor(Redacted.value(token.value)),
      }),
    )
    .pipe(
      manualRedirects,
      Effect.mapError(unavailable),
      Effect.flatMap((response) => followLog(http, response)),
      Effect.flatMap((response) =>
        logTailOf(response.stream).pipe(Effect.mapError(unavailable)),
      ),
      Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
      withDeadline,
    );

/** Asks the code host to rerun a job; a 2xx answer carries no body. */
const rerunWith = (http: HttpClient.HttpClient, token: Token, path: string) =>
  withDeadline(
    accepted(
      http,
      HttpClientRequest.post(`${GITHUB_API_BASE}${path}`, {
        acceptJson: true,
        headers: headersFor(Redacted.value(token.value)),
      }),
    ),
  ).pipe(Effect.asVoid);

/** Runs a read or write with an installation's token. */
type AsInstallation = <TValue>(
  use: (token: Token) => Effect.Effect<TValue, GithubReadFailure>,
) => Effect.Effect<TValue, GithubReadFailure>;

const installationChecks = (
  http: HttpClient.HttpClient,
  send: Send,
  as: AsInstallation,
): CodeHostChecks => ({
  headChecks: (target) =>
    as((token) => readHeadChecksWith(getWith(send, token), target)),
  readLog: (repository, jobId) =>
    as((token) => readLogWith(http, token, jobPath(repository, jobId, "logs"))),
  rerun: (repository, jobId) =>
    as((token) => rerunWith(http, token, jobPath(repository, jobId, "rerun"))),
});

/** Reads as a GitHub App installation, with a token it mints from the App's key. */
export const makeGithubClient = Effect.fn("Github.makeClient")(function* () {
  const http = yield* HttpClient.HttpClient;
  const send = makeSend(http);
  const tokens = yield* Ref.make<ReadonlyMap<string, Token>>(new Map());
  /** Runs `use` with the installation's token; a refused token leaves the cache. */
  const asInstallation =
    (installation: AppInstallation) =>
    <TValue>(
      use: (token: Token) => Effect.Effect<TValue, GithubReadFailure>,
    ): Effect.Effect<TValue, GithubReadFailure> =>
      tokenFor(send, tokens, installation).pipe(
        Effect.flatMap(use),
        Effect.tapError((failure) =>
          failure.reason === "unauthorized"
            ? forgetToken(tokens, installation.connectionId)
            : Effect.void,
        ),
      );
  const forInstallation = (installation: AppInstallation): GithubClient => ({
    readPullRequest: (target) =>
      asInstallation(installation)((token) =>
        readPullRequestWith(getWith(send, token), target),
      ),
  });
  const checksFor = (installation: AppInstallation): CodeHostChecks =>
    installationChecks(http, send, asInstallation(installation));
  return { checksFor, forInstallation } satisfies GithubAppClient;
});
