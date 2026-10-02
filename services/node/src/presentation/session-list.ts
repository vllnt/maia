import {
  type PresentationSessionListParameters,
  type PresentationSessionListResult,
  presentationSessionListResultSchema,
  type PresentationSessionSpec,
  type SessionListResult,
  type SessionObserveResult,
} from "@maiaos/protocol";
import { Effect } from "effect";

import { makeNodeRuntimeError } from "../runtime/errors.js";
import {
  observeSessions,
  type SessionObserveServices,
} from "../session/application/observe.js";
import type { NodeDatabaseResource } from "../storage/database/node-database.js";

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
/** Aligns every listed Session with its live runtime, when it has one. */
const alignObservations = (
  resources: SessionListResult,
  live: SessionObserveResult,
): PresentationSessionListResult["observations"] => ({
  items: resources.items.map(
    (session) =>
      live.items.find((item) => item.sessionId === session.id) ?? {
        sessionId: session.id,
      },
  ),
  observedAt: live.observedAt,
  stallAfterSeconds: live.stallAfterSeconds,
});
const compose = (input: {
  readonly live: SessionObserveResult;
  readonly nodeInstanceId: string;
  readonly parameters: PresentationSessionListParameters;
  readonly resources: SessionListResult;
}) =>
  Effect.try({
    catch: () =>
      makeNodeRuntimeError(
        "internal_error",
        "The Session presentation could not be composed safely.",
      ),
    try: () =>
      presentationSessionListResultSchema.parse({
        authority: "operator-local",
        catalogDigest: input.parameters.catalogDigest,
        catalogVersion: input.parameters.catalogVersion,
        generation: input.parameters.generation,
        method: "presentation.session-list.show",
        nodeInstanceId: input.nodeInstanceId,
        observations: alignObservations(input.resources, input.live),
        releaseQualified: false,
        resources: input.resources,
        spec: specification(input.parameters.target, input.resources),
        target: input.parameters.target,
        viewId: input.parameters.viewId,
      }),
  });
/**
 * Reads one Project's Session page and the live runtime of every listed
 * Session. One observation covers every live runtime, so the Session page
 * bound (up to 100) does not meet the narrower observe id bound.
 */
export const readSessionPresentation = Effect.fn("Presentation.readSessions")(
  function* (
    services: {
      readonly database: Database;
      readonly runtimes: SessionObserveServices;
    },
    parameters: PresentationSessionListParameters,
    context: { readonly actorId: string; readonly nodeInstanceId: string },
  ) {
    const { database, runtimes } = services;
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
    const live = yield* observeSessions(runtimes, {});
    return yield* compose({
      live,
      nodeInstanceId: context.nodeInstanceId,
      parameters,
      resources,
    });
  },
);
