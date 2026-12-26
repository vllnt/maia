import type { IncomingMessage, ServerResponse } from "node:http";

import { NODE_API_MCP_PATH } from "@maiaos/protocol";
import { Effect } from "effect";

import { asNodeRuntimeError, makeSaturatedError } from "../../errors/index.js";
import { withAdmission } from "../http/index.js";
import { executeBotMcp } from "../mcp/index.js";

import type {
  ListenerBind,
  NodeApiServerInput,
  RequestAdmission,
  RequestContext,
} from "./context.js";
import { executeOperation } from "./execution.js";
import { isPanelRequest, servePanel } from "./panel-routes.js";
import {
  executeTrigger,
  ordinaryAdmissionFull,
  triggerRouteId,
} from "./trigger.js";
import {
  bearerToken,
  validateRequestHeaders,
  withOrigin,
  writeError,
} from "./wire.js";

/** A bot's MCP call. */
const executeMcp = ({
  admission,
  bind,
  input,
  request,
  response,
}: RequestContext) =>
  executeBotMcp({
    admit: (work) =>
      withAdmission(admission.nonControl, work, ordinaryAdmissionFull()),
    bearer: bearerToken(request),
    endpoint: input.mcp,
    reach: bind.reach,
    request,
    response,
  });

/** An MCP call, an ordinary operation call, or a signed trigger call when the path names a trigger. */
const executeRoute = (context: RequestContext) => {
  if (context.request.url === NODE_API_MCP_PATH) return executeMcp(context);
  const triggerId = triggerRouteId(context.request.url);
  return triggerId === undefined
    ? executeOperation(context)
    : executeTrigger(context, triggerId);
};

const handleRequest = (context: RequestContext) =>
  (isPanelRequest(context.request, context.bind)
    ? servePanel(context)
    : validateRequestHeaders(context.request, context.bind).pipe(
        Effect.andThen(() => executeRoute(context)),
      )
  ).pipe(
    Effect.catch((error) =>
      context.response.headersSent
        ? Effect.sync(() => context.response.destroy())
        : writeError(
            context.response,
            asNodeRuntimeError(
              error,
              "transport_failed",
              "The Node API request could not be served.",
            ),
          ),
    ),
    // Defects and interruption bypass typed error envelopes. Release the socket
    // without inventing an operation result or replacing the failed Effect.
    Effect.onError(() =>
      Effect.sync(() => {
        context.response.destroy();
      }),
    ),
    Effect.withSpan("maia.node.http.request", { root: true }),
    (effect) => withOrigin(effect, context.bind, context.request),
  );

const saturatedConnection = (response: ServerResponse) =>
  writeError(
    response,
    makeSaturatedError(
      "admission",
      "The Node API connection limit was reached.",
    ),
  );

export const makeHttpHandler =
  (
    input: NodeApiServerInput,
    admission: RequestAdmission,
    bind: ListenerBind,
  ) =>
  (request: IncomingMessage, response: ServerResponse): void => {
    admission.headers.complete(request.socket);
    admission.unarySockets.add(request.socket);
    void admission.run(
      withAdmission(
        admission.connections,
        handleRequest({ admission, bind, input, request, response }),
        saturatedConnection(response),
      ),
    );
  };
