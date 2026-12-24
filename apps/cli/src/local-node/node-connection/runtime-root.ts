import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { DEFAULT_PROFILE, readProfileConfig } from "@maiaos/sdk/config";
import * as Effect from "effect/Effect";

/**
 * `runtime.root` of the profile's (`default` when the caller names none)
 * `config.toml` (`readProfileConfig`), which test mode requires so no test
 * reaches a real Node. Discovery reads the same setting in the SDK. An
 * invalid file fails with the message that names its key; node-connection.ts
 * loads this module for the test-mode check.
 */
export const configuredRuntimeRoot = (
  profile: string | undefined,
): Effect.Effect<string | undefined, Error> =>
  readProfileConfig(profile ?? DEFAULT_PROFILE).pipe(
    Effect.map(({ config }) => config.runtime.root),
    Effect.mapError((error) => new Error(error.message)),
    Effect.provide(NodeFileSystem.layer),
  );
