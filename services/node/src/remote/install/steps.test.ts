import { existsSync } from "node:fs";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { it } from "@effect/vitest";
import { MaiaClientError } from "@maiaos/sdk";
import { openNodeBridge } from "@maiaos/sdk/node/effect";
import { Effect, Exit, Fiber, Layer, Scope, Sink, Stream } from "effect";
import * as Spawner from "effect/process/ChildProcessSpawner";
import { TestClock } from "effect/testing";
import { afterAll, beforeAll, describe, expect } from "vitest";

import type { TemporaryDirectory } from "../../../../../scripts/lib/temporary-directory.mjs";
import { sshRemoteCommand } from "../command/index.js";
import {
  keyValues,
  REMOTE_DIAGNOSTIC_PREFIX,
  REMOTE_REFUSAL_EXIT,
  scriptNonce,
  serviceDefinition,
} from "../host/index.js";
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
  startBridgeTestNode,
} from "../testing/node.js";

import { RemoteInstallError } from "./error.js";
import { recoverByRollback } from "./recovery.js";
import {
  awaitNodeReady,
  awaitSessionsBack,
  listedValues,
  readPages,
  readSessionStates,
  rebootProblem,
  runStep,
  unitIsActive,
} from "./steps.js";

const NODE_BIN = fileURLToPath(
  new URL("../../../dist/bin/maia-node.mjs", import.meta.url),
);

describe("step output", () => {
  it("reads key=value lines and repeated keys", () => {
    const stdout = "changed=1\nremoved=versions/a\nremoved=runtime/b\nnoise\n";
    expect(keyValues(stdout).get("changed")).toBe("1");
    expect(
      listedValues(stdout, "removed", new Set(["versions/a", "runtime/b"])),
    ).toEqual(["versions/a", "runtime/b"]);
  });

  it("lists only the values a step was asked to print", () => {
    const stdout = `removed=versions/a\nremoved=${SECRET}\nremoved=runtime/b\n`;
    expect(listedValues(stdout, "removed", new Set(["versions/a"]))).toEqual([
      "versions/a",
    ]);
  });

  it.effect("names the lock holder with 32 hexadecimal digits every time", () =>
    Effect.forEach(Array.from({ length: 500 }), () => scriptNonce).pipe(
      Effect.map((nonces) => {
        expect(nonces.every((nonce) => /^[a-f0-9]{32}$/u.test(nonce))).toBe(
          true,
        );
        expect(new Set(nonces).size).toBe(500);
      }),
    ),
  );
});

/** `ssh` as the real adapter runs it, answered by a process that exits `exitCode` printing `stderr` and `stdout`. */
const sshAnswering = (exitCode: number, stderr: string, stdout = "") =>
  sshRemoteCommand("ubuntu@vps").pipe(
    Layer.provide(
      Layer.succeed(
        Spawner.ChildProcessSpawner,
        Spawner.make(() =>
          Effect.succeed(
            Spawner.makeHandle({
              all: Stream.empty,
              exitCode: Effect.succeed(Spawner.ExitCode(exitCode)),
              exitStatus: Effect.succeed<Spawner.ExitStatus>({
                _tag: "Exited",
                code: Spawner.ExitCode(exitCode),
              }),
              getInputFd: () => Sink.drain,
              getOutputFd: () => Stream.empty,
              isRunning: Effect.succeed(false),
              kill: () => Effect.void,
              pid: Spawner.ProcessId(1),
              stderr: Stream.make(new TextEncoder().encode(stderr)),
              stdin: Sink.drain,
              stdout: Stream.make(new TextEncoder().encode(stdout)),
              unref: Effect.succeed(Effect.void),
            }),
          ),
        ),
      ),
    ),
  );

const failureOf = (exitCode: number, stderr: string) =>
  runStep("Probe", "true").pipe(
    Effect.flip,
    Effect.provide(sshAnswering(exitCode, stderr)),
  );

const SECRET = "token=sk-live-SECRET123 /home/maia/.ssh/id_ed25519_private";

describe("a step that ssh could not run", () => {
  it.effect(
    "tells the operator to add an untrusted host key with the destination ssh was given",
    () =>
      failureOf(
        255,
        "No ED25519 host key is known for vps and you have requested strict checking.\nHost key verification failed.\n",
      ).pipe(
        Effect.map((error) => {
          expect(error.message).toContain(
            "Probe failed on ssh:ubuntu@vps (exit 255).",
          );
          expect(error.message).toContain(
            'Verify its fingerprint, add it with "ssh ubuntu@vps", then retry.',
          );
          expect(error.message).not.toContain("ssh ssh:");
          expect(error.detail).toBeUndefined();
        }),
      ),
  );

  it.effect(
    "names a known failure in fixed words and shows nothing ssh printed",
    () =>
      failureOf(
        255,
        `debug1: ${SECRET}\nssh: connect to host vps port 22: Connection refused\n`,
      ).pipe(
        Effect.map((error) => {
          expect(error.message).toContain("The host refused the connection.");
          expect(error.message).not.toMatch(/host key/iu);
          expect(JSON.stringify(error)).not.toMatch(
            /SECRET123|\/home\/maia|token=/u,
          );
          expect(error.detail).toBeUndefined();
        }),
      ),
  );

  it.effect("shows nothing ssh printed when it does not know the failure", () =>
    failureOf(255, `kex_exchange_identification: ${SECRET}\n`).pipe(
      Effect.map((error) => {
        expect(error.message).toContain("connect with ssh to see why");
        expect(JSON.stringify(error)).not.toMatch(
          /SECRET123|\/home\/maia|token=|kex/u,
        );
      }),
    ),
  );
});

const LINE = REMOTE_DIAGNOSTIC_PREFIX;

const UNEXPLAINED_65 =
  "Probe failed on ssh:ubuntu@vps (exit 65). The remote command failed; its own output is not shown.";

describe("a step that failed on the host", () => {
  it.effect(
    "words a refusal in Maia's own sentence for the ID the script wrote",
    () =>
      failureOf(
        REMOTE_REFUSAL_EXIT,
        `${SECRET}\nsystemctl: ${SECRET}\n${LINE}systemdReloadFailed\ntail ${SECRET}\n`,
      ).pipe(
        Effect.map((error) => {
          expect(error.message).toBe(
            "Probe failed on ssh:ubuntu@vps (exit 65).",
          );
          expect(error.detail).toBe("systemd could not reload its units.");
          expect(JSON.stringify(error)).not.toMatch(
            /SECRET123|\/home\/maia|token=/u,
          );
        }),
      ),
  );

  it.effect("drops a prefixed line whose text is not a known ID", () =>
    Effect.forEach(
      [
        SECRET,
        "sk-live-secret",
        "systemdReloadFailed token=abc",
        "1: systemctl: not found",
        "__proto__",
        "constructor",
        "toString",
        "",
      ],
      (text) =>
        failureOf(REMOTE_REFUSAL_EXIT, `${LINE}${text}\n`).pipe(
          Effect.map((error) => {
            expect(error.message).toBe(UNEXPLAINED_65);
            expect(error.detail).toBeUndefined();
            expect(JSON.stringify(error)).not.toMatch(
              /SECRET123|sk-live-secret|token=|Object|native/u,
            );
          }),
        ),
    ),
  );

  it.effect(
    "takes the script's own refusal, the last ID, over an earlier forged one",
    () =>
      failureOf(
        REMOTE_REFUSAL_EXIT,
        `${LINE}lockHeld\n${LINE}systemdReloadFailed\n`,
      ).pipe(
        Effect.map((error) => {
          expect(error.detail).toBe("systemd could not reload its units.");
        }),
      ),
  );

  it.effect(
    "shows nothing when the last prefixed line is not an ID, since the script's own comes last",
    () =>
      failureOf(
        REMOTE_REFUSAL_EXIT,
        `${LINE}systemdReloadFailed\n${LINE}${SECRET}\n`,
      ).pipe(
        Effect.map((error) => {
          expect(error.detail).toBeUndefined();
          expect(error.message).toBe(UNEXPLAINED_65);
        }),
      ),
  );

  it.effect(
    "shows nothing a command printed when the script wrote no line of its own",
    () =>
      failureOf(
        1,
        `Failed to restart: ${SECRET}\nHost key verification failed\n`,
      ).pipe(
        Effect.map((error) => {
          expect(error.message).toBe(
            "Probe failed on ssh:ubuntu@vps (exit 1). The remote command failed; its own output is not shown.",
          );
          expect(error.detail).toBeUndefined();
          expect(JSON.stringify(error)).not.toMatch(
            /SECRET123|\/home\/maia|token=|host key/iu,
          );
        }),
      ),
  );

  it.effect("trusts a Maia line only from a script that refused", () =>
    failureOf(1, `${LINE}systemdReloadFailed\n`).pipe(
      Effect.map((error) => {
        expect(error.detail).toBeUndefined();
        expect(error.message).toContain("its own output is not shown");
      }),
    ),
  );
});

/** The bootstrap shell is itself named `maia-remote`, so its own errors carry the prefix. */
describe("a step that failed in the real shell", () => {
  let home: TestHome;

  beforeAll(async () => {
    home = await makeTestHome({ fakeSystemctl: false });
  });

  afterAll(async () => {
    await removeTestHome(home);
  });

  const failing = (script: string) =>
    runStep("Probe", script).pipe(
      Effect.flip,
      Effect.provide(localHostLayer(home)),
    );

  const UNEXPLAINED_LOCAL =
    "Probe failed on local (exit 65). The remote command failed; its own output is not shown.";

  it.live(
    "drops the error the shell wrote for a command that is not installed",
    () =>
      failing("command-that-is-not-installed || exit 65").pipe(
        Effect.map((error) => {
          expect(error.detail).toBeUndefined();
          expect(error.message).toBe(UNEXPLAINED_LOCAL);
          expect(JSON.stringify(error)).not.toContain("not-installed");
        }),
      ),
  );

  it.live(
    "drops a prefixed secret a command printed before the script refused",
    () =>
      failing(`printf '${LINE}%s\\n' '${SECRET}' >&2; exit 65`).pipe(
        Effect.map((error) => {
          expect(error.detail).toBeUndefined();
          expect(error.message).toBe(UNEXPLAINED_LOCAL);
          expect(JSON.stringify(error)).not.toMatch(
            /SECRET123|\/home\/maia|token=/u,
          );
        }),
      ),
  );

  it.live("words the refusal the script's own fail wrote", () =>
    failing(
      `printf '${LINE}%s\\n' '${SECRET}' >&2; fail() { printf '${LINE}%s\\n' "$1" >&2; exit 65; }; fail symbolicLink`,
    ).pipe(
      Effect.map((error) => {
        expect(error.detail).toBe(
          "A path Maia manages is a symbolic link; Maia never follows one.",
        );
        expect(JSON.stringify(error)).not.toMatch(/SECRET123|token=/u);
      }),
    ),
  );
});

describe("readiness over the bridge", () => {
  let home: TestHome;
  let nodeRoot: TemporaryDirectory;
  let nodeScope: Scope.Closeable;

  beforeAll(async () => {
    home = await makeTestHome();
    nodeRoot = makeNodeRoot();
    nodeScope = await Effect.runPromise(Scope.make());
    await Effect.runPromise(
      startBridgeTestNode(nodeRoot.path).pipe(
        Scope.provide(nodeScope),
        Effect.provide(platformLayer),
      ),
    );
  }, 30_000);

  afterAll(async () => {
    await Effect.runPromise(Scope.close(nodeScope, Exit.void));
    nodeRoot.remove();
    await removeTestHome(home);
  });

  /** The launcher an install writes, here pointing at the test-mode Node. */
  const writeLauncher = async (path: string, before = "") => {
    const environment = Object.entries(nodeTestEnvironment(nodeRoot.path))
      .map(([name, value]) => `export ${name}='${value}'`)
      .join("\n");
    await mkdir(dirname(path), { recursive: true });
    await writeFile(
      path,
      `#!/bin/sh\n${before}${environment}\nexec '${process.execPath}' '${NODE_BIN}' bridge --profile ${BRIDGE_TEST_PROFILE}\n`,
    );
    await chmod(path, 0o700);
  };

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

  it.live(
    "reads a stopped and a running unit, and refuses a unit whose state systemd did not report",
    () =>
      Effect.gen(function* () {
        const unit = "maia-node-dev-test.service";
        const check = (state: string) =>
          unitIsActive(unit).pipe(
            Effect.provide(
              localHostLayer({
                ...home,
                environment: {
                  ...home.environment,
                  ["MAIA_FAKE_ACTIVE_STATE"]: state,
                },
              }),
            ),
          );
        expect(yield* check("active")).toBe(true);
        expect(yield* check("inactive")).toBe(false);
        const error = yield* Effect.flip(check("unknown"));
        expect(error.message).toContain("did not report whether");
      }),
    30_000,
  );

  it.live(
    "fails the service-state step when systemctl show fails",
    () =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(
          unitIsActive("maia-node-dev-test.service").pipe(
            Effect.provide(
              localHostLayer({
                ...home,
                environment: {
                  ...home.environment,
                  ["MAIA_FAKE_FAIL"]: "show",
                },
              }),
            ),
          ),
        );
        expect(error.code).toBe("step_failed");
        expect(error.message).not.toContain("did not report whether");
      }),
    30_000,
  );

  it.live(
    "lists the Node's Sessions over the bridge and fails an update that lost one",
    () =>
      Effect.gen(function* () {
        const launcher = join(home.home, "sessions-launcher");
        yield* Effect.promise(() => writeLauncher(launcher));
        const listed = yield* readSessionStates(launcher).pipe(
          Effect.provide(localHostLayer(home)),
        );
        expect(listed.size).toBe(0);
        yield* awaitSessionsBack(launcher, []).pipe(
          Effect.provide(localHostLayer(home)),
        );
        const lost = yield* awaitSessionsBack(launcher, ["ses_gone"]).pipe(
          Effect.flip,
          Effect.provide(localHostLayer(home)),
        );
        expect(lost).toMatchObject({ code: "not_ready" });
        expect(lost.message).toContain("ses_gone is no longer alive");
      }),
    30_000,
  );

  it.live(
    "keeps asking after the bridge answers that no Node is ready yet",
    () =>
      Effect.gen(function* () {
        const launcher = join(home.home, "restarting-launcher");
        const flag = join(home.home, "restarting-answered");
        const frame = JSON.stringify({
          message: "no Node",
          protocol: "maia.node.stdio/v1",
          reason: "node_unavailable",
          type: "unavailable",
        });
        yield* Effect.promise(() =>
          writeLauncher(
            launcher,
            `if [ ! -e '${flag}' ]; then : > '${flag}'; printf '%s\\n' '${frame}'; exit 0; fi\n`,
          ),
        );
        const error = yield* awaitSessionsBack(launcher, ["ses_gone"]).pipe(
          Effect.flip,
          Effect.provide(localHostLayer(home)),
        );
        expect(existsSync(flag)).toBe(true);
        expect(error.message).toContain("ses_gone is no longer alive");
        expect(error.message).not.toContain("node_unavailable");
      }),
    30_000,
  );

  it.live(
    "rolls back to the old release when the Session check loses a Session",
    () =>
      Effect.gen(function* () {
        const launcher = join(home.home, "rollback-launcher");
        yield* Effect.promise(() => writeLauncher(launcher));
        let rollbacks = 0;
        const error = yield* recoverByRollback(
          awaitSessionsBack(launcher, ["ses_gone"]),
          Effect.sync(() => {
            rollbacks += 1;
            return { to: "0.1.0-old" };
          }),
          { from: "0.2.0-new", to: "0.1.0-old" },
        ).pipe(Effect.flip, Effect.provide(localHostLayer(home)));
        expect(rollbacks).toBe(1);
        expect(error.code).toBe("rolled_back");
        expect(error.message).toContain("0.1.0-old");
        expect(error.detail).toContain("ses_gone is no longer alive");
      }),
    30_000,
  );
});

const waitWith = (read: () => ReturnType<typeof readSessionStates>) =>
  awaitSessionsBack("unused", ["ses_a"], read).pipe(
    Effect.provide(sshAnswering(0, "")),
    Effect.forkChild,
  );

const listFailing = (failure: MaiaClientError) => {
  let asked = 0;
  return {
    asked: () => asked,
    read: () =>
      readPages(
        () =>
          Effect.suspend(() => {
            asked += 1;
            return Effect.fail(failure);
          }),
        { page: 0, states: new Map<string, string>() },
      ),
  };
};

describe("waiting for the Sessions after a restart", () => {
  const unanswered = new RemoteInstallError({
    code: "not_ready",
    message: "The Node did not list its Sessions.",
  });
  it.effect("keeps asking while the Node does not list its Sessions", () =>
    Effect.gen(function* () {
      let asked = 0;
      const fiber = yield* waitWith(() =>
        Effect.suspend(() => {
          asked += 1;
          return asked < 3
            ? Effect.fail(unanswered)
            : Effect.succeed(new Map([["ses_a", "idle"]]));
        }),
      );
      yield* TestClock.adjust("4 seconds");
      yield* Fiber.join(fiber);
      expect(asked).toBe(3);
    }),
  );

  it.effect("names the last reason when the list never answers", () =>
    Effect.gen(function* () {
      const fiber = yield* waitWith(() => Effect.fail(unanswered));
      yield* TestClock.adjust("121 seconds");
      const error = yield* Effect.flip(Fiber.join(fiber));
      expect(error.code).toBe("not_ready");
      expect(error.message).toContain(
        "did not recover within the deadline. Last check: The Node did not list its Sessions.",
      );
    }),
  );

  it.effect(
    "fails at once, with its cause, when the Node refuses the list",
    () =>
      Effect.gen(function* () {
        const failing = listFailing(
          new MaiaClientError("remote_error", "The request is not allowed.", {
            remoteError: {
              code: "command_not_implemented",
              message: "The request is not allowed.",
              retryable: false,
            },
          }),
        );
        const fiber = yield* waitWith(failing.read);
        const error = yield* Effect.flip(Fiber.join(fiber));
        expect(failing.asked()).toBe(1);
        expect(error.code).toBe("step_failed");
        expect(error.message).toContain(
          "remote_error: The request is not allowed.",
        );
      }),
  );

  it.effect("keeps asking after an unknown outcome until the deadline", () =>
    Effect.gen(function* () {
      const failing = listFailing(
        new MaiaClientError(
          "outcome_unknown",
          "The bridged request outcome is unknown.",
        ),
      );
      const fiber = yield* waitWith(failing.read);
      yield* TestClock.adjust("5 seconds");
      expect(failing.asked()).toBeGreaterThan(1);
      yield* TestClock.adjust("121 seconds");
      const error = yield* Effect.flip(Fiber.join(fiber));
      expect(error.message).toContain("outcome_unknown");
    }),
  );

  it.effect("reads a lost Session once and does not wait for it", () =>
    Effect.gen(function* () {
      let asked = 0;
      const fiber = yield* waitWith(() =>
        Effect.suspend(() => {
          asked += 1;
          return Effect.succeed(new Map<string, string>());
        }),
      );
      yield* TestClock.adjust("121 seconds");
      const error = yield* Effect.flip(Fiber.join(fiber));
      expect(asked).toBe(1);
      expect(error.message).toContain("ses_a is no longer alive");
    }),
  );

  it.effect("fails at once when the list itself is refused", () =>
    Effect.gen(function* () {
      const refused = new RemoteInstallError({
        code: "step_failed",
        message: "Too many live Sessions to check.",
      });
      const fiber = yield* waitWith(() => Effect.fail(refused));
      const error = yield* Effect.flip(Fiber.join(fiber));
      expect(error.code).toBe("step_failed");
    }),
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
