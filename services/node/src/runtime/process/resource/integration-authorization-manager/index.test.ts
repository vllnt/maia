import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect, Ref } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import {
  processResourceManagerAuthorizedSpawn,
  type ProcessResourceManagerWithAuthorizedSpawn,
} from "../contract/index.js";
import {
  baseRequest,
  fakeHealth,
  fakeManaged,
} from "../testing/manager-stub.js";

import { withVendorIntegrationDatabase } from "./index.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  );
});

const launchesThrough = (databasePath: string) =>
  Effect.gen(function* () {
    const authorizedCalls = yield* Ref.make(0);
    const plainCalls = yield* Ref.make(0);
    const manager: ProcessResourceManagerWithAuthorizedSpawn = {
      activeCount: Effect.succeed(0),
      health: Effect.succeed(fakeHealth()),
      [processResourceManagerAuthorizedSpawn]: () =>
        Ref.update(authorizedCalls, (count) => count + 1).pipe(
          Effect.as(fakeManaged()),
        ),
      refresh: Effect.void,
      spawn: () =>
        Ref.update(plainCalls, (count) => count + 1).pipe(
          Effect.as(fakeManaged()),
        ),
    };
    const wrapped = yield* withVendorIntegrationDatabase({
      checkContainment: () => Effect.succeed("unknown"),
      databasePath,
      manager,
    });
    return { authorizedCalls, plainCalls, wrapped };
  });

describe("integration authorization manager", () => {
  it("refuses a vendor launch with no active authorization before the base manager sees it", async () => {
    const root = await mkdtemp(join(tmpdir(), "maia-vendor-auth-scope-"));
    roots.push(root);

    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { authorizedCalls, plainCalls, wrapped } =
            yield* launchesThrough(join(root, "node.sqlite"));
          return {
            authorizedCalls: yield* Ref.get(authorizedCalls),
            launch: yield* Effect.result(wrapped.spawn(baseRequest())),
            plainCalls: yield* Ref.get(plainCalls),
          };
        }),
      ),
    );

    expect(result.authorizedCalls).toBe(0);
    expect(result.plainCalls).toBe(0);
    expect(result.launch).toMatchObject({
      _tag: "Failure",
      failure: {
        code: "transport_failed",
        message: "The process consumer is not source-enabled.",
      },
    });
  });

  it("passes a launch that is not a vendor's straight to the base manager", async () => {
    const root = await mkdtemp(join(tmpdir(), "maia-vendor-auth-scope-"));
    roots.push(root);

    const counts = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { authorizedCalls, plainCalls, wrapped } =
            yield* launchesThrough(join(root, "node.sqlite"));
          yield* wrapped.spawn({
            ...baseRequest(),
            owner: { commandId: "command_git_01", kind: "git-inspection" },
          });
          return {
            authorized: yield* Ref.get(authorizedCalls),
            plain: yield* Ref.get(plainCalls),
          };
        }),
      ),
    );

    expect(counts).toEqual({ authorized: 0, plain: 1 });
  });
});
