import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import type { ProcessResourceLaunchRequest } from "../contract/index.js";

import { ProcessResourceManager } from "./service.js";

const request = (source: string): ProcessResourceLaunchRequest => ({
  arguments_: ["--eval", source],
  environment: {},
  executable: process.execPath,
  limits: {
    maximumCpuTimeMilliseconds: 60_000,
    maximumMemoryBytes: 512 * 1024 * 1024,
    maximumProcessCount: 8,
    maximumWallTimeMilliseconds: 60_000,
  },
  owner: { commandId: "command_01", kind: "codex-probe" },
  standardInput: "ignore",
  streamLimits: {
    maximumDataChunkBytes: 16 * 1024,
    maximumPendingInputBytes: 64 * 1024,
    maximumPendingOutputBytes: 256 * 1024,
  },
  workingDirectory: process.cwd(),
});

const fileExists = async (path: string): Promise<boolean> => {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
};

const runLaunch = (launch: ProcessResourceLaunchRequest) =>
  Effect.runPromise(
    ProcessResourceManager.use((manager) =>
      Effect.result(Effect.scoped(manager.spawn(launch))),
    ).pipe(Effect.provide(ProcessResourceManager.layer)),
  );

const revoked = <TTarget extends object>(target: TTarget): TTarget => {
  const revocable = Proxy.revocable(target, {});
  revocable.revoke();
  return revocable.proxy;
};

type LaunchFactory = (
  launch: ProcessResourceLaunchRequest,
) => ProcessResourceLaunchRequest;

const revokedLaunchCases: readonly [string, LaunchFactory][] = [
  ["top-level request", (launch) => revoked(launch)],
  [
    "arguments",
    (launch) => ({ ...launch, arguments_: revoked([...launch.arguments_]) }),
  ],
  [
    "environment",
    (launch) => ({
      ...launch,
      environment: revoked({ ...launch.environment }),
    }),
  ],
  [
    "limits",
    (launch) => ({ ...launch, limits: revoked({ ...launch.limits }) }),
  ],
  ["owner", (launch) => ({ ...launch, owner: revoked({ ...launch.owner }) })],
  [
    "stream limits",
    (launch) => ({
      ...launch,
      streamLimits: revoked({ ...launch.streamLimits }),
    }),
  ],
];

describe("process resource manager unavailable native-host boundary", () => {
  it("fails before product work on every platform", async () => {
    const directory = await mkdtemp(join(tmpdir(), "maia-resource-disabled-"));
    const marker = join(directory, "product-started.txt");
    const launch = request(
      `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "started")`,
    );
    try {
      const result = await runLaunch(launch);
      expect(result).toMatchObject({
        _tag: "Failure",
        failure: {
          code: "transport_failed",
          message: "A qualified Maia native process host is unavailable.",
        },
      });
      expect(await fileExists(marker)).toBe(false);
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });

  it("copies each caller field once and never executes accessors", async () => {
    const source = { ...request("") };
    let executableReads = 0;
    const timeVarying = new Proxy(source, {
      getOwnPropertyDescriptor: (target, property) => {
        if (property === "executable") {
          executableReads += 1;
          if (executableReads > 1) {
            throw new Error("launch field was read more than once");
          }
        }
        return Reflect.getOwnPropertyDescriptor(target, property);
      },
    });
    const result = await runLaunch(timeVarying);
    expect(executableReads).toBe(1);
    expect(result).toMatchObject({ _tag: "Failure" });

    let getterExecutions = 0;
    const getterLaunch = { ...request("") } as Record<string, unknown>;
    Object.defineProperty(getterLaunch, "executable", {
      enumerable: true,
      get: () => {
        getterExecutions += 1;
        return process.execPath;
      },
    });
    const getterResult = await runLaunch(
      getterLaunch as ProcessResourceLaunchRequest,
    );
    expect(getterExecutions).toBe(0);
    expect(getterResult).toMatchObject({ _tag: "Failure" });
  });

  it.each(revokedLaunchCases)(
    "rejects a revoked %s Proxy before child or admission work",
    async (_name, makeRejectedLaunch) => {
      const launch = request("");
      const result = await runLaunch(makeRejectedLaunch(launch));
      expect(result).toMatchObject({
        _tag: "Failure",
        failure: {
          code: "transport_failed",
          message: "The managed process launch request is invalid.",
        },
      });
      const active = await Effect.runPromise(
        ProcessResourceManager.use((manager) => manager.activeCount).pipe(
          Effect.provide(ProcessResourceManager.layer),
        ),
      );
      expect(active).toBe(0);
    },
  );

  it("keeps observation state empty while the host is unavailable", async () => {
    const state = await Effect.runPromise(
      ProcessResourceManager.use((manager) =>
        Effect.gen(function* () {
          yield* manager.refresh;
          return yield* manager.activeCount;
        }),
      ).pipe(Effect.provide(ProcessResourceManager.layer)),
    );
    expect(state).toBe(0);
  });
});
