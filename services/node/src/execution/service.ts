import type {
  ExecutionCatalogGetResult,
  WorkspaceExecutionConfigureParameters,
  WorkspaceExecutionConfigureResult,
  WorkspaceExecutionShowResult,
} from "@maiaos/protocol";
import { Context, Effect, Layer } from "effect";

import type { RepositoryInspector } from "../project-workspace/repository/inspector.js";
import type { NodeRuntimeError } from "../runtime/errors.js";
import type { NodeDatabaseResource } from "../storage/database/node-database.js";

import { workspaceExecutionRequestDigest } from "./request-digest.js";

const LOCAL_USER_ACTOR_ID = "actor_local_user";

const configureExecutionWorkspace = Effect.fn(
  "ExecutionSelection.configureWorkspace",
)(function* (
  database: NodeDatabaseResource,
  inspector: RepositoryInspector["Service"],
  parameters: WorkspaceExecutionConfigureParameters,
) {
  const requestDigest = workspaceExecutionRequestDigest(parameters);
  const verifyAuthority =
    parameters.operation === "set"
      ? database
          .readWorkspaceFolderBindIdentity(parameters.workspaceId)
          .pipe(Effect.flatMap(inspector.revalidate))
      : Effect.void;
  return yield* database.configureWorkspaceExecution({
    actorId: LOCAL_USER_ACTOR_ID,
    parameters,
    requestDigest,
    verifyAuthority,
  });
});

export class ExecutionSelection extends Context.Service<
  ExecutionSelection,
  {
    readonly catalog: () => Effect.Effect<
      ExecutionCatalogGetResult,
      NodeRuntimeError
    >;
    readonly configureWorkspace: (
      parameters: WorkspaceExecutionConfigureParameters,
    ) => Effect.Effect<WorkspaceExecutionConfigureResult, NodeRuntimeError>;
    readonly showWorkspace: (
      workspaceId: string,
    ) => Effect.Effect<WorkspaceExecutionShowResult, NodeRuntimeError>;
  }
>()("@maiaos/node/execution/ExecutionSelection") {
  static readonly layerFromDatabase = (
    database: NodeDatabaseResource,
    inspector: RepositoryInspector["Service"],
  ): Layer.Layer<ExecutionSelection> =>
    Layer.succeed(
      ExecutionSelection,
      ExecutionSelection.of({
        catalog: Effect.fn("ExecutionSelection.catalog")(() =>
          database.readExecutionCatalog(),
        ),
        configureWorkspace: (parameters) =>
          configureExecutionWorkspace(database, inspector, parameters),
        showWorkspace: Effect.fn("ExecutionSelection.showWorkspace")(
          (workspaceId: string) => database.showWorkspaceExecution(workspaceId),
        ),
      }),
    );
}
