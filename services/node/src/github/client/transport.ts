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
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";

import { type CodeHostChecks, GithubReadFailure } from "../checks/index.js";

import { appJwt } from "./key.js";
import {
  GITHUB_API_BASE,
  MAX_RESPONSE_BYTES,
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

export const pullSchema = Schema.Struct({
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

export const checkRunsSchema = Schema.Struct({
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

export const commentsSchema = Schema.Array(
  Schema.Struct({
    body: Schema.optional(Schema.NullOr(Schema.String)),
    ["created_at"]: Schema.String,
    id: Schema.Number,
    user: author,
  }),
);

export const reviewsSchema = Schema.Array(
  Schema.Struct({
    body: Schema.optional(Schema.NullOr(Schema.String)),
    id: Schema.Number,
    state: Schema.String,
    ["submitted_at"]: Schema.optional(Schema.NullOr(Schema.String)),
    user: author,
  }),
);

/** A timeline entry; the Node reads the merge queue's two events alone, and other entries may lack every field. */
export const timelineSchema = Schema.Array(
  Schema.Struct({
    ["created_at"]: Schema.optional(Schema.NullOr(Schema.String)),
    event: Schema.optional(Schema.NullOr(Schema.String)),
    id: Schema.optional(Schema.NullOr(Schema.Number)),
  }),
);

export const QUEUE_EVENTS: ReadonlySet<string> = new Set([
  "added_to_merge_queue",
  "removed_from_merge_queue",
]);

const tokenSchema = Schema.Struct({
  ["expires_at"]: Schema.String,
  token: Schema.String,
});

export const unavailable = () =>
  new GithubReadFailure({ reason: "unavailable" });

export const failureOfStatus = (
  response: HttpClientResponse.HttpClientResponse,
) => {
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

export const headersFor = (credential: string) => ({
  authorization: `Bearer ${credential}`,
  ["user-agent"]: "maia-node",
  ["x-github-api-version"]: "2022-11-28",
});

export type Token = {
  readonly expiresAtMilliseconds: number;
  readonly value: Redacted.Redacted;
};

export type Send = (
  request: HttpClientRequest.HttpClientRequest,
) => Effect.Effect<string, GithubReadFailure>;

type TokenCache = Ref.Ref<ReadonlyMap<string, Token>>;

/** A request the host answered with a 2xx status, or why it refused. */
export const accepted = (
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

export const withDeadline = <TValue>(
  effect: Effect.Effect<TValue, GithubReadFailure, Scope.Scope>,
): Effect.Effect<TValue, GithubReadFailure> =>
  effect.pipe(
    Effect.timeoutOrElse({
      duration: REQUEST_DEADLINE,
      orElse: () => Effect.fail(unavailable()),
    }),
    Effect.scoped,
  );

export const makeSend =
  (http: HttpClient.HttpClient): Send =>
  (request) =>
    withDeadline(accepted(http, request).pipe(Effect.flatMap(boundedText)));

export const decodeJson =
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

export const tokenFor = (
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
export const forgetToken = (tokens: TokenCache, connectionId: string) =>
  Ref.update(tokens, (known) => {
    const next = new Map(known);
    next.delete(connectionId);
    return next;
  });

export const commentsOf = (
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
export const reviewsOf = (
  list: typeof reviewsSchema.Type,
): readonly PrReview[] =>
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
export const webUrlOf = (given: unknown): Pick<PrReading, "webUrl"> => {
  const address = prWebUrlSchema.safeParse(given);
  return address.success ? { webUrl: address.data } : {};
};
