import { createHash, randomBytes } from "node:crypto";

import {
  NODE_API_SESSION_CREDENTIAL_BYTES,
  SESSION_CREDENTIAL_VARIABLE,
  SESSION_NODE_ORIGIN_VARIABLE,
} from "@maiaos/protocol";
import { DateTime, Deferred, Effect, type Scope } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

import type { SessionCredentialDatabaseOperations } from "./database-operations.js";
import type { SessionPrincipal } from "./store.js";

/**
 * A credential outlives no runtime: the cooperative executor tier ends a
 * Session's process tree after 24 hours of wall time.
 */
const CREDENTIAL_LIFETIME_HOURS = 24;

/** Session-bound worker credentials: minted per launch, resolved per request, revoked at runtime end. */
export type SessionCredentials = {
  /**
   * The two variables a launch adds to its exact environment allow-list:
   * the Session's own new credential and the Node's loopback origin. The
   * credential belongs to the launch's scope: closing it revokes that
   * credential alone, so a later launch's credential is never touched.
   * Fails the launch when the Node cannot record the credential.
   */
  readonly launchEnvironment: (
    sessionId: string,
  ) => Effect.Effect<
    Readonly<Record<string, string>>,
    NodeRuntimeError,
    Scope.Scope
  >;
  /** Called once the Node API listens; launches wait for it. */
  readonly publishOrigin: (origin: string) => Effect.Effect<void>;
  /** Every failure is the same `authentication_failed`. */
  readonly resolve: (
    credential: Uint8Array,
  ) => Effect.Effect<SessionPrincipal, NodeRuntimeError>;
  /** Node start, before it accepts requests. */
  readonly revokeAtStart: Effect.Effect<void, NodeRuntimeError>;
};

/** Which Sessions hold a runtime now; a credential resolves for those alone. */
export type SessionCredentialOptions = {
  readonly activeSessions?: Effect.Effect<ReadonlySet<string>>;
};

export const digestSessionCredential = (credential: Uint8Array): string =>
  `sha256:${createHash("sha256").update(credential).digest("hex")}`;

const authenticationFailed = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "The Session credential is invalid or unavailable.",
  );

type Minted = { readonly credentialId: string; readonly encoded: string };

const mint = Effect.fn("SessionCredentials.mint")(function* (
  database: SessionCredentialDatabaseOperations,
  sessionId: string,
): Effect.fn.Return<Minted, NodeRuntimeError> {
  const now = yield* DateTime.now;
  const credential = randomBytes(NODE_API_SESSION_CREDENTIAL_BYTES);
  const encoded = credential.toString("base64url");
  const credentialDigest = digestSessionCredential(credential);
  credential.fill(0);
  const credentialId = `credential_${randomBytes(16).toString("hex")}`;
  yield* database.issueSessionCredential({
    credentialDigest,
    credentialId,
    expiresAt: DateTime.formatIso(
      DateTime.add(now, { hours: CREDENTIAL_LIFETIME_HOURS }),
    ),
    sessionId,
  });
  return { credentialId, encoded };
});

/** Revocation after a launch never fails its scope; resolution still checks liveness. */
const revokeLaunch =
  (database: SessionCredentialDatabaseOperations, sessionId: string) =>
  (minted: Minted) =>
    database.revokeSessionCredential(minted.credentialId).pipe(
      Effect.asVoid,
      Effect.catch((error) =>
        Effect.logError(
          "maia.node.session_credential_revocation_failed",
          new Map<string, unknown>([
            ["code", error.code],
            ["sessionId", sessionId],
          ]),
        ),
      ),
    );

const launchEnvironment =
  (
    database: SessionCredentialDatabaseOperations,
    origin: Deferred.Deferred<string>,
  ): SessionCredentials["launchEnvironment"] =>
  (sessionId) =>
    Effect.gen(function* () {
      const nodeOrigin = yield* Deferred.await(origin);
      const minted = yield* Effect.acquireRelease(
        mint(database, sessionId),
        revokeLaunch(database, sessionId),
      );
      return {
        [SESSION_CREDENTIAL_VARIABLE]: minted.encoded,
        [SESSION_NODE_ORIGIN_VARIABLE]: nodeOrigin,
      };
    });

const requireActive = (
  principal: SessionPrincipal,
  activeSessions: SessionCredentialOptions["activeSessions"],
): Effect.Effect<SessionPrincipal, NodeRuntimeError> =>
  activeSessions === undefined
    ? Effect.succeed(principal)
    : Effect.flatMap(activeSessions, (active) =>
        active.has(principal.sessionId)
          ? Effect.succeed(principal)
          : Effect.fail(authenticationFailed()),
      );

const resolveCredential =
  (
    database: SessionCredentialDatabaseOperations,
    options: SessionCredentialOptions,
  ): SessionCredentials["resolve"] =>
  (credential) =>
    credential.byteLength === NODE_API_SESSION_CREDENTIAL_BYTES
      ? database
          .resolveSessionCredential(digestSessionCredential(credential))
          .pipe(
            Effect.flatMap((principal) =>
              requireActive(principal, options.activeSessions),
            ),
            Effect.mapError(authenticationFailed),
          )
      : Effect.fail(authenticationFailed());

export const makeSessionCredentials = Effect.fn("SessionCredentials.make")(
  function* (
    database: SessionCredentialDatabaseOperations,
    options: SessionCredentialOptions = {},
  ) {
    const origin = yield* Deferred.make<string>();
    return {
      launchEnvironment: launchEnvironment(database, origin),
      publishOrigin: (value) => Effect.asVoid(Deferred.succeed(origin, value)),
      resolve: resolveCredential(database, options),
      revokeAtStart: Effect.asVoid(database.revokeAllSessionCredentials),
    } satisfies SessionCredentials;
  },
);
