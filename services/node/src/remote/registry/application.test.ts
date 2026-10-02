import { it } from "@effect/vitest";
import { Effect, Semaphore } from "effect";
import { afterAll, beforeAll, describe, expect } from "vitest";

import { openPortLeaseDatabase } from "../../testing/port-lease-database.js";
import { localRemoteCommand } from "../command/index.js";
import {
  makeTestHome,
  platformLayer,
  removeTestHome,
  type TestHome,
} from "../testing/host.js";

import { executeRemoteNodeRequest } from "./application.js";
import type { RemoteNodeRequest } from "./contract.js";
import { makeRemoteNodeJobs } from "./jobs.js";
import { makeRemoteNodeStore } from "./store.js";

let home: TestHome;
beforeAll(async () => {
  home = await makeTestHome();
});
afterAll(async () => {
  await removeTestHome(home);
});

const preview = (release: string): RemoteNodeRequest => ({
  method: "node.remote.install.preview",
  parameters: {
    commandId: "command_preview_1",
    host: "local",
    keep: 3,
    name: "local",
    nodeRuntime: `${home.home}/missing-node`,
    profile: "dev-test",
    release,
    root: "~/.maia",
    waitMs: 4000,
  },
});

const services = Effect.gen(function* () {
  const store = makeRemoteNodeStore({
    database: openPortLeaseDatabase(),
    semaphore: yield* Semaphore.make(1),
  });
  const jobs = yield* makeRemoteNodeJobs({
    hostLayer: () => localRemoteCommand(home.environment),
    platform: platformLayer,
    store,
  });
  return { jobs, profile: "dev-test", store };
});

const codeOf = (
  effect: Effect.Effect<unknown, { readonly code: string }>,
): Effect.Effect<string> =>
  Effect.flip(effect).pipe(
    Effect.map((error) => error.code),
    Effect.orElseSucceed(() => "succeeded"),
  );

describe("remote Node requests", () => {
  it.effect(
    "refuse an attached Session and a Node that runs no remote work",
    () =>
      Effect.gen(function* () {
        const { store } = yield* services;
        const list: RemoteNodeRequest = {
          method: "node.remote.list",
          parameters: {},
        };
        expect(
          yield* codeOf(
            executeRemoteNodeRequest(
              { profile: "dev-test", store },
              list,
              new Uint8Array(32),
            ),
          ),
        ).toBe("authentication_failed");
        expect(
          yield* codeOf(
            executeRemoteNodeRequest({ profile: "dev-test", store }, list),
          ),
        ).toBe("command_not_implemented");
      }).pipe(Effect.scoped),
  );

  it.live(
    "probe the host through the job and refuse artifacts it cannot read",
    () =>
      Effect.gen(function* () {
        const context = yield* services;
        expect(
          yield* codeOf(
            executeRemoteNodeRequest(
              context,
              preview(`${home.home}/missing.release.json`),
            ),
          ),
        ).toBe("configuration_invalid");
        const listed = yield* executeRemoteNodeRequest(context, {
          method: "node.remote.list",
          parameters: { includeRemoved: true },
        });
        expect(listed).toEqual({ method: "node.remote.list", nodes: [] });
      }).pipe(Effect.scoped),
  );
});
