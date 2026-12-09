import { createVerify, type KeyObject } from "node:crypto";

import { Clock, Effect, Layer, Option, Schema } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import {
  APP_ID,
  type commentPayload,
  INSTALLATION_ID,
  pullPayload,
  type reviewPayload,
  tokenPayload,
} from "./api-fixtures.js";

export type Route =
  | "check-runs"
  | "issue-comments"
  | "job-logs"
  | "job-rerun"
  | "log-blob"
  | "pull"
  | "review-comments"
  | "reviews"
  | "timeline"
  | "token";

/** The routes of a job: its log, the short-lived address its log redirects to, and its rerun. */
type JobRoute = "job-logs" | "job-rerun" | "log-blob";

/** Where the fake host's log redirect points: an Actions log host, which must get no token. */
export const LOG_BLOB_ORIGIN =
  "https://pipelines.actions.githubusercontent.com";

export type SeenRequest = {
  /** The Authorization header; empty when the request sent none. */
  readonly authorization: string;
  readonly host: string;
  readonly method: string;
  readonly path: string;
  readonly query: string;
  /** The redirect mode the request asked the platform fetch for; `follow` when it set none. */
  readonly redirect: string;
};

type CommentFixture = ReturnType<typeof commentPayload>;

/** What the fake host answers with; a test changes it between polls. */
export type FakeHostState = {
  checkRuns: readonly unknown[];
  issueComments: readonly CommentFixture[];
  /** Each Actions job's log text, by job ID; a job without one answers 404. */
  logs: Record<number, string>;
  /** Fails the transport, as a network outage does. */
  offline: boolean;
  /** Answers a route with this instead of its fixture. */
  /** A route's forced answer; it may read the address it answers, as a redirect chain does. */
  override: Partial<Record<Route, (url: URL) => Response>>;
  pull: ReturnType<typeof pullPayload>;
  /** The job IDs the host accepted a rerun of, in order. */
  reruns: number[];
  reviewComments: readonly CommentFixture[];
  reviews: readonly ReturnType<typeof reviewPayload>[];
  /** The issue timeline's entries, oldest first. */
  timeline: readonly unknown[];
  tokenLifetimeSeconds: number;
};

type Host = {
  /** Installation tokens issued so far, with their expiry. */
  readonly issued: Map<string, number>;
  readonly publicKey: KeyObject;
  readonly seen: SeenRequest[];
  readonly state: FakeHostState;
};

const ROUTES: readonly (readonly [Route, string, RegExp])[] = [
  [
    "token",
    "POST",
    new RegExp(`^/app/installations/${String(INSTALLATION_ID)}/access_tokens$`),
  ],
  ["pull", "GET", /^\/repos\/[^/]+\/[^/]+\/pulls\/\d+$/u],
  [
    "check-runs",
    "GET",
    /^\/repos\/[^/]+\/[^/]+\/commits\/[0-9a-f]+\/check-runs$/u,
  ],
  ["issue-comments", "GET", /^\/repos\/[^/]+\/[^/]+\/issues\/\d+\/comments$/u],
  ["review-comments", "GET", /^\/repos\/[^/]+\/[^/]+\/pulls\/\d+\/comments$/u],
  ["reviews", "GET", /^\/repos\/[^/]+\/[^/]+\/pulls\/\d+\/reviews$/u],
  ["timeline", "GET", /^\/repos\/[^/]+\/[^/]+\/issues\/\d+\/timeline$/u],
  ["job-logs", "GET", /^\/repos\/[^/]+\/[^/]+\/actions\/jobs\/\d+\/logs$/u],
  ["job-rerun", "POST", /^\/repos\/[^/]+\/[^/]+\/actions\/jobs\/\d+\/rerun$/u],
  ["log-blob", "GET", /^\/blob\/logs\/\d+$/u],
];

/** The route a request names, or none. */
export const routeOf = (method: string, path: string): Route | undefined =>
  ROUTES.find(
    ([, verb, pattern]) => verb === method && pattern.test(path),
  )?.[0];

const decodeClaims = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      exp: Schema.Number,
      iat: Schema.Number,
      iss: Schema.Number,
    }),
  ),
);

/** Valid means the App's key signed it, it names the App, and it lives within GitHub's ten minutes. */
export const isValidAppJwt = (
  credential: string,
  publicKey: KeyObject,
  nowSeconds: number,
): boolean => {
  const [header, payload, signature, ...rest] = credential.split(".");
  if (
    header === undefined ||
    payload === undefined ||
    signature === undefined ||
    rest.length > 0
  )
    return false;
  const signed = createVerify("RSA-SHA256")
    .update(`${header}.${payload}`)
    .verify(publicKey, Buffer.from(signature, "base64url"));
  if (!signed) return false;
  const claims = decodeClaims(Buffer.from(payload, "base64url").toString());
  return (
    claims.iss === APP_ID &&
    claims.iat <= nowSeconds &&
    claims.exp > nowSeconds &&
    claims.exp - claims.iat <= 10 * 60
  );
};

/** An answer before it travels: an HTTP response, or a `gh api` run. */
export type Answer = { readonly body: unknown; readonly status: number };

const json = ({ body, status }: Answer) =>
  new Response(JSON.stringify(body), {
    headers: { ["content-type"]: "application/json" },
    status,
  });

const issueToken = (host: Host, nowMilliseconds: number) => {
  const token = `ghs_redacted_${String(host.issued.size + 1)}`;
  const expires = nowMilliseconds + host.state.tokenLifetimeSeconds * 1000;
  host.issued.set(token, expires);
  return json({
    body: tokenPayload(token, new Date(expires).toISOString()),
    status: 201,
  });
};

/** GitHub filters comments by their update time against `since`. */
const commentsSince = (list: readonly CommentFixture[], url: URL): Answer => ({
  body: list.filter(
    (entry) => entry.updated_at >= (url.searchParams.get("since") ?? ""),
  ),
  status: 200,
});

const NOT_FOUND: Answer = { body: { message: "Not Found" }, status: 404 };

const jobIdOf = (path: string): number =>
  Number(/\/(\d+)(?:\/[a-z]+)?$/u.exec(path)?.[1] ?? "0");

/** A job route's answer: a log's redirect, its text, or an accepted rerun. */
export type JobAnswer =
  | { readonly location: string; readonly status: 302 }
  | { readonly status: 200; readonly text: string }
  | { readonly status: 201 }
  | { readonly status: 404 };

/** What the host answers a job route with; the host records each rerun it accepts. */
export const answerJob = (
  state: FakeHostState,
  route: JobRoute,
  path: string,
): JobAnswer => {
  const id = jobIdOf(path);
  const text = state.logs[id];
  if (route === "job-rerun") {
    state.reruns.push(id);
    return { status: 201 };
  }
  if (text === undefined) return { status: 404 };
  return route === "job-logs"
    ? { location: `${LOG_BLOB_ORIGIN}/blob/logs/${String(id)}`, status: 302 }
    : { status: 200, text };
};

/** Text in 64 KiB chunks, as a socket delivers a long body. */
export const chunked = (text: string): ReadableStream<Uint8Array> => {
  const bytes = new TextEncoder().encode(text);
  let offset = 0;
  return new ReadableStream({
    pull: (controller) => {
      if (offset >= bytes.byteLength) {
        controller.close();
        return;
      }
      controller.enqueue(bytes.subarray(offset, offset + 65_536));
      offset += 65_536;
    },
  });
};

const jobResponse = (answer: JobAnswer): Response => {
  switch (answer.status) {
    case 200:
      return new Response(chunked(answer.text), { status: 200 });
    case 201:
      return new Response(undefined, { status: 201 });
    case 302:
      return new Response(undefined, {
        headers: { location: answer.location },
        status: 302,
      });
    case 404:
      return json(NOT_FOUND);
  }
};

const isJobRoute = (route: Route): route is JobRoute =>
  route === "job-logs" || route === "job-rerun" || route === "log-blob";

/** What the host answers a read with, from its state alone. */
export const answerRead = (
  state: FakeHostState,
  route: Exclude<Route, "token" | JobRoute>,
  url: URL,
): Answer => {
  switch (route) {
    case "pull":
      return { body: state.pull, status: 200 };
    case "check-runs":
      return url.pathname.includes(`/commits/${state.pull.head.sha}/`)
        ? { body: { ["check_runs"]: state.checkRuns }, status: 200 }
        : NOT_FOUND;
    case "issue-comments":
      return commentsSince(state.issueComments, url);
    case "review-comments":
      return commentsSince(state.reviewComments, url);
    case "reviews":
      return { body: state.reviews, status: 200 };
    case "timeline":
      return { body: state.timeline, status: 200 };
  }
};

type Call = {
  readonly credential: string;
  readonly now: number;
  readonly route: Route;
  readonly url: URL;
};

const answer = (host: Host, { now, route, url }: Call) => {
  const forced = host.state.override[route];
  if (forced !== undefined) return forced(url);
  if (route === "token") return issueToken(host, now);
  return isJobRoute(route)
    ? jobResponse(answerJob(host.state, route, url.pathname))
    : json(answerRead(host.state, route, url));
};

const authorized = (host: Host, { credential, now, route }: Call): boolean => {
  const bearer = credential.replace(/^Bearer /u, "");
  if (route === "log-blob") return true;
  return route === "token"
    ? isValidAppJwt(bearer, host.publicKey, Math.floor(now / 1000))
    : (host.issued.get(bearer) ?? 0) > now;
};

/** A request as the platform fetch would get it: with its redirect mode. */
type Received = {
  readonly now: number;
  readonly redirect: string;
  readonly request: HttpClientRequest.HttpClientRequest;
};

const respond = (host: Host, { now, redirect, request }: Received) => {
  const url = new URL(request.url);
  const credential = request.headers.authorization ?? "";
  host.seen.push({
    authorization: credential,
    host: url.host,
    method: request.method,
    path: url.pathname,
    query: url.search.slice(1),
    redirect,
  });
  const route = routeOf(request.method, url.pathname);
  if (route === undefined) return json(NOT_FOUND);
  const call = { credential, now, route, url };
  return authorized(host, call)
    ? answer(host, call)
    : json({ body: { message: "Bad credentials" }, status: 401 });
};

/** The state a fresh host answers with: an open, mergeable pull request and nothing else. */
export const initialHostState = (): FakeHostState => ({
  checkRuns: [],
  issueComments: [],
  logs: {},
  offline: false,
  override: {},
  pull: pullPayload(),
  reruns: [],
  reviewComments: [],
  reviews: [],
  timeline: [],
  tokenLifetimeSeconds: 3600,
});

const makeHost = (publicKey: KeyObject): Host => ({
  issued: new Map(),
  publicKey,
  seen: [],
  state: initialHostState(),
});

/**
 * A GitHub API that answers the Node's reads and its token request, and
 * refuses anything else with 404. It verifies the App's JWT with the public
 * half of the key, and each read's bearer token against the tokens it issued.
 */
export const makeFakeGithub = (publicKey: KeyObject) => {
  const host = makeHost(publicKey);
  const layer = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      host.state.offline
        ? Effect.fail(
            new HttpClientError.HttpClientError({
              reason: new HttpClientError.TransportError({ request }),
            }),
          )
        : Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis;
            const init = yield* Effect.serviceOption(
              FetchHttpClient.RequestInit,
            );
            return HttpClientResponse.fromWeb(
              request,
              respond(host, {
                now,
                redirect: Option.getOrUndefined(init)?.redirect ?? "follow",
                request,
              }),
            );
          }),
    ),
  );
  return { layer, seen: host.seen, state: host.state };
};
