import { mkdtemp, readlink, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ConfigProvider, Duration, Effect, Layer, Ref } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { RemoteCommand } from "../command/index.js";
import {
  planInstall,
  releaseIdFor,
  type ServiceDefinition,
} from "../host/index.js";
import {
  BusyRestartRequest,
  type installRemoteNode,
  NodeDrain,
  NodeHealth,
  readReleaseArtifacts,
  type ReadyReport,
} from "../install/index.js";
import { supportedFacts } from "../testing/facts.js";
import {
  makeTestHome,
  platformLayer,
  removeTestHome,
} from "../testing/host.js";
import { writeReleaseStage } from "../testing/release.js";

import {
  forwardOnly,
  installedVersionOf,
  liveOperations,
  NodeInstaller,
  withDrain,
} from "./live.js";
import {
  CRASHED_PROFILE,
  schemaVersionOf,
  updateIntoCrashLoop,
} from "./testing/crashed-node.js";

let stage: string;

beforeEach(async () => {
  stage = await mkdtemp(join(tmpdir(), "maia-live-"));
});

afterEach(async () => {
  await rm(stage, { force: true, recursive: true });
});

const node = { local: true, name: "a" } as const;

const SERVICE: ServiceDefinition = {
  entryPath: "/srv/maia/current/bin/maia-node.mjs",
  environment: [],
  execStart: ["/srv/maia/current/bin/maia-node.mjs"],
  helperUnitName: "maia-helpers.service",
  helperUnitPath: "/srv/maia/maia-helpers.service",
  launcherPath: "/srv/maia/launch.sh",
  unitName: "maia-node.service",
  unitPath: "/srv/maia/maia-node.service",
  workingDirectory: "/srv/maia",
};

/** An installer that asks its drain once, then stops. */
const drainsOnly: typeof installRemoteNode = () =>
  Effect.gen(function* () {
    const drain = yield* Effect.service(NodeDrain);
    yield* drain(SERVICE, "nonce");
    return yield* Effect.die("drained");
  });

describe("liveOperations", () => {
  it("sends registry requests on the client that hands redirects back", async () => {
    const modes: string[] = [];
    const transport: typeof globalThis.fetch = (_input, init) => {
      modes.push(init?.redirect ?? "follow");
      return Promise.resolve(
        init?.redirect === "manual"
          ? new Response(undefined, {
              headers: { location: "https://example.invalid/elsewhere" },
              status: 302,
            })
          : Response.json({ name: "@maiaos/node", version: "9.9.9" }),
      );
    };
    const outcome = await Effect.runPromise(
      Effect.gen(function* () {
        const operations = yield* liveOperations({
          channel: "canary",
          nodes: [{ local: true, name: "a" }],
        });
        return yield* operations.resolve("canary");
      }).pipe(
        Effect.provideService(FetchHttpClient.Fetch, transport),
        Effect.provide(platformLayer),
        Effect.match({
          onFailure: (error) => error.message,
          onSuccess: (version) => `resolved ${version}`,
        }),
      ),
    );
    expect(modes).toEqual(["manual"]);
    expect(outcome).toContain("Could not read");
  });

  it("downloads the release on the client that hands redirects back", async () => {
    const modes: string[] = [];
    const transport: typeof globalThis.fetch = (_input, init) => {
      modes.push(init?.redirect ?? "follow");
      return Promise.resolve(
        new Response(undefined, {
          headers: { location: "https://example.invalid/elsewhere" },
          status: 302,
        }),
      );
    };
    const outcome = await Effect.runPromise(
      Effect.gen(function* () {
        const operations = yield* liveOperations({
          channel: "canary",
          nodes: [node],
        });
        return yield* operations.stage("1.0.0-canary.1");
      }).pipe(
        Effect.scoped,
        Effect.provideService(FetchHttpClient.Fetch, transport),
        Effect.provide(platformLayer),
        Effect.match({
          onFailure: (error) => error.message,
          onSuccess: () => "staged",
        }),
      ),
    );
    expect(modes.length).toBeGreaterThan(0);
    expect(new Set(modes)).toEqual(new Set(["manual"]));
    expect(outcome).not.toBe("staged");
  });

  it("reads the version from a release ID the installer wrote", async () => {
    const manifest = await writeReleaseStage(stage);
    const artifacts = await Effect.runPromise(
      readReleaseArtifacts({
        releaseManifest: manifest,
        runtime: process.execPath,
      }).pipe(Effect.provide(platformLayer)),
    );
    const id = releaseIdFor(artifacts);
    const facts = supportedFacts({
      manifest: JSON.stringify({
        active: id,
        createdRoot: false,
        profile: "default",
        releases: [{ id, runtime: "node-0123456789ab" }],
        schema: "maia.remote-install/v1",
        unit: "maia-node-default.service",
      }),
    });
    expect(id).toMatch(/^0\.0\.0-[a-f0-9]{12}$/u);
    expect(installedVersionOf(facts)).toBe("0.0.0");
  });

  it("refuses a staged release that is not the verified version, before any install", async () => {
    const manifest = await writeReleaseStage(stage);
    const failure = await Effect.runPromise(
      Effect.gen(function* () {
        const operations = yield* liveOperations({
          channel: "canary",
          nodes: [node],
        });
        return yield* operations.install(node, {
          idleWait: Duration.zero,
          manifest,
          restartBusy: false,
          version: "9.9.9",
        });
      }).pipe(Effect.flip, Effect.provide(platformLayer)),
    );
    expect(failure).toMatchObject({ code: "artifacts_invalid" });
    expect(failure.message).toContain("not the verified 9.9.9");
  });

  it("gives the drain an install reaches the idle wait the update carries", async () => {
    const manifest = await writeReleaseStage(stage, "1.0.0-canary.9");
    const waits: (number | undefined)[] = [];
    await Effect.runPromise(
      Effect.gen(function* () {
        const operations = yield* liveOperations({
          channel: "canary",
          nodes: [node],
        });
        return yield* operations.install(node, {
          idleWait: Duration.minutes(7),
          manifest,
          restartBusy: false,
          version: "1.0.0-canary.9",
        });
      }).pipe(
        Effect.exit,
        Effect.provideService(NodeInstaller, drainsOnly),
        Effect.provideService(NodeDrain, (_service, _nonce, idleWait) =>
          Effect.sync(() => {
            waits.push(
              idleWait === undefined ? undefined : Duration.toMillis(idleWait),
            );
          }),
        ),
        Effect.provide(platformLayer),
      ),
    );
    expect(waits).toEqual([7 * 60_000]);
  });

  it("hands the drain a request to restart a busy Node only when the update asks for one", async () => {
    const manifest = await writeReleaseStage(stage, "1.0.0-canary.9");
    const requests: boolean[] = [];
    const install = (restartBusy: boolean) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const operations = yield* liveOperations({
            channel: "canary",
            nodes: [node],
          });
          return yield* operations.install(node, {
            idleWait: Duration.minutes(7),
            manifest,
            restartBusy,
            version: "1.0.0-canary.9",
          });
        }).pipe(
          Effect.exit,
          Effect.provideService(NodeInstaller, drainsOnly),
          Effect.provideService(NodeDrain, () =>
            Effect.service(BusyRestartRequest).pipe(
              Effect.flatMap((request) =>
                Effect.sync(() => {
                  requests.push(request !== undefined);
                }),
              ),
            ),
          ),
          Effect.provide(platformLayer),
        ),
      );
    await install(false);
    await install(true);
    expect(requests).toEqual([false, true]);
  });

  describe("the answer of an install that restarted a busy Node", () => {
    const NO_COMMAND = Layer.succeed(RemoteCommand, {
      run: () => Effect.die("no command in this test"),
      spawn: () => Effect.die("no process in this test"),
      target: "test-host",
    });
    const drained = Effect.service(NodeDrain).pipe(
      Effect.flatMap((drain) => drain(SERVICE, "nonce")),
      Effect.as({ instanceId: "instance-1" }),
    );
    const answer = (restartBusy: boolean, busy: number) =>
      Effect.runPromise(
        withDrain(drained, { idleWait: Duration.zero, restartBusy }).pipe(
          Effect.provideService(NodeDrain, () =>
            Effect.service(BusyRestartRequest).pipe(
              Effect.flatMap((request) =>
                request === undefined
                  ? Effect.void
                  : Ref.set(request.cut, busy),
              ),
            ),
          ),
          Effect.provide(NO_COMMAND),
        ),
      );

    it("says how many Sessions were busy when the drain went ahead", async () => {
      expect(await answer(true, 2)).toStrictEqual({
        busySessions: 2,
        instanceId: "instance-1",
      });
    });

    it.each([
      ["no Session was busy then", true, 0],
      ["the install did not ask for the restart", false, 2],
    ])("says nothing when %s", async (_name, restartBusy, busy) => {
      expect(await answer(restartBusy, busy)).toStrictEqual({
        instanceId: "instance-1",
      });
    });
  });

  describe("an install that must still move forward", () => {
    const OLD = "1.0.0-canary.10-0123456789ab";
    it.each([
      {
        expected: "plan_changed",
        mode: "upgrade",
        name: "a manual install moved the host past the staged release",
        previous: OLD,
        version: "1.0.0-canary.9",
      },
      {
        expected: "plan_changed",
        mode: "upgrade",
        name: "the host left the channel",
        previous: "1.0.0-nightly.20261101.1-0123456789ab",
        version: "1.0.0-canary.9",
      },
      {
        expected: "forward",
        mode: "upgrade",
        name: "the update is newer",
        previous: OLD,
        version: "1.0.0-canary.11",
      },
      {
        expected: "forward",
        mode: "install",
        name: "this is a first install",
        previous: undefined,
        version: "1.0.0-canary.9",
      },
      {
        expected: "forward",
        mode: "reinstall",
        name: "this is a reinstall",
        previous: "1.0.0-canary.8-0123456789ab",
        version: "1.0.0-canary.9",
      },
    ] as const)("$name", async ({ expected, mode, previous, version }) => {
      const outcome = await Effect.runPromise(
        forwardOnly(version)({
          activeManifest: previous === undefined ? {} : { previous },
          mode,
        }).pipe(
          Effect.match({
            onFailure: (error) => error.code,
            onSuccess: () => "forward",
          }),
        ),
      );
      expect(outcome).toBe(expected);
    });
  });

  it("hands the install a guard that refuses an update the host has moved past", async () => {
    const manifest = await writeReleaseStage(stage, "1.0.0-canary.9");
    const artifacts = await Effect.runPromise(
      readReleaseArtifacts({
        releaseManifest: manifest,
        runtime: process.execPath,
      }).pipe(Effect.provide(platformLayer)),
    );
    // A manual install moved the host to canary.10 while this update staged.
    const newer = "1.0.0-canary.10-0123456789ab";
    const planned = planInstall({
      artifacts,
      facts: supportedFacts({
        manifest: JSON.stringify({
          active: newer,
          createdRoot: false,
          profile: "default",
          releases: [{ id: newer, runtime: "node-0123456789ab" }],
          schema: "maia.remote-install/v1",
          unit: "maia-node-default.service",
        }),
      }),
      request: { host: "local", keepReleases: 3, profile: "default" },
    });
    if (planned._tag !== "Ready")
      throw new Error("the fixture plan is blocked");
    const applied: string[] = [];
    const installer: typeof installRemoteNode = (input) =>
      (input.accept ?? (() => Effect.void))(planned.plan).pipe(
        Effect.flatMap(() => {
          applied.push("written");
          return Effect.die("applied");
        }),
      );
    const failure = await Effect.runPromise(
      Effect.gen(function* () {
        const operations = yield* liveOperations({
          channel: "canary",
          nodes: [node],
        });
        return yield* operations.install(node, {
          idleWait: Duration.zero,
          manifest,
          restartBusy: false,
          version: "1.0.0-canary.9",
        });
      }).pipe(
        Effect.flip,
        Effect.provideService(NodeInstaller, installer),
        Effect.provide(platformLayer),
      ),
    );
    expect(planned.plan.mode).toBe("upgrade");
    expect(failure).toMatchObject({ code: "plan_changed" });
    expect(applied).toEqual([]);
  });

  it("reads the crash ledger of its Node and rolls it back with the database restore, on the Node's own profile", async () => {
    const crashed = {
      local: true,
      name: "a",
      profile: CRASHED_PROFILE,
    } as const;
    const host = await makeTestHome();
    try {
      const updated = await updateIntoCrashLoop(host, stage);
      expect(await updated.activeRelease()).not.toBe(updated.previous);
      await writeFile(updated.ledger, "1000\nnot a time\n1200\n1300\n");

      const outcome = await Effect.runPromise(
        Effect.gen(function* () {
          const operations = yield* liveOperations({
            channel: "canary",
            nodes: [crashed],
          });
          const crashes = yield* operations.crashes(crashed);
          const rolledBack = yield* operations.rollBackCrashed(crashed);
          return { crashes, rolledBack };
        }).pipe(
          Effect.provideService(NodeHealth, {
            awaitReady: () => Effect.succeed({} as ReadyReport),
            awaitSessions: () => Effect.void,
            listSessions: () => Effect.succeed(new Map<string, string>()),
          }),
          Effect.provide(platformLayer),
          Effect.provide(
            ConfigProvider.layer(
              ConfigProvider.fromEnv({ env: host.environment }),
            ),
          ),
        ),
      );

      expect(outcome.crashes).toEqual([1000, 1200, 1300]);
      expect(outcome.rolledBack.to).toBe(updated.previous);
      expect(await updated.activeRelease()).toBe(updated.previous);
      const link = await readlink(join(host.home, ".maia", "current"));
      expect(link.endsWith(updated.previous)).toBe(true);
      expect(schemaVersionOf(updated.database)).toBe(80);
      expect(outcome.rolledBack.restore).toContain(
        "2 journal events were written after that backup (run.started:1, task.created:1)",
      );
    } finally {
      await removeTestHome(host);
    }
  }, 120_000);
});
