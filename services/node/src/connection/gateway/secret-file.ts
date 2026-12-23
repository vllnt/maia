import { dirname, join } from "node:path";

import type { Connection } from "@maiaos/protocol";
import { Config, Effect, FileSystem, Option, Redacted } from "effect";
import type * as SecureRandom from "effect/crypto/SecureRandom";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
  type NodeRuntimeErrorCode,
} from "../../runtime/errors/index.js";
import {
  gatewayKeyRef,
  type SecretRef,
  type SecretStoreService,
} from "../../secret-store/index.js";

import {
  isConnectionKeyName,
  type KeyFileName,
  type KeyLocation,
  keyPattern,
  MAXIMUM_KEY_BYTES,
  readKeyFile,
  requirePrivateRoot,
  storeFailure,
  TRIGGER_SECRET_FILE_NAME,
} from "./key-read.js";
import { isAlreadyExists, storeKeyFile, syncDirectory } from "./key-write.js";

const SAFE_OWNER_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u;

/** Where the store keeps keys: each Connection's root, and each trigger's when the store holds triggers. */
type KeyDirectories = {
  readonly accounts: string;
  readonly triggers?: string;
};

const locateIn = (
  { accounts, triggers }: KeyDirectories,
  ref: SecretRef,
): KeyLocation | undefined => {
  if (!SAFE_OWNER_ID.test(ref.id)) return undefined;
  if (ref.scope === "connection" && isConnectionKeyName(ref.name))
    return { name: ref.name, root: join(accounts, ref.id) };
  return ref.scope === "trigger" &&
    ref.name === TRIGGER_SECRET_FILE_NAME &&
    triggers !== undefined
    ? {
        name: TRIGGER_SECRET_FILE_NAME,
        parent: triggers,
        root: join(triggers, ref.id),
      }
    : undefined;
};

/** The directory and file name a ref names, or a refusal of any other ref. */
const locate = (
  directories: KeyDirectories,
  ref: SecretRef,
): Effect.Effect<KeyLocation, NodeRuntimeError> => {
  const location = locateIn(directories, ref);
  return location === undefined
    ? Effect.fail(
        makeNodeRuntimeError(
          "storage_failed",
          directories.triggers === undefined
            ? "The owner-only file store holds gateway keys and GitHub App keys only."
            : "The owner-only file store holds gateway keys, GitHub App keys and trigger signing secrets only.",
        ),
      )
    : Effect.succeed(location);
};

/**
 * Makes one owner-private directory, or keeps one that exists for the
 * caller to check, and syncs its parent either way, so the entry outlives a
 * power loss: a put that failed after the make left the entry unsynced, and
 * its retry syncs it before it answers.
 */
const makePrivateDirectory = (
  fileSystem: FileSystem.FileSystem,
  path: string,
  name: KeyFileName,
) =>
  fileSystem.makeDirectory(path, { mode: 0o700 }).pipe(
    Effect.catchIf(isAlreadyExists, () => Effect.void),
    Effect.mapError(storeFailure(name)),
    Effect.andThen(syncDirectory(fileSystem, dirname(path), name)),
  );

/**
 * Makes a trigger's root owner-private on its first key, one level at a
 * time: the triggers directory, checked private before any use, then the
 * trigger's root. The Connection's creation makes a Connection's root, so
 * the store makes a trigger's alone, and then checks either root under the
 * same rules.
 */
const makeTriggerRoot = ({ name, parent, root }: KeyLocation) =>
  parent === undefined
    ? Effect.void
    : FileSystem.FileSystem.pipe(
        Effect.flatMap((fileSystem) =>
          makePrivateDirectory(fileSystem, parent, name).pipe(
            Effect.andThen(requirePrivateRoot(parent, storeFailure(name))),
            Effect.andThen(makePrivateDirectory(fileSystem, root, name)),
          ),
        ),
      );

const putKey = (
  directories: KeyDirectories,
  ref: SecretRef,
  value: Redacted.Redacted,
) =>
  Redacted.value(value).length > MAXIMUM_KEY_BYTES
    ? Effect.fail(
        makeNodeRuntimeError(
          "configuration_invalid",
          `The key is over the ${String(MAXIMUM_KEY_BYTES)}-byte limit of the owner-only file store.`,
        ),
      )
    : locate(directories, ref).pipe(
        Effect.tap(makeTriggerRoot),
        Effect.flatMap((location) => storeKeyFile(location, value)),
      );

/**
 * This file custody as a `SecretStore`: each Connection's key sits in the
 * Connection's own root under `accountsDirectory`, as it always has, and,
 * with a `triggersDirectory`, each Routine trigger's signing secret in the
 * trigger's own root under it. It refuses any other name, any id that
 * could leave its directory and any key over the size bound, before it
 * writes. The caller supplies the file system and the random source, and the
 * store keeps them.
 */
export const makeGatewayFileSecretStore = (
  accountsDirectory: string,
  triggersDirectory?: string,
): Effect.Effect<
  SecretStoreService,
  never,
  FileSystem.FileSystem | SecureRandom.SecureRandom
> =>
  Effect.context<FileSystem.FileSystem | SecureRandom.SecureRandom>().pipe(
    Effect.map((services): SecretStoreService => {
      const directories: KeyDirectories = {
        accounts: accountsDirectory,
        ...(triggersDirectory === undefined
          ? {}
          : { triggers: triggersDirectory }),
      };
      return {
        get: (ref) =>
          locate(directories, ref).pipe(Effect.flatMap(readKeyFile)),
        holdsNamedSecrets: false,
        maximumBytes: MAXIMUM_KEY_BYTES,
        put: (ref, value) =>
          putKey(directories, ref, value).pipe(Effect.provideContext(services)),
      };
    }),
  );

/** Where a gateway Connection sends requests, with its key read now. */
export type GatewayAccess = {
  readonly baseUrl: string;
  readonly key: Redacted.Redacted;
};

/** A refusal that names the Connection, so the operator knows which account to fix. */
const refusal = (
  connection: Connection,
  code: NodeRuntimeErrorCode,
  reason: string,
): NodeRuntimeError =>
  makeNodeRuntimeError(
    code,
    `The API key of gateway connection '${connection.name}' cannot be used: ${reason}`,
  );

/**
 * A key a Connection references in the Node's environment, read at this launch
 * from the Node's own configuration provider. Maia keeps no copy.
 */
const readEnvironmentKey = (connection: Connection, name: string) =>
  Config.Redacted(name).pipe(
    Effect.mapError(() =>
      refusal(
        connection,
        "configuration_invalid",
        `the environment variable ${name} is not set on this Node.`,
      ),
    ),
    Effect.map((value) => Redacted.value(value).trim()),
    Effect.filterOrFail(
      (text) => keyPattern.test(text),
      () =>
        refusal(
          connection,
          "configuration_invalid",
          `the environment variable ${name} does not hold one line of 8 to ${String(MAXIMUM_KEY_BYTES)} printable characters.`,
        ),
    ),
    Effect.map((text) => Redacted.make(text)),
  );

/** A key held in the Node's secret store; a failure names the Connection. */
const readStoredKey = (
  secrets: SecretStoreService | undefined,
  connection: Connection,
) =>
  secrets === undefined
    ? Effect.fail(
        refusal(
          connection,
          "command_not_implemented",
          "this Node has no secret store for gateway keys.",
        ),
      )
    : secrets
        .get(gatewayKeyRef(connection.connectionId))
        .pipe(
          Effect.mapError((error) =>
            refusal(connection, error.code, error.message),
          ),
        );

/**
 * The gateway a Connection names with its key, read now from the environment
 * variable it references or from the secret store; none for a vendor account.
 * An incomplete record, or an unreadable key, fails closed with a
 * refusal that names the Connection.
 */
export const readGatewayAccess = (
  secrets: SecretStoreService | undefined,
  connection: Connection,
): Effect.Effect<Option.Option<GatewayAccess>, NodeRuntimeError> => {
  if (connection.executor !== "gateway") return Effect.succeedNone;
  const { configRoot, gateway } = connection;
  if (gateway === undefined || configRoot.kind !== "maia-managed")
    return Effect.fail(
      makeNodeRuntimeError(
        "storage_corrupt",
        "The gateway connection record is incomplete.",
      ),
    );
  const key =
    gateway.keyEnv === undefined
      ? readStoredKey(secrets, connection)
      : readEnvironmentKey(connection, gateway.keyEnv);
  return key.pipe(
    Effect.map((found) =>
      Option.some({ baseUrl: gateway.baseUrl, key: found }),
    ),
  );
};

export {
  GATEWAY_KEY_FILE_NAME,
  GITHUB_APP_KEY_FILE_NAME,
  readGatewayKey,
  TRIGGER_SECRET_FILE_NAME,
} from "./key-read.js";
export { storeGatewayKey } from "./key-write.js";
