import { chmod, mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { it } from "@effect/vitest";
import { openNodeBridge } from "@maiaos/sdk/node/effect";
import { Effect, Exit, Scope } from "effect";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import { afterAll, beforeAll, describe, expect } from "vitest";

import { serviceDefinition } from "../host/index.js";
import {
  localHostLayer,
  makeTestHome,
  platformLayer,
  removeTestHome,
  type TestHome,
} from "../testing/host.js";
import {
  BRIDGE_TEST_PROFILE,
  builtNodeCommand,
  makeNodeRoot,
  nodeTestEnvironment,
  removeNodeRoot,
  startBridgeTestNode,
} from "../testing/node.js";

import { awaitNodeReady, keyValues, listedValues, lockNonce } from "./steps.js";

const NODE_BIN = fileURLToPath(
  new URL("../../../dist/bin/maia-node.mjs", import.meta.url),
);

describe("step output", () => {
  it("reads key=value lines and repeated keys", () => {
    const stdout = "changed=1\nremoved=versions/a\nremoved=runtime/b\nnoise\n";
    expect(keyValues(stdout).get("changed")).toBe("1");
    expect(listedValues(stdout, "removed")).toEqual([
      "versions/a",
      "runtime/b",
    ]);
  });

  it.effect("names the lock holder with 32 hexadecimal digits every time", () =>
    Effect.forEach(Array.from({ length: 500 }), () => lockNonce).pipe(
      Effect.map((nonces) => {
        expect(nonces.every((nonce) => /^[a-f0-9]{32}$/u.test(nonce))).toBe(
          true,
        );
        expect(new Set(nonces).size).toBe(500);
      }),
    ),
  );
});

describe("readiness over the bridge", () => {
  let home: TestHome;
  let nodeRoot: string;
  let nodeScope: Scope.Closeable;

  beforeAll(async () => {
    home = await makeTestHome();
    nodeRoot = await makeNodeRoot();
    nodeScope = await Effect.runPromise(Scope.make());
    await Effect.runPromise(
      startBridgeTestNode(nodeRoot).pipe(
        Scope.provide(nodeScope),
        Effect.provide(platformLayer),
      ),
    );
  }, 30_000);

  afterAll(async () => {
    await Effect.runPromise(Scope.close(nodeScope, Exit.void));
    await removeNodeRoot(nodeRoot);
    await removeTestHome(home);
  });

  /** The launcher an install writes, here pointing at the test-mode Node. */
  const writeLauncher = async (path: string) => {
    const environment = Object.entries(nodeTestEnvironment(nodeRoot))
      .map(([name, value]) => `export ${name}='${value}'`)
      .join("\n");
    await mkdir(dirname(path), { recursive: true });
    await writeFile(
      path,
      `#!/bin/sh\n${environment}\nexec '${process.execPath}' '${NODE_BIN}' bridge --profile ${BRIDGE_TEST_PROFILE}\n`,
    );
    await chmod(path, 0o700);
  };

  const observedMode = Effect.scoped(
    Effect.flatMap(ChildProcessSpawner, (spawner) =>
      spawner
        .spawn(
          builtNodeCommand(nodeRoot, [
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
          message: `The bridge serves maia-node ${hello.version}, not 9.9.9.`,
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

  it.live(
    "reports a failed unit with its journal instead of waiting",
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
            "#!/bin/sh\necho 'Main process exited, status=70/SOFTWARE'\n",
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
          detail: "Main process exited, status=70/SOFTWARE",
          message: `${service.unitName} failed to start.`,
        });
      }),
    30_000,
  );
});
