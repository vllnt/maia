import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { it } from "@effect/vitest";
import { Duration, Effect, Layer, Schedule, Semaphore } from "effect";
import { afterAll, beforeAll, describe, expect } from "vitest";

import { openPortLeaseDatabase } from "../../testing/port-lease-database.js";
import { localRemoteCommand, RemoteCommand } from "../command/index.js";
import { VPS_PROBE_OUTPUT } from "../testing/facts.js";
import {
  makeTestHome,
  platformLayer,
  removeTestHome,
  type TestHome,
} from "../testing/host.js";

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
  "unit_name",
  "unit_file",
]);

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

/** A minimal linux-x64 stage: bundle, CLI, helper, manifest and the agent package. */
const writeStage = async (directory: string): Promise<string> => {
  const agent = join(directory, "node_modules/@maiaos/agent");
  await mkdir(join(agent, "dist/managed-worker"), { recursive: true });
  await writeFile(
    join(agent, "package.json"),
    JSON.stringify({
      exports: Object.fromEntries([
        ["./managed-worker", "./dist/managed-worker/main.js"],
      ]),
      name: "@maiaos/agent",
      type: "module",
    }),
  );
  await writeFile(join(agent, "README.md"), "agent\n");
  await writeFile(join(agent, "dist/managed-worker/main.js"), "export {};\n");
  const bundle = "console.log('bundle');\n";
  const helper = "helper\n";
  await writeFile(join(directory, "maia-node.mjs"), bundle);
  await writeFile(join(directory, "maia.mjs"), "console.log('cli');\n");
  await writeFile(join(directory, "maia-process-host-linux-x64"), helper);
  const manifest = join(directory, "maia-node.release.json");
  await writeFile(
    manifest,
    JSON.stringify({
      application: {
        name: "@maiaos/node",
        path: "maia-node.mjs",
        sha256: sha256(bundle),
        version: "0.0.0",
      },
      artifacts: [
        {
          path: "maia-process-host-linux-x64",
          role: "native-helper",
          sha256: sha256(helper),
        },
      ],
      schemaVersion: "maia.release-manifest/v1",
    }),
  );
  return manifest;
};

let home: TestHome;
let release: string;
beforeAll(async () => {
  home = await makeTestHome();
  const stage = join(home.home, "stage");
  await mkdir(stage);
  release = await writeStage(stage);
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

/** An edit that replaces the value a probe line prints. */
const replacing = (key: string, value: string) => (stdout: string) =>
  stdout.replace(new RegExp(`^${key}=.*$`, "mu"), `${key}=${value}`);

/** An edit that adds probe lines before the answer ends. */
const printing = (lines: string) => (stdout: string) =>
  stdout.replace("end=1\n", `${lines}\nend=1\n`);

const codeOf = (effect: Effect.Effect<unknown, { readonly code: string }>) =>
  Effect.flip(effect).pipe(
    Effect.map((error) => error.code),
    Effect.orElseSucceed(() => "succeeded"),
  );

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
      }).pipe(Effect.scoped),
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
          store,
        });
        const services = { jobs, profile: "dev-test", store };
        const previewWith = (key: string) =>
          Effect.suspend(() => {
            edit = replacing(key, SECRET);
            return executeRemoteNodeRequest(services, {
              method: "node.remote.install.preview",
              parameters: {
                commandId: `command_fact_${key}`,
                host: "local",
                keep: 3,
                name: `fact-${key}`,
                nodeRuntime: runtime,
                profile: "dev-test",
                release,
                root: "~/.maia",
                waitMs: 4000,
              },
            });
          });
        const keys = [
          "os",
          "arch",
          "kernel",
          "distro",
          "user",
          "systemd_user",
          "linger",
          "cgroup_outside_sys",
          "missing_tools",
          "unit_name",
        ];
        const previews = yield* Effect.forEach(keys, previewWith);
        const shown = JSON.stringify(previews);
        const stored = JSON.stringify(
          database.prepare("SELECT plan_json FROM remote_node_previews").all(),
        );
        expect(shown).not.toContain(SECRET);
        expect(stored).not.toContain(SECRET);
        expect(shown).toContain("<not shown>");
      }).pipe(Effect.scoped),
    60_000,
  );
});
