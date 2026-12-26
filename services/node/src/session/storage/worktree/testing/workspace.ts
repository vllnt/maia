import { Effect } from "effect";

import type { NodeDatabaseResource } from "../../../../storage/database/index.js";
import { grantConnectionToProject } from "../../../../testing/connection-access.js";

export const actorId = "actor_local_user";

export const baseRevision = "a".repeat(40);

export const run = <TValue, TError>(effect: Effect.Effect<TValue, TError>) =>
  Effect.runPromise(effect);

export const createConnection = async (
  database: NodeDatabaseResource,
  projectId: string,
) => {
  const result = await run(
    database.executeConnectionRequest(actorId, {
      method: "connection.create",
      parameters: {
        commandId: "command_s5_connection",
        configRootKind: "maia-managed",
        executor: "codex-cli",
        maxConcurrentSessions: 16,
        name: "coder",
      },
    }),
  );
  if (!("connection" in result)) throw new Error("Connection missing.");
  const { connectionId } = result.connection;
  await run(
    grantConnectionToProject(database, { actorId, connectionId, projectId }),
  );
  return connectionId;
};
