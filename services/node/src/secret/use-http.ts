import {
  DEFAULT_SECRET_HEADER,
  type SecretHttpParameters,
} from "@maiaos/protocol";
import { Effect, Option, Redacted, Stream } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";

import {
  namedSecretRef,
  type SecretStoreService,
} from "../secret-store/index.js";

import type { SecretUseOutcome } from "./store.js";
import { type Bound, refused } from "./use-scope.js";

/** The most bytes of a response body a use returns; the Node cuts the rest. */
export const MAX_SECRET_HTTP_RESPONSE_BYTES = 256 * 1024;
const REQUEST_DEADLINE = "15 seconds";
const MASK = "[secret]";

/** The URL must sit on the bound origin, over HTTPS, with no user part. */
export const requireOrigin = (url: string, origin: string) => {
  const target = new URL(url);
  return target.protocol === "https:" &&
    target.username === "" &&
    target.password === "" &&
    target.origin === origin
    ? Effect.succeed(target)
    : refused(
        "secret_origin_refused",
        `This secret goes to ${origin} alone; the URL names another origin.`,
      );
};

export const requireOwnHeaders = (
  { body, headers, method }: SecretHttpParameters,
  header: string,
) => {
  if (headers !== undefined && Object.hasOwn(headers, header))
    return refused(
      "configuration_invalid",
      `The ${header} header carries the secret; send the request without it.`,
    );
  return body !== undefined && (method === "GET" || method === "HEAD")
    ? refused("configuration_invalid", `A ${method} request takes no body.`)
    : Effect.void;
};

/** The value, refused when a request header could not carry it. */
export const readValue = (store: SecretStoreService, name: string) =>
  store.get(namedSecretRef(name)).pipe(
    Effect.map(Redacted.value),
    Effect.filterOrElse(
      (value) => !/[\r\n]/u.test(value),
      () =>
        refused(
          "secret_unbound",
          `The secret ${name} holds a line break, which a request header cannot carry.`,
        ),
    ),
  );

/** The header value: a bearer token for `authorization`, the value itself for any other header. */
const headerValue = (header: string, value: string): string =>
  header === DEFAULT_SECRET_HEADER ? `Bearer ${value}` : value;

export type Outgoing = {
  readonly bound: Bound;
  readonly parameters: SecretHttpParameters;
  readonly target: URL;
  readonly value: string;
};

const buildRequest = ({ bound, parameters, target, value }: Outgoing) => {
  const request = HttpClientRequest.make(parameters.method)(target, {
    headers: {
      ...parameters.headers,
      [bound.header]: headerValue(bound.header, value),
    },
  });
  return parameters.body === undefined
    ? request
    : HttpClientRequest.bodyText(request, parameters.body);
};

type Received = {
  readonly bytes: number;
  readonly chunks: readonly Uint8Array[];
  readonly truncated: boolean;
};

const nothingReceived = (): Received => ({
  bytes: 0,
  chunks: [],
  truncated: false,
});

const append = (state: Received, chunk: Uint8Array): Received => {
  const room = MAX_SECRET_HTTP_RESPONSE_BYTES - state.bytes;
  return chunk.byteLength <= room
    ? {
        bytes: state.bytes + chunk.byteLength,
        chunks: [...state.chunks, chunk],
        truncated: false,
      }
    : {
        bytes: MAX_SECRET_HTTP_RESPONSE_BYTES,
        chunks: [...state.chunks, chunk.subarray(0, room)],
        truncated: true,
      };
};

/** Reads at most the response cap and stops there. */
const readCapped = <TError>(stream: Stream.Stream<Uint8Array, TError>) =>
  stream.pipe(
    Stream.scan(nothingReceived, append),
    Stream.takeUntil((state) => state.truncated),
    Stream.runLast,
    Effect.map(Option.getOrElse(nothingReceived)),
  );

/**
 * Masks every copy of the value, and a cut body that ends with the start of
 * one, so no part of the value leaves the Node.
 */
export const maskSecret = (text: string, value: string): string => {
  const masked = text.replaceAll(value, MASK);
  const cut = Array.from({ length: value.length - 1 }, (_, index) =>
    value.slice(0, value.length - 1 - index),
  ).find((prefix) => masked.endsWith(prefix));
  return cut === undefined ? masked : `${masked.slice(0, -cut.length)}${MASK}`;
};

export type Response = {
  readonly body: string;
  readonly contentType?: string;
  readonly status: number;
  readonly truncated: boolean;
};

/** How one request with the value ended, and the response when the origin answered. */
type Attempt = {
  readonly outcome: SecretUseOutcome;
  readonly response?: Response;
  readonly status?: number;
};

export const ended = (outcome: SecretUseOutcome, status?: number): Attempt =>
  status === undefined ? { outcome } : { outcome, status };

/** The refusal a use that ended without a response gives, now and on every retry. */
export const unanswered = (outcome: SecretUseOutcome, origin: string) => {
  if (outcome === "redirect_refused")
    return refused(
      "secret_origin_refused",
      `${origin} answered with a redirect; the Node never follows one with a secret.`,
    );
  if (outcome === "unknown")
    return refused(
      "outcome_unknown",
      `The Node stopped before it learned how the request to ${origin} ended; ask for a new reference to try again.`,
    );
  return outcome === "timeout"
    ? refused(
        "deadline_exceeded",
        `${origin} did not answer within ${REQUEST_DEADLINE}.`,
      )
    : refused(
        "transport_failed",
        `The request to ${origin} failed before a full response; ask for a new reference to try again.`,
      );
};

/** The content type, every copy of the value masked, and a cut copy when the cap cuts it. */
const contentTypeOf = (header: string | undefined, value: string) => {
  if (header === undefined) return {};
  const whole = header.replaceAll(value, MASK);
  return {
    contentType:
      whole.length <= 256 ? whole : maskSecret(whole.slice(0, 256), value),
  };
};

/** Reads the body of an answer that is no redirect; a read that breaks is an outcome too. */
const readAnswer = (
  response: HttpClientResponse.HttpClientResponse,
  value: string,
): Effect.Effect<Attempt> =>
  readCapped(response.stream).pipe(
    Effect.map((received): Attempt => ({
      outcome: "responded",
      response: {
        body: maskSecret(
          Buffer.concat(received.chunks).toString("utf8"),
          value,
        ),
        ...contentTypeOf(response.headers["content-type"], value),
        status: response.status,
        truncated: received.truncated,
      },
      status: response.status,
    })),
    Effect.orElseSucceed(() => ended("transport_failed", response.status)),
  );

/**
 * One request with the value in its header. It never fails: every end, a
 * refused redirect, a deadline or a failed connection or body read included,
 * is an outcome the Node records, since the value may have left either way.
 */
export const exchange = (
  client: HttpClient.HttpClient,
  outgoing: Outgoing,
): Effect.Effect<Attempt> =>
  client.execute(buildRequest(outgoing)).pipe(
    Effect.flatMap((response) =>
      response.status >= 300 && response.status < 400
        ? Effect.succeed(ended("redirect_refused", response.status))
        : readAnswer(response, outgoing.value),
    ),
    Effect.orElseSucceed(() => ended("transport_failed")),
    Effect.timeoutOrElse({
      duration: REQUEST_DEADLINE,
      orElse: () => Effect.succeed(ended("timeout")),
    }),
    Effect.scoped,
    Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
  );
