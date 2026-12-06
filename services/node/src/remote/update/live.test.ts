import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { layer } from "@effect/vitest";
import {
  ConfigProvider,
  Duration,
  Effect,
  FileSystem,
  Layer,
  Logger,
  Option,
  Ref,
} from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { serviceWorld } from "../../testing/user-service.js";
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
  pauseUpdates,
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

import { nodeProfile } from "./config.js";
import { contractAnswer } from "./contract.js";
import { readCheck, requestRollback } from "./control.js";
import {
  forwardOnly,
  installedVersionOf,
  installForUpdate,
  liveOperations,
  NodeInstaller,
  withDrain,
} from "./live.js";
import { selectedOnMac } from "./macos/index.js";
import { runUpdate } from "./run.js";
import { readState, stateKey } from "./state.js";
import {
  CRASHED_PROFILE,
  schemaVersionOf,
  updateIntoCrashLoop,
} from "./testing/crashed-node.js";
import { MAC_FROM, MAC_TO, macWorld } from "./testing/mac-node.js";

let stage: string;

beforeEach(async () => {
  stage = await mkdtemp(join(tmpdir(), "maia-live-"));
});

afterEach(async () => {
  await rm(stage, { force: true, recursive: true });
});

/** The Linux operations, whatever machine runs the test, with a pause flag no test sets. */
const LINUX = {
  pauseFiles: [join(tmpdir(), "maia-live-unpaused", "update-paused")],
  platform: "linux",
} as const;
const node = { local: true, name: "a" } as const;

/** The config file the operations come from; the web step alone reads it, and these tests run no web step. */
const CONFIG_FILE = "/unused/updater.json";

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
        const operations = yield* liveOperations(
          {
            channel: "canary",
            nodes: [{ local: true, name: "a" }],
          },
          CONFIG_FILE,
          LINUX,
        );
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
        const operations = yield* liveOperations(
          {
            channel: "canary",
            nodes: [node],
          },
          CONFIG_FILE,
          LINUX,
        );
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
        const operations = yield* liveOperations(
          {
            channel: "canary",
            nodes: [node],
          },
          CONFIG_FILE,
          LINUX,
        );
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
          const operations = yield* liveOperations(
            {
              channel: "canary",
              nodes: [crashed],
            },
            CONFIG_FILE,
            LINUX,
          );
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

const TARGET = "1.0.0-canary.9";
/** The layout the running release rendered at its own install: the Node's unit alone. */
const SINGLE_UNIT = Object.fromEntries([["maia-node.service", "node unit\n"]]);
/** The layout the release the update installs renders: the Node's unit beside a helper unit. */
const WITH_HELPER = Object.fromEntries([
  ["maia-helpers.service", "helper unit\n"],
  ["maia-node.service", "node unit after the helper unit\n"],
]);

const writeUnits = async (
  at: string,
  units: Readonly<Record<string, string>>,
): Promise<void> => {
  await mkdir(join(at, "units"), { recursive: true });
  await Promise.all(
    Object.entries(units).map(([name, text]) =>
      writeFile(join(at, "units", name), text),
    ),
  );
};

/** A staged release whose `maia-node.mjs` runs `body` with the call's arguments in `args` and the host's root in `root`. */
const launcher = (body: string) => `import { writeFileSync } from "node:fs";
import { join } from "node:path";
const args = process.argv.slice(2);
const root = args[args.indexOf("--root") + 1];
const line = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
${body}
`;

describe("an update hands the install to the release it installs", () => {
  let root: string;

  beforeEach(async () => {
    root = join(stage, "host");
    await writeUnits(root, SINGLE_UNIT);
  });

  const unitsOnHost = async () => {
    const listed = await readdir(join(root, "units"));
    const names = listed.toSorted();
    const texts = await Promise.all(
      names.map((name) => readFile(join(root, "units", name), "utf8")),
    );
    return Object.fromEntries(names.map((name, index) => [name, texts[index]]));
  };

  /** The running release's own installer, which renders the single-unit layout. */
  const runningInstaller: typeof installRemoteNode = () =>
    Effect.promise(() => writeUnits(root, SINGLE_UNIT)).pipe(
      Effect.andThen(Effect.die("the running release installed")),
    );

  const RENDERS_WITH_HELPER = launcher(`line({ contract: 1 });
process.stderr.write("2026-11-25T10:00:00.000Z step=swap state=start\\n");
writeFileSync(
  join(root, "call.json"),
  JSON.stringify({ args, cache: process.env.NODE_DISABLE_COMPILE_CACHE ?? "on" }),
);
for (const [name, text] of Object.entries(${JSON.stringify(WITH_HELPER)})) {
  writeFileSync(join(root, "units", name), text);
}
line(${JSON.stringify({ ok: true, result: { command: "remote.install", pid: 7, ...contractAnswer(2, "target-1") } })});`);

  /** An answer of an install that went through, as the installer writes it. */
  const ANSWERED = `line(${JSON.stringify({ ok: true, result: { command: "remote.install", ...contractAnswer(0, "target-1") } })});`;

  const update = async (body: string, runtime?: string) => {
    const logged: string[] = [];
    const manifest = await writeReleaseStage(stage, TARGET, body);
    const target = {
      local: true,
      name: "a",
      root,
      ...(runtime === undefined ? {} : { runtime: join(stage, runtime) }),
    } as const;
    const outcome = await Effect.runPromise(
      Effect.gen(function* () {
        const operations = yield* liveOperations(
          {
            channel: "canary",
            nodes: [target],
          },
          CONFIG_FILE,
          LINUX,
        );
        return yield* operations.install(target, {
          idleWait: Duration.minutes(7),
          manifest,
          restartBusy: true,
          version: TARGET,
        });
      }).pipe(
        Effect.match({
          onFailure: ({ code, detail, message, remedy }) => ({
            code,
            detail,
            message,
            remedy,
          }),
          onSuccess: (installed) => installed,
        }),
        Effect.catchDefect((defect) => Effect.succeed({ defect })),
        Effect.provideService(NodeInstaller, runningInstaller),
        Effect.provide(
          Logger.layer([
            Logger.make(({ message }) => {
              logged.push([message].flat().map(String).join(" "));
            }),
          ]),
        ),
        Effect.provide(platformLayer),
      ),
    );
    return { logged, manifest, outcome };
  };

  it("leaves on the host the unit layout the installed release renders, not the running one's", async () => {
    const { logged, manifest, outcome } = await update(RENDERS_WITH_HELPER);

    expect(await unitsOnHost()).toStrictEqual(WITH_HELPER);
    expect(outcome).toStrictEqual({ busySessions: 2, instanceId: "target-1" });
    expect(logged).toContain("step=swap state=start");
    const call: unknown = JSON.parse(
      await readFile(join(root, "call.json"), "utf8"),
    );
    expect(call).toHaveProperty("cache", "1");
    expect(call).toHaveProperty("args", [
      "remote",
      "install",
      "--local",
      "--release",
      manifest,
      "--node-runtime",
      process.execPath,
      "--root",
      root,
      "--profile",
      nodeProfile({ local: true, name: "a" }),
      "--keep",
      "3",
      "--contract",
      "1",
      "--idle-wait",
      "7",
      "--restart-busy",
    ]);
  });

  it.each([
    ["it exits 0 without an answer", `line({ contract: 1 });`],
    [
      "the answer line is not JSON",
      `line({ contract: 1 });
process.stdout.write("not an answer\\n");`,
    ],
    [
      "a success names no process",
      `line({ contract: 1 });
line({ ok: true, result: { command: "remote.install", contract: 1 } });`,
    ],
    [
      "a failure carries a code outside the list",
      `line({ contract: 1 });
line({ error: { code: "made_up", message: "m" }, ok: false });`,
    ],
    [
      "it prints more than 1 MiB",
      `line({ contract: 1 });
process.stdout.write("x".repeat(2 * 1024 * 1024));`,
    ],
    [
      "a signal kills it",
      `line({ contract: 1 });
process.kill(process.pid, "SIGKILL");`,
    ],
    [
      "it prints two answer lines",
      `line({ contract: 1 });
ANSWERED
ANSWERED`,
    ],
    [
      "a success ends with exit code 1",
      `line({ contract: 1 });
ANSWERED
process.exitCode = 1;`,
    ],
  ])(
    "keeps the attempt open when %s after the contract line",
    async (_name, body) => {
      const { outcome } = await update(
        launcher(body.replaceAll("ANSWERED", ANSWERED)),
      );
      expect(outcome).toMatchObject({ code: "step_failed" });
    },
  );

  it.each([
    {
      body: `process.stderr.write("maia-node: Too many or too long arguments.\\n");
process.exitCode = 64;`,
      detail: "maia-node: Too many or too long arguments.",
      name: "a release from before the install contract refuses the call",
    },
    {
      body: `line({ contract: 2 });
line({ ok: true, result: { command: "remote.install", contract: 2, instanceId: "target-1" } });`,
      detail: undefined,
      name: "the installer answers in another contract",
    },
  ])(
    "fails before a unit changes and keeps the running release when $name",
    async ({ body, detail }) => {
      const { outcome } = await update(launcher(body));

      expect(await unitsOnHost()).toStrictEqual(SINGLE_UNIT);
      expect(outcome).toStrictEqual({
        code: "artifacts_invalid",
        detail,
        message: `The installer of ${TARGET} does not answer in install contract 1; nothing was changed and the running release stays.`,
        remedy: undefined,
      });
    },
  );

  it("fails before a unit changes when the target's installer cannot start", async () => {
    const { outcome } = await update(
      RENDERS_WITH_HELPER,
      "maia-process-host-linux-x64",
    );

    expect(await unitsOnHost()).toStrictEqual(SINGLE_UNIT);
    expect(outcome).toMatchObject({ code: "artifacts_invalid" });
    expect(JSON.stringify(outcome)).toContain(
      `Could not start the installer of ${TARGET} with ${join(stage, "maia-process-host-linux-x64")}, which must also run on this machine`,
    );
  });

  it.each([
    {
      body: `line({ contract: 1 });
line({ error: { code: "rolled_back", message: "The update rolled back." }, ok: false, remedy: "Look at the Node." });
process.exitCode = 75;`,
      expected: {
        code: "rolled_back",
        detail: undefined,
        message: "The update rolled back.",
        remedy: "Look at the Node.",
      },
      name: "hands on the failure the installer answers",
    },
    {
      body: `line({ contract: 1 });
line({ blockers: [{ code: "linger_disabled", message: "Lingering is off for the remote user.", remedy: "An administrator runs: sudo loginctl enable-linger 1001" }, { code: "a_later_code", message: "A later release checks this.\\u001b[2J" }], error: { code: "blocked", message: "--local cannot run a contained Maia Node." }, ok: false });
process.exitCode = 69;`,
      expected: {
        code: "blocked",
        detail:
          "linger_disabled: Lingering is off for the remote user. An administrator runs: sudo loginctl enable-linger 1001; a_later_code: A later release checks this.?[2J",
        message: "--local cannot run a contained Maia Node.",
        remedy: undefined,
      },
      name: "names each blocker of a host the installer refuses, with its remedy, and one this release does not know",
    },
    {
      body: `line({ contract: 1 });
process.stderr.write("2026-11-25T10:00:00.000Z step=swap state=start\\n");
process.exitCode = 1;`,
      expected: {
        code: "step_failed",
        detail: "step=swap state=start",
        message: `The installer of ${TARGET} ended (exit 1) without one answer in install contract 1; check the Node before the next update.`,
        remedy: undefined,
      },
      name: "keeps the attempt when the installer stops part way",
    },
  ])("$name", async ({ body, expected }) => {
    const { outcome } = await update(launcher(body));
    expect(outcome).toStrictEqual(expected);
  });
});

const MAC_LABEL = "gui/501/dev.maia.node.default";

/** The updater's files in a folder of their own: its pause flag and state. */
const filesIn = (base: string) => ({
  pause: join(base, "updater", "update-paused"),
  state: join(base, "updater", "update-state.json"),
});

/** One run on a Mac whose `release update` fails as `options` says, and the state it leaves. */
const failedTick = (options: Parameters<typeof macWorld>[0]) =>
  Effect.gen(function* () {
    const mac = yield* macWorld(options);
    const files = filesIn(mac.node.userHome);
    const tick = runUpdate({
      config: { nodes: [mac.updaterNode] },
      operations: mac.operations(files.pause),
      stateFile: files.state,
    });
    const report = yield* tick;
    const state = yield* readState(files.state);
    return {
      mac,
      record: state.nodes[stateKey(mac.updaterNode)],
      report,
      tick,
    };
  });

layer(NodeFileSystem.layer)("the updater's runs on macOS", (it) => {
  it.effect(
    "sends a local Node on macOS to its Maia home's selection, not to the Linux install",
    () =>
      Effect.gen(function* () {
        const { request } = yield* serviceWorld();
        const node = {
          local: true,
          name: "mac",
          profile: request.profile,
          root: request.layout.root,
        } as const;
        const operations = yield* liveOperations(
          { nodes: [node] },
          CONFIG_FILE,
          {
            ...LINUX,
            platform: "darwin",
          },
        );
        const version = yield* operations
          .installedVersion(node)
          .pipe(Effect.provide(platformLayer));
        expect(version).toBe(MAC_FROM);
      }),
  );

  describe("a run", () => {
    it.effect(
      "records the macOS Node under its local identity and profile, so check and a rollback request find it",
      () =>
        Effect.gen(function* () {
          const mac = yield* macWorld();
          const files = filesIn(mac.node.userHome);
          const report = yield* runUpdate({
            config: { nodes: [mac.updaterNode] },
            operations: mac.operations(files.pause),
            stateFile: files.state,
          });
          expect(report.nodes).toEqual([{ name: "mac", outcome: "updated" }]);
          const state = yield* readState(files.state);
          expect(Object.keys(state.nodes)).toEqual([
            `mac|local|${mac.node.layout.root}|default`,
          ]);
          expect(state.nodes[stateKey(mac.updaterNode)]).toMatchObject({
            version: MAC_TO,
            watch: MAC_TO,
          });
          const check = yield* readCheck(files, "default");
          expect(check.node).toBe("mac");
          yield* requestRollback(files, "mac", MAC_TO);
        }),
    );

    it.effect(
      "carries out a confirmed rollback once: release use previous between a launchd stop and start",
      () =>
        Effect.gen(function* () {
          const mac = yield* macWorld();
          const files = filesIn(mac.node.userHome);
          const tick = runUpdate({
            config: { nodes: [mac.updaterNode] },
            operations: mac.operations(files.pause),
            stateFile: files.state,
          });
          yield* tick;
          yield* requestRollback(files, "mac", MAC_TO);
          mac.steps.length = 0;
          const report = yield* tick;
          expect(report.nodes).toEqual([
            {
              detail: `Rolled back ${MAC_TO} to ${MAC_FROM} on request.`,
              name: "mac",
              outcome: "held",
            },
          ]);
          expect(mac.steps).toEqual([
            `launchctl bootout ${MAC_LABEL}`,
            "maia-node release use previous --profile default --yes",
            `launchctl enable ${MAC_LABEL}`,
            `launchctl bootstrap gui/501 ${mac.node.userHome}/Library/LaunchAgents/dev.maia.node.default.plist`,
          ]);
          const state = yield* readState(files.state);
          expect(state.nodes[stateKey(mac.updaterNode)]).toMatchObject({
            failed: MAC_TO,
            version: MAC_FROM,
          });
          expect(
            state.nodes[stateKey(mac.updaterNode)]?.rollback,
          ).toBeUndefined();
          mac.steps.length = 0;
          yield* tick;
          expect(mac.steps).toEqual([]);
        }),
    );

    it.effect(
      "rolls a Node that crashes 3 times in 10 min after its update back through launchd and holds the release",
      () =>
        Effect.gen(function* () {
          const mac = yield* macWorld();
          const files = filesIn(mac.node.userHome);
          const tick = runUpdate({
            config: { nodes: [mac.updaterNode] },
            operations: mac.operations(files.pause),
            stateFile: files.state,
          });
          yield* tick;
          const fileSystem = yield* FileSystem.FileSystem;
          const { mtime } = yield* fileSystem.stat(mac.node.layout.pointer);
          const switched = Option.getOrThrow(mtime).getTime();
          mac.unclean.push(
            switched + 1000,
            switched + 61_000,
            switched + 121_000,
          );
          mac.steps.length = 0;
          const report = yield* tick;
          expect(report.nodes).toEqual([
            {
              detail: `Rolled back ${MAC_TO} to ${MAC_FROM} after 3 crashes in 10 min.`,
              name: "mac",
              outcome: "failed",
            },
          ]);
          expect(mac.steps).toEqual([
            `launchctl bootout ${MAC_LABEL}`,
            "maia-node release use previous --profile default --yes",
            `launchctl enable ${MAC_LABEL}`,
            `launchctl bootstrap gui/501 ${mac.node.userHome}/Library/LaunchAgents/dev.maia.node.default.plist`,
          ]);
          const state = yield* readState(files.state);
          expect(state.nodes[stateKey(mac.updaterNode)]?.failed).toBe(MAC_TO);
          expect(yield* mac.onMac(selectedOnMac(mac.node))).toBe(MAC_FROM);
          mac.steps.length = 0;
          yield* tick;
          expect(mac.steps).toEqual([]);
        }),
    );

    it.effect("keeps a Node that crashed twice after its update", () =>
      Effect.gen(function* () {
        const mac = yield* macWorld();
        const files = filesIn(mac.node.userHome);
        const tick = runUpdate({
          config: { nodes: [mac.updaterNode] },
          operations: mac.operations(files.pause),
          stateFile: files.state,
        });
        yield* tick;
        const fileSystem = yield* FileSystem.FileSystem;
        const { mtime } = yield* fileSystem.stat(mac.node.layout.pointer);
        const switched = Option.getOrThrow(mtime).getTime();
        mac.unclean.push(switched + 1000, switched + 61_000);
        mac.steps.length = 0;
        yield* tick;
        expect(mac.steps).toEqual([]);
      }),
    );

    it.effect("installs nothing while updates are paused", () =>
      Effect.gen(function* () {
        const mac = yield* macWorld();
        const files = filesIn(mac.node.userHome);
        yield* pauseUpdates(files.pause, "demo freeze");
        const report = yield* runUpdate({
          config: { nodes: [mac.updaterNode] },
          operations: mac.operations(files.pause),
          stateFile: files.state,
        });
        expect(report).toEqual({ nodes: [], paused: true });
        expect(mac.steps).toEqual([]);
      }),
    );

    it.effect(
      "holds a release that migrates the profile's data before it drains or stops the Node, and says why in the report and the record",
      () =>
        Effect.gen(function* () {
          const { mac, record, report, tick } = yield* failedTick({
            refuseUpdate: "always",
          });
          expect(mac.steps).toEqual([
            `maia-node release install ${MAC_TO}`,
            `maia-node release update ${MAC_TO} --profile default --dry-run`,
          ]);
          const [node] = report.nodes;
          expect(node).toMatchObject({ name: "mac", outcome: "held" });
          expect(node?.detail).toContain(
            `${MAC_TO} would migrate the data of profile default`,
          );
          expect(node?.detail).toContain(
            `The Node was not stopped and keeps running ${MAC_FROM}`,
          );
          expect(record).toMatchObject({
            failed: MAC_TO,
            held: { reason: node?.detail, version: MAC_TO },
          });
          expect(yield* mac.onMac(selectedOnMac(mac.node))).toBe(MAC_FROM);
          mac.steps.length = 0;
          const again = yield* tick;
          expect(mac.steps).toEqual([]);
          expect(again.nodes).toMatchObject([
            { detail: node?.detail, name: "mac", outcome: "held" },
          ]);
        }),
    );

    it.effect(
      "still holds a release whose update refuses it as migrating after the preview passed, so the next run does not try it again",
      () =>
        Effect.gen(function* () {
          const { mac, record, report, tick } = yield* failedTick({
            refuseUpdate: "confirmed",
          });
          expect(report.nodes).toMatchObject([
            { name: "mac", outcome: "failed" },
          ]);
          expect(record).toMatchObject({ failed: MAC_TO });
          expect(record?.held).toBeUndefined();
          mac.steps.length = 0;
          yield* tick;
          expect(mac.steps).toEqual([]);
        }),
    );

    it.effect(
      "takes the selection back and records no rollback after an update that failed for another reason",
      () =>
        Effect.gen(function* () {
          const { mac, record, report } = yield* failedTick({
            fail: "updateAfterSwitch",
          });
          expect(report.nodes).toMatchObject([
            { name: "mac", outcome: "failed" },
          ]);
          expect(record?.failed).toBeUndefined();
          expect(mac.steps).toContain(
            "maia-node release use previous --profile default --yes",
          );
        }),
    );
  });
});
