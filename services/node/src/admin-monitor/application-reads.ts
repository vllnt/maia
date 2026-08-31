import type {
  LocalNodeStatusResult,
  OrchestrationResult,
  ProjectWorkspaceResult,
  ReceiptGetResult,
  ReceiptListResult,
  SessionResult,
} from "@maiaos/protocol";
import { Effect } from "effect";

import {
  executeExecutionRequest,
  type ExecutionRequestResult,
} from "../execution/application.js";
import { ExecutionSelection } from "../execution/service.js";
import type { CodexRuntimeService } from "../harness/codex/service.js";
import type { PiManagedRuntimeService } from "../harness/pi-managed/service.js";
import { executeOrchestrationRequest } from "../orchestration/application.js";
import { executeProjectWorkspaceRequest } from "../project-workspace/application/requests.js";
import { RepositoryInspector } from "../project-workspace/repository/inspector.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors.js";
import {
  executeSessionRequest,
  type SessionRequestServices,
} from "../session/application/requests.js";
import type { NodeDatabaseResource } from "../storage/node-database.js";

import {
  type AdminMonitorApplicationReads,
  adminMonitorReadLimits,
} from "./application-projection.js";

type ApplicationResult =
  | ExecutionRequestResult
  | OrchestrationResult
  | ProjectWorkspaceResult
  | ReceiptGetResult
  | ReceiptListResult
  | SessionResult;

const expectMethod = <
  TResult extends ApplicationResult,
  TMethod extends TResult["method"],
>(
  result: TResult,
  method: TMethod,
): Effect.Effect<
  Extract<TResult, { readonly method: TMethod }>,
  NodeRuntimeError
> =>
  result.method === method
    ? Effect.succeed(result as Extract<TResult, { readonly method: TMethod }>)
    : Effect.fail(
        makeNodeRuntimeError(
          "internal_error",
          "The admin monitor application read returned an unexpected result.",
        ),
      );

type AdminMonitorReadServices = {
  readonly codex: CodexRuntimeService;
  readonly database: NodeDatabaseResource;
  readonly execution: ExecutionSelection["Service"];
  readonly inspector: RepositoryInspector["Service"];
  readonly pi?: PiManagedRuntimeService;
  readonly runtime: SessionRequestServices["runtime"];
  readonly status: Effect.Effect<LocalNodeStatusResult, NodeRuntimeError>;
};

const projectRead = (
  services: AdminMonitorReadServices,
  request: Parameters<typeof executeProjectWorkspaceRequest>[1],
) =>
  executeProjectWorkspaceRequest(services.database, request).pipe(
    Effect.provideService(RepositoryInspector, services.inspector),
  );

const sessionRead = (
  services: AdminMonitorReadServices,
  request: Parameters<typeof executeSessionRequest>[1],
) =>
  executeSessionRequest(
    {
      codex: services.codex,
      database: services.database,
      inspector: services.inspector,
      ...(services.pi === undefined ? {} : { pi: services.pi }),
      runtime: services.runtime,
    },
    request,
  );

const executionRead = (
  services: AdminMonitorReadServices,
  request: Parameters<typeof executeExecutionRequest>[0],
) =>
  executeExecutionRequest(request).pipe(
    Effect.provideService(ExecutionSelection, services.execution),
  );

const orchestrationRead = (
  services: AdminMonitorReadServices,
  request: Parameters<typeof executeOrchestrationRequest>[1],
) => executeOrchestrationRequest(services.database, request);

const exact = <
  TResult extends ApplicationResult,
  TMethod extends TResult["method"],
>(
  effect: Effect.Effect<TResult, NodeRuntimeError>,
  method: TMethod,
) => effect.pipe(Effect.flatMap((result) => expectMethod(result, method)));

const readCatalog = (services: AdminMonitorReadServices) =>
  exact(
    executionRead(services, {
      method: "execution.catalog.get",
      parameters: {},
    }),
    "execution.catalog.get",
  );
const readDispatch = (services: AdminMonitorReadServices, runId: string) =>
  exact(
    orchestrationRead(services, {
      method: "run.dispatch.show",
      parameters: { runId },
    }),
    "run.dispatch.show",
  );
const readExecution = (
  services: AdminMonitorReadServices,
  workspaceId: string,
) =>
  exact(
    executionRead(services, {
      method: "workspace.execution.show",
      parameters: { workspaceId },
    }),
    "workspace.execution.show",
  );
const readProjects = (services: AdminMonitorReadServices) =>
  exact(
    projectRead(services, {
      method: "project.list",
      parameters: { afterCursor: "0", limit: adminMonitorReadLimits.projects },
    }),
    "project.list",
  );
const readRuns = (services: AdminMonitorReadServices, workspaceId: string) =>
  exact(
    orchestrationRead(services, {
      method: "run.list",
      parameters: {
        afterCursor: "0",
        limit: adminMonitorReadLimits.runPage,
        workspaceId,
      },
    }),
    "run.list",
  );
const readSessions = (services: AdminMonitorReadServices, projectId: string) =>
  exact(
    sessionRead(services, {
      method: "session.list",
      parameters: {
        afterCursor: "0",
        limit: adminMonitorReadLimits.childPage,
        projectId,
      },
    }),
    "session.list",
  );
const readTasks = (services: AdminMonitorReadServices, runId: string) =>
  exact(
    orchestrationRead(services, {
      method: "run.task.list",
      parameters: {
        afterCursor: "0",
        limit: adminMonitorReadLimits.taskPage,
        runId,
      },
    }),
    "run.task.list",
  );
const readWorkspaces = (
  services: AdminMonitorReadServices,
  projectId: string,
) =>
  exact(
    projectRead(services, {
      method: "workspace.list",
      parameters: {
        afterCursor: "0",
        limit: adminMonitorReadLimits.childPage,
        projectId,
      },
    }),
    "workspace.list",
  );

export const makeAdminMonitorApplicationReads = (
  services: AdminMonitorReadServices,
): AdminMonitorApplicationReads => ({
  catalog: () => readCatalog(services),
  dispatch: (id) => readDispatch(services, id),
  execution: (id) => readExecution(services, id),
  projects: () => readProjects(services),
  runs: (id) => readRuns(services, id),
  sessions: (id) => readSessions(services, id),
  status: () => services.status,
  tasks: (id) => readTasks(services, id),
  workspaces: (id) => readWorkspaces(services, id),
});
