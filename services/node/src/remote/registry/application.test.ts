import { join } from "node:path";

import { it } from "@effect/vitest";
import type { RemoteNodeInstallPlan } from "@maiaos/protocol";
import { ConfigProvider, Effect, FileSystem, Semaphore } from "effect";
import { afterAll, beforeAll, describe, expect } from "vitest";

import { openPortLeaseDatabase } from "../../testing/port-lease-database.js";
import { localRemoteCommand } from "../command/index.js";
import {
  makeTestHome,
  platformLayer,
  removeTestHome,
  type TestHome,
} from "../testing/host.js";
import { SOURCE_BUILD } from "../testing/release.js";
import { readHostListing } from "../update/index.js";

import { executeRemoteNodeRequest } from "./application.js";
import {
  type InstallInput,
  installInputDigest,
  type RemoteNodeRequest,
} from "./contract.js";
import { makeRemoteNodeJobs } from "./jobs.js";
import { makeRemoteNodeStore, type RemoteNodeStore } from "./store.js";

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
    release: SOURCE_BUILD,
    store,
  });
  return { jobs, profile: "dev-test", store };
});

/**
 * Asks again while the host probe runs, as a client does: one request waits
 * 4 s at most, and a probe that hashes a large executor binary takes longer.
 */
const previewed = (
  context: Parameters<typeof executeRemoteNodeRequest>[0],
  release: string,
) =>
  Effect.repeat(executeRemoteNodeRequest(context, preview(release)), {
    until: (reply) => !("state" in reply && reply.state === "probing"),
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
            previewed(context, `${home.home}/missing.release.json`),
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

const ACTOR = "actor_local_user";
const PLAN_DIGEST = `sha256:${"c".repeat(64)}`;

const installPlan: RemoteNodeInstallPlan = {
  cli: {
    path: "/home/u/.maia/versions/0.1.0-abcdefabcdef/bin/maia",
    sha256: "c".repeat(64),
  },
  executorChanges: [],
  executors: [],
  keep: 3,
  launcherPath: "/home/u/.maia/profiles/default/bridge",
  maiaVersion: "0.1.0",
  mode: "install",
  path: "/usr/local/bin:/usr/bin:/bin",
  profile: "default",
  prune: { releases: [], runtimes: [] },
  releaseId: "0.1.0-abcdefabcdef",
  root: "/home/u/.maia",
  runtimeId: "node-abcdefabcdef",
  unitName: "maia-node-default.service",
  uploadBytes: 10,
};

/** Records an install of `name` on `node-a` under the default root, as a confirmed install leaves it. */
const recordInstall = Effect.fn("recordInstall")(function* (
  store: RemoteNodeStore,
  name: string,
) {
  const parameters: InstallInput = {
    commandId: `command_install_${name}`,
    host: "node-a",
    keep: 3,
    name,
    nodeRuntime: "/stage/node",
    profile: "default",
    release: "/stage/maia-node.release.json",
    root: "~/.maia",
  };
  const issued = yield* store.issueInstallPreview({
    actorId: ACTOR,
    commandId: parameters.commandId,
    host: parameters.host,
    inputDigestFor: (expectedRevision) =>
      installInputDigest({
        actorId: ACTOR,
        expectedRevision,
        parameters,
        planDigest: PLAN_DIGEST,
      }),
    name,
    plan: installPlan,
  });
  yield* store.confirmInstall({
    actorId: ACTOR,
    request: {
      method: "node.remote.install.confirm",
      parameters: {
        ...parameters,
        inputDigest: issued.inputDigest,
        planDigest: PLAN_DIGEST,
        proof: issued.proof,
      },
    },
  });
});

/**
 * Lists the Nodes of a registry holding one installed Node, against an
 * updater whose state file holds `state` (none when absent) in a fresh HOME.
 */
const listWithUpdater = (state?: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const updaterHome = yield* fileSystem.makeTempDirectoryScoped({
      prefix: "maia-updater-",
    });
    if (state !== undefined) {
      const directory = join(
        updaterHome,
        ".local",
        "state",
        "maia",
        "profiles",
        "default",
      );
      yield* fileSystem.makeDirectory(directory, { recursive: true });
      yield* fileSystem.writeFileString(
        join(directory, "update-state.json"),
        state,
      );
    }
    const context = yield* services;
    yield* recordInstall(context.store, "prod-b");
    return yield* executeRemoteNodeRequest(
      {
        ...context,
        updates: readHostListing("default").pipe(
          Effect.provide(platformLayer),
          Effect.provide(
            ConfigProvider.layer(
              ConfigProvider.fromEnv({ env: { ["HOME"]: updaterHome } }),
            ),
          ),
        ),
      },
      { method: "node.remote.list", parameters: {} },
    );
  }).pipe(Effect.scoped, Effect.provide(platformLayer));

describe("remote Node list with the updater's records", () => {
  it.live(
    "joins this machine's Node and an installed Node by transport, root and profile, not by name",
    () =>
      Effect.gen(function* () {
        const listed = yield* listWithUpdater(
          JSON.stringify({
            nodes: {
              ["b|ssh:node-a|~/.maia|default"]: {
                reachedAt: Date.UTC(2026, 10, 22, 8, 30, 0),
                version: "0.1.0-canary.65",
                watch: "0.1.0-canary.65",
              },
              ["main|local|~/.maia|dev-test"]: { version: "0.1.0-canary.65" },
              ["other|ssh:node-c|~/.maia|default"]: {
                version: "0.1.0-canary.1",
              },
            },
          }),
        );
        expect(listed).toMatchObject({
          local: {
            update: {
              name: "main",
              paused: false,
              state: "recorded",
              version: "0.1.0-canary.65",
            },
          },
          method: "node.remote.list",
          nodes: [
            {
              name: "prod-b",
              update: {
                name: "b",
                paused: false,
                reachedAt: "2026-11-22T08:30:00.000Z",
                state: "recorded",
                version: "0.1.0-canary.65",
                watching: "0.1.0-canary.65",
              },
            },
          ],
        });
      }),
  );

  it.live("gives no update to a Node the updater holds no record of", () =>
    Effect.gen(function* () {
      const listed = yield* listWithUpdater();
      expect(listed).toMatchObject({
        method: "node.remote.list",
        nodes: [{ name: "prod-b" }],
      });
      expect(listed).not.toHaveProperty("local");
      expect(listed).not.toHaveProperty("nodes.0.update");
    }),
  );

  it.live(
    "gives every Node an explicit unknown with the reason, and still lists, when the state file is invalid",
    () =>
      Effect.gen(function* () {
        const listed = yield* listWithUpdater(JSON.stringify("not the state"));
        const unknown = {
          reason: expect.stringContaining("state file"),
          state: "unknown",
        };
        expect(listed).toMatchObject({
          local: { update: unknown },
          method: "node.remote.list",
          nodes: [{ name: "prod-b", update: unknown }],
        });
      }),
  );
});
