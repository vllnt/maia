import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import { Effect } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import { makeConnectionUsageService } from "../../connection/index.js";
import { authorizedClaudeExecutable } from "../../harness/claude/index.js";
import { authorizedCodexExecutable } from "../../harness/codex/index.js";
import { remotePlatformLayer } from "../../remote/index.js";

type Dependencies = Parameters<typeof makeConnectionUsageService>[0];

export type ConnectionUsageInput = {
  readonly database: {
    readonly recordConnectionUsage: Dependencies["recordUsage"];
    readonly showClaudeCodeIntegrationAuthorization: Parameters<
      typeof authorizedClaudeExecutable
    >[0];
    readonly showCodexIntegrationAuthorization: Parameters<
      typeof authorizedCodexExecutable
    >[0];
  };
  readonly nodePrivateRoot: string;
  /** The Codex workers' environment, Maia version and process manager. */
  readonly shared: Omit<Dependencies["codex"], "resolveExecutable">;
};

/**
 * Account probes and sign-ins run the same approved `codex` as Codex workers.
 * A Claude Code sign-in runs the approved `claude` like the host tools,
 * outside the process resource manager; its own scope ends it.
 */
export const acquireConnectionUsage = Effect.fn(
  "DesktopNode.acquireConnectionUsage",
)(function* ({ database, nodePrivateRoot, shared }: ConnectionUsageInput) {
  const platform = yield* Effect.all({
    crypto: SecureRandom.SecureRandom,
    spawner: ChildProcessSpawner,
  }).pipe(Effect.provide([NodeCrypto.layer, remotePlatformLayer]));
  return makeConnectionUsageService({
    claude: {
      ...platform,
      environment: shared.environment,
      resolveExecutable: authorizedClaudeExecutable(() =>
        database.showClaudeCodeIntegrationAuthorization(),
      ),
    },
    codex: {
      environment: shared.environment,
      maiaVersion: shared.maiaVersion,
      manager: shared.manager,
      resolveExecutable: authorizedCodexExecutable(() =>
        database.showCodexIntegrationAuthorization(),
      ),
    },
    nodePrivateRoot,
    recordUsage: database.recordConnectionUsage,
    scope: yield* Effect.scope,
  });
});
