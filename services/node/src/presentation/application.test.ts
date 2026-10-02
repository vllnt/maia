import { it } from "@effect/vitest";
import {
  PRESENTATION_CATALOG_DIGEST,
  PRESENTATION_CATALOG_VERSION,
} from "@maiaos/protocol";
import { Effect } from "effect";
import { expect } from "vitest";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";

import {
  executePresentationRequest,
  type PresentationRequest,
} from "./application.js";

const parameters = {
  catalogDigest: PRESENTATION_CATALOG_DIGEST,
  catalogVersion: PRESENTATION_CATALOG_VERSION,
  generation: 2,
  page: { afterCursor: "cursor_one", limit: 1 },
  viewId: "view_one",
} as const;
const directory: PresentationRequest = {
  method: "presentation.workspace-directory.show",
  parameters,
};
const projects: PresentationRequest = {
  method: "presentation.project-list.show",
  parameters: {
    ...parameters,
    page: { ...parameters.page, containerId: "container_one" },
  },
};
const sessions: PresentationRequest = {
  method: "presentation.session-list.show",
  parameters: {
    ...parameters,
    page: { afterCursor: "0", limit: 1, projectId: "project_one" },
    target: {
      containerId: "container_one",
      containerRevision: "1",
      projectId: "project_one",
      projectRevision: "3",
    },
  },
};
const catalog: PresentationRequest = {
  method: "presentation.catalog.show",
  parameters: {},
};
const inaccessible = (): never => {
  throw new Error("Forbidden authority access");
};
const blocked = {
  get database(): never {
    return inaccessible();
  },
  get profile(): never {
    return inaccessible();
  },
  get status(): never {
    return inaccessible();
  },
};
const container = {
  createdAt: "2026-09-20T00:00:00.000Z",
  id: "container_one",
  name: "Personal",
  revision: "1",
  schemaVersion: "maia.container/v1",
  updatedAt: "2026-09-20T00:00:00.000Z",
} as const;

it.effect(
  "rejects every attached presentation request before identity or data, including empty credentials",
  () =>
    Effect.gen(function* () {
      yield* Effect.forEach(
        [catalog, directory, projects, sessions],
        (request) =>
          Effect.forEach(
            [new Uint8Array(), new Uint8Array([1])],
            (credential) =>
              Effect.gen(function* () {
                const error = yield* executePresentationRequest(
                  blocked,
                  request,
                  credential,
                ).pipe(Effect.flip);
                expect(error.code).toBe("authentication_failed");
              }),
          ),
      );
    }),
);
it.effect(
  "Project composition retains exact container, revisions and input membership cursor",
  () =>
    Effect.gen(function* () {
      const calls: unknown[] = [];
      const result = yield* executePresentationRequest(
        {
          database: {
            executeContainerRequest: (actorId, request) =>
              Effect.sync(() => {
                calls.push({ actorId, request });
                return {
                  container,
                  method: "container.show" as const,
                  nextCursor: "cursor_two",
                  projects: [
                    { id: "project_one", name: "Notes", revision: "3" },
                  ],
                };
              }),
            listSessions: inaccessible,
          },
          profile: "fixture",
          status: Effect.succeed({ instanceId: "instance_one" }),
        },
        projects,
      );
      expect(calls).toEqual([
        {
          actorId: "actor_local_user",
          request: {
            method: "container.show",
            parameters: projects.parameters.page,
          },
        },
      ]);
      expect(result).toMatchObject({
        membershipCursor: "cursor_one",
        resources: { nextCursor: "cursor_two" },
        spec: {
          elements: {
            ["project_0"]: {
              props: { projectId: "project_one", revision: "3" },
            },
            projects: {
              props: { containerId: "container_one", revision: "1" },
            },
          },
        },
      });
    }),
);
it.effect("Project composition rejects a different returned parent", () =>
  Effect.gen(function* () {
    const result = yield* executePresentationRequest(
      {
        database: {
          executeContainerRequest: () =>
            Effect.succeed({
              container: { ...container, id: "container_other" },
              method: "container.show" as const,
              projects: [],
            }),
          listSessions: inaccessible,
        },
        profile: "fixture",
        status: Effect.succeed({ instanceId: "instance_one" }),
      },
      projects,
    ).pipe(Effect.result);
    expect(result._tag).toBe("Failure");
  }),
);
it.effect("catalog reads do not touch storage or Node status", () =>
  Effect.gen(function* () {
    const result = yield* executePresentationRequest(
      {
        get database(): never {
          return inaccessible();
        },
        profile: "fixture",
        get status(): never {
          return inaccessible();
        },
      },
      catalog,
    );
    expect(result).toMatchObject({
      actions: [],
      authority: "operator-local",
      method: catalog.method,
      releaseQualified: false,
    });
  }),
);
it.effect(
  "composes only the existing bounded operator container page, keeping facts outside props",
  () =>
    Effect.gen(function* () {
      const calls: unknown[] = [];
      const result = yield* executePresentationRequest(
        {
          database: {
            executeContainerRequest: (actorId, request) =>
              Effect.sync(() => {
                calls.push({ actorId, request });
                return {
                  items: [container],
                  method: "container.list" as const,
                  nextCursor: "cursor_two",
                };
              }),
            listSessions: inaccessible,
          },
          profile: "fixture",
          status: Effect.succeed({ instanceId: "instance_one" }),
        },
        directory,
      );
      expect(calls).toEqual([
        {
          actorId: "actor_local_user",
          request: { method: "container.list", parameters: parameters.page },
        },
      ]);
      expect(result).toMatchObject({
        generation: 2,
        nodeInstanceId: "instance_one",
        resources: { items: [container], nextCursor: "cursor_two" },
        spec: {
          elements: {
            ["workspace_0"]: {
              props: { containerId: container.id, revision: "1" },
            },
          },
        },
        viewId: "view_one",
      });
      if (result.method !== "presentation.workspace-directory.show")
        throw new Error("Unexpected result");
      expect(result.spec.elements.workspace_0?.props).not.toHaveProperty(
        "name",
      );
    }),
);
it.effect("missing or failed identity denies before reading storage", () =>
  Effect.gen(function* () {
    const services = {
      get database(): never {
        return inaccessible();
      },
      profile: "fixture",
    };
    const missing = yield* executePresentationRequest(services, directory).pipe(
      Effect.flip,
    );
    expect(missing.code).toBe("command_not_implemented");
    const failed = yield* executePresentationRequest(
      {
        get database(): never {
          return inaccessible();
        },
        profile: "fixture",
        status: Effect.fail(makeNodeRuntimeError("saturated", "Unavailable")),
      },
      directory,
    ).pipe(Effect.flip);
    expect(failed.code).toBe("saturated");
  }),
);
it.effect(
  "preserves read failure without fallback or fabricated empty resources",
  () =>
    Effect.gen(function* () {
      const error = yield* executePresentationRequest(
        {
          database: {
            executeContainerRequest: () =>
              Effect.fail(
                makeNodeRuntimeError("resource_not_found", "Unavailable"),
              ),
            listSessions: inaccessible,
          },
          profile: "fixture",
          status: Effect.succeed({ instanceId: "instance_one" }),
        },
        directory,
      ).pipe(Effect.flip);
      expect(error.code).toBe("resource_not_found");
    }),
);
