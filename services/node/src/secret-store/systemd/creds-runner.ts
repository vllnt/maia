import { Effect, type FileSystem } from "effect";
import type * as SecureRandom from "effect/crypto/SecureRandom";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import type { ProcessResourceManagerService } from "../../runtime/process/resource/contract/index.js";
import type { SystemdCredsMarker } from "../credentials/index.js";
import type { SecretStoreService } from "../credentials/index.js";
import { makeToolRunner } from "../credentials/index.js";

import {
  makeSystemdCredsSecretStore,
  type SystemdCredsStoreInput,
} from "./creds.js";

/** The one helper the credentials store runs; the process manager admits this path for the secret-store owner. */
const CREDS_TOOL = "/usr/bin/systemd-creds";

/**
 * The credentials store a marker names. It reaches systemd-creds through the
 * Node's process manager and nowhere else, and the runner stays behind this
 * one factory.
 */
export const systemdCredsStoreFor =
  (manager: ProcessResourceManagerService) =>
  (
    marker: SystemdCredsMarker,
    intent: SystemdCredsStoreInput["intent"],
  ): Effect.Effect<
    SecretStoreService,
    NodeRuntimeError,
    FileSystem.FileSystem | SecureRandom.SecureRandom
  > =>
    makeToolRunner(manager, CREDS_TOOL).pipe(
      Effect.flatMap((run) =>
        makeSystemdCredsSecretStore({
          directory: marker.directory,
          intent,
          run,
          storeId: marker.storeId,
        }),
      ),
    );
