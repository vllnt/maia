import type { IncomingMessage } from "node:http";

import {
  NODE_API_COORDINATOR_PRINCIPAL,
  NODE_API_INVOCATION_CREDENTIAL_HEADER,
  NODE_API_PAIRING_SCHEME,
  NODE_API_PRINCIPAL_HEADER,
  NODE_API_SESSION_CREDENTIAL_BYTES,
  NODE_API_SESSION_CREDENTIAL_SCHEME,
  SESSION_ROLE_DENIED_ERROR_CODE,
} from "@maiaos/protocol";
import {
  MAIA_FEATURE_OPERATIONS,
  type MaiaFeatureOperationDescriptor,
} from "@maiaos/protocol/feature-registry";
import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../errors/index.js";
import { singleHeader } from "../http/index.js";
import type { PanelAuthority } from "../panel/index.js";
import {
  localNodeCredentialsMatch,
  type ParsedRequest,
} from "../request/index.js";

import type {
  CoordinatedTarget,
  ListenerBind,
  NodeApiServerInput,
} from "./context.js";
import { readInvocationCredential, requireBearer } from "./wire.js";

const SESSION_PREFIX = `${NODE_API_SESSION_CREDENTIAL_SCHEME} `;

export const PAIRING_PREFIX = `${NODE_API_PAIRING_SCHEME} `;

// A pairing code or credential is 32 bytes in canonical base64url: 43 characters.
const PAIRING_SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/u;

const FEATURE_OPERATIONS: readonly MaiaFeatureOperationDescriptor[] =
  MAIA_FEATURE_OPERATIONS;

/** The operations a feature descriptor serves on loopback alone (D-230, D-340): access setup and every request that carries a secret value. */
const LOOPBACK_ONLY = FEATURE_OPERATIONS.filter(
  ({ projections }) => projections.loopbackOnly,
);

const LOOPBACK_ONLY_METHODS: ReadonlySet<string> = new Set(
  LOOPBACK_ONLY.map(({ method }) => method),
);

/** The loopback operations that act; the configured panel origin may still read. */
const LOOPBACK_ONLY_ACTIONS: ReadonlySet<string> = new Set(
  LOOPBACK_ONLY.filter(({ policy }) => policy.risk !== "read").map(
    ({ method }) => method,
  ),
);

/** The parameter naming the Session each coordinator tool changes, as its descriptor states it (D-340). */
const COORDINATOR_TARGETS: ReadonlyMap<string, "sessionId" | "turnId"> =
  new Map(
    FEATURE_OPERATIONS.flatMap(({ method, projections: { coordinator } }) =>
      coordinator === false || coordinator.target === undefined
        ? []
        : [[method, coordinator.target] as const],
    ),
  );

export type RequestAuthentication =
  | {
      /** The panel authority the request matched: the Node's own origin, or the configured one a proxy forwards. */
      readonly authority: PanelAuthority["kind"];
      readonly key: string;
      readonly kind: "panel";
    }
  | { readonly credential: Uint8Array; readonly kind: "session" }
  | {
      readonly credential?: Uint8Array;
      readonly kind: "operator";
      readonly token: string;
    }
  | { readonly kind: "coordinator"; readonly token: string }
  | { readonly kind: "pairing"; readonly secret: string };

const coordinatorAuthenticationFailed = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "A coordinator request carries the operator's bearer and nothing else.",
  );

/**
 * The coordinator mark appears once, with the exact value, and never beside
 * a Session credential or an Invocation attachment; anything else fails.
 */
const coordinatorMarked = (
  request: IncomingMessage,
): Effect.Effect<boolean, NodeRuntimeError> => {
  if (request.headersDistinct[NODE_API_PRINCIPAL_HEADER] === undefined)
    return Effect.succeed(false);
  return singleHeader(request, NODE_API_PRINCIPAL_HEADER) ===
    NODE_API_COORDINATOR_PRINCIPAL &&
    request.headersDistinct[NODE_API_INVOCATION_CREDENTIAL_HEADER] === undefined
    ? Effect.succeed(true)
    : Effect.fail(coordinatorAuthenticationFailed());
};

/**
 * An external coordinator (`maia mcp`) reaches the coordinator tool
 * operations and no other: an approval answer where its Project grants it
 * (D-199), never an interaction answer or a confirmation, which stay with
 * a person.
 */
export const coordinatorDenied = (method: string) =>
  makeNodeRuntimeError(
    SESSION_ROLE_DENIED_ERROR_CODE,
    `A coordinator cannot call ${method}; only a person can, from the CLI at a terminal or from Desktop.`,
  );

/**
 * The Session or turn a coordinator tool would change, named by the parameter
 * its descriptor states. The Node checks the owning Session's persisted mode
 * before it runs the request; an omitted optional parameter names none.
 */
export const coordinatorDrivenTarget = ({
  method,
  parameters,
}: ParsedRequest["payload"]): CoordinatedTarget | undefined => {
  const target = COORDINATOR_TARGETS.get(method);
  const id: unknown =
    target === undefined ? undefined : Reflect.get(parameters, target);
  if (typeof id !== "string") return undefined;
  return target === "turnId" ? { turnId: id } : { sessionId: id };
};

export const sessionAuthenticationFailed = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "Node API Session authentication failed.",
  );

/**
 * A Session's own credential stands alone: 32 bytes in canonical base64url,
 * and never beside an Invocation attachment.
 */
const sessionCredential = (
  request: IncomingMessage,
  encoded: string,
): Effect.Effect<Uint8Array, NodeRuntimeError> => {
  if (
    request.headersDistinct[NODE_API_INVOCATION_CREDENTIAL_HEADER] !== undefined
  )
    return Effect.fail(sessionAuthenticationFailed());
  const bytes = Buffer.from(encoded, "base64url");
  if (
    bytes.byteLength === NODE_API_SESSION_CREDENTIAL_BYTES &&
    bytes.toString("base64url") === encoded
  )
    return Effect.succeed(bytes);
  bytes.fill(0);
  return Effect.fail(sessionAuthenticationFailed());
};

export const pairingAuthenticationFailed = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "Node API pairing authentication failed.",
  );

/**
 * A pairing secret stands alone: 32 bytes in canonical base64url, and never
 * beside an Invocation attachment or a coordinator mark. The Node resolves it
 * against its stored digests after the body parses.
 */
export const pairingSecret = (
  request: IncomingMessage,
  encoded: string,
): Effect.Effect<string, NodeRuntimeError> => {
  const stacked =
    request.headersDistinct[NODE_API_INVOCATION_CREDENTIAL_HEADER] !==
      undefined ||
    request.headersDistinct[NODE_API_PRINCIPAL_HEADER] !== undefined;
  return !stacked &&
    PAIRING_SECRET_PATTERN.test(encoded) &&
    Buffer.from(encoded, "base64url").toString("base64url") === encoded
    ? Effect.succeed(encoded)
    : Effect.fail(pairingAuthenticationFailed());
};

/** The operator's bearer, as a person's request or, marked, a coordinator's. */
const authenticateBearer = Effect.fn("NodeApiServer.authenticateBearer")(
  function* (
    request: IncomingMessage,
    input: NodeApiServerInput,
    coordinator: boolean,
  ) {
    const token = yield* requireBearer(request);
    if (!localNodeCredentialsMatch(input.localCredential, token))
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "authentication_failed",
          "Node API bearer authentication failed.",
        ),
      );
    if (coordinator)
      return { kind: "coordinator", token } satisfies RequestAuthentication;
    const credential = yield* readInvocationCredential(request);
    return {
      ...(credential === undefined ? {} : { credential }),
      kind: "operator",
      token,
    } satisfies RequestAuthentication;
  },
);

/**
 * A private-network request carries the operator's bearer or a pairing secret
 * and nothing else: a Session credential, the coordinator mark and an
 * Invocation attachment serve processes on the Node's own host, so the reach
 * listener fails each one.
 */
const requireOperatorBearerAlone = (request: IncomingMessage) =>
  request.headersDistinct[NODE_API_PRINCIPAL_HEADER] === undefined &&
  request.headersDistinct[NODE_API_INVOCATION_CREDENTIAL_HEADER] ===
    undefined &&
  singleHeader(request, "authorization")?.startsWith(SESSION_PREFIX) !== true
    ? Effect.void
    : Effect.fail(
        makeNodeRuntimeError(
          "authentication_failed",
          "A private-network request carries the operator's bearer or a pairing secret and nothing else.",
        ),
      );

/**
 * The registry's loopback operations come from the Node's own origin or over
 * SSH: a request on the reach listener runs none, and one through the panel's
 * configured origin may read but never widen where the Node listens, mint
 * access to it, carry a value in or act on its screen.
 */
export const requireLoopbackForAccess = (
  bind: ListenerBind,
  authentication: RequestAuthentication,
  method: string,
) => {
  const refused = bind.reach
    ? LOOPBACK_ONLY_METHODS.has(method)
    : authentication.kind === "panel" &&
      authentication.authority !== "own" &&
      LOOPBACK_ONLY_ACTIONS.has(method);
  const where = bind.reach
    ? "on the private-network listener"
    : "through the panel's configured origin";
  return refused
    ? Effect.fail(
        makeNodeRuntimeError(
          SESSION_ROLE_DENIED_ERROR_CODE,
          `${method} is not served ${where}; run it from loopback or over SSH.`,
        ),
      )
    : Effect.void;
};

export const authenticateRequest = Effect.fn("NodeApiServer.authenticate")(
  function* (
    request: IncomingMessage,
    input: NodeApiServerInput,
    bind: ListenerBind,
  ) {
    if (bind.reach) yield* requireOperatorBearerAlone(request);
    const authorization = singleHeader(request, "authorization");
    if (authorization?.startsWith(PAIRING_PREFIX) === true)
      return {
        kind: "pairing",
        secret: yield* pairingSecret(
          request,
          authorization.slice(PAIRING_PREFIX.length),
        ),
      } satisfies RequestAuthentication;
    const coordinator = yield* coordinatorMarked(request);
    if (authorization?.startsWith(SESSION_PREFIX) !== true)
      return yield* authenticateBearer(request, input, coordinator);
    if (coordinator)
      return yield* Effect.fail(coordinatorAuthenticationFailed());
    return {
      credential: yield* sessionCredential(
        request,
        authorization.slice(SESSION_PREFIX.length),
      ),
      kind: "session",
    } satisfies RequestAuthentication;
  },
);

export const panelAuthenticationFailed = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "Node API panel authentication failed.",
  );
