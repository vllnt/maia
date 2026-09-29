import {
  type PresentationSessionListParameters,
  presentationSessionListResultSchema,
  type PresentationSessionSpec,
  type SessionListResult,
} from "@maiaos/protocol";
import { Effect } from "effect";

import { makeNodeRuntimeError } from "../runtime/errors.js";
import type { NodeDatabaseResource } from "../storage/node-database.js";

type Database = Pick<
  NodeDatabaseResource,
  "executeContainerRequest" | "listSessions"
>;
type Target = PresentationSessionListParameters["target"];
const mismatch = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The selected Project membership changed. Refresh the Project list.",
  );
const verifyMembership = (
  database: Database,
  actorId: string,
  target: Target,
) =>
  Effect.gen(function* () {
    const page = yield* database.executeContainerRequest(actorId, {
      method: "container.show",
      parameters: {
        containerId: target.containerId,
        // A selected Project may come from any legal 1–100 item page.
        limit: 100,
        ...(target.membershipCursor === undefined
          ? {}
          : { afterCursor: target.membershipCursor }),
      },
    });
    if (
      page.method !== "container.show" ||
      page.container.id !== target.containerId ||
      page.container.revision !== target.containerRevision ||
      !page.projects.some(
        (project) =>
          project.id === target.projectId &&
          project.revision === target.projectRevision,
      )
    )
      return yield* Effect.fail(mismatch());
  });
const specification = (
  target: Target,
  resources: SessionListResult,
): PresentationSessionSpec => ({
  elements: {
    sessions: {
      children: resources.items.map((_, index) => `session_${String(index)}`),
      props: {
        containerId: target.containerId,
        containerRevision: target.containerRevision,
        projectId: target.projectId,
        projectRevision: target.projectRevision,
      },
      type: "SessionList",
    },
    ...Object.fromEntries(
      resources.items.map((session, index) => [
        `session_${String(index)}`,
        {
          children: [],
          props: { revision: session.revision, sessionId: session.id },
          type: "SessionReference" as const,
        },
      ]),
    ),
  },
  root: "sessions",
});
const compose = (
  parameters: PresentationSessionListParameters,
  resources: SessionListResult,
  nodeInstanceId: string,
) =>
  Effect.try({
    catch: () =>
      makeNodeRuntimeError(
        "internal_error",
        "The Session presentation could not be composed safely.",
      ),
    try: () =>
      presentationSessionListResultSchema.parse({
        authority: "operator-local",
        catalogDigest: parameters.catalogDigest,
        catalogVersion: parameters.catalogVersion,
        generation: parameters.generation,
        method: "presentation.session-list.show",
        nodeInstanceId,
        releaseQualified: false,
        resources,
        spec: specification(parameters.target, resources),
        target: parameters.target,
        viewId: parameters.viewId,
      }),
  });
export const readSessionPresentation = Effect.fn("Presentation.readSessions")(
  function* (
    database: Database,
    parameters: PresentationSessionListParameters,
    context: { readonly actorId: string; readonly nodeInstanceId: string },
  ) {
    yield* verifyMembership(database, context.actorId, parameters.target);
    const resources = yield* database.listSessions(parameters.page);
    yield* verifyMembership(database, context.actorId, parameters.target);
    if (resources.items.length > parameters.page.limit)
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "internal_error",
          "The Session page exceeded its requested bound.",
        ),
      );
    return yield* compose(parameters, resources, context.nodeInstanceId);
  },
);
