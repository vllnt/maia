import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { DEFAULT_PROFILE, readProfileConfig } from "@maiaos/agent/config";
import * as Effect from "effect/Effect";

/**
 * `runtime.root` of the profile's (`default` when the caller names none) `config.toml` (`readProfileConfig`): the
 * folder the profile's Node keeps its socket, token and descriptor in, so
 * the CLI looks where the Node serves. Unset means the platform folders. An
 * invalid file fails with the message that names its key; client.ts loads
 * this module on the first Node-backed command, so `help` and `version`
 * never read the file.
 */
export const configuredRuntimeRoot = (
  profile: string | undefined,
): Effect.Effect<string | undefined, Error> =>
  readProfileConfig(profile ?? DEFAULT_PROFILE).pipe(
    Effect.map(({ config }) => config.runtime.root),
    Effect.mapError((error) => new Error(error.message)),
    Effect.provide(NodeFileSystem.layer),
  );
