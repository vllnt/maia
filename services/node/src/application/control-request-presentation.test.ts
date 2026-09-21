import { it } from "@effect/vitest";
import {
  PRESENTATION_CATALOG_DIGEST,
  PRESENTATION_CATALOG_VERSION,
} from "@maiaos/protocol";
import { Effect } from "effect";
import { expect } from "vitest";

import type { PresentationRequest } from "../presentation/index.js";
import { RepositoryInspector } from "../project-workspace/repository/inspector.js";

import { executeLocalControlRequest } from "./control-request.js";

type Services = Parameters<typeof executeLocalControlRequest>[0];
const inaccessible = (): never => {
  throw new Error("Unexpected authority access");
};
const blocked: Services = {
  get codex(): never {
    return inaccessible();
  },
  get database(): never {
    return inaccessible();
  },
  get execution(): never {
    return inaccessible();
  },
  get installedHarnesses(): never {
    return inaccessible();
  },
  get maiaVersion(): never {
    return inaccessible();
  },
  get monitor(): never {
    return inaccessible();
  },
  get profile(): never {
    return inaccessible();
  },
  get runtimeDirectory(): never {
    return inaccessible();
  },
  get status(): never {
    return inaccessible();
  },
  get terminal(): never {
    return inaccessible();
  },
};
const inspector = RepositoryInspector.of({
  inspect: inaccessible,
  revalidate: inaccessible,
});
const parameters = {
  catalogDigest: PRESENTATION_CATALOG_DIGEST,
  catalogVersion: PRESENTATION_CATALOG_VERSION,
  generation: 3,
  page: { afterCursor: "cursor_one", limit: 1 },
  viewId: "view_one",
} as const;
const catalog: PresentationRequest = {
  method: "presentation.catalog.show",
  parameters: {},
};
const directory: PresentationRequest = {
  method: "presentation.workspace-directory.show",
  parameters,
};
const route = (services: Services, request: PresentationRequest) =>
  executeLocalControlRequest(services, request, "request_one").pipe(
    Effect.provideService(RepositoryInspector, inspector),
  );

it.effect(
  "dispatcher denies both presentation methods with empty or nonempty Invocation before any service access",
  () =>
    Effect.forEach([catalog, directory], (request) =>
      Effect.forEach(
        [new Uint8Array(), new Uint8Array([1])],
        (invocationCredential) =>
          Effect.gen(function* () {
            const error = yield* executeLocalControlRequest(blocked, request, {
              commandId: "request_one",
              invocationCredential,
            }).pipe(
              Effect.provideService(RepositoryInspector, inspector),
              Effect.flip,
            );
            expect(error.code).toBe("authentication_failed");
          }),
      ),
    ),
);
it.effect(
  "dispatcher catalog needs only operator context, never status or storage",
  () =>
    Effect.gen(function* () {
      const services: Services = Object.create(blocked, {
        profile: { value: "fixture" },
      });
      expect(yield* route(services, catalog)).toMatchObject({
        catalogDigest: PRESENTATION_CATALOG_DIGEST,
        method: "presentation.catalog.show",
        releaseQualified: false,
      });
    }),
);
it.effect(
  "dispatcher directory preserves exact page and view correlation",
  () =>
    Effect.gen(function* () {
      const calls: unknown[] = [];
      const resources = {
        items: [],
        method: "container.list" as const,
        nextCursor: "cursor_two",
      };
      const services: Services = Object.create(blocked, {
        database: {
          value: {
            executeContainerRequest: (actorId: string, request: unknown) =>
              Effect.sync(() => {
                calls.push({ actorId, request });
                return resources;
              }),
          },
        },
        profile: { value: "fixture" },
        status: { value: Effect.succeed({ instanceId: "instance_one" }) },
      });
      expect(yield* route(services, directory)).toMatchObject({
        catalogDigest: parameters.catalogDigest,
        generation: parameters.generation,
        nodeInstanceId: "instance_one",
        resources,
        viewId: parameters.viewId,
      });
      expect(calls).toEqual([
        {
          actorId: "actor_local_user",
          request: { method: "container.list", parameters: parameters.page },
        },
      ]);
    }),
);
it.effect("dispatcher missing identity denies before storage", () =>
  Effect.gen(function* () {
    const services: Services = Object.create(blocked, {
      profile: { value: "fixture" },
      status: { value: undefined },
    });
    const error = yield* route(services, directory).pipe(Effect.flip);
    expect(error.code).toBe("command_not_implemented");
  }),
);
it.effect(
  "dispatcher malformed resource result cannot become a successful empty view",
  () =>
    Effect.gen(function* () {
      const services: Services = Object.create(blocked, {
        database: {
          value: {
            executeContainerRequest: () =>
              Effect.succeed({ items: [{}], method: "container.list" }),
          },
        },
        profile: { value: "fixture" },
        status: { value: Effect.succeed({ instanceId: "instance_one" }) },
      });
      const error = yield* route(services, directory).pipe(Effect.flip);
      expect(error.code).toBe("internal_error");
    }),
);
