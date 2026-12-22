import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { it as effectIt } from "@effect/vitest";
import { localNodeStatusResultSchema } from "@maiaos/protocol";
import { Duration, Effect, Ref } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it, vi } from "vitest";

import { installedReleaseManifest } from "../release/index.js";
import { unavailableProcessResourceManagerHealth } from "../runtime/process/resource/index.js";

import {
  logsFor,
  parseRemoteCommandLine,
  remotePlatformLayer,
  runRemoteCommandLine,
} from "./command-line.js";
import { planInstall } from "./host/index.js";
import {
  BusyRestartRequest,
  type installRemoteNode,
  type InstallReport,
  readReleaseArtifacts,
} from "./install/index.js";
import { supportedFacts } from "./testing/facts.js";
import { platformLayer } from "./testing/host.js";
import { installWith } from "./testing/install-arguments.js";
import { SOURCE_BUILD, writeReleaseStage } from "./testing/release.js";
import {
  contractArguments,
  liveOperations,
  NodeInstaller,
} from "./update/index.js";

/** The Linux operations, whatever machine runs the test, with a pause flag no test sets. */
const LINUX = {
  pauseFiles: [join(tmpdir(), "maia-live-unpaused", "update-paused")],
  platform: "linux",
} as const;

const capture = () => {
  const out = { stderr: "", stdout: "" };
  return {
    io: {
      stderr: (text: string) => {
        out.stderr += text;
      },
      stdout: (text: string) => {
        out.stdout += text;
      },
    },
    out,
  };
};

describe("remote command log lines", () => {
  effectIt.effect(
    "writes one UTC-timed line per entry to stderr in text mode",
    () =>
      Effect.gen(function* () {
        const { io, out } = capture();
        yield* TestClock.adjust("1 second");
        yield* Effect.logInfo("step=drain state=start").pipe(
          Effect.provide(logsFor(false, io)),
        );
        expect(out.stderr).toBe(
          "1970-01-01T00:00:01.000Z step=drain state=start\n",
        );
        expect(out.stdout).toBe("");
      }),
  );

  effectIt.live(
    "writes nothing anywhere in --json mode, not even the default logger",
    () =>
      Effect.gen(function* () {
        const { io, out } = capture();
        const printed = [
          vi.spyOn(globalThis.console, "log"),
          vi.spyOn(globalThis.console, "info"),
        ];
        const count = () =>
          printed.reduce((total, spy) => total + spy.mock.calls.length, 0);
        try {
          // Control: without the layer, Effect's default logger prints.
          yield* Effect.logInfo("control");
          expect(count()).toBe(1);
          printed.forEach((spy) => spy.mockClear());
          yield* Effect.logInfo("step=drain state=start").pipe(
            Effect.provide(logsFor(true, io)),
          );
          expect(count()).toBe(0);
        } finally {
          printed.forEach((spy) => {
            spy.mockRestore();
          });
        }
        expect(out).toEqual({ stderr: "", stdout: "" });
      }),
  );
});

describe("the install contract's streams", () => {
  it("names the contract first on stdout and answers a failure there, after it", async () => {
    const { io, out } = capture();
    const parsed = parseRemoteCommandLine(installWith("--contract", "1"));
    if (typeof parsed === "string") throw new Error(parsed);

    const code = await Effect.runPromise(
      runRemoteCommandLine(parsed, {
        io,
        release: SOURCE_BUILD,
        version: "0.0.0",
      }).pipe(Effect.provide(remotePlatformLayer)),
    );

    expect(code).toBe(64);
    expect(
      out.stdout
        .trim()
        .split("\n")
        .map((line): unknown => JSON.parse(line)),
    ).toMatchObject([
      { contract: 1 },
      { error: { code: "artifacts_invalid" }, ok: false },
    ]);
    expect(out.stderr).not.toContain('"ok"');
  });
});

describe("remote install without --release", () => {
  const BY_DEFAULT = ["remote", "install", "--local", "--node-runtime", "n"];
  const CANARY = "0.1.0-canary.2";

  it("parses, and leaves the release to the default", () => {
    const parsed = parseRemoteCommandLine(BY_DEFAULT);

    expect(parsed).toMatchObject({ command: "install", runtime: "n" });
    expect(parsed).not.toHaveProperty("release");
  });

  it.each([
    [
      "a build that is not a release",
      "0.0.0",
      "This build (0.0.0) is not a release, so no release can be the default: pass --release <maia-node.release.json>.",
    ],
    [
      "a release the store does not hold",
      CANARY,
      `Release ${CANARY} is not installed on this machine: run 'maia-node release install ${CANARY}', or pass --release <maia-node.release.json>.`,
    ],
  ])("refuses %s, with what to type", async (_case, version, message) => {
    const home = await mkdtemp(join(tmpdir(), "maia-no-release-"));
    const { io, out } = capture();
    const parsed = parseRemoteCommandLine(BY_DEFAULT);
    if (typeof parsed === "string") throw new Error(parsed);

    const code = await Effect.runPromise(
      runRemoteCommandLine(parsed, {
        io,
        release: installedReleaseManifest({ home, version }),
        version,
      }).pipe(Effect.provide(remotePlatformLayer)),
    ).finally(() => rm(home, { force: true, recursive: true }));

    expect(code).toBe(64);
    expect(out).toEqual({ stderr: `maia-node: ${message}\n`, stdout: "" });
  });
});

/** The installer of the release, which cuts two busy Sessions and goes through. */
const succeedsWith =
  (report: InstallReport): typeof installRemoteNode =>
  () =>
    Effect.service(BusyRestartRequest).pipe(
      Effect.flatMap((request) =>
        request === undefined ? Effect.void : Ref.set(request.cut, 2),
      ),
      Effect.as(report),
    );

describe("the install contract from the installer's writer to the updater's reader", () => {
  const VERSION = "1.0.0-canary.9";

  /** What an install that went through reports, built from the stage's own plan. */
  const reportFor = async (manifest: string): Promise<InstallReport> => {
    const artifacts = await Effect.runPromise(
      readReleaseArtifacts({
        releaseManifest: manifest,
        runtime: process.execPath,
      }).pipe(Effect.provide(platformLayer)),
    );
    const facts = supportedFacts({ root: "/home/ubuntu/.maia-dev/s10" });
    const planned = planInstall({
      artifacts,
      facts,
      request: { host: "node-a", keepReleases: 2, profile: "dev-s10" },
    });
    if (planned._tag !== "Ready") throw new Error(JSON.stringify(planned));
    return {
      changed: true,
      facts,
      plan: planned.plan,
      pruned: [],
      ready: {
        hello: {
          status: localNodeStatusResultSchema.parse({
            instanceId: "instance_round_trip",
            lifecycle: "ready",
            method: "node.status",
            pid: 7,
            processResources: unavailableProcessResourceManagerHealth,
            profile: "default",
            startedAt: "2026-11-25T09:00:00.000Z",
            storage: {
              integrity: "ok",
              journalMode: "wal",
              schemaTag: "maia.node-storage/v1",
              schemaVersion: 1,
            },
          }),
          version: VERSION,
        },
        service: {
          activeState: "active",
          linger: "yes",
          mainPid: 7,
          restarts: 0,
          unitFileState: "enabled",
        },
      },
      restarted: true,
      timings: {
        activateMs: 1,
        probeMs: 1,
        readyMs: 1,
        totalMs: 6,
        uploadMs: 1,
        verifyMs: 1,
      },
    };
  };

  it("decodes what `remote install --contract 1` prints for an install that went through", async () => {
    const stage = await mkdtemp(join(tmpdir(), "maia-contract-"));
    try {
      const node = {
        local: true,
        name: "a",
        root: join(stage, "host"),
      } as const;
      const manifest = await writeReleaseStage(stage, VERSION);
      const parsed = parseRemoteCommandLine(
        contractArguments({
          drain: { idleWait: Duration.zero, restartBusy: true },
          keep: 3,
          manifest,
          node,
          runtime: process.execPath,
        }),
      );
      if (typeof parsed === "string") throw new Error(parsed);
      const { io, out } = capture();
      const code = await Effect.runPromise(
        runRemoteCommandLine(parsed, {
          io,
          release: SOURCE_BUILD,
          version: VERSION,
        }).pipe(
          Effect.provideService(
            NodeInstaller,
            succeedsWith(await reportFor(manifest)),
          ),
          Effect.provide(remotePlatformLayer),
        ),
      );
      expect(code).toBe(0);
      expect(out.stdout.trim().split("\n")).toHaveLength(2);

      const replayed = await writeReleaseStage(
        stage,
        VERSION,
        `process.stdout.write(${JSON.stringify(out.stdout)});\n`,
      );
      const installed = await Effect.runPromise(
        Effect.gen(function* () {
          const operations = yield* liveOperations(
            {
              channel: "canary",
              nodes: [node],
            },
            "/unused/updater.json",
            LINUX,
          );
          return yield* operations.install(node, {
            idleWait: Duration.zero,
            manifest: replayed,
            restartBusy: true,
            version: VERSION,
          });
        }).pipe(Effect.provide(platformLayer)),
      );
      expect(installed).toStrictEqual({
        busySessions: 2,
        instanceId: "instance_round_trip",
      });
    } finally {
      await rm(stage, { force: true, recursive: true });
    }
  });
});
