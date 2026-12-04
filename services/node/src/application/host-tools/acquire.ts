import { Effect } from "effect";

import {
  makeHarnessInstaller,
  makeVendorCliService,
} from "../../connection/index.js";
import {
  GithubHostClient,
  githubHostClientLayer,
} from "../../github/host/index.js";
import { CODEX_WORKER_PROMPT_ARGUMENTS } from "../../harness/codex/index.js";
import { remotePlatformLayer } from "../../remote/index.js";
import type { HostAuthoritySetting } from "../../session/host-authority/index.js";

/**
 * What the Node's host tools run with: the environment its Sessions
 * inherit, its home's `bin/` first on PATH, the Node's version, and the
 * owner's host-authority setting. Each tool runs outside the process
 * resource manager like ssh, bounded by a short deadline.
 */
export type HostToolsInput = {
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  readonly hostAuthority?: HostAuthoritySetting;
  readonly maiaVersion: string;
};

/**
 * Reads the installed Claude Code and Codex CLIs for `connection.detect` and
 * `maia setup`: their own `--version` and status commands, and Codex's prompt
 * render with and without the worker's prompt keys.
 */
export const acquireVendorCli = (input: HostToolsInput) =>
  makeVendorCliService({
    codexWorkerPromptArguments: CODEX_WORKER_PROMPT_ARGUMENTS,
    environment: input.environment,
    maiaVersion: input.maiaVersion,
  }).pipe(Effect.provide(remotePlatformLayer));

/**
 * Installs and updates Claude Code and Codex for `harness.install` and
 * `harness.update`: the Node's own npm, an empty home of its own and the
 * public registry.
 */
export const acquireHarnessInstaller = (input: HostToolsInput) =>
  makeHarnessInstaller(input.environment).pipe(
    Effect.provide(remotePlatformLayer),
  );

/**
 * Reads pull requests through the host's own signed-in `gh` (D-461). It
 * refuses to read while the Node's owner keeps host authority off.
 */
export const acquireGithubHost = (input: HostToolsInput) =>
  Effect.gen(function* () {
    return yield* GithubHostClient;
  }).pipe(
    Effect.provide(
      githubHostClientLayer({
        environment: input.environment,
        ...(input.hostAuthority === undefined
          ? {}
          : { hostAuthority: input.hostAuthority }),
      }),
    ),
    Effect.provide(remotePlatformLayer),
  );
