import { homedir } from "node:os";
import { join } from "node:path";

import {
  Effect,
  FileSystem,
  Layer,
  Option,
  type PlatformError,
  SynchronizedRef,
} from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import { CurrentNodeSettings } from "../../settings/index.js";
import {
  createSecretStoreMarker,
  type KeychainMarker,
  readSecretStoreMarker,
  type SecretStoreMarker,
  type SystemdCredsMarker,
} from "../credentials/index.js";
import { MAXIMUM_VALUE_BYTES } from "../credentials/index.js";
import { SecretStore, type SecretStoreService } from "../credentials/index.js";

/** Where a profile on owner-private files keeps the platform store for secrets set by name. */
const NAMED_DIRECTORY = "named-secrets";

/** The one place that names where a profile on owner-private files keeps each trigger's signing secret. */
export const triggerSecretsDirectory = (stateDirectory: string): string =>
  join(stateDirectory, "trigger-secrets");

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
  ) => Effect.Effect<
    SecretStoreService,
    NodeRuntimeError,
    SecureRandom.SecureRandom
  >;
  readonly systemdCreds: (
    marker: SystemdCredsMarker,
    intent: "activate" | "open",
  ) => Effect.Effect<
    SecretStoreService,
    NodeRuntimeError,
    FileSystem.FileSystem | SecureRandom.SecureRandom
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

/** The `node.secret_store` setting of `config.toml`: unset, `local` or `managed`. */
const requestedMode = Effect.map(
  CurrentNodeSettings,
  ({ secretStore }) => secretStore ?? ("default" as const),
);

const isNotFound = (error: PlatformError.PlatformError): boolean =>
  error.reason._tag === "NotFound";

/** The owner roots in one directory of owner-private keys; none when it does not exist. */
const ownerRoots = (directory: string) =>
  FileSystem.FileSystem.pipe(
    Effect.flatMap((fileSystem) => fileSystem.readDirectory(directory)),
    Effect.catchIf(isNotFound, () => Effect.succeed([])),
    Effect.mapError(() =>
      makeNodeRuntimeError(
        "storage_failed",
        "The Connection and trigger roots could not be listed, so the secret store was not chosen.",
      ),
    ),
  );

/**
 * A profile whose owner-private files hold no key: no Connection root and no
 * trigger root. Managed storage would strand a key the files hold.
 */
const requireFreshProfile = (input: SecretStoreSelection) =>
  Effect.forEach(
    [input.accountsDirectory, triggerSecretsDirectory(input.stateDirectory)],
    ownerRoots,
  ).pipe(
    Effect.filterOrFail(
      (roots) => roots.every((names) => names.length === 0),
      () =>
        invalid(
          "The managed secret store starts on a fresh profile with no Connection and no trigger. This profile has one, and converting it is not supported yet.",
        ),
    ),
  );

const storeIdentity = SecureRandom.SecureRandom.pipe(
  Effect.flatMap((crypto) => crypto.uuidV4()),
  Effect.map((identity) => `store_${identity}`),
  Effect.mapError(() =>
    makeNodeRuntimeError(
      "storage_failed",
      "The secret store identity could not be generated.",
    ),
  ),
);

/** macOS keeps secrets in the Keychain and Linux in systemd-creds files; other hosts have no managed store. */
/** Whether the host has a platform secret store: the Keychain on macOS, systemd-creds on Linux. */
const hasManagedPlatform = (platform: NodeJS.Platform) =>
  platform === "darwin" || platform === "linux";

const requireManagedPlatform = (platform: NodeJS.Platform) =>
  hasManagedPlatform(platform)
    ? Effect.void
    : Effect.fail(
        invalid(
          "The managed secret store needs macOS (Keychain) or Linux (systemd-creds).",
        ),
      );

const newMarker = (
  input: SecretStoreSelection,
): Effect.Effect<
  SecretStoreMarker,
  NodeRuntimeError,
  SecureRandom.SecureRandom
> =>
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
  FileSystem.FileSystem | SecureRandom.SecureRandom
> =>
  Effect.gen(function* () {
    yield* requireManagedPlatform(input.platform);
    yield* requireFreshProfile(input);
    const marker = yield* newMarker(input);
    const store = yield* openManaged(input.managed, marker, "activate");
    yield* createSecretStoreMarker(input.stateDirectory, marker);
    return store;
  });

/**
 * A failure to reach the platform store, named for the person: secrets set by
 * name live there and nowhere else, so nothing falls back to a file.
 */
const namedUnavailable = (error: NodeRuntimeError): NodeRuntimeError =>
  makeNodeRuntimeError(
    error.code,
    `Secrets set by name live in this host's secret store (the macOS Keychain or Linux systemd-creds), which is unavailable, so nothing was stored or read: ${error.message}`,
    error.retryable,
  );

const noNamedSecrets = () =>
  makeNodeRuntimeError(
    "storage_failed",
    "No secret set by name is stored on this profile.",
  );

/** The private directory that holds the named store's marker and files. */
const createNamedDirectory = (stateDirectory: string) =>
  FileSystem.FileSystem.pipe(
    Effect.flatMap((fileSystem) =>
      fileSystem.makeDirectory(stateDirectory, { mode: 0o700 }),
    ),
    Effect.catchIf(
      (error) => error.reason._tag === "AlreadyExists",
      () => Effect.void,
    ),
    Effect.mapError(() =>
      makeNodeRuntimeError(
        "storage_failed",
        "The named-secret directory could not be made in the profile's state directory.",
      ),
    ),
  );

/** Builds the store first and writes its marker after, as `chooseManaged` does. */
const activateNamed = (input: SecretStoreSelection, stateDirectory: string) =>
  Effect.gen(function* () {
    yield* createNamedDirectory(stateDirectory);
    const created = yield* newMarker({ ...input, stateDirectory });
    const store = yield* openManaged(input.managed, created, "activate");
    yield* createSecretStoreMarker(stateDirectory, created);
    return store;
  });

/**
 * The platform store of secrets set by name on a profile that keeps its other
 * secrets in owner-private files. It has its own marker under
 * `named-secrets/`, so its choice never moves a Connection's key. The first
 * `put` activates it; a `get` before that finds nothing.
 */
const openNamed = (
  input: SecretStoreSelection,
  intent: "activate" | "open",
): Effect.Effect<
  SecretStoreService,
  NodeRuntimeError,
  FileSystem.FileSystem | SecureRandom.SecureRandom
> =>
  Effect.gen(function* () {
    yield* requireManagedPlatform(input.platform);
    const stateDirectory = join(input.stateDirectory, NAMED_DIRECTORY);
    const marker = yield* readSecretStoreMarker(stateDirectory);
    if (Option.isSome(marker)) {
      yield* requireHostFor(marker.value, input.platform);
      return yield* openManaged(input.managed, marker.value, "open");
    }
    if (intent === "open") return yield* Effect.fail(noNamedSecrets());
    return yield* activateNamed(input, stateDirectory);
  }).pipe(
    Effect.mapError((error) =>
      error.message === noNamedSecrets().message
        ? error
        : namedUnavailable(error),
    ),
  );

/** Opens the named store once; a failure leaves it closed, so a later call tries again. */
const namedOnce = (input: SecretStoreSelection) =>
  Effect.gen(function* () {
    const services = yield* Effect.context<
      FileSystem.FileSystem | SecureRandom.SecureRandom
    >();
    const opened = yield* SynchronizedRef.make(
      Option.none<SecretStoreService>(),
    );
    return (intent: "activate" | "open") =>
      SynchronizedRef.modifyEffect(opened, (current) =>
        Option.isSome(current)
          ? Effect.succeed([current.value, current] as const)
          : openNamed(input, intent).pipe(
              Effect.map((store) => [store, Option.some(store)] as const),
            ),
      ).pipe(Effect.provideContext(services));
  });

/**
 * Owner-private files for every secret they hold, Connection keys and trigger
 * signing secrets, and the platform store for secrets set by name, opened at
 * their first use.
 */
const withNamedStore = (
  input: SecretStoreSelection,
): Effect.Effect<
  SecretStoreService,
  never,
  FileSystem.FileSystem | SecureRandom.SecureRandom
> =>
  Effect.gen(function* () {
    const named = yield* namedOnce(input);
    const store: SecretStoreService = {
      get: (ref) =>
        ref.scope === "named"
          ? named("open").pipe(Effect.flatMap((held) => held.get(ref)))
          : input.local.get(ref),
      holdsNamedSecrets: hasManagedPlatform(input.platform),
      maximumBytes: Math.min(input.local.maximumBytes, MAXIMUM_VALUE_BYTES),
      put: (ref, value) =>
        ref.scope === "named"
          ? named("activate").pipe(
              Effect.flatMap((held) => held.put(ref, value)),
            )
          : input.local.put(ref, value),
    };
    return store;
  });

/**
 * Picks the profile's secret store. A marker means the profile chose managed
 * storage, and the choice holds for every later start: a reset keychain or a
 * changed setting never sends secrets back to local files, and an unreadable
 * marker fails closed. A marker on a host without its backend fails the same
 * way. A profile without a marker keeps owner-private files unless
 * `node.secret_store = "managed"` asks for the platform's store: the Keychain on
 * macOS, systemd-creds on Linux. That works once, on a profile whose files
 * hold no Connection or trigger roots, and the marker lands before the first secret. Secrets set by
 * name always live in the platform's store: a profile on owner-private files
 * opens one for them alone, and fails closed with a reason where the host has
 * none.
 */
export const selectSecretStore = (
  input: SecretStoreSelection,
): Effect.Effect<
  SecretStoreService,
  NodeRuntimeError,
  FileSystem.FileSystem | SecureRandom.SecureRandom
> =>
  Effect.gen(function* () {
    const mode = yield* requestedMode;
    const marker = yield* readSecretStoreMarker(input.stateDirectory);
    if (Option.isSome(marker)) {
      if (mode === "local")
        return yield* Effect.fail(
          invalid(
            "This profile uses the managed secret store and never goes back to local files. Unset node.secret_store in config.toml or set it to 'managed'.",
          ),
        );
      yield* requireHostFor(marker.value, input.platform);
      return yield* openManaged(input.managed, marker.value, "open");
    }
    return mode === "managed"
      ? yield* chooseManaged(input)
      : yield* withNamedStore(input);
  });

/** The selected store as the `SecretStore` service the Node's consumers share. */
export const secretStoreLayer = (
  input: SecretStoreSelection,
): Layer.Layer<
  SecretStore,
  NodeRuntimeError,
  FileSystem.FileSystem | SecureRandom.SecureRandom
> => Layer.effect(SecretStore, selectSecretStore(input));
