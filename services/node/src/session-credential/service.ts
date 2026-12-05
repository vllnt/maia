import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";

import { NODE_API_SESSION_CREDENTIAL_BYTES } from "@maiaos/protocol";
import {
  DateTime,
  Deferred,
  Effect,
  type FileSystem,
  Ref,
  type Scope,
} from "effect";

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

/**
 * A launch replaces its credential at half its lifetime, so a Session that
 * outlives one lifetime keeps a credential that resolves.
 */
const ROTATION_INTERVAL = "12 hours";

/** The folder under the Node's private root that holds every launch's credential file. */
export const SESSION_CREDENTIAL_ROOT = "session-credentials";

/** The folder that holds every Session's credential file. */
export const sessionCredentialRoot = (nodePrivateRoot: string): string =>
  join(nodePrivateRoot, SESSION_CREDENTIAL_ROOT);

/** The file a Session's worker MCP server reads its credential from, per request. */
export const sessionCredentialFile = (
  nodePrivateRoot: string,
  sessionId: string,
): string =>
  join(sessionCredentialRoot(nodePrivateRoot), sessionId, "credential");

/**
 * What a launch hands its worker MCP server: the path of the 0600 file that
 * holds the Session's credential, and the Node's loopback origin. Neither is
 * a secret; the credential itself never enters an environment or argument.
 */
export type SessionCredentialLaunch = {
  readonly credentialFile: string;
  readonly origin: string;
};

/** Session-bound worker credentials: minted per launch, resolved per request, revoked at runtime end. */
export type SessionCredentials = {
  /**
   * Mints the Session's own new credential, writes it to the Session's
   * credential file (folder 0700, file 0600) and replaces it every 12 hours.
   * The credential belongs to the launch's scope: closing it revokes that
   * credential alone and removes the file while it still holds it, so a
   * later launch's credential is never touched. Fails the launch when the
   * Node cannot record or write the credential.
   */
  readonly launchCredential: (
    sessionId: string,
  ) => Effect.Effect<SessionCredentialLaunch, NodeRuntimeError, Scope.Scope>;
  /** Called once the Node API listens; launches wait for it. */
  readonly publishOrigin: (origin: string) => Effect.Effect<void>;
  /** Every failure is the same `authentication_failed`. */
  readonly resolve: (
    credential: Uint8Array,
  ) => Effect.Effect<SessionPrincipal, NodeRuntimeError>;
  /** Node start, before it accepts requests: revokes every credential and removes their files. */
  readonly revokeAtStart: Effect.Effect<void, NodeRuntimeError>;
};

export type SessionCredentialOptions = {
  /** Which Sessions hold a runtime now; a credential resolves for those alone. */
  readonly activeSessions?: Effect.Effect<ReadonlySet<string>>;
  readonly files: FileSystem.FileSystem;
  /** The Node's private state folder; no sandboxed Session reads it. */
  readonly nodePrivateRoot: string;
};

export const digestSessionCredential = (credential: Uint8Array): string =>
  `sha256:${createHash("sha256").update(credential).digest("hex")}`;

const authenticationFailed = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "The Session credential is invalid or unavailable.",
  );

const fileFailed = () =>
  makeNodeRuntimeError(
    "storage_failed",
    "The Session credential file could not be written.",
  );

type Minted = { readonly credentialId: string; readonly encoded: string };

/** Records a new credential's digest; that ends any other credential of the Session as `replaced`. */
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

/** A Session ID names one folder under the credential root and nothing else. */
const SESSION_ID = /^session_[A-Za-z0-9_-]{1,120}$/u;

/**
 * Writes the credential beside the file, then renames it over the file, so a
 * reader sees the old credential or the new one and never a partial file.
 */
const writeCredentialFile = (
  files: FileSystem.FileSystem,
  path: string,
  encoded: string,
) =>
  Effect.gen(function* () {
    const next = `${path}.next`;
    yield* files.remove(next, { force: true });
    yield* files.writeFileString(next, `${encoded}\n`, {
      flag: "wx",
      mode: 0o600,
    });
    yield* files.chmod(next, 0o600);
    yield* files.rename(next, path);
  }).pipe(Effect.mapError(fileFailed));

/** The credential root and the Session's folder, each 0700 whatever the umask or an earlier mode. */
const makeFolders = (files: FileSystem.FileSystem, path: string) =>
  Effect.forEach(
    [join(path, "..", ".."), join(path, "..")],
    (folder) =>
      files
        .makeDirectory(folder, { mode: 0o700, recursive: true })
        .pipe(Effect.andThen(files.chmod(folder, 0o700))),
    { discard: true },
  ).pipe(Effect.mapError(fileFailed));

/** Revocation after a launch never fails its scope; resolution still checks liveness. */
const revokeQuietly = (
  database: SessionCredentialDatabaseOperations,
  sessionId: string,
  minted: Minted,
) =>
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

/** Removes the Session's folder while its file still holds this launch's credential; a relaunch's stays. */
const removeOwnFile = (
  files: FileSystem.FileSystem,
  path: string,
  minted: Minted,
) =>
  files.readFileString(path).pipe(
    Effect.flatMap((held) =>
      held.trim() === minted.encoded
        ? files.remove(join(path, ".."), { force: true, recursive: true })
        : Effect.void,
    ),
    Effect.ignore,
  );

type Launch = {
  readonly current: Ref.Ref<Minted>;
  readonly database: SessionCredentialDatabaseOperations;
  readonly files: FileSystem.FileSystem;
  readonly path: string;
  readonly sessionId: string;
};

/**
 * Replaces the launch's credential: the new digest ends the old one at once
 * (one active credential per Session), then the file takes the new value.
 * A failed rotation logs an error; the current credential keeps its lifetime.
 */
const rotate = (launch: Launch) =>
  mint(launch.database, launch.sessionId).pipe(
    Effect.tap((next) => Ref.set(launch.current, next)),
    Effect.flatMap((next) =>
      writeCredentialFile(launch.files, launch.path, next.encoded),
    ),
    Effect.catch((error) =>
      Effect.logError(
        "maia.node.session_credential_rotation_failed",
        new Map<string, unknown>([
          ["code", error.code],
          ["sessionId", launch.sessionId],
        ]),
      ),
    ),
  );

/** Mints the launch's credential; the scope's end revokes the current one and removes its file. */
const holdCredential = (launch: Omit<Launch, "current">) =>
  Effect.acquireRelease(
    mint(launch.database, launch.sessionId).pipe(Effect.flatMap(Ref.make)),
    (held) =>
      Effect.flatMap(Ref.get(held), (minted) =>
        revokeQuietly(launch.database, launch.sessionId, minted).pipe(
          Effect.andThen(removeOwnFile(launch.files, launch.path, minted)),
        ),
      ),
  );

const invalidSessionId = () =>
  makeNodeRuntimeError(
    "configuration_invalid",
    "The Session ID cannot name a credential file.",
  );

const launchCredential =
  (
    database: SessionCredentialDatabaseOperations,
    origin: Deferred.Deferred<string>,
    options: SessionCredentialOptions,
  ): SessionCredentials["launchCredential"] =>
  (sessionId) =>
    Effect.gen(function* () {
      if (!SESSION_ID.test(sessionId))
        return yield* Effect.fail(invalidSessionId());
      const nodeOrigin = yield* Deferred.await(origin);
      const { files, nodePrivateRoot } = options;
      const path = sessionCredentialFile(nodePrivateRoot, sessionId);
      const held = { database, files, path, sessionId };
      const current = yield* holdCredential(held);
      yield* makeFolders(files, path);
      const { encoded } = yield* Ref.get(current);
      yield* writeCredentialFile(files, path, encoded);
      const rotation = rotate({ ...held, current });
      yield* Effect.forkScoped(
        Effect.forever(
          Effect.sleep(ROTATION_INTERVAL).pipe(Effect.andThen(rotation)),
        ),
      );
      return { credentialFile: path, origin: nodeOrigin };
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

/** No runtime survived the previous Node, so no credential or file does. */
const revokeAtStart = (
  database: SessionCredentialDatabaseOperations,
  options: SessionCredentialOptions,
) =>
  database.revokeAllSessionCredentials.pipe(
    Effect.andThen(
      options.files
        .remove(sessionCredentialRoot(options.nodePrivateRoot), {
          force: true,
          recursive: true,
        })
        .pipe(Effect.mapError(fileFailed)),
    ),
  );

export const makeSessionCredentials = Effect.fn("SessionCredentials.make")(
  function* (
    database: SessionCredentialDatabaseOperations,
    options: SessionCredentialOptions,
  ) {
    const origin = yield* Deferred.make<string>();
    return {
      launchCredential: launchCredential(database, origin, options),
      publishOrigin: (value) => Effect.asVoid(Deferred.succeed(origin, value)),
      resolve: resolveCredential(database, options),
      revokeAtStart: revokeAtStart(database, options),
    } satisfies SessionCredentials;
  },
);
