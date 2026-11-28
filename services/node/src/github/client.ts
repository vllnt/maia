import type { KeyObject } from "node:crypto";

import { prWebUrlSchema } from "@maiaos/protocol";
import { Clock, Data, Effect, Redacted, Ref, Schema, Stream } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";

import { appJwt } from "./key.js";
import {
  GITHUB_API_BASE,
  MAX_RESPONSE_BYTES,
  READ_PAGE_SIZE,
  REQUEST_DEADLINE,
  TOKEN_REFRESH_MARGIN_SECONDS,
} from "./policy.js";

/** Why a read of GitHub failed, in the terms `pr status` shows. */
export type ReadFailureReason =
  "not_found" | "rate_limited" | "unauthorized" | "unavailable";

export class GithubReadFailure extends Data.TaggedError("GithubReadFailure")<{
  readonly reason: ReadFailureReason;
}> {}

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
/** What one poll read: the pull request, its check runs and its comments since a time. */
export type PrReading = {
  readonly checkRuns: readonly CheckRun[];
  readonly comments: readonly PrComment[];
  readonly headSha: string;
  readonly mergeable?: boolean;
  readonly state: "closed" | "merged" | "open";
  /** The pull request's address as GitHub gave it; absent when it gave none a client may open. */
  readonly webUrl?: string;
};

export type PrReadInput = {
  readonly appId: number;
  readonly connectionId: string;
  readonly installationId: number;
  readonly key: KeyObject;
  readonly number: number;
  readonly repository: string;
  readonly since: string;
};

/** Reads one pull request as the App's installation; it never writes to it. */
export type GithubClient = {
  readonly readPullRequest: (
    input: PrReadInput,
  ) => Effect.Effect<PrReading, GithubReadFailure>;
};

const pullSchema = Schema.Struct({
  head: Schema.Struct({
    sha: Schema.String.check(Schema.isPattern(/^[0-9a-f]{40,64}$/u)),
  }),
  /** Any value decodes: `webUrlOf` leaves out a bad address, so it never costs the reading. */
  ["html_url"]: Schema.optional(Schema.Unknown),
  mergeable: Schema.optional(Schema.NullOr(Schema.Boolean)),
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
const commentsSchema = Schema.Array(
  Schema.Struct({
    body: Schema.optional(Schema.NullOr(Schema.String)),
    ["created_at"]: Schema.String,
    id: Schema.Number,
    user: Schema.optional(
      Schema.NullOr(Schema.Struct({ login: Schema.String })),
    ),
  }),
);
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

const makeSend =
  (http: HttpClient.HttpClient): Send =>
  (request) =>
    http.execute(request).pipe(
      Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
      Effect.mapError(unavailable),
      Effect.filterOrElse(
        (response) => response.status >= 200 && response.status < 300,
        (response) => Effect.fail(failureOfStatus(response)),
      ),
      Effect.flatMap(boundedText),
      Effect.timeoutOrElse({
        duration: REQUEST_DEADLINE,
        orElse: () => Effect.fail(unavailable()),
      }),
      Effect.scoped,
    );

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

const mintToken = (send: Send, tokens: TokenCache, input: PrReadInput) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const jwt = appJwt(input.key, input.appId, Math.floor(now / 1000));
    const body = yield* send(
      HttpClientRequest.post(
        `${GITHUB_API_BASE}/app/installations/${String(input.installationId)}/access_tokens`,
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
      new Map(known).set(input.connectionId, token),
    );
    return token;
  });

const tokenFor = (send: Send, tokens: TokenCache, input: PrReadInput) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const cached = (yield* Ref.get(tokens)).get(input.connectionId);
    return cached !== undefined &&
      cached.expiresAtMilliseconds - now > TOKEN_REFRESH_MARGIN_SECONDS * 1000
      ? cached
      : yield* mintToken(send, tokens, input);
  });

/** A refused token leaves the cache, so the next poll mints a new one. */
const forgetToken = (tokens: TokenCache, connectionId: string) =>
  Ref.update(tokens, (known) => {
    const next = new Map(known);
    next.delete(connectionId);
    return next;
  });

const getJson =
  (send: Send, token: Token) =>
  <TType>(schema: Schema.Codec<TType, unknown>, path: string) =>
    send(
      HttpClientRequest.get(`${GITHUB_API_BASE}${path}`, {
        acceptJson: true,
        headers: headersFor(Redacted.value(token.value)),
      }),
    ).pipe(Effect.flatMap(decodeJson(schema)));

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

const readComments = (get: ReturnType<typeof getJson>, input: PrReadInput) =>
  Effect.gen(function* () {
    const base = `/repos/${input.repository}`;
    const number = String(input.number);
    const query = `per_page=${String(READ_PAGE_SIZE)}&since=${encodeURIComponent(input.since)}`;
    const issue = yield* get(
      commentsSchema,
      `${base}/issues/${number}/comments?${query}`,
    );
    const review = yield* get(
      commentsSchema,
      `${base}/pulls/${number}/comments?${query}`,
    );
    return [...commentsOf("issue", issue), ...commentsOf("review", review)];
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

const readWith = (send: Send, input: PrReadInput, token: Token) =>
  Effect.gen(function* () {
    const get = getJson(send, token);
    const base = `/repos/${input.repository}`;
    const pull = yield* get(
      pullSchema,
      `${base}/pulls/${String(input.number)}`,
    );
    const runs = yield* get(
      checkRunsSchema,
      `${base}/commits/${pull.head.sha}/check-runs?per_page=${String(READ_PAGE_SIZE)}`,
    );
    return {
      checkRuns: runs.check_runs.map(({ conclusion, ...run }) => ({
        ...run,
        ...(typeof conclusion === "string" ? { conclusion } : {}),
      })),
      comments: yield* readComments(get, input),
      headSha: pull.head.sha,
      ...(typeof pull.mergeable === "boolean"
        ? { mergeable: pull.mergeable }
        : {}),
      state: pull.merged === true ? "merged" : pull.state,
      ...webUrlOf(pull.html_url),
    } satisfies PrReading;
  });

export const makeGithubClient = Effect.fn("Github.makeClient")(function* () {
  const send = makeSend(yield* HttpClient.HttpClient);
  const tokens = yield* Ref.make<ReadonlyMap<string, Token>>(new Map());
  const readPullRequest = (input: PrReadInput) =>
    tokenFor(send, tokens, input).pipe(
      Effect.flatMap((token) => readWith(send, input, token)),
      Effect.tapError((failure) =>
        failure.reason === "unauthorized"
          ? forgetToken(tokens, input.connectionId)
          : Effect.void,
      ),
    );
  return { readPullRequest } satisfies GithubClient;
});
