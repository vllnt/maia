import { Effect } from "effect";
import type * as SecureRandom from "effect/crypto/SecureRandom";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import type { ProcessResourceManagerService } from "../../runtime/process/resource/contract/index.js";
import type { KeychainMarker } from "../credentials/index.js";
import type { SecretStoreService } from "../credentials/index.js";
import { makeToolRunner } from "../credentials/index.js";

import {
  KeychainFailure,
  type KeychainRun,
  makeKeychainSecretStore,
} from "./keychain.js";

/** The one helper the secret store runs; the process manager admits this path for the secret-store owner. */
const SECURITY_TOOL = "/usr/bin/security";

/**
 * Runs `security -i` for the Keychain store through the Node's process
 * manager, one command line written to stdin and then closed.
 */
export const makeKeychainRunner = (
  manager: ProcessResourceManagerService,
): Effect.Effect<KeychainRun, never, SecureRandom.SecureRandom> =>
  makeToolRunner(manager, SECURITY_TOOL).pipe(
    Effect.map(
      (run): KeychainRun =>
        (command) =>
          run({
            arguments_: ["-i"],
            input: Buffer.from(command, "utf8"),
          }).pipe(
            Effect.map(({ exitCode, stdout }) => ({
              exitCode,
              stdout: stdout.toString("utf8"),
            })),
            Effect.mapError(({ problem }) => new KeychainFailure({ problem })),
          ),
    ),
  );

/**
 * The managed store a marker names. It reaches the Keychain through the
 * Node's process manager and nowhere else, and the runner stays behind this
 * one factory.
 */
export const keychainStoreFor =
  (manager: ProcessResourceManagerService) =>
  (
    marker: KeychainMarker,
  ): Effect.Effect<
    SecretStoreService,
    NodeRuntimeError,
    SecureRandom.SecureRandom
  > =>
    makeKeychainRunner(manager).pipe(
      Effect.flatMap((run) =>
        makeKeychainSecretStore({
          keychainPath: marker.keychainPath,
          run,
          storeId: marker.storeId,
        }),
      ),
    );
