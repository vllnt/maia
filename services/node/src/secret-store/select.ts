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
  type KeychainMarker,
  readSecretStoreMarker,
  type SecretStoreMarker,
  type SystemdCredsMarker,
} from "./marker.js";
import { SecretStore, type SecretStoreService } from "./service.js";

/** The keychain a new managed profile pins: the user's login keychain. */
export const loginKeychainPath = (): string =>
  join(homedir(), "Library", "Keychains", "login.keychain-db");

/** Where a new Linux profile keeps its credential files, under its state directory. */
const CREDENTIAL_DIRECTORY = "secret-store";

/**
 * The managed store each backend builds from its marker, and rejects a
 * marker it cannot use. `activate` is a profile's first use of the store,
 * `open` every later start.
 */
export type ManagedStores = {
  readonly keychain: (
    marker: KeychainMarker,
  ) => Effect.Effect<SecretStoreService, NodeRuntimeError, Crypto.Crypto>;
  readonly systemdCreds: (
    marker: SystemdCredsMarker,
    intent: "activate" | "open",
  ) => Effect.Effect<
    SecretStoreService,
    NodeRuntimeError,
    Crypto.Crypto | FileSystem.FileSystem
  >;
};

export type SecretStoreSelection = {
  /** Where each Connection's root lives; a profile with none is fresh. */
  readonly accountsDirectory: string;
  /** The keychain a newly chosen macOS profile pins in its marker. */
  readonly keychainPath: string;
  /** Today's owner-private file custody. */
  readonly local: SecretStoreService;
  readonly managed: ManagedStores;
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

const storeIdentity = Crypto.Crypto.pipe(
  Effect.flatMap((crypto) => crypto.randomUUIDv4),
  Effect.map((identity) => `store_${identity}`),
  Effect.mapError(() =>
    makeNodeRuntimeError(
      "storage_failed",
      "The secret store identity could not be generated.",
    ),
  ),
);

/** macOS keeps secrets in the Keychain and Linux in systemd-creds files; other hosts have no managed store. */
const requireManagedPlatform = (platform: NodeJS.Platform) =>
  platform === "darwin" || platform === "linux"
    ? Effect.void
    : Effect.fail(
        invalid(
          "The managed secret store needs macOS (Keychain) or Linux (systemd-creds).",
        ),
      );

const newMarker = (
  input: SecretStoreSelection,
): Effect.Effect<SecretStoreMarker, NodeRuntimeError, Crypto.Crypto> =>
  storeIdentity.pipe(
    Effect.map((storeId): SecretStoreMarker =>
      input.platform === "darwin"
        ? {
            backend: "keychain",
            keychainPath: input.keychainPath,
            storeId,
            version: 1,
          }
        : {
            backend: "systemd-creds",
            directory: join(input.stateDirectory, CREDENTIAL_DIRECTORY),
            storeId,
            version: 1,
          },
    ),
  );

const HOST_REQUIREMENTS = {
  keychain: {
    message:
      "This profile's managed secret store is the macOS Keychain, which this host does not have.",
    platform: "darwin",
  },
  ["systemd-creds"]: {
    message:
      "This profile's managed secret store is systemd-creds, which needs Linux.",
    platform: "linux",
  },
} as const;

/** A marker names one backend; a host without that backend cannot use the profile. */
const requireHostFor = (
  marker: SecretStoreMarker,
  platform: NodeJS.Platform,
) => {
  const required = HOST_REQUIREMENTS[marker.backend];
  return platform === required.platform
    ? Effect.void
    : Effect.fail(invalid(required.message));
};

const openManaged = (
  managed: ManagedStores,
  marker: SecretStoreMarker,
  intent: "activate" | "open",
) =>
  marker.backend === "keychain"
    ? managed.keychain(marker)
    : managed.systemdCreds(marker, intent);

/**
 * Builds the store first, and activates it: a keychain that fails to open
 * or a tool that fails its probe leaves no marker.
 */
const chooseManaged = (
  input: SecretStoreSelection,
): Effect.Effect<
  SecretStoreService,
  NodeRuntimeError,
  Crypto.Crypto | FileSystem.FileSystem
> =>
  Effect.gen(function* () {
    yield* requireManagedPlatform(input.platform);
    yield* requireFreshProfile(input.accountsDirectory);
    const marker = yield* newMarker(input);
    const store = yield* openManaged(input.managed, marker, "activate");
    yield* createSecretStoreMarker(input.stateDirectory, marker);
    return store;
  });

/**
 * Picks the profile's secret store. A marker means the profile chose managed
 * storage, and the choice holds for every later start: a reset keychain or a
 * changed setting never sends secrets back to local files, and an unreadable
 * marker fails closed. A marker on a host without its backend fails the same
 * way. A profile without a marker keeps owner-private files unless
 * `MAIA_SECRET_STORE=managed` asks for the platform's store: the Keychain on
 * macOS, systemd-creds on Linux. That works once, on a profile with no
 * Connection, and the marker lands before the first secret.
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
      yield* requireHostFor(marker.value, input.platform);
      return yield* openManaged(input.managed, marker.value, "open");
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
