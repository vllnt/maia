import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Duration, Effect, Layer, Ref } from "effect";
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
  readReleaseArtifacts,
} from "../install/index.js";
import { supportedFacts } from "../testing/facts.js";
import { platformLayer } from "../testing/host.js";
import { writeReleaseStage } from "../testing/release.js";

import {
  forwardOnly,
  installedVersionOf,
  installForUpdate,
  NodeInstaller,
  withDrain,
} from "./install.js";

let stage: string;

beforeEach(async () => {
  stage = await mkdtemp(join(tmpdir(), "maia-live-"));
});

afterEach(async () => {
  await rm(stage, { force: true, recursive: true });
});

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

const ROOT = { kind: "home", segments: [".maia"] } as const;

const REQUEST = { host: "--local", keepReleases: 3, profile: "default" };

const NO_COMMAND = Layer.succeed(RemoteCommand, {
  run: () => Effect.die("no command in this test"),
  spawn: () => Effect.die("no process in this test"),
  target: "test-host",
});

const artifactsOf = async (version: string) =>
  Effect.runPromise(
    readReleaseArtifacts({
      releaseManifest: await writeReleaseStage(stage, version),
      runtime: process.execPath,
    }).pipe(Effect.provide(platformLayer)),
  );

/** An installer that asks its drain once, then stops. */
const drainsOnly: typeof installRemoteNode = () =>
  Effect.gen(function* () {
    const drain = yield* Effect.service(NodeDrain);
    yield* drain(SERVICE, "nonce");
    return yield* Effect.die("drained");
  });

describe("liveOperations", () => {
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

  it("gives the drain of the install it runs for an update the idle wait the update carries", async () => {
    const artifacts = await artifactsOf("1.0.0-canary.9");
    const waits: (number | undefined)[] = [];
    await Effect.runPromise(
      installForUpdate(
        { artifacts, request: REQUEST, root: ROOT },
        { idleWait: Duration.minutes(7), restartBusy: false },
      ).pipe(
        Effect.exit,
        Effect.provideService(NodeInstaller, drainsOnly),
        Effect.provideService(NodeDrain, (_service, _nonce, idleWait) =>
          Effect.sync(() => {
            waits.push(
              idleWait === undefined ? undefined : Duration.toMillis(idleWait),
            );
          }),
        ),
        Effect.provide(NO_COMMAND),
        Effect.provide(platformLayer),
      ),
    );
    expect(waits).toEqual([7 * 60_000]);
  });

  it("hands the drain a request to restart a busy Node only when the update asks for one", async () => {
    const artifacts = await artifactsOf("1.0.0-canary.9");
    const requests: boolean[] = [];
    const install = (restartBusy: boolean) =>
      Effect.runPromise(
        installForUpdate(
          { artifacts, request: REQUEST, root: ROOT },
          { idleWait: Duration.minutes(7), restartBusy },
        ).pipe(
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
          Effect.provide(NO_COMMAND),
          Effect.provide(platformLayer),
        ),
      );
    await install(false);
    await install(true);
    expect(requests).toEqual([false, true]);
  });

  describe("the answer of an install that restarted a busy Node", () => {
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
      expect(await answer(true, 2)).toStrictEqual([
        { instanceId: "instance-1" },
        2,
      ]);
    });

    it.each([
      ["no Session was busy then", true, 0],
      ["the install did not ask for the restart", false, 2],
    ])("counts none when %s", async (_name, restartBusy, busy) => {
      expect(await answer(restartBusy, busy)).toStrictEqual([
        { instanceId: "instance-1" },
        0,
      ]);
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

  it("hands the install it runs for an update a guard that refuses an update the host has moved past", async () => {
    const artifacts = await artifactsOf("1.0.0-canary.9");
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
      installForUpdate(
        { artifacts, request: REQUEST, root: ROOT },
        { idleWait: Duration.zero, restartBusy: false },
      ).pipe(
        Effect.flip,
        Effect.provideService(NodeInstaller, installer),
        Effect.provide(NO_COMMAND),
        Effect.provide(platformLayer),
      ),
    );
    expect(planned.plan.mode).toBe("upgrade");
    expect(failure).toMatchObject({ code: "plan_changed" });
    expect(applied).toEqual([]);
  });
});
