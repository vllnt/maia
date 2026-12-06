import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import { Effect } from "effect";

import {
  makeConnectionUsageService,
  parseClaudeStatus,
  vendorCliEnvironment,
} from "../../connection/index.js";
import { authorizedClaudeLoginExecutable } from "../../harness/claude/index.js";
import { authorizedCodexExecutable } from "../../harness/codex/index.js";

type Dependencies = Parameters<typeof makeConnectionUsageService>[0];

type ConnectionUsageInput = {
  readonly database: {
    readonly recordConnectionUsage: Dependencies["recordUsage"];
    readonly showClaudeCodeIntegrationAuthorization: Parameters<
      typeof authorizedClaudeLoginExecutable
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
 * A Claude Code sign-in runs the approved `claude` under the same manager, as
 * the `claude-code-login` owner its approval must name; its own scope ends it.
 */
export const acquireConnectionUsage = Effect.fn(
  "DesktopNode.acquireConnectionUsage",
)(function* ({ database, nodePrivateRoot, shared }: ConnectionUsageInput) {
  return yield* makeConnectionUsageService({
    claude: {
      environment: vendorCliEnvironment(shared.environment),
      manager: shared.manager,
      parseStatus: parseClaudeStatus,
      resolveExecutable: authorizedClaudeLoginExecutable(() =>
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
  }).pipe(Effect.provide(NodeCrypto.layer));
});
