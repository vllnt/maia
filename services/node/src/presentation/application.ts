import {
  type ContainerListResult,
  type ContainerShowResult,
  type LocalNodeRequestPayload,
  type LocalNodeStatusResult,
  PRESENTATION_CATALOG_DIGEST,
  PRESENTATION_CATALOG_VERSION,
  type PresentationCatalogResult,
  type PresentationDirectoryParameters,
  type PresentationDirectoryResult,
  presentationDirectoryResultSchema,
  type PresentationProjectListParameters,
  type PresentationProjectListResult,
  presentationProjectListResultSchema,
  type PresentationProjectSpec,
  type PresentationSessionListParameters,
  type PresentationSessionListResult,
  type PresentationSpec,
} from "@maiaos/protocol";
import { Effect } from "effect";

import type { ExecutorRuntimes } from "../harness/conversation/index.js";
import type { PiManagedRuntimeService } from "../harness/pi-managed/service.js";
import { showAuthenticatedClientContext } from "../invocation-context/application.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors.js";
import type { NodeDatabaseResource } from "../storage/database/node-database.js";

import { readSessionPresentation } from "./session-list.js";

export type PresentationRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: `presentation.${string}` }
>;
export const isPresentationRequest = (
  request: LocalNodeRequestPayload,
): request is PresentationRequest =>
  request.method === "presentation.catalog.show" ||
  request.method === "presentation.workspace-directory.show" ||
  request.method === "presentation.project-list.show" ||
  request.method === "presentation.session-list.show";
type Services = {
  readonly database: Pick<
    NodeDatabaseResource,
    "executeContainerRequest" | "listSessions"
  >;
  readonly executors?: ExecutorRuntimes;
  readonly pi?: PiManagedRuntimeService;
  readonly profile: string;
  readonly status?: Effect.Effect<
    Pick<LocalNodeStatusResult, "instanceId">,
    NodeRuntimeError
  >;
};
const unavailable = () =>
  makeNodeRuntimeError(
    "command_not_implemented",
    "The operator-local presentation identity is unavailable.",
  );
const catalogResult = (): PresentationCatalogResult => ({
  actions: [],
  authority: "operator-local",
  catalogDigest: PRESENTATION_CATALOG_DIGEST,
  catalogVersion: PRESENTATION_CATALOG_VERSION,
  components: [
    "WorkspaceDirectory",
    "WorkspaceReference",
    "ProjectList",
    "ProjectReference",
    "SessionList",
    "SessionReference",
  ],
  method: "presentation.catalog.show",
  releaseQualified: false,
});
const directorySpec = (resources: ContainerListResult): PresentationSpec => ({
  elements: {
    directory: {
      children: resources.items.map((_, index) => `workspace_${String(index)}`),
      props: {},
      type: "WorkspaceDirectory",
    },
    ...Object.fromEntries(
      resources.items.map((resource, index) => [
        `workspace_${String(index)}`,
        {
          children: [],
          props: { containerId: resource.id, revision: resource.revision },
          type: "WorkspaceReference" as const,
        },
      ]),
    ),
  },
  root: "directory",
});
const composeDirectory = (
  parameters: PresentationDirectoryParameters,
  nodeInstanceId: string,
  resources: ContainerListResult,
) =>
  Effect.try({
    catch: () =>
      makeNodeRuntimeError(
        "internal_error",
        "The directory presentation could not be composed safely.",
      ),
    try: () =>
      presentationDirectoryResultSchema.parse({
        authority: "operator-local",
        catalogDigest: PRESENTATION_CATALOG_DIGEST,
        catalogVersion: PRESENTATION_CATALOG_VERSION,
        generation: parameters.generation,
        method: "presentation.workspace-directory.show",
        nodeInstanceId,
        releaseQualified: false,
        resources,
        spec: directorySpec(resources),
        viewId: parameters.viewId,
      }),
  });
const readDirectory = Effect.fn("Presentation.readDirectory")(function* (
  services: Services,
  parameters: PresentationDirectoryParameters,
  actorId: string,
) {
  if (services.status === undefined) return yield* Effect.fail(unavailable());
  const status = yield* services.status;
  const resources = yield* services.database.executeContainerRequest(actorId, {
    method: "container.list",
    parameters: parameters.page,
  });
  if (resources.method !== "container.list")
    return yield* Effect.fail(unavailable());
  return yield* composeDirectory(parameters, status.instanceId, resources);
});
const projectSpec = (
  resources: ContainerShowResult,
): PresentationProjectSpec => ({
  elements: {
    projects: {
      children: resources.projects.map(
        (_, index) => `project_${String(index)}`,
      ),
      props: {
        containerId: resources.container.id,
        revision: resources.container.revision,
      },
      type: "ProjectList",
    },
    ...Object.fromEntries(
      resources.projects.map((project, index) => [
        `project_${String(index)}`,
        {
          children: [],
          props: { projectId: project.id, revision: project.revision },
          type: "ProjectReference" as const,
        },
      ]),
    ),
  },
  root: "projects",
});
const composeProjects = (
  parameters: PresentationProjectListParameters,
  nodeInstanceId: string,
  resources: ContainerShowResult,
) =>
  Effect.try({
    catch: () =>
      makeNodeRuntimeError(
        "internal_error",
        "The Project presentation could not be composed safely.",
      ),
    try: () =>
      presentationProjectListResultSchema.parse({
        authority: "operator-local",
        catalogDigest: PRESENTATION_CATALOG_DIGEST,
        catalogVersion: PRESENTATION_CATALOG_VERSION,
        generation: parameters.generation,
        method: "presentation.project-list.show",
        nodeInstanceId,
        releaseQualified: false,
        resources,
        ...(parameters.page.afterCursor === undefined
          ? {}
          : { membershipCursor: parameters.page.afterCursor }),
        spec: projectSpec(resources),
        viewId: parameters.viewId,
      }),
  });
const readProjects = Effect.fn("Presentation.readProjects")(function* (
  services: Services,
  parameters: PresentationProjectListParameters,
  actorId: string,
) {
  if (services.status === undefined) return yield* Effect.fail(unavailable());
  const status = yield* services.status;
  const resources = yield* services.database.executeContainerRequest(actorId, {
    method: "container.show",
    parameters: parameters.page,
  });
  if (
    resources.method !== "container.show" ||
    resources.container.id !== parameters.page.containerId ||
    resources.projects.length > parameters.page.limit
  )
    return yield* Effect.fail(unavailable());
  return yield* composeProjects(parameters, status.instanceId, resources);
});
const readSessions = Effect.fn("Presentation.readSessionList")(function* (
  services: Services,
  parameters: PresentationSessionListParameters,
  actorId: string,
) {
  if (services.status === undefined) return yield* Effect.fail(unavailable());
  const status = yield* services.status;
  return yield* readSessionPresentation(
    {
      database: services.database,
      runtimes: {
        ...(services.executors === undefined
          ? {}
          : { executors: services.executors }),
        ...(services.pi === undefined ? {} : { pi: services.pi }),
      },
    },
    parameters,
    { actorId, nodeInstanceId: status.instanceId },
  );
});
export const executePresentationRequest = Effect.fn(
  "Presentation.executeRequest",
)(function* (
  services: Services,
  request: PresentationRequest,
  attachment?: Uint8Array,
): Effect.fn.Return<
  | PresentationCatalogResult
  | PresentationDirectoryResult
  | PresentationProjectListResult
  | PresentationSessionListResult,
  NodeRuntimeError
> {
  // Reject even an empty attachment before reading profile, identity or resources.
  if (attachment !== undefined)
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "authentication_failed",
        "Presentation requires an authenticated operator without an Invocation attachment.",
      ),
    );
  const principal = yield* showAuthenticatedClientContext(services.profile);
  if (principal.attachmentUsed || principal.principal.kind !== "client")
    return yield* Effect.fail(unavailable());
  if (request.method === "presentation.catalog.show") return catalogResult();
  if (request.method === "presentation.session-list.show")
    return yield* readSessions(services, request.parameters, principal.actorId);
  if (request.method === "presentation.project-list.show")
    return yield* readProjects(services, request.parameters, principal.actorId);
  return yield* readDirectory(services, request.parameters, principal.actorId);
});
