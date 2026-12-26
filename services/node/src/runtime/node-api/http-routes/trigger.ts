import type { IncomingMessage } from "node:http";

import {
  NODE_API_HTTP_METHOD,
  ROUTINE_TRIGGER_HEADERS,
  ROUTINE_TRIGGER_PATH_PREFIX,
  type RoutineTriggerCall,
} from "@maiaos/protocol";
import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  makeSaturatedError,
} from "../../errors/index.js";
import {
  readNodeApiHttpBody,
  singleHeader,
  withAdmission,
} from "../http/index.js";

import type { RequestContext } from "./context.js";
import { hasJsonContentType, writeJson } from "./wire.js";

const TRIGGER_ID = /^trigger_[a-f0-9]{32}$/u;

/** The trigger a request path names, if it names one. */
export const triggerRouteId = (url: string | undefined): string | undefined => {
  const id = url?.startsWith(ROUTINE_TRIGGER_PATH_PREFIX)
    ? url.slice(ROUTINE_TRIGGER_PATH_PREFIX.length)
    : undefined;
  return id !== undefined && TRIGGER_ID.test(id) ? id : undefined;
};

const refuseTriggerFrame = () =>
  Effect.fail(
    makeNodeRuntimeError(
      "frame_invalid",
      "The trigger call route or headers are invalid.",
    ),
  );

const triggerNotServed = () =>
  Effect.fail(
    makeNodeRuntimeError(
      "resource_not_found",
      "This Node serves no signed triggers.",
    ),
  );

export const ordinaryAdmissionFull = () =>
  Effect.fail(
    makeSaturatedError(
      "admission",
      "The Node API ordinary operation limit was reached.",
    ),
  );

/** A repeated idempotency key header would turn a deduplicated call into an undeduplicated one, so it refuses. */
const hasTriggerFrame = (request: IncomingMessage): boolean =>
  request.method === NODE_API_HTTP_METHOD &&
  hasJsonContentType(request) &&
  (request.headersDistinct[ROUTINE_TRIGGER_HEADERS.idempotencyKey]?.length ??
    0) <= 1;

/** One signed call as the socket and headers carry it; an absent header or address reads as empty, which the ingress refuses. */
const triggerCallOf = (
  request: IncomingMessage,
  triggerId: string,
  body: Buffer,
): RoutineTriggerCall => {
  const idempotencyKey = singleHeader(
    request,
    ROUTINE_TRIGGER_HEADERS.idempotencyKey,
  );
  return {
    body,
    ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
    peer: request.socket.remoteAddress ?? "",
    signature: singleHeader(request, ROUTINE_TRIGGER_HEADERS.signature) ?? "",
    timestamp: singleHeader(request, ROUTINE_TRIGGER_HEADERS.timestamp) ?? "",
    triggerId,
  };
};

/**
 * Serves one signed trigger call. The signature authenticates it, so it takes
 * no bearer; the peer is the socket's address and the call takes an ordinary
 * admission slot. A Node that wires no ingress refuses too.
 */
export const executeTrigger = Effect.fn("NodeApiServer.executeTrigger")(
  function* (context: RequestContext, triggerId: string) {
    const { admission, input, request, response } = context;
    const { executeTriggerCall: execute } = input;
    if (!hasTriggerFrame(request)) return yield* refuseTriggerFrame();
    if (execute === undefined) return yield* triggerNotServed();
    yield* withAdmission(
      admission.nonControl,
      Effect.gen(function* () {
        const body = yield* readNodeApiHttpBody(request);
        const outcome = yield* execute(triggerCallOf(request, triggerId, body));
        yield* writeJson(
          response,
          outcome,
          outcome.outcome === "fired" ? 202 : 200,
        );
      }),
      ordinaryAdmissionFull(),
    );
  },
);
