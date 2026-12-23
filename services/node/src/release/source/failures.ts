import { Effect, Stream } from "effect";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import { withTrustAdvice } from "../../settings/index.js";

/**
 * Why a request got no answer, in words a person can act on: a timeout, a
 * cut-off body or a network error code. It never carries a URL, query,
 * header or token.
 */
export const unreachable = (
  what: string,
  reason?: string,
  cause?: unknown,
): NodeRuntimeError =>
  makeNodeRuntimeError(
    "release_failed",
    withTrustAdvice(
      `Could not fetch ${what}${reason === undefined ? "" : ` (${reason})`}.`,
      cause,
    ),
  );

/** A system error code such as ECONNRESET; the pattern admits no URL or token. */
const ERROR_CODE = /^[A-Z][A-Z0-9_]{2,47}$/u;

const MAXIMUM_CAUSE_DEPTH = 6;

/** The first system error code in a failure's cause chain, if any. */
const errorCode = (error: unknown, depth = 0): string | undefined => {
  if (
    depth >= MAXIMUM_CAUSE_DEPTH ||
    typeof error !== "object" ||
    error === null
  )
    return undefined;
  const code: unknown = Reflect.get(error, "code");
  return typeof code === "string" && ERROR_CODE.test(code)
    ? code
    : (errorCode(Reflect.get(error, "cause"), depth + 1) ??
        errorCode(Reflect.get(error, "reason"), depth + 1));
};

export const networkFailure = (
  what: string,
  cause: unknown,
): NodeRuntimeError =>
  unreachable(what, errorCode(cause) ?? "network error", cause);

type Received = {
  readonly bytes: number;
  readonly chunks: readonly Uint8Array[];
};

export const readBounded = (
  response: HttpClientResponse.HttpClientResponse,
  limit: number,
  what: string,
) =>
  response.stream.pipe(
    Stream.mapError(() => unreachable(what, "the response stopped partway")),
    Stream.runFoldEffect(
      (): Received => ({ bytes: 0, chunks: [] }),
      (state, chunk) =>
        state.bytes + chunk.byteLength > limit
          ? Effect.fail(
              makeNodeRuntimeError(
                "release_failed",
                `${what} is larger than ${String(limit)} bytes.`,
              ),
            )
          : Effect.succeed({
              bytes: state.bytes + chunk.byteLength,
              chunks: [...state.chunks, chunk],
            }),
    ),
    Effect.map(({ chunks }) => Buffer.concat(chunks)),
  );
