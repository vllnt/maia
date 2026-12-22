import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { it } from "@effect/vitest";
import { openNodeBridge } from "@maiaos/sdk/node/effect";
import { Effect } from "effect";
import * as Spawner from "effect/process/ChildProcessSpawner";
import { describe, expect } from "vitest";

import { serviceDefinition } from "../../host/index.js";
import {
  localHostLayer,
  platformLayer,
  type TestHome,
} from "../../testing/host.js";
import { BRIDGE_TEST_PROFILE, builtNodeCommand } from "../../testing/node.js";
import { SECRET, sshAnswering } from "../testing/ssh.js";

import { awaitNodeReady, rebootProblem } from "./readiness.js";
import {
  home,
  nodeRoot,
  useBridgeNode,
  writeLauncher,
} from "./testing/bridge-node.js";

describe("readiness over the bridge", () => {
  useBridgeNode();

  const observedMode = Effect.scoped(
    Effect.flatMap(Spawner.ChildProcessSpawner, (spawner) =>
      spawner
        .spawn(
          builtNodeCommand(nodeRoot.path, [
            "bridge",
            "--profile",
            BRIDGE_TEST_PROFILE,
          ]),
        )
        .pipe(Effect.flatMap((handle) => openNodeBridge(handle))),
    ),
  ).pipe(Effect.provide(platformLayer));

  it.live(
    "accepts the unit's own Node of the planned version and fails closed without hard containment",
    () =>
      Effect.gen(function* () {
        const hello = (yield* observedMode).hello;
        const service = serviceDefinition({
          home: home.home,
          profile: "dev-test",
          releaseId: "0.0.0-0123456789ab",
          root: join(home.home, ".maia"),
          runtimeId: "node-0123456789ab",
        });
        yield* Effect.promise(() => writeLauncher(service.launcherPath));
        const state = join(home.home, ".fake-systemd");
        yield* Effect.promise(async () => {
          await mkdir(state, { recursive: true });
          await writeFile(join(state, `${service.unitName}.active`), "");
          await writeFile(join(state, `${service.unitName}.enabled`), "");
          await writeFile(
            join(state, `${service.unitName}.mainpid`),
            String(hello.status.pid),
          );
        });
        const wrongVersion = yield* Effect.flip(
          awaitNodeReady(service, "9.9.9").pipe(
            Effect.provide(localHostLayer(home)),
          ),
        );
        expect(wrongVersion).toMatchObject({
          code: "not_ready",
          message: "The bridge does not serve maia-node 9.9.9.",
        });
        const outcome = yield* Effect.result(
          awaitNodeReady(service, hello.version).pipe(
            Effect.provide(localHostLayer(home)),
          ),
        );
        const mode = hello.status.processResources.capability.mode;
        if (mode === "hard_containment") {
          expect(outcome).toMatchObject({
            _tag: "Success",
            success: { service: { mainPid: hello.status.pid } },
          });
          return;
        }
        expect(outcome).toMatchObject({
          _tag: "Failure",
          failure: {
            code: "not_ready",
            message: expect.stringContaining(
              `reports ${mode} process containment`,
            ),
          },
        });
      }),
    60_000,
  );

  it("names why a running Node would not survive a reboot and how to fix it", () => {
    const survives = {
      activeState: "active",
      linger: "yes",
      mainPid: 1,
      restarts: 0,
      unitFileState: "enabled",
    };
    const unit = "maia-node-x.service";
    expect(rebootProblem(survives, unit)).toBeUndefined();
    const disabled = rebootProblem(
      { ...survives, unitFileState: "disabled" },
      unit,
    );
    expect(disabled?.message).toContain("not enabled");
    expect(disabled?.remedy).toContain(`systemctl --user enable ${unit}`);
    const runtime = rebootProblem(
      { ...survives, unitFileState: "enabled-runtime" },
      unit,
    );
    expect(runtime?.message).toContain("enabled-runtime");
    const noLinger = rebootProblem({ ...survives, linger: "no" }, unit);
    expect(noLinger?.message).toContain("Linger");
    expect(noLinger?.remedy).toContain("enable-linger");
    expect(
      rebootProblem({ ...survives, linger: "unknown" }, unit)?.message,
    ).toContain("Linger");
    [disabled, runtime, noLinger].forEach((problem) => {
      expect(problem?.remedy).not.toMatch(/rollback/iu);
    });
  });

  it.live(
    "reports a failed unit without the Node's log and names the command that shows it",
    () =>
      Effect.gen(function* () {
        const service = serviceDefinition({
          home: home.home,
          profile: "dev-failed",
          releaseId: "0.0.0-0123456789ab",
          root: join(home.home, ".maia"),
          runtimeId: "node-0123456789ab",
        });
        const journalctl = join(home.home, "bin", "journalctl");
        yield* Effect.promise(async () => {
          await writeFile(
            journalctl,
            `#!/bin/sh\necho 'Main process exited, status=70/SOFTWARE ${SECRET}'\necho 'journalctl: ${SECRET}' >&2\n`,
          );
          await chmod(journalctl, 0o755);
        });
        const failing: TestHome = {
          ...home,
          environment: {
            ...home.environment,
            ["MAIA_FAKE_ACTIVE_STATE"]: "failed",
          },
        };
        const error = yield* Effect.flip(
          awaitNodeReady(service, "0.0.0").pipe(
            Effect.provide(localHostLayer(failing)),
          ),
        );
        expect(error).toMatchObject({
          code: "not_ready",
          detail: `Inspect it with: journalctl --user -u ${service.unitName} -n 50`,
          message: `${service.unitName} failed to start.`,
        });
        expect(JSON.stringify(error)).not.toMatch(
          /SECRET123|\/home\/maia|token=|status=70/u,
        );
      }),
    30_000,
  );
});

describe("the command that shows a unit's log", () => {
  const service = serviceDefinition({
    home: "/home/ubuntu",
    profile: "dev",
    releaseId: "0.0.0-0123456789ab",
    root: "/home/ubuntu/.maia",
    runtimeId: "node-0123456789ab",
  });

  it.effect("runs over ssh to the destination the install used", () =>
    awaitNodeReady(service, "0.0.0").pipe(
      Effect.flip,
      Effect.provide(sshAnswering(0, "", `ActiveState=failed\n${SECRET}\n`)),
      Effect.map((error) => {
        expect(error.detail).toBe(
          `Inspect it with: ssh ubuntu@vps journalctl --user -u ${service.unitName} -n 50`,
        );
        expect(JSON.stringify(error)).not.toMatch(/SECRET123|token=/u);
      }),
    ),
  );
});
