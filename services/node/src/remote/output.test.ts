import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ConfigProvider, Effect, Layer } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { RemoteCommand } from "./command/index.js";
import { RemoteInstallError } from "./install/index.js";
import {
  probeReply,
  rollbackReply,
  rollbackSentence,
  supportedLine,
  updateExitCode,
  updateReply,
  writeFailure,
} from "./output.js";
import { supportedFacts, VPS_PROBE_OUTPUT } from "./testing/facts.js";
import {
  makeTestHome,
  platformLayer,
  removeTestHome,
  type TestHome,
} from "./testing/host.js";
import { writeReleaseStage } from "./testing/release.js";
import {
  lockPathOf,
  stateFileOf,
  type UpdateOperations,
  withUpdateLock,
} from "./update/index.js";

const SECRET = "sk-live-SECRET";

/** What `factsSummary` shows of the recorded VPS probe. */
const VPS_SUMMARY = {
  arch: "x86_64",
  distro: "Ubuntu 25.10",
  home: "/home/ubuntu",
  kernel: "6.17.0",
  landlockAbi: 7,
  linger: "yes",
  os: "Linux",
  root: "/home/ubuntu/.maia-dev/s10-probe",
  rootState: "absent",
  systemdVersion: 257,
  user: "1000",
};

/** A host whose every script prints `stdout`. */
const hostPrinting = (stdout: string) =>
  Layer.succeed(
    RemoteCommand,
    RemoteCommand.of({
      run: () => Effect.succeed({ exitCode: 0, stderr: "", stdout }),
      spawn: () => Effect.die("The test host spawns nothing."),
      target: "vps",
    }),
  );

const capture = () => {
  const written: string[] = [];
  return {
    io: {
      stderr: (text: string) => {
        written.push(text);
      },
      stdout: (text: string) => {
        written.push(text);
      },
    },
    written,
  };
};

const failure = new RemoteInstallError({
  code: "not_ready",
  detail: "journal: boom\u001B]0;owned\u0007 \u009B31m \u202Etxt.exe",
  message: "maia-node-dev.service failed to start.",
  remedy:
    "maia-node-dev.service stays enabled; maia-node remote rollback vps --root /home/u/.maia --profile dev returns to 0.0.0-0123456789ab.",
});

describe("the supported host line", () => {
  it("points at /etc/os-release only for a distribution Maia does not name", () => {
    expect(supportedLine("vps", supportedFacts())).not.toContain("os-release");
    expect(supportedLine("vps", supportedFacts({ distro: "" }))).toContain(
      "run `cat /etc/os-release` on the host",
    );
  });
});

describe("remote command failures", () => {
  it("prints the diagnostics and the recovery without terminal controls", () => {
    const { io, written } = capture();
    expect(writeFailure(io, false, failure)).toBe(75);
    expect(written.join("")).toBe(
      [
        "maia-node: maia-node-dev.service failed to start.",
        "journal: boom?]0;owned? ?31m ?txt.exe",
        failure.remedy,
        "",
      ].join("\n"),
    );
  });

  it("keeps the recovery in the JSON failure and escapes every control", () => {
    const { io, written } = capture();
    writeFailure(io, true, failure);
    const line = written.join("");
    expect(line).toContain(
      String.raw`\u001b]0;owned\u0007 \u009b31m \u202etxt.exe`,
    );
    expect(line).not.toMatch(/[\u007F-\u009F]/u);
    expect(JSON.parse(line)).toMatchObject({
      detail: failure.detail,
      error: { code: "not_ready", retryable: true },
      ok: false,
      remedy: failure.remedy,
    });
  });

  it("prints the summary of the host facts in a blocked failure, never the facts", () => {
    const base = supportedFacts();
    const blocked = new RemoteInstallError({
      code: "blocked",
      facts: {
        ...base,
        cgroupMagic: SECRET,
        delegatedControllers: [SECRET],
        executors: {
          ...base.executors,
          systemNames: { ["/usr/bin"]: [SECRET] },
        },
        manifest: SECRET,
        missingTools: [SECRET],
        unit: { file: "maia", path: SECRET },
      },
      message: "vps cannot run a contained Maia Node.",
    });
    const { io, written } = capture();
    writeFailure(io, true, blocked);
    const line = written.join("");
    expect(line).not.toContain(SECRET);
    expect(JSON.parse(line).facts).toEqual(VPS_SUMMARY);
  });
});

describe("remote probe", () => {
  let staged: TestHome;
  let release: string;
  let runtime: string;
  beforeAll(async () => {
    staged = await makeTestHome();
    const stage = join(staged.home, "stage");
    await mkdir(stage);
    release = await writeReleaseStage(stage);
    runtime = join(staged.home, "runtime-node");
    await writeFile(runtime, "runtime\n");
  });
  afterAll(async () => {
    await removeTestHome(staged);
  });

  it("prints the plan as a summary, never the manifest it probed or a local path", async () => {
    const manifest = JSON.stringify({
      active: "0.0.0-0123456789ab",
      createdRoot: true,
      note: SECRET,
      profile: "dev-s10",
      releases: [{ id: "0.0.0-0123456789ab", runtime: "node-0123456789ab" }],
      schema: "maia.remote-install/v1",
      unit: "maia-node-dev-s10.service",
    });
    const installed = VPS_PROBE_OUTPUT.replace(
      "root_state=absent",
      `root_state=maia\nmanifest=${manifest}\nmanifest_lines=1`,
    )
      .replace("versions=", "versions=0.0.0-0123456789ab")
      .replace("runtimes=", "runtimes=node-0123456789ab");
    const reply = await Effect.runPromise(
      probeReply({
        host: "vps",
        json: true,
        profile: "dev-s10",
        release,
        root: { kind: "home", segments: [".maia-dev", "s10-probe"] },
        rootText: "~/.maia-dev/s10-probe",
        runtime,
      }).pipe(
        Effect.provide(Layer.merge(hostPrinting(installed), platformLayer)),
      ),
    );
    const printed = JSON.stringify(reply.result);
    expect(printed).not.toContain(SECRET);
    expect(printed).not.toContain("probedManifest");
    expect(printed).not.toContain(staged.home);
    expect(reply.result).toHaveProperty("plan.mode", "upgrade");
    expect(reply.result).toHaveProperty("plan.previousRelease");
  });

  it("prints the summary of the host facts as JSON, never the facts", async () => {
    const reply = await Effect.runPromise(
      probeReply({
        host: "vps",
        json: true,
        profile: "dev-s10",
        root: { kind: "home", segments: [".maia-dev", "s10-probe"] },
        rootText: "~/.maia-dev/s10-probe",
      }).pipe(
        Effect.provide(
          Layer.merge(hostPrinting(VPS_PROBE_OUTPUT), platformLayer),
        ),
      ),
    );
    expect(reply.result).toEqual({
      blockers: [],
      command: "remote.probe",
      facts: VPS_SUMMARY,
      host: "vps",
      supported: true,
    });
  });
});

const reportOf = (
  ...outcomes: ("busy" | "current" | "failed" | "updated")[]
) => ({
  nodes: outcomes.map((outcome, index) => ({
    name: `node-${String(index)}`,
    outcome,
  })),
  paused: false,
});

describe("remote update exit code", () => {
  it("exits 75 when a Node was busy and 70 when one failed", () => {
    expect(updateExitCode(reportOf("busy"))).toBe(75);
    expect(updateExitCode(reportOf("updated", "busy"))).toBe(75);
    expect(updateExitCode(reportOf("busy", "failed"))).toBe(70);
    expect(updateExitCode(reportOf("current", "updated"))).toBe(0);
    expect(updateExitCode(reportOf())).toBe(0);
  });

  it("leaves the exit code to the Nodes whatever the web step did", () => {
    const failedWeb = { detail: "No space.", outcome: "failed" } as const;
    expect(updateExitCode({ ...reportOf("current"), web: failedWeb })).toBe(0);
    expect(updateExitCode({ ...reportOf("busy"), web: failedWeb })).toBe(75);
    expect(
      updateExitCode({ ...reportOf("failed"), web: { outcome: "swapped" } }),
    ).toBe(70);
  });
});

describe("remote update at the command boundary", () => {
  it("refuses while another run holds the lock, before any registry request", async () => {
    const state = await mkdtemp(join(tmpdir(), "maia-update-command-"));
    const config = join(state, "updater.json");
    await writeFile(
      config,
      JSON.stringify({ nodes: [{ local: true, name: "a" }] }),
    );
    const requests: string[] = [];
    const transport: typeof globalThis.fetch = (input) => {
      requests.push(String(input));
      return Promise.reject(new Error("offline"));
    };
    const environment = ConfigProvider.layer(
      ConfigProvider.fromEnv({
        env: {
          ["HOME"]: state,
          ["PATH"]: "/usr/bin",
          ["XDG_STATE_HOME"]: state,
        },
      }),
    );
    const lock = await Effect.runPromise(
      stateFileOf("default").pipe(
        Effect.map(lockPathOf),
        Effect.provide(environment),
        Effect.provide(platformLayer),
      ),
    );
    const refused = await Effect.runPromise(
      withUpdateLock(lock, updateReply({ config }).pipe(Effect.flip)).pipe(
        Effect.provideService(FetchHttpClient.Fetch, transport),
        Effect.provide(environment),
        Effect.provide(platformLayer),
      ),
    );
    await rm(state, { force: true, recursive: true });
    expect(refused).toMatchObject({ code: "busy" });
    expect(requests).toEqual([]);
  });

  it("exits 75 and names the Node when an install defers because a Session is active", async () => {
    const state = await mkdtemp(join(tmpdir(), "maia-update-command-"));
    const config = join(state, "updater.json");
    await writeFile(
      config,
      JSON.stringify({ nodes: [{ local: true, name: "a" }] }),
    );
    const busy = new RemoteInstallError({
      code: "busy",
      message: "A Session is active.",
    });
    const operations: UpdateOperations = {
      assertNotPaused: Effect.void,
      crashes: () => Effect.succeed([]),
      install: () => Effect.fail(busy),
      installedVersion: () => Effect.succeed("1.0.0-canary.8"),
      ready: () => Effect.succeed({ instanceId: "instance-1" }),
      resolve: () => Effect.succeed("1.0.0-canary.9"),
      rollBackCrashed: () => Effect.fail(busy),
      stage: () => Effect.succeed("/staged/maia-node.release.json"),
    };
    const environment = ConfigProvider.layer(
      ConfigProvider.fromEnv({
        env: {
          ["HOME"]: state,
          ["PATH"]: "/usr/bin",
          ["XDG_STATE_HOME"]: state,
        },
      }),
    );
    const reply = await Effect.runPromise(
      updateReply({ config }, () => Effect.succeed(operations)).pipe(
        Effect.provide(environment),
        Effect.provide(platformLayer),
      ),
    );
    await rm(state, { force: true, recursive: true });
    expect(reply.code).toBe(75);
    expect(reply.human).toContain("a: busy");
    expect(reply.result).toMatchObject({
      nodes: [{ name: "a", outcome: "busy" }],
    });
  });

  it("prints the web outcome after the Nodes, carries it in the result and exits 0 when it failed", async () => {
    const state = await mkdtemp(join(tmpdir(), "maia-update-command-"));
    const config = join(state, "updater.json");
    await writeFile(
      config,
      JSON.stringify({
        nodes: [{ local: true, name: "a" }],
        web: { releases: join(state, "releases"), swap: join(state, "swap") },
      }),
    );
    const refused = new RemoteInstallError({ code: "blocked", message: "x" });
    const operations: UpdateOperations = {
      assertNotPaused: Effect.void,
      crashes: () => Effect.succeed([]),
      install: () => Effect.fail(refused),
      installedVersion: () => Effect.succeed("1.0.0-canary.9"),
      ready: () => Effect.succeed({ instanceId: "instance-1" }),
      resolve: () => Effect.succeed("1.0.0-canary.9"),
      rollBackCrashed: () => Effect.fail(refused),
      stage: () => Effect.succeed("/staged/maia-node.release.json"),
      web: ({ previous, version }) =>
        Effect.succeed({
          report: {
            detail: `Web release ${version} did not swap.`,
            outcome: "failed",
          },
          web: previous,
        }),
    };
    const environment = ConfigProvider.layer(
      ConfigProvider.fromEnv({
        env: {
          ["HOME"]: state,
          ["PATH"]: "/usr/bin",
          ["XDG_STATE_HOME"]: state,
        },
      }),
    );
    const reply = await Effect.runPromise(
      updateReply({ config }, () => Effect.succeed(operations)).pipe(
        Effect.provide(environment),
        Effect.provide(platformLayer),
      ),
    );
    await rm(state, { force: true, recursive: true });
    expect(reply.code).toBe(0);
    expect(reply.human).toContain("  a: current");
    expect(reply.human).toContain(
      "\n  web: failed (Web release 1.0.0-canary.9 did not swap.)\n",
    );
    expect(reply.result).toMatchObject({
      command: "remote.update",
      web: {
        detail: "Web release 1.0.0-canary.9 did not swap.",
        outcome: "failed",
      },
    });
  });
});

describe("remote update after a failed rollback", () => {
  it("fails every tick with the remedy until --repaired closes it", async () => {
    const state = await mkdtemp(join(tmpdir(), "maia-update-command-"));
    const config = join(state, "updater.json");
    await writeFile(
      config,
      JSON.stringify({ nodes: [{ local: true, name: "a" }] }),
    );
    const stuck = new RemoteInstallError({
      code: "not_ready",
      message: "The new release is not ready.",
      remedy: "Do not start the unit.",
    });
    const operations: UpdateOperations = {
      assertNotPaused: Effect.void,
      crashes: () => Effect.succeed([]),
      install: () => Effect.fail(stuck),
      installedVersion: () => Effect.succeed("1.0.0-canary.9"),
      ready: () => Effect.succeed({ instanceId: "instance-1" }),
      resolve: () => Effect.succeed("1.0.0-canary.9"),
      rollBackCrashed: () => Effect.fail(stuck),
      stage: () => Effect.succeed("/staged/maia-node.release.json"),
    };
    const environment = ConfigProvider.layer(
      ConfigProvider.fromEnv({
        env: {
          ["HOME"]: state,
          ["PATH"]: "/usr/bin",
          ["XDG_STATE_HOME"]: state,
        },
      }),
    );
    const run = (command: { readonly repaired?: string }) =>
      Effect.runPromise(
        updateReply({ config, ...command }, () =>
          Effect.succeed({
            ...operations,
            installedVersion: () => Effect.succeed("1.0.0-canary.8"),
          }),
        ).pipe(Effect.provide(environment), Effect.provide(platformLayer)),
      );
    const first = await run({});
    const again = await Effect.runPromise(
      updateReply({ config }, () => Effect.succeed(operations)).pipe(
        Effect.provide(environment),
        Effect.provide(platformLayer),
      ),
    );
    const closed = await run({ repaired: "a" });
    const after = await Effect.runPromise(
      updateReply({ config }, () => Effect.succeed(operations)).pipe(
        Effect.provide(environment),
        Effect.provide(platformLayer),
      ),
    );
    await rm(state, { force: true, recursive: true });
    expect([first.code, again.code]).toEqual([70, 70]);
    expect(again.human).toContain("Do not start the unit.");
    expect(closed.code).toBe(0);
    expect(closed.human).toContain("Closed the repair of a");
    expect(after.human).toContain("a: current");
  });
});

describe("the manual rollback reply", () => {
  it("says the database was not restored", () => {
    const sentence = rollbackSentence("vps", {
      from: "0.0.0-new",
      pid: 7,
      readyMs: 1500,
      to: "0.0.0-old",
    });

    expect(sentence).toContain("back from 0.0.0-new to 0.0.0-old");
    expect(sentence).toContain("The database was not restored.");
  });
});

describe("the manual rollback refusal", () => {
  const PREVIOUS = "0.0.0-0123456789ab";
  const ACTIVE = "0.0.1-ba9876543210";
  const RUNTIME = "node-0123456789ab";
  const BACKUP = `migration-v80-${"a".repeat(32)}.sqlite`;
  const manifest = JSON.stringify({
    active: ACTIVE,
    createdRoot: true,
    previous: PREVIOUS,
    profile: "dev",
    releases: [
      { id: PREVIOUS, runtime: RUNTIME },
      { id: ACTIVE, runtime: RUNTIME },
    ],
    schema: "maia.remote-install/v1",
    unit: "maia-node-dev.service",
  });
  const installed = VPS_PROBE_OUTPUT.replace(
    "root_state=absent",
    `root_state=maia\nmanifest=${manifest}\nmanifest_lines=1`,
  )
    .replace("versions=\n", `versions=${PREVIOUS} ${ACTIVE}\n`)
    .replace("runtimes=\n", `runtimes=${RUNTIME}\n`)
    .replace("end=1", `current=versions/${ACTIVE}\nend=1`);
  const checked = `state=p\nbackup=${BACKUP}\nrestore=unsafe\nreason=migrated\nmarked=80\nlive=81\n`;

  /** The answer of a host whose database the newer release migrated, by the script asked. */
  const answerTo = (script: string): string => {
    if (script.includes("maia.remote-probe")) return installed;
    return script.includes('"$live" -le') ? checked : "";
  };

  const migratedHost = Layer.succeed(
    RemoteCommand,
    RemoteCommand.of({
      run: (script) =>
        Effect.succeed({ exitCode: 0, stderr: "", stdout: answerTo(script) }),
      spawn: () => Effect.die("The test host spawns nothing."),
      target: "vps",
    }),
  );

  const refused = () =>
    Effect.runPromise(
      rollbackReply({
        host: "vps",
        json: false,
        profile: "dev",
        root: { kind: "home", segments: [".maia-dev", "s10-probe"] },
        rootText: "~/.maia-dev/s10-probe",
      }).pipe(
        Effect.provide(Layer.merge(migratedHost, platformLayer)),
        Effect.flip,
      ),
    );

  it("prints the schemas, the restore path and the command, and exits as another refused step does", async () => {
    const failure = await refused();
    const { io, written } = capture();

    expect(writeFailure(io, false, failure)).toBe(75);

    const text = written.join("");
    expect(text).toContain(
      `maia-node: The database is at schema 81, and the previous release ${PREVIOUS} last ran it at schema 80, so it would not start.`,
    );
    expect(text).toContain(`/state/maia/state/p/migration-backups/${BACKUP}.`);
    expect(text).toContain("'maia node update rollback <node>'");
    expect(text).toContain("never restores the database");
  });

  it("keeps the message and the restore path in the JSON failure", async () => {
    const failure = await refused();
    const { io, written } = capture();

    writeFailure(io, true, failure);

    expect(JSON.parse(written.join(""))).toMatchObject({
      error: { code: "step_failed", message: failure.message },
      ok: false,
      remedy: failure.remedy,
    });
  });
});
