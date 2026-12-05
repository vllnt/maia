import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { it } from "@effect/vitest";
import {
  ConfigProvider,
  Duration,
  Effect,
  Layer,
  Schedule,
  Semaphore,
} from "effect";
import { afterAll, beforeAll, describe, expect, vi } from "vitest";

import { installedReleaseManifest } from "../../release/index.js";
import { openPortLeaseDatabase } from "../../testing/port-lease-database.js";
import { CANARY_2, NIGHTLY_1, seeded } from "../../testing/release-fixture.js";
import { localRemoteCommand, RemoteCommand } from "../command/index.js";
import {
  parseRemoteCommandLine,
  remotePlatformLayer,
  runRemoteCommandLine,
} from "../index.js";
import {
  NodeDrain,
  NodeHealth,
  type ReadyReport,
  type ReleaseDefault,
} from "../install/index.js";
import { VPS_PROBE_OUTPUT } from "../testing/facts.js";
import {
  makeTestHome,
  platformLayer,
  removeTestHome,
  type TestHome,
} from "../testing/host.js";
import { SOURCE_BUILD, writeReleaseStage } from "../testing/release.js";

import { executeRemoteNodeRequest } from "./application.js";
import type { RemoteNodeRequest } from "./contract.js";
import { makeRemoteNodeJobs } from "./jobs.js";
import { makeRemoteNodeStore } from "./store.js";

const LOCAL_KEYS = new Set([
  "home",
  "root",
  "root_state",
  "versions",
  "runtimes",
  "unit_file",
]);

let home: TestHome;
let release: string;
beforeAll(async () => {
  home = await makeTestHome();
  const stage = join(home.home, "stage");
  await mkdir(stage);
  release = await writeReleaseStage(stage);
});
afterAll(async () => {
  await removeTestHome(home);
});

/** The recorded Linux host's probe answer, with this test HOME's root. */
const linuxProbe = (local: string): string => {
  const values = new Map(
    local.split("\n").map((line) => {
      const separator = line.indexOf("=");
      return [line.slice(0, separator), line.slice(separator + 1)] as const;
    }),
  );
  return VPS_PROBE_OUTPUT.split("\n")
    .map((line) => {
      const key = line.slice(0, line.indexOf("="));
      return LOCAL_KEYS.has(key) && values.has(key)
        ? `${key}=${values.get(key) ?? ""}`
        : line;
    })
    .join("\n");
};

/** The local shell as a host, its probe answering as the recorded Linux host, then `edit`. */
const hostAnswering = (edit: (stdout: string) => string) =>
  Layer.effect(
    RemoteCommand,
    Effect.gen(function* () {
      const local = yield* RemoteCommand;
      return RemoteCommand.of({
        ...local,
        run: (script, options) =>
          script.includes("p probe maia.remote-probe/v1")
            ? Effect.map(local.run(script, options), (result) => ({
                ...result,
                stdout: edit(linuxProbe(result.stdout)),
              }))
            : local.run(script, options),
      });
    }),
  );

const unchanged = (stdout: string) => stdout;

const linuxHost = hostAnswering(unchanged);

const SECRET = "sk-live-SECRET";
/** A prerelease label that fits the old version pattern but no form Maia generates. */
const LABEL = "SECRETLABEL";

/** An edit that replaces the value a probe line prints. */
const replacing = (key: string, value: string) => (stdout: string) =>
  stdout.replace(new RegExp(`^${key}=.*$`, "mu"), `${key}=${value}`);

/** An edit that adds probe lines before the answer ends. */
const printing = (lines: string) => (stdout: string) =>
  stdout.replace("end=1\n", `${lines}\nend=1\n`);

/** This test HOME as the job's HOME, so a pause flag on the real host never reaches a test. */
const testHomeConfig = () =>
  ConfigProvider.layer(
    ConfigProvider.fromEnv({ env: { ["HOME"]: home.home } }),
  );

const codeOf = (effect: Effect.Effect<unknown, { readonly code: string }>) =>
  Effect.flip(effect).pipe(
    Effect.map((error) => error.code),
    Effect.orElseSucceed(() => "succeeded"),
  );

/** The remote services of a Node whose install default is `fallback`; `hostCalls` gains each host a job reads. */
const servicesWith = (fallback: ReleaseDefault, hostCalls: string[]) =>
  Effect.gen(function* () {
    const store = makeRemoteNodeStore({
      database: openPortLeaseDatabase(),
      semaphore: yield* Semaphore.make(1),
    });
    const jobs = yield* makeRemoteNodeJobs({
      hostLayer: (host) => {
        hostCalls.push(host);
        return linuxHost.pipe(
          Layer.provide(localRemoteCommand(home.environment)),
        );
      },
      platform: platformLayer,
      release: fallback,
      store,
    });
    return { jobs, profile: "dev-test", store };
  });

type Services = Effect.Success<ReturnType<typeof servicesWith>>;

type PreviewParameters = Extract<
  RemoteNodeRequest,
  { readonly method: "node.remote.install.preview" }
>["parameters"];

const previewOf = (services: Services, parameters: PreviewParameters) =>
  executeRemoteNodeRequest(services, {
    method: "node.remote.install.preview",
    parameters,
  });

/** The preview of `parameters`, which the host and the artifacts leave ready. */
const readyPreview = (services: Services, parameters: PreviewParameters) =>
  Effect.gen(function* () {
    const preview = yield* previewOf(services, parameters);
    return preview.method === "node.remote.install.preview" &&
      preview.state === "ready"
      ? preview
      : yield* Effect.die(new Error(JSON.stringify(preview)));
  });

/** The Node's record once the job that a confirmation of `preview` starts has ended. */
const confirmed = (
  services: Services,
  parameters: PreviewParameters,
  preview: Effect.Success<ReturnType<typeof readyPreview>>,
) =>
  executeRemoteNodeRequest(services, {
    method: "node.remote.install.confirm",
    parameters: {
      ...parameters,
      inputDigest: preview.inputDigest,
      planDigest: preview.planDigest,
      proof: preview.proof,
    },
  }).pipe(
    Effect.repeat({
      schedule: Schedule.spaced(Duration.millis(100)),
      until: (result) => "node" in result && result.node.state !== "installing",
    }),
    Effect.map((settled) => ("node" in settled ? settled.node : undefined)),
  );

/** A stand-in entry point that answers `--json version` as `name` at CANARY_2, which the install's verify step reads. */
const versionAnswer = (name: "maia" | "maia-node"): string =>
  `console.log(${JSON.stringify(
    JSON.stringify({
      ok: true,
      result: { command: "version", name, version: CANARY_2 },
    }),
  )});\n`;

/** Stages CANARY_2 in `directory` with both entry points answering their version; `note` changes the bundle and its manifest alone. */
const stageAnswering = async (directory: string, note = ""): Promise<void> => {
  await writeReleaseStage(
    directory,
    CANARY_2,
    `${versionAnswer("maia-node")}${note}`,
  );
  await writeFile(join(directory, "maia.mjs"), versionAnswer("maia"));
};

/** A Node that answers ready at once: the stage's launcher is a stand-in that starts no Node. */
const READY_AT_ONCE = {
  awaitReady: () => Effect.succeed({} as ReadyReport),
  awaitSessions: () => Effect.void,
  listSessions: () => Effect.succeed(new Map<string, "idle">()),
};

describe("remote install jobs", () => {
  it.live(
    "refuse a plan that changed since its preview, write nothing and run one job per command",
    () =>
      Effect.gen(function* () {
        const runtime = join(home.home, "runtime-node");
        yield* Effect.promise(() => writeFile(runtime, "runtime A\n"));
        const hostCalls: string[] = [];
        const store = makeRemoteNodeStore({
          database: openPortLeaseDatabase(),
          semaphore: yield* Semaphore.make(1),
        });
        const jobs = yield* makeRemoteNodeJobs({
          hostLayer: (host) => {
            hostCalls.push(host);
            return linuxHost.pipe(
              Layer.provide(localRemoteCommand(home.environment)),
            );
          },
          platform: platformLayer,
          release: SOURCE_BUILD,
          store,
        });
        const services = { jobs, profile: "dev-test", store };
        const parameters = {
          commandId: "command_add_1",
          host: "local",
          keep: 3,
          name: "local",
          nodeRuntime: runtime,
          profile: "dev-test",
          release,
          root: "~/.maia",
          waitMs: 4000,
        };
        const preview = yield* executeRemoteNodeRequest(services, {
          method: "node.remote.install.preview",
          parameters,
        });
        if (preview.method !== "node.remote.install.preview")
          return yield* Effect.die(new Error("Not a preview."));
        if (preview.state !== "ready")
          return yield* Effect.die(new Error(JSON.stringify(preview)));
        yield* Effect.promise(() => writeFile(runtime, "runtime B\n"));
        const confirm: RemoteNodeRequest = {
          method: "node.remote.install.confirm",
          parameters: {
            ...parameters,
            inputDigest: preview.inputDigest,
            planDigest: preview.planDigest,
            proof: preview.proof,
          },
        };
        const first = yield* executeRemoteNodeRequest(services, confirm);
        const settled = yield* executeRemoteNodeRequest(services, confirm).pipe(
          Effect.repeat({
            schedule: Schedule.spaced(Duration.millis(100)),
            until: (result) =>
              "node" in result && result.node.state !== "installing",
          }),
        );
        expect("delivery" in first && first.delivery).toBe("new");
        expect("node" in settled && settled.node).toMatchObject({
          error: { code: "plan_changed" },
          state: "install_failed",
        });
        expect("delivery" in settled && settled.delivery).toBe("duplicate");
        expect(existsSync(join(home.home, ".maia"))).toBe(false);
        expect(hostCalls).toEqual(["local", "local"]);
        expect(
          yield* codeOf(
            executeRemoteNodeRequest(services, {
              ...confirm,
              parameters: {
                ...confirm.parameters,
                commandId: "command_add_2",
              },
            }),
          ),
        ).toBe("storage_conflict");
        expect(hostCalls).toHaveLength(2);
      }).pipe(Effect.scoped, Effect.provide(testHomeConfig())),
    60_000,
  );

  it.live(
    "refuse an install job after the shell paused updates of its profile, whatever XDG_STATE_HOME the job sees",
    () =>
      Effect.gen(function* () {
        // Its own HOME: the pause flag it writes must not reach the other tests.
        const paused = join(home.home, "paused-home");
        const state = (directory: string) =>
          ConfigProvider.layer(
            ConfigProvider.fromEnv({
              env: {
                ["HOME"]: paused,
                ["XDG_STATE_HOME"]: join(paused, directory),
              },
            }),
          );
        const command = parseRemoteCommandLine([
          "remote",
          "pause",
          "--profile",
          "dev-test",
          "--reason",
          "bad canary",
        ]);
        if (typeof command === "string") return yield* Effect.die(command);
        const exit = yield* runRemoteCommandLine(command, {
          io: { stderr: vi.fn(), stdout: vi.fn() },
          release: SOURCE_BUILD,
          version: "0.0.0",
        }).pipe(
          Effect.provide(remotePlatformLayer),
          Effect.provide(state("shell-state")),
        );
        expect(exit).toBe(0);
        const runtime = join(home.home, "runtime-paused");
        yield* Effect.promise(() => writeFile(runtime, "runtime P\n"));
        const store = makeRemoteNodeStore({
          database: openPortLeaseDatabase(),
          semaphore: yield* Semaphore.make(1),
        });
        const jobs = yield* makeRemoteNodeJobs({
          hostLayer: () =>
            linuxHost.pipe(Layer.provide(localRemoteCommand(home.environment))),
          platform: platformLayer,
          release: SOURCE_BUILD,
          store,
        }).pipe(Effect.provide(state("profile-state")));
        const services = { jobs, profile: "dev-test", store };
        const parameters = {
          commandId: "command_paused",
          host: "local",
          keep: 3,
          name: "paused",
          nodeRuntime: runtime,
          profile: "dev-test",
          release,
          root: "~/.mp",
          waitMs: 4000,
        };
        const preview = yield* executeRemoteNodeRequest(services, {
          method: "node.remote.install.preview",
          parameters,
        });
        if (
          preview.method !== "node.remote.install.preview" ||
          preview.state !== "ready"
        )
          return yield* Effect.die(new Error(JSON.stringify(preview)));
        const settled = yield* executeRemoteNodeRequest(services, {
          method: "node.remote.install.confirm",
          parameters: {
            ...parameters,
            inputDigest: preview.inputDigest,
            planDigest: preview.planDigest,
            proof: preview.proof,
          },
        }).pipe(
          Effect.repeat({
            schedule: Schedule.spaced(Duration.millis(100)),
            until: (result) =>
              "node" in result && result.node.state !== "installing",
          }),
          Effect.provide(state("profile-state")),
        );
        expect("node" in settled && settled.node).toMatchObject({
          error: { code: "paused" },
          state: "install_failed",
        });
        expect(existsSync(join(home.home, ".mp"))).toBe(false);
      }).pipe(Effect.scoped),
    60_000,
  );

  it.live(
    "show and store no text a probe prints that Maia did not word",
    () =>
      Effect.gen(function* () {
        let edit = printing(
          `exe_claude=discovered;bad;/home/u/bin/claude;;;;;${SECRET}`,
        );
        const runtime = join(home.home, "runtime-probe-text");
        yield* Effect.promise(() => writeFile(runtime, "runtime C\n"));
        const database = openPortLeaseDatabase();
        const store = makeRemoteNodeStore({
          database,
          semaphore: yield* Semaphore.make(1),
        });
        const jobs = yield* makeRemoteNodeJobs({
          hostLayer: () =>
            hostAnswering((stdout) => edit(stdout)).pipe(
              Layer.provide(localRemoteCommand(home.environment)),
            ),
          platform: platformLayer,
          release: SOURCE_BUILD,
          store,
        });
        const services = { jobs, profile: "dev-test", store };
        const parameters = {
          commandId: "command_probe_text",
          host: "local",
          keep: 3,
          name: "probe-text",
          nodeRuntime: runtime,
          profile: "dev-test",
          release,
          root: "~/.maia",
          waitMs: 4000,
        };
        const preview = yield* executeRemoteNodeRequest(services, {
          method: "node.remote.install.preview",
          parameters,
        });
        if (
          preview.method !== "node.remote.install.preview" ||
          preview.state !== "ready"
        )
          return yield* Effect.die(new Error(JSON.stringify(preview)));
        const word = "the probe reported a failure Maia does not recognize";
        expect(JSON.stringify(preview)).toContain(word);
        expect(JSON.stringify(preview)).not.toContain(SECRET);
        const plans = JSON.stringify(
          database.prepare("SELECT plan_json FROM remote_node_previews").all(),
        );
        expect(plans).toContain(word);
        expect(plans).not.toContain(SECRET);
        edit = printing(`${SECRET}=a\n${SECRET}=b`);
        const settled = yield* executeRemoteNodeRequest(services, {
          method: "node.remote.install.confirm",
          parameters: {
            ...parameters,
            inputDigest: preview.inputDigest,
            planDigest: preview.planDigest,
            proof: preview.proof,
          },
        }).pipe(
          Effect.repeat({
            schedule: Schedule.spaced(Duration.millis(100)),
            until: (result) =>
              "node" in result && result.node.state !== "installing",
          }),
        );
        expect("node" in settled && settled.node).toMatchObject({
          error: { code: "probe_failed" },
          state: "install_failed",
        });
        const records = JSON.stringify([
          settled,
          database.prepare("SELECT * FROM remote_nodes").all(),
        ]);
        expect(records).toContain(
          "The probe printed a repeated or invalid value.",
        );
        expect(records).not.toContain(SECRET);
      }).pipe(Effect.scoped, Effect.provide(testHomeConfig())),
    60_000,
  );

  it.live(
    "show and store no host fact that fits no known shape",
    () =>
      Effect.gen(function* () {
        let edit = unchanged;
        const runtime = join(home.home, "runtime-probe-facts");
        yield* Effect.promise(() => writeFile(runtime, "runtime D\n"));
        const database = openPortLeaseDatabase();
        const store = makeRemoteNodeStore({
          database,
          semaphore: yield* Semaphore.make(1),
        });
        const jobs = yield* makeRemoteNodeJobs({
          hostLayer: () =>
            hostAnswering((stdout) => edit(stdout)).pipe(
              Layer.provide(localRemoteCommand(home.environment)),
            ),
          platform: platformLayer,
          release: SOURCE_BUILD,
          store,
        });
        const services = { jobs, profile: "dev-test", store };
        /** A root of its own: previews of one target share a probe, so one edit would answer them all. */
        const previewWith = (
          [name, change]: readonly [string, typeof unchanged],
          index: number,
        ) =>
          Effect.suspend(() => {
            edit = change;
            return executeRemoteNodeRequest(services, {
              method: "node.remote.install.preview",
              parameters: {
                commandId: `command_fact_${name}`,
                host: "local",
                keep: 3,
                name: `fact-${name}`,
                nodeRuntime: runtime,
                profile: "dev-test",
                release,
                root: `~/.m${String(index)}`,
                waitMs: 4000,
              },
            });
          });
        const keys = [
          "os",
          "arch",
          "kernel",
          "distro",
          "systemd_user",
          "linger",
          "cgroup_outside_sys",
          "missing_tools",
          "versions",
          "runtimes",
        ];
        const installed = (manifest: object) =>
          replacing(
            "root_state",
            `maia\nmanifest=${JSON.stringify(manifest)}\nmanifest_lines=1`,
          );
        const labelled = `0.1.0-${LABEL}.1-0123456789ab`;
        const manifest = {
          active: "0.0.0-0123456789ab",
          createdRoot: true,
          profile: "dev-test",
          releases: [
            { id: "0.0.0-0123456789ab", runtime: "node-0123456789ab" },
          ],
          schema: "maia.remote-install/v1",
          unit: "maia-node-dev-test.service",
        };
        const cases: readonly (readonly [string, typeof unchanged])[] = [
          ...keys.map((key): readonly [string, typeof unchanged] => [
            key,
            replacing(key, SECRET),
          ]),
          ["manifest_release", installed({ ...manifest, active: SECRET })],
          [
            "manifest_label",
            installed({
              ...manifest,
              active: labelled,
              releases: [{ id: labelled, runtime: "node-0123456789ab" }],
            }),
          ],
          ["manifest_extra", installed({ ...manifest, note: SECRET })],
        ];
        const previews = yield* Effect.forEach(cases, previewWith);
        const shown = JSON.stringify(previews);
        const stored = JSON.stringify(
          database.prepare("SELECT plan_json FROM remote_node_previews").all(),
        );
        const answers = JSON.parse(shown) as readonly {
          readonly blockers?: readonly { readonly code: string }[];
        }[];
        expect(
          answers
            .slice(-3)
            .map((answer) => answer.blockers?.map((b) => b.code)),
        ).toEqual([["manifest_invalid"], ["manifest_invalid"], undefined]);
        expect(shown).not.toContain(SECRET);
        expect(stored).not.toContain(SECRET);
        expect(shown + stored).not.toContain(LABEL);
        expect(shown).toContain("<not shown>");
      }).pipe(Effect.scoped, Effect.provide(testHomeConfig())),
    60_000,
  );

  it.live(
    "take the installed release of the version the Node runs when an install names none, and refuse a build without one before any host is read",
    () =>
      Effect.gen(function* () {
        const world = yield* seeded([CANARY_2]);
        const bin = join(
          world.home,
          "versions",
          CANARY_2,
          "node_modules/@maiaos/node/dist/bin",
        );
        yield* Effect.promise(() => mkdir(bin, { recursive: true }));
        yield* Effect.promise(() => stageAnswering(bin));
        const hostCalls: string[] = [];
        const parameters = {
          commandId: "command_default",
          host: "local",
          keep: 3,
          name: "by-default",
          nodeRuntime: process.execPath,
          profile: "dev-test",
          root: "~/.md",
          waitMs: 4000,
        };
        const refusedBy = (fallback: ReleaseDefault) =>
          servicesWith(fallback, hostCalls).pipe(
            Effect.flatMap((services) => previewOf(services, parameters)),
            Effect.flip,
          );

        const refusal = yield* refusedBy(SOURCE_BUILD);
        expect(refusal.code).toBe("configuration_invalid");
        expect(refusal.message).toBe(
          "This build (0.0.0) is not a release, so no release can be the default: pass --release <maia-node.release.json>.",
        );
        expect(hostCalls).toEqual([]);

        const absent = yield* refusedBy(
          installedReleaseManifest({ home: world.home, version: NIGHTLY_1 }),
        );
        expect(absent.code).toBe("configuration_invalid");
        expect(absent.message).toBe(
          `Release ${NIGHTLY_1} is not installed on this machine: run 'maia-node release install ${NIGHTLY_1}', or pass --release <maia-node.release.json>.`,
        );
        expect(hostCalls).toEqual([]);

        const services = yield* servicesWith(
          installedReleaseManifest({ home: world.home, version: CANARY_2 }),
          hostCalls,
        );
        const preview = yield* readyPreview(services, parameters);
        expect(preview).toMatchObject({ plan: { maiaVersion: CANARY_2 } });
        expect(hostCalls).toEqual(["local"]);
        const installed = yield* confirmed(services, parameters, preview).pipe(
          Effect.provideService(NodeHealth, READY_AT_ONCE),
          Effect.provideService(NodeDrain, () => Effect.void),
        );
        expect(installed).toMatchObject({
          maiaVersion: CANARY_2,
          state: "ready",
        });
        expect(existsSync(join(home.home, ".md", "install.json"))).toBe(true);

        const changed = {
          ...parameters,
          commandId: "command_default_changed",
          name: "by-default-changed",
          profile: "dev-changed",
          root: "~/.mc",
        };
        const stale = yield* readyPreview(services, changed);
        yield* Effect.promise(() => stageAnswering(bin, "// rebuilt\n"));
        expect(yield* confirmed(services, changed, stale)).toMatchObject({
          error: { code: "plan_changed" },
          state: "install_failed",
        });
        expect(existsSync(join(home.home, ".mc"))).toBe(false);
      }).pipe(
        Effect.scoped,
        Effect.provide(platformLayer),
        Effect.provide(testHomeConfig()),
      ),
    60_000,
  );
});
