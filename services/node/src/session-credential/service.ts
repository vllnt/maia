import { createHash, randomBytes } from "node:crypto";

import {
  NODE_API_SESSION_CREDENTIAL_BYTES,
  SESSION_CREDENTIAL_VARIABLE,
  SESSION_NODE_ORIGIN_VARIABLE,
} from "@maiaos/protocol";
import { DateTime, Deferred, Effect } from "effect";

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
   * the Session's own new credential and the Node's loopback origin. Fails
   * the launch when the Node cannot record the credential.
   */
  readonly launchEnvironment: (
    sessionId: string,
  ) => Effect.Effect<Readonly<Record<string, string>>, NodeRuntimeError>;
  /** Called once the Node API listens; launches wait for it. */
  readonly publishOrigin: (origin: string) => Effect.Effect<void>;
  /** Every failure is the same `authentication_failed`. */
  readonly resolve: (
    credential: Uint8Array,
  ) => Effect.Effect<SessionPrincipal, NodeRuntimeError>;
  /** Node start, before it accepts requests. */
  readonly revokeAtStart: Effect.Effect<void, NodeRuntimeError>;
  /** After a Session runtime's scope closed; it never fails. */
  readonly revokeEnded: (sessionId: string) => Effect.Effect<void>;
};

export const digestSessionCredential = (credential: Uint8Array): string =>
  `sha256:${createHash("sha256").update(credential).digest("hex")}`;

const authenticationFailed = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "The Session credential is invalid or unavailable.",
  );

const mint = Effect.fn("SessionCredentials.mint")(function* (
  database: SessionCredentialDatabaseOperations,
  sessionId: string,
) {
  const now = yield* DateTime.now;
  const credential = randomBytes(NODE_API_SESSION_CREDENTIAL_BYTES);
  const encoded = credential.toString("base64url");
  const credentialDigest = digestSessionCredential(credential);
  credential.fill(0);
  yield* database.issueSessionCredential({
    credentialDigest,
    credentialId: `credential_${randomBytes(16).toString("hex")}`,
    expiresAt: DateTime.formatIso(
      DateTime.add(now, { hours: CREDENTIAL_LIFETIME_HOURS }),
    ),
    sessionId,
  });
  return encoded;
});

const launchEnvironment =
  (
    database: SessionCredentialDatabaseOperations,
    origin: Deferred.Deferred<string>,
  ): SessionCredentials["launchEnvironment"] =>
  (sessionId) =>
    Effect.gen(function* () {
      const nodeOrigin = yield* Deferred.await(origin);
      const credential = yield* mint(database, sessionId);
      return {
        [SESSION_CREDENTIAL_VARIABLE]: credential,
        [SESSION_NODE_ORIGIN_VARIABLE]: nodeOrigin,
      };
    });

const resolveCredential =
  (
    database: SessionCredentialDatabaseOperations,
  ): SessionCredentials["resolve"] =>
  (credential) =>
    credential.byteLength === NODE_API_SESSION_CREDENTIAL_BYTES
      ? database
          .resolveSessionCredential(digestSessionCredential(credential))
          .pipe(Effect.mapError(authenticationFailed))
      : Effect.fail(authenticationFailed());

const revokeEnded =
  (
    database: SessionCredentialDatabaseOperations,
  ): SessionCredentials["revokeEnded"] =>
  (sessionId) =>
    database.revokeSessionCredential(sessionId).pipe(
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

export const makeSessionCredentials = Effect.fn("SessionCredentials.make")(
  function* (database: SessionCredentialDatabaseOperations) {
    const origin = yield* Deferred.make<string>();
    return {
      launchEnvironment: launchEnvironment(database, origin),
      publishOrigin: (value) => Effect.asVoid(Deferred.succeed(origin, value)),
      resolve: resolveCredential(database),
      revokeAtStart: Effect.asVoid(database.revokeAllSessionCredentials),
      revokeEnded: revokeEnded(database),
    } satisfies SessionCredentials;
  },
);
