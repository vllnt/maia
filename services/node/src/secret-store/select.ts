import { homedir } from "node:os";
import { join } from "node:path";

import {
  Config,
  Crypto,
  Effect,
  FileSystem,
  Layer,
  Option,
  type PlatformError,
} from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

import {
  createSecretStoreMarker,
  readSecretStoreMarker,
  type SecretStoreMarker,
} from "./marker.js";
import { SecretStore, type SecretStoreService } from "./service.js";

/** The keychain a new managed profile pins: the user's login keychain. */
export const loginKeychainPath = (): string =>
  join(homedir(), "Library", "Keychains", "login.keychain-db");

export type SecretStoreSelection = {
  /** Where each Connection's root lives; a profile with none is fresh. */
  readonly accountsDirectory: string;
  /** The keychain a newly chosen managed profile pins in its marker. */
  readonly keychainPath: string;
  /** Today's owner-private file custody. */
  readonly local: SecretStoreService;
  /** Builds the managed store a marker names, and rejects a marker it cannot use. */
  readonly managed: (
    marker: SecretStoreMarker,
  ) => Effect.Effect<SecretStoreService, NodeRuntimeError, Crypto.Crypto>;
  readonly platform: NodeJS.Platform;
  readonly stateDirectory: string;
};

const invalid = (message: string): NodeRuntimeError =>
  makeNodeRuntimeError("configuration_invalid", message);

/** The `MAIA_SECRET_STORE` setting: absent, `local` or `managed`. */
const requestedMode = Config.option(Config.String("MAIA_SECRET_STORE")).pipe(
  Effect.mapError(() => invalid("MAIA_SECRET_STORE could not be read.")),
  Effect.flatMap((setting) => {
    if (Option.isNone(setting)) return Effect.succeed("default" as const);
    if (setting.value === "local" || setting.value === "managed")
      return Effect.succeed(setting.value);
    return Effect.fail(
      invalid("MAIA_SECRET_STORE must be 'local' or 'managed'."),
    );
  }),
);

const isNotFound = (error: PlatformError.PlatformError): boolean =>
  error.reason._tag === "NotFound";

const requireFreshProfile = (accountsDirectory: string) =>
  FileSystem.FileSystem.pipe(
    Effect.flatMap((fileSystem) => fileSystem.readDirectory(accountsDirectory)),
    Effect.catchIf(isNotFound, () => Effect.succeed([])),
    Effect.mapError(() =>
      makeNodeRuntimeError(
        "storage_failed",
        "The Connection roots could not be listed, so the secret store was not chosen.",
      ),
    ),
    Effect.filterOrFail(
      (roots) => roots.length === 0,
      () =>
        invalid(
          "The managed secret store starts on a fresh profile with no Connection. This profile has one, and converting it is not supported yet.",
        ),
    ),
  );

const newMarker = (keychainPath: string) =>
  Crypto.Crypto.pipe(
    Effect.flatMap((crypto) => crypto.randomUUIDv4),
    Effect.map((identity): SecretStoreMarker => ({
      backend: "keychain",
      keychainPath,
      storeId: `store_${identity}`,
      version: 1,
    })),
    Effect.mapError(() =>
      makeNodeRuntimeError(
        "storage_failed",
        "The secret store identity could not be generated.",
      ),
    ),
  );

const requireMacOs = (platform: NodeJS.Platform) =>
  platform === "darwin"
    ? Effect.void
    : Effect.fail(
        invalid("The managed secret store needs macOS and its Keychain."),
      );

/** Builds the store first, so an unusable keychain path leaves no marker. */
const chooseManaged = (
  input: SecretStoreSelection,
): Effect.Effect<
  SecretStoreService,
  NodeRuntimeError,
  Crypto.Crypto | FileSystem.FileSystem
> =>
  Effect.gen(function* () {
    yield* requireMacOs(input.platform);
    yield* requireFreshProfile(input.accountsDirectory);
    const marker = yield* newMarker(input.keychainPath);
    const store = yield* input.managed(marker);
    yield* createSecretStoreMarker(input.stateDirectory, marker);
    return store;
  });

/**
 * Picks the profile's secret store. A marker means the profile chose managed
 * storage, and the choice holds for every later start: a reset keychain or a
 * changed setting never sends secrets back to local files, and an unreadable
 * marker fails closed. A marker on a host without the Keychain fails the same
 * way. A profile without a marker keeps owner-private files
 * unless `MAIA_SECRET_STORE=managed` asks for the Keychain. That works once,
 * on macOS, on a profile with no Connection, and the marker lands before the
 * first secret.
 */
export const selectSecretStore = (
  input: SecretStoreSelection,
): Effect.Effect<
  SecretStoreService,
  NodeRuntimeError,
  Crypto.Crypto | FileSystem.FileSystem
> =>
  Effect.gen(function* () {
    const mode = yield* requestedMode;
    const marker = yield* readSecretStoreMarker(input.stateDirectory);
    if (Option.isSome(marker)) {
      if (mode === "local")
        return yield* Effect.fail(
          invalid(
            "This profile uses the managed secret store and never goes back to local files. Unset MAIA_SECRET_STORE or set it to 'managed'.",
          ),
        );
      yield* requireMacOs(input.platform);
      return yield* input.managed(marker.value);
    }
    return mode === "managed" ? yield* chooseManaged(input) : input.local;
  });

/** The selected store as the `SecretStore` service the Node's consumers share. */
export const secretStoreLayer = (
  input: SecretStoreSelection,
): Layer.Layer<
  SecretStore,
  NodeRuntimeError,
  Crypto.Crypto | FileSystem.FileSystem
> => Layer.effect(SecretStore, selectSecretStore(input));
