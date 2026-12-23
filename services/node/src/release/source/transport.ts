import { Effect, type Scope } from "effect";
import type * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";

import { networkFailure } from "./failures.js";

export type FetchBytes = (
  request: HttpClientRequest.HttpClientRequest,
  limit: number,
  what: string,
) => Effect.Effect<Buffer, NodeRuntimeError>;

export type Execute = (
  request: HttpClientRequest.HttpClientRequest,
  what: string,
) => Effect.Effect<
  HttpClientResponse.HttpClientResponse,
  NodeRuntimeError,
  Scope.Scope
>;

export type Transport = {
  readonly fetchBytes: FetchBytes;
  readonly headers: Readonly<Record<string, string>>;
};

export const send =
  (client: HttpClient.HttpClient): Execute =>
  (request, what) =>
    client
      .execute(request)
      .pipe(Effect.mapError((cause) => networkFailure(what, cause)));
