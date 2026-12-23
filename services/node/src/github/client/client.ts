import type { KeyObject } from "node:crypto";

import { prWebUrlSchema } from "@maiaos/protocol";
import {
  Clock,
  Effect,
  Redacted,
  Ref,
  Schema,
  type Scope,
  Stream,
} from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";

import {
  type CodeHostChecks,
  type GithubGetText,
  GithubReadFailure,
  jobPath,
  type LogTail,
  logTailOf,
  readHeadChecksWith,
} from "../checks/index.js";

import { appJwt } from "./key.js";
import {
  GITHUB_API_BASE,
  MAX_RESPONSE_BYTES,
  READ_PAGE_SIZE,
  REQUEST_DEADLINE,
  TOKEN_REFRESH_MARGIN_SECONDS,
} from "./policy.js";

export type CheckRun = {
  /** Absent until the run completes. */
  readonly conclusion?: string;
  readonly id: number;
  readonly name: string;
  readonly status: string;
};
export type PrComment = {
  readonly author: string;
  readonly body: string;
  readonly createdAt: string;
  readonly id: number;
  readonly kind: "issue" | "review";
};
/** A submitted review that decides: an approval or a request for changes. */
export type PrReview = {
  readonly author: string;
  readonly body: string;
  readonly id: number;
  readonly state: "approved" | "changes_requested";
  readonly submittedAt: string;
};
/** What one poll read: the pull request, its check runs, its deciding reviews and its comments since a time. */
export type PrReading = {
  readonly checkRuns: readonly CheckRun[];
  readonly comments: readonly PrComment[];
  readonly headSha: string;
  readonly mergeable?: boolean;
  /** GitHub's merge state: `behind` needs an update from the base, `dirty` conflicts. */
  readonly mergeableState?: string;
  /** The merge queue removed the open pull request last: that timeline event's id. Absent when this poll read no timeline. */
  readonly queueRemovedId?: number;
  readonly reviews: readonly PrReview[];
  readonly state: "closed" | "merged" | "open";
  /** The pull request's address as GitHub gave it; absent when it gave none a client may open. */
  readonly webUrl?: string;
};

/** The pull request a poll reads, and the time from which its comments count. */
export type PrTarget = {
  readonly number: number;
  /**
   * When the poll also reads the timeline for merge queue events: on a due
   * poll, or when the head moved from `lastHeadSha`, while the pull request
   * is open. Absent, it never reads it.
   */
  readonly queue?: { readonly due: boolean; readonly lastHeadSha?: string };
  readonly repository: string;
  readonly since: string;
};

/** Reads one pull request and never writes to it; an App installation and the host's `gh` CLI each provide one. */
export type GithubClient = {
  readonly readPullRequest: (
    target: PrTarget,
  ) => Effect.Effect<PrReading, GithubReadFailure>;
};

/** One App installation the Node reads as. */
export type AppInstallation = {
  readonly appId: number;
  readonly connectionId: string;
  readonly installationId: number;
  readonly key: KeyObject;
};

/** Reads as one App installation at a time, sharing one token cache. */
export type GithubAppClient = {
  /** The installation's checks: the App needs `actions: read` for a log and `actions: write` for a rerun. */
  readonly checksFor: (installation: AppInstallation) => CodeHostChecks;
  readonly forInstallation: (installation: AppInstallation) => GithubClient;
};

const pullSchema = Schema.Struct({
  head: Schema.Struct({
    sha: Schema.String.check(Schema.isPattern(/^[0-9a-f]{40,64}$/u)),
  }),
  /** Any value decodes: `webUrlOf` leaves out a bad address, so it never costs the reading. */
  ["html_url"]: Schema.optional(Schema.Unknown),
  mergeable: Schema.optional(Schema.NullOr(Schema.Boolean)),
  ["mergeable_state"]: Schema.optional(Schema.String),
  merged: Schema.optional(Schema.Boolean),
  state: Schema.Literals(["closed", "open"]),
});
const checkRunsSchema = Schema.Struct({
  ["check_runs"]: Schema.Array(
    Schema.Struct({
      conclusion: Schema.NullOr(Schema.String),
      id: Schema.Number,
      name: Schema.String,
      status: Schema.String,
    }),
  ),
});
const author = Schema.optional(
  Schema.NullOr(Schema.Struct({ login: Schema.String })),
);
const commentsSchema = Schema.Array(
  Schema.Struct({
    body: Schema.optional(Schema.NullOr(Schema.String)),
    ["created_at"]: Schema.String,
    id: Schema.Number,
    user: author,
  }),
);
const reviewsSchema = Schema.Array(
  Schema.Struct({
    body: Schema.optional(Schema.NullOr(Schema.String)),
    id: Schema.Number,
    state: Schema.String,
    ["submitted_at"]: Schema.optional(Schema.NullOr(Schema.String)),
    user: author,
  }),
);
/** A timeline entry; the Node reads the merge queue's two events alone, and other entries may lack every field. */
const timelineSchema = Schema.Array(
  Schema.Struct({
    ["created_at"]: Schema.optional(Schema.NullOr(Schema.String)),
    event: Schema.optional(Schema.NullOr(Schema.String)),
    id: Schema.optional(Schema.NullOr(Schema.Number)),
  }),
);
const QUEUE_EVENTS: ReadonlySet<string> = new Set([
  "added_to_merge_queue",
  "removed_from_merge_queue",
]);
const tokenSchema = Schema.Struct({
  ["expires_at"]: Schema.String,
  token: Schema.String,
});

const unavailable = () => new GithubReadFailure({ reason: "unavailable" });

const failureOfStatus = (response: HttpClientResponse.HttpClientResponse) => {
  const { headers, status } = response;
  if (status === 401) return new GithubReadFailure({ reason: "unauthorized" });
  if (status === 404) return new GithubReadFailure({ reason: "not_found" });
  const limited =
    status === 429 ||
    (status === 403 &&
      (headers["x-ratelimit-remaining"] === "0" ||
        headers["retry-after"] !== undefined));
  if (limited) return new GithubReadFailure({ reason: "rate_limited" });
  return status === 403
    ? new GithubReadFailure({ reason: "unauthorized" })
    : unavailable();
};

/** Reads the body to the byte bound and no further. */
const boundedText = (response: HttpClientResponse.HttpClientResponse) =>
  response.stream.pipe(
    Stream.runFoldEffect(
      () => ({ bytes: 0, chunks: [] as readonly Uint8Array[] }),
      (state, chunk) =>
        state.bytes + chunk.byteLength > MAX_RESPONSE_BYTES
          ? Effect.fail(unavailable())
          : Effect.succeed({
              bytes: state.bytes + chunk.byteLength,
              chunks: [...state.chunks, chunk],
            }),
    ),
    Effect.mapError(unavailable),
    Effect.map((state) => Buffer.concat(state.chunks).toString("utf8")),
  );

const headersFor = (credential: string) => ({
  authorization: `Bearer ${credential}`,
  ["user-agent"]: "maia-node",
  ["x-github-api-version"]: "2022-11-28",
});

type Token = {
  readonly expiresAtMilliseconds: number;
  readonly value: Redacted.Redacted;
};
type Send = (
  request: HttpClientRequest.HttpClientRequest,
) => Effect.Effect<string, GithubReadFailure>;
type TokenCache = Ref.Ref<ReadonlyMap<string, Token>>;

/** A request the host answered with a 2xx status, or why it refused. */
const accepted = (
  http: HttpClient.HttpClient,
  request: HttpClientRequest.HttpClientRequest,
) =>
  http.execute(request).pipe(
    Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
    Effect.mapError(unavailable),
    Effect.filterOrElse(
      (response) => response.status >= 200 && response.status < 300,
      (response) => Effect.fail(failureOfStatus(response)),
    ),
  );

const withDeadline = <TValue>(
  effect: Effect.Effect<TValue, GithubReadFailure, Scope.Scope>,
): Effect.Effect<TValue, GithubReadFailure> =>
  effect.pipe(
    Effect.timeoutOrElse({
      duration: REQUEST_DEADLINE,
      orElse: () => Effect.fail(unavailable()),
    }),
    Effect.scoped,
  );

const makeSend =
  (http: HttpClient.HttpClient): Send =>
  (request) =>
    withDeadline(accepted(http, request).pipe(Effect.flatMap(boundedText)));

const decodeJson =
  <TType>(schema: Schema.Codec<TType, unknown>) =>
  (text: string) =>
    Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(text).pipe(
      Effect.mapError(unavailable),
    );

/** A missing installation or a refused JWT is no missing pull request. */
const refusedInstallation = (failure: GithubReadFailure) =>
  Effect.fail(
    failure.reason === "not_found"
      ? new GithubReadFailure({ reason: "unauthorized" })
      : failure,
  );

const mintToken = (
  send: Send,
  tokens: TokenCache,
  installation: AppInstallation,
) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const jwt = appJwt(
      installation.key,
      installation.appId,
      Math.floor(now / 1000),
    );
    const body = yield* send(
      HttpClientRequest.post(
        `${GITHUB_API_BASE}/app/installations/${String(installation.installationId)}/access_tokens`,
        { acceptJson: true, headers: headersFor(jwt) },
      ),
    ).pipe(
      Effect.catchTag("GithubReadFailure", refusedInstallation),
      Effect.flatMap(decodeJson(tokenSchema)),
    );
    const token: Token = {
      expiresAtMilliseconds: Date.parse(body.expires_at),
      value: Redacted.make(body.token),
    };
    yield* Ref.update(tokens, (known) =>
      new Map(known).set(installation.connectionId, token),
    );
    return token;
  });

const tokenFor = (
  send: Send,
  tokens: TokenCache,
  installation: AppInstallation,
) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const cached = (yield* Ref.get(tokens)).get(installation.connectionId);
    return cached !== undefined &&
      cached.expiresAtMilliseconds - now > TOKEN_REFRESH_MARGIN_SECONDS * 1000
      ? cached
      : yield* mintToken(send, tokens, installation);
  });

/** A refused token leaves the cache, so the next poll mints a new one. */
const forgetToken = (tokens: TokenCache, connectionId: string) =>
  Ref.update(tokens, (known) => {
    const next = new Map(known);
    next.delete(connectionId);
    return next;
  });

const commentsOf = (
  kind: PrComment["kind"],
  list: typeof commentsSchema.Type,
): readonly PrComment[] =>
  list.flatMap((entry) =>
    entry.user === null || entry.user === undefined
      ? []
      : [
          {
            author: entry.user.login,
            body: entry.body ?? "",
            createdAt: entry.created_at,
            id: entry.id,
            kind,
          },
        ],
  );

const DECIDING: Readonly<Record<string, PrReview["state"]>> = {
  ["APPROVED"]: "approved",
  ["CHANGES_REQUESTED"]: "changes_requested",
};

/** Submitted approvals and requests for changes; a pending, dismissed or plain comment review decides nothing. */
const reviewsOf = (list: typeof reviewsSchema.Type): readonly PrReview[] =>
  list.flatMap((entry) => {
    const state = DECIDING[entry.state];
    return state === undefined ||
      entry.user === null ||
      entry.user === undefined ||
      typeof entry.submitted_at !== "string"
      ? []
      : [
          {
            author: entry.user.login,
            body: entry.body ?? "",
            id: entry.id,
            state,
            submittedAt: entry.submitted_at,
          },
        ];
  });

/**
 * The address as GitHub gave it, unchanged, when it passes the protocol's
 * grammar: absolute `https`, no credentials, bounded length. The Node never
 * builds or repairs one.
 */
const webUrlOf = (given: unknown): Pick<PrReading, "webUrl"> => {
  const address = prWebUrlSchema.safeParse(given);
  return address.success ? { webUrl: address.data } : {};
};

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
