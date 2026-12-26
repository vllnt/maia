import type { IncomingMessage, ServerResponse } from "node:http";

import {
  NODE_API_PANEL_OBSERVATION_TICKET_PATH,
  NODE_API_PANEL_OPERATION_PATH,
  NODE_API_PANEL_PATH,
  NODE_API_PANEL_SESSION_HEADER,
  NODE_API_PANEL_SESSION_PATH,
} from "@maiaos/protocol";
import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../errors/index.js";
import {
  hasSafeHeaders,
  singleHeader,
  writeNodeApiHttpBody,
} from "../http/index.js";
import {
  clearedPanelCookie,
  isPanelSecret,
  panelAssetHeaders,
  panelAssetPath,
  type PanelAuthority,
  panelAuthority,
  panelCookie,
  panelResponseHeaders,
  panelSessionCookie,
} from "../panel/index.js";

import { panelAuthenticationFailed } from "./authentication.js";
import type { ListenerBind, RequestContext } from "./context.js";
import { executeRequestBody } from "./execution.js";
import { hasJsonContentType, readJsonRequest, writeJson } from "./wire.js";

/** The panel lives on the loopback listener alone; the private-network listener serves no `/panel/` route. */
export const isPanelRequest = (request: IncomingMessage, bind: ListenerBind) =>
  !bind.reach && request.url?.startsWith(NODE_API_PANEL_PATH) === true;

/** What a panel request needs of its listener: the bind it took the request on and the panel's input. */
type PanelListener = Pick<RequestContext, "bind" | "input">;

/**
 * Every panel route keeps the exact host check (DNS rebinding). An API route
 * also needs the Origin of the same authority; a page or file admits a
 * navigation, which sends none, and a same-origin request.
 */
const validatePanelHeaders = (
  request: IncomingMessage,
  listener: PanelListener,
  originRequired: boolean,
): Effect.Effect<PanelAuthority, NodeRuntimeError> => {
  if (!hasSafeHeaders(request))
    return Effect.fail(
      makeNodeRuntimeError(
        "frame_too_large",
        "The Node API request headers exceed their limits.",
      ),
    );
  const authority = panelAuthority(request, {
    bindHost: listener.bind.host,
    configuredOrigin: listener.input.panel?.origin,
    originRequired,
  });
  return authority === undefined
    ? Effect.fail(
        makeNodeRuntimeError(
          "authentication_failed",
          "The panel admits requests from its own origin and host, or from its one configured origin, alone.",
        ),
      )
    : Effect.succeed(authority);
};

const requirePanel = (context: RequestContext) =>
  context.input.panel === undefined
    ? Effect.fail(panelAuthenticationFailed())
    : Effect.succeed(context.input.panel);

/**
 * Both factors, or nothing: the cookie a browser sends to `/panel/` alone,
 * and the session value the panel keeps in its origin's storage and sends as
 * a header. Either alone fails.
 */
const panelSessionKey = (context: RequestContext) =>
  Effect.flatMap(requirePanel(context), (panel) => {
    const cookie = panelCookie(context.request.headers.cookie);
    const session = singleHeader(
      context.request,
      NODE_API_PANEL_SESSION_HEADER,
    );
    return isPanelSecret(cookie) && isPanelSecret(session)
      ? Effect.succeed(panel.sessions.key(cookie, session))
      : Effect.fail(panelAuthenticationFailed());
  });

const requireJsonContentType = (request: IncomingMessage) =>
  hasJsonContentType(request)
    ? Effect.void
    : Effect.fail(
        makeNodeRuntimeError(
          "frame_invalid",
          "The panel request must be JSON.",
        ),
      );

/** `POST /panel/session`: redeems a one-time code, sets the cookie half and returns the header half. */
const panelSignIn = Effect.fn("NodeApiServer.panelSignIn")(function* (
  context: RequestContext,
  authority: PanelAuthority,
) {
  const panel = yield* requirePanel(context);
  yield* requireJsonContentType(context.request);
  const body = yield* readJsonRequest(context.request);
  const code: unknown =
    typeof body === "object" && body !== null
      ? Reflect.get(body, "code")
      : undefined;
  if (!isPanelSecret(code))
    return yield* Effect.fail(panelAuthenticationFailed());
  const { cookie, ...grant } = yield* panel.sessions.start(code);
  const setCookie = yield* panelSessionCookie(
    cookie,
    grant.expiresAt,
    authority.secure,
  );
  context.response.setHeader("set-cookie", setCookie);
  yield* writeJson(context.response, grant, 200);
});

/** `DELETE /panel/session`: signs out and revokes the session's pairing. */
const panelSignOut = Effect.fn("NodeApiServer.panelSignOut")(function* (
  context: RequestContext,
  authority: PanelAuthority,
) {
  const key = yield* panelSessionKey(context);
  const panel = yield* requirePanel(context);
  yield* panel.sessions.end(key);
  context.response.setHeader(
    "set-cookie",
    clearedPanelCookie(authority.secure),
  );
  yield* writeJson(context.response, { signedOut: true }, 200);
});

/** `POST /panel/api/operations`: the operation route's envelope and response, run with the session's role. */
const panelOperation = Effect.fn("NodeApiServer.panelOperation")(function* (
  context: RequestContext,
  authority: PanelAuthority,
) {
  yield* requireJsonContentType(context.request);
  const key = yield* panelSessionKey(context);
  yield* executeRequestBody(context, {
    authority: authority.kind,
    key,
    kind: "panel",
  });
});

/** `POST /panel/api/observation-ticket`: one ticket for one observation upgrade, within 30 seconds. */
const panelObservationTicket = Effect.fn("NodeApiServer.panelTicket")(
  function* (context: RequestContext) {
    const key = yield* panelSessionKey(context);
    const panel = yield* requirePanel(context);
    yield* panel.sessions.resolve(key);
    const issued = yield* context.admission.panelTickets.issue(key);
    yield* writeJson(context.response, issued, 200);
  },
);

const PANEL_ROUTES: ReadonlyMap<
  string,
  (
    context: RequestContext,
    authority: PanelAuthority,
  ) => Effect.Effect<void, NodeRuntimeError>
> = new Map([
  [`DELETE ${NODE_API_PANEL_SESSION_PATH}`, panelSignOut],
  [`POST ${NODE_API_PANEL_OBSERVATION_TICKET_PATH}`, panelObservationTicket],
  [`POST ${NODE_API_PANEL_OPERATION_PATH}`, panelOperation],
  [`POST ${NODE_API_PANEL_SESSION_PATH}`, panelSignIn],
]);

const writePanelBody = (
  response: ServerResponse,
  status: number,
  headers: readonly (readonly [string, string])[],
) =>
  Effect.fn("NodeApiServer.writePanel")(function* (body: string | Uint8Array) {
    yield* Effect.sync(() => {
      response.statusCode = status;
      response.shouldKeepAlive = false;
      headers.forEach(([name, value]) => {
        response.setHeader(name, value);
      });
    });
    yield* writeNodeApiHttpBody(response, body);
  });

const writePanelText = (
  response: ServerResponse,
  status: number,
  text: string,
) =>
  writePanelBody(
    response,
    status,
    panelResponseHeaders("text/plain; charset=utf-8", Buffer.byteLength(text)),
  )(text);

/** `GET /panel/…`: a file of the build; the Node refuses a path outside it before any read. */
const servePanelAsset = Effect.fn("NodeApiServer.panelAsset")(function* ({
  input: { panel },
  request: { method, url },
  response,
}: RequestContext) {
  if (method !== "GET")
    return yield* writePanelText(response, 405, "The panel serves GET alone.");
  const path = panelAssetPath(url ?? "");
  if (path === undefined)
    return yield* writePanelText(response, 400, "The panel path is invalid.");
  const found =
    panel === undefined
      ? ({ kind: "missing" } as const)
      : yield* panel.assets.read(path);
  if (found.kind === "missing")
    return yield* writePanelText(
      response,
      404,
      "The Maia panel is not installed on this Node.",
    );
  if (found.kind === "not_found")
    return yield* writePanelText(response, 404, "The panel has no such file.");
  yield* writePanelBody(
    response,
    200,
    panelAssetHeaders(path, found.body.byteLength),
  )(found.body);
});

export const servePanel = Effect.fn("NodeApiServer.servePanel")(function* (
  context: RequestContext,
) {
  const { request } = context;
  const route = PANEL_ROUTES.get(
    `${request.method ?? ""} ${request.url ?? ""}`,
  );
  const authority = yield* validatePanelHeaders(
    request,
    context,
    route !== undefined,
  );
  // `withOrigin` says loopback and 127.0.0.1 for a request a reverse proxy
  // forwarded, so the matched authority tells that request from a local one.
  // The request span opens before the match, so the route's spans and logs
  // carry it instead.
  const matched = { panelAuthority: authority.kind };
  yield* (
    route === undefined ? servePanelAsset(context) : route(context, authority)
  ).pipe(Effect.annotateLogs(matched), Effect.annotateSpans(matched));
});
