import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, watch } from "node:fs";
import {
  access,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { connectNodeApi } from "@maiaos/sdk/node";
import * as Predicate from "effect/Predicate";
import { afterEach, describe, expect, it } from "vitest";

import { builtNodeHomeEnvironment } from "../testing/built-node-environment.js";

const NODE_BIN_PATH = fileURLToPath(
  new URL("../../dist/bin/maia-node.mjs", import.meta.url),
);
const CLI_BIN_PATH = fileURLToPath(
  new URL("../../../../apps/cli/dist/bin/maia.mjs", import.meta.url),
);
const DEADLINE_MS = 20_000;

let child: ChildProcess | undefined;
let home: string | undefined;
/** More Nodes a test starts, and folders outside `home` it leaves behind. */
const others: ChildProcess[] = [];
const leftovers: string[] = [];

/** The first line a Node writes on standard output: its readiness record. */
const readReadiness = (node: ChildProcess): Promise<string> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("The Node was not ready before its deadline."));
    }, DEADLINE_MS);
    node.stdout?.once("data", (chunk: Buffer) => {
      clearTimeout(timer);
      resolve(chunk.toString("utf8").split("\n")[0] ?? "");
    });
    node.once("exit", (code) => {
      clearTimeout(timer);
      reject(
        new Error(`The Node exited with ${String(code)} before it was ready.`),
      );
    });
  });

const stop = (node: ChildProcess): Promise<void> =>
  new Promise((resolve) => {
    if (node.exitCode !== null || node.signalCode !== null) {
      resolve();
      return;
    }
    node.once("exit", () => {
      resolve();
    });
    node.kill("SIGTERM");
  });

afterEach(async () => {
  if (child !== undefined) await stop(child);
  await Promise.all(others.splice(0).map((node) => stop(node)));
  if (home !== undefined) await rm(home, { force: true, recursive: true });
  await Promise.all(
    leftovers
      .splice(0)
      .map((path) => rm(path, { force: true, recursive: true })),
  );
  child = undefined;
  home = undefined;
});

describe("a run with nothing in the environment but HOME and PATH", () => {
  it.each([
    { profile: "default", selectProfile: [], start: [] },
    { profile: "default", selectProfile: [], start: ["--desktop"] },
    {
      profile: "work",
      selectProfile: ["--profile", "work"],
      start: ["--profile", "work"],
    },
  ])(
    "started with $start, the Node answers the CLI and warns of no deprecated variable",
    async ({ profile, selectProfile, start }) => {
      home = await mkdtemp(join(tmpdir(), "m-"));
      const environment = { ["HOME"]: home, ["PATH"]: process.env.PATH ?? "" };
      child = spawn(process.execPath, [NODE_BIN_PATH, ...start, "--json"], {
        env: environment,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stderr = "";
      child.stderr?.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });

      const ready = JSON.parse(await readReadiness(child)) as unknown;
      expect(ready).toMatchObject({
        kind: "maia.node-api.ready",
        lifecycle: "ready",
        profile,
      });

      const status = spawnSync(
        process.execPath,
        [CLI_BIN_PATH, ...selectProfile, "status", "--json"],
        {
          encoding: "utf8",
          env: environment,
          timeout: DEADLINE_MS,
        },
      );
      expect(status.error).toBeUndefined();
      expect(status.status).toBe(0);
      expect(JSON.parse(status.stdout) as unknown).toMatchObject({
        ok: true,
        result: {
          admissionCaps: {
            defaultAccountSessions: 2,
            maximumActiveSessions: 8,
          },
          hostAuthority: "disabled",
          lifecycle: "ready",
        },
      });
      expect(status.stderr).toBe("");
      expect(stderr).not.toContain("deprecated");
    },
    60_000,
  );
});

/** The folder name of a profile's files: the hash of `<uid>:<profile>`. */
const profileHash = (profile: string): string =>
  createHash("sha256")
    .update(`${String(process.getuid?.() ?? 0)}:${profile}`)
    .digest("hex")
    .slice(0, 16);

/** A profile name no other run on this machine uses. */
const freshProfile = (prefix: string): string =>
  `${prefix}-${randomBytes(4).toString("hex")}`;

/** Every file and socket under `root`, relative to it, sorted. */
const walk = async (root: string): Promise<string[]> => {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => !entry.isDirectory())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)))
    .toSorted();
};

/** Every file and socket under `root`, as absolute paths. */
const walkAbsolute = async (root: string): Promise<string[]> => {
  const files = await walk(root);
  return files.map((file) => join(root, file));
};

/**
 * Starts the built Node with `environment` alone and waits for its readiness
 * record; `via` names the profile with `--profile` or with `MAIA_PROFILE`.
 */
const startOnly = async (
  environment: Readonly<Record<string, string>>,
  profile: string,
  via: "flag" | "variable" = "flag",
) => {
  const node = spawn(
    process.execPath,
    via === "flag"
      ? [NODE_BIN_PATH, "--profile", profile, "--json"]
      : [NODE_BIN_PATH, "--json"],
    {
      env:
        via === "flag"
          ? environment
          : { ...environment, ["MAIA_PROFILE"]: profile },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  others.push(node);
  const stderr: string[] = [];
  node.stderr?.on("data", (chunk: Buffer) => {
    stderr.push(chunk.toString("utf8"));
  });
  const ready = JSON.parse(await readReadiness(node)) as {
    readonly endpoint: { readonly origin: string };
    readonly instanceId: string;
    readonly profile: string;
  };
  return { node, ready, stderr };
};

/** `maia --profile <profile> --json status` with `environment` alone. */
const statusOf = (
  environment: Readonly<Record<string, string>>,
  profile: string,
) => {
  const status = spawnSync(
    process.execPath,
    [CLI_BIN_PATH, "--profile", profile, "--json", "status"],
    { encoding: "utf8", env: environment, timeout: DEADLINE_MS },
  );
  expect(status.error).toBeUndefined();
  expect(status.stderr).toBe("");
  expect(status.status).toBe(0);
  return (
    JSON.parse(status.stdout) as {
      readonly result: {
        readonly instanceId: string;
        readonly profile: string;
      };
    }
  ).result;
};

describe.runIf(process.platform === "linux")(
  "a profile isolates all its files (CONFIG-ONE)",
  () => {
    it("two profiles with only HOME and PATH keep disjoint files, and the CLI reaches the one it names", async () => {
      home = await mkdtemp(join(tmpdir(), "m-"));
      const environment = { ["HOME"]: home, ["PATH"]: process.env.PATH ?? "" };
      const profiles = [freshProfile("a"), freshProfile("b")] as const;
      // With no XDG_RUNTIME_DIR and no TMPDIR, a profile's socket, lock and token live here.
      const runtimeRoot = `/tmp/maia-${String(process.getuid?.() ?? 0)}`;
      const folders = profiles.map((profile) => {
        const hash = profileHash(profile);
        return [
          join(home ?? "", ".local", "state", "maia", "state", hash),
          join(home ?? "", ".local", "state", "maia", "observability", hash),
          join(runtimeRoot, hash),
        ];
      });
      leftovers.push(...folders.map((paths) => paths[2] ?? ""));
      const started = await Promise.all(
        profiles.map((profile) => startOnly(environment, profile)),
      );

      const files = await Promise.all(
        folders.map(async (paths) => {
          const lists = await Promise.all(paths.map(walkAbsolute));
          return lists.flat();
        }),
      );
      const [aFiles = [], bFiles = []] = files;
      expect(aFiles).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/\/maia\.sqlite$/u),
          expect.stringMatching(/\/connection\.json$/u),
        ]),
      );
      expect(bFiles).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/\/maia\.sqlite$/u),
          expect.stringMatching(/\/connection\.json$/u),
        ]),
      );
      expect(aFiles.filter((file) => bFiles.includes(file))).toEqual([]);

      profiles.forEach((profile, index) => {
        const status = statusOf(environment, profile);
        expect(status).toMatchObject({
          instanceId: started[index]?.ready.instanceId,
          profile,
        });
        expect(status.instanceId).not.toBe(
          started[1 - index]?.ready.instanceId,
        );
      });
    }, 60_000);

    it("two profiles started at once each read their own config.toml: own root, own port, own Node", async () => {
      home = await mkdtemp(join(tmpdir(), "m-"));
      const environment = { ["HOME"]: home, ["PATH"]: process.env.PATH ?? "" };
      const profiles = [freshProfile("a"), freshProfile("b")] as const;
      const roots = profiles.map((_, index) =>
        join(home ?? "", `r${String(index)}`),
      );
      // The home's own file, which neither profile may read.
      await mkdir(join(home, ".maia"), { recursive: true });
      await writeFile(
        join(home, ".maia", "config.toml"),
        `[runtime]\nroot = ${JSON.stringify(join(home, "shared"))}\n`,
      );
      await Promise.all(
        profiles.map(async (profile, index) => {
          const folder = join(home ?? "", ".maia", "profiles", profile);
          await mkdir(folder, { recursive: true });
          await writeFile(
            join(folder, "config.toml"),
            `[runtime]\nroot = ${JSON.stringify(roots[index])}\n`,
          );
        }),
      );
      // The first profile comes from --profile, the second from MAIA_PROFILE.
      const started = await Promise.all([
        startOnly(environment, profiles[0], "flag"),
        startOnly(environment, profiles[1], "variable"),
      ]);

      await Promise.all(
        profiles.map(async (profile, index) => {
          const { ready, stderr } = started[index] ?? {
            ready: undefined,
            stderr: [],
          };
          expect(ready?.profile).toBe(profile);
          expect(await readdir(roots[index] ?? "")).toContain(
            profileHash(profile),
          );
          expect(stderr.join("")).not.toMatch(/does not exist/u);
          expect(statusOf(environment, profile)).toMatchObject({
            instanceId: ready?.instanceId,
            profile,
          });
        }),
      );
      const [first, second] = started.map(({ ready }) => ready);
      expect(first?.instanceId).not.toBe(second?.instanceId);
      expect(new URL(first?.endpoint.origin ?? "").port).not.toBe(
        new URL(second?.endpoint.origin ?? "").port,
      );
      expect(existsSync(join(home, "shared"))).toBe(false);
    }, 60_000);

    it("with runtime.root, the Node writes every file of its profile under <root>/<hash>/", async () => {
      home = await mkdtemp(join(tmpdir(), "m-"));
      const root = join(home, "r");
      const profile = freshProfile("root");
      const hash = profileHash(profile);
      await mkdir(join(home, ".maia"), { recursive: true });
      await writeFile(
        join(home, ".maia", "config.toml"),
        `[runtime]\nroot = ${JSON.stringify(root)}\n`,
      );
      const environment = { ["HOME"]: home, ["PATH"]: process.env.PATH ?? "" };
      const { node, ready } = await startOnly(environment, profile);
      expect(statusOf(environment, profile).instanceId).toBe(ready.instanceId);
      await stop(node);

      // The launcher's compile cache is the one file outside <root>/<hash>/,
      // and it stays in the root too.
      const rootEntries = await readdir(root);
      expect(rootEntries.toSorted()).toEqual(
        [hash, "compile-cache"].toSorted(),
      );
      const written = await walk(join(root, hash));
      expect(written).toEqual(expect.arrayContaining(["maia.sqlite"]));
      expect(written).toEqual(
        expect.arrayContaining([expect.stringMatching(/^events\.ndjson/u)]),
      );
      const cached = await walk(join(root, "compile-cache"));
      expect(await walk(home)).toEqual(
        [
          ".maia/config.toml",
          ...written.map((file) => `r/${hash}/${file}`),
          ...cached.map((file) => `r/compile-cache/${file}`),
        ].toSorted(),
      );
      expect(
        existsSync(join(`/tmp/maia-${String(process.getuid?.() ?? 0)}`, hash)),
      ).toBe(false);
    }, 60_000);

    it("a runtime.root too long for a Unix socket exits 70 naming the key", async () => {
      home = await mkdtemp(join(tmpdir(), "m-"));
      const root = join(home, "r".repeat(90));
      await mkdir(join(home, ".maia"), { recursive: true });
      await writeFile(
        join(home, ".maia", "config.toml"),
        `[runtime]\nroot = ${JSON.stringify(root)}\n`,
      );
      const started = spawnSync(
        process.execPath,
        [NODE_BIN_PATH, "--profile", freshProfile("long"), "--json"],
        {
          encoding: "utf8",
          env: { ["HOME"]: home, ["PATH"]: process.env.PATH ?? "" },
          timeout: DEADLINE_MS,
        },
      );
      expect(started.status).toBe(70);
      expect(started.stdout).toBe("");
      expect(started.stderr).toContain("runtime.root");
      expect(existsSync(join(root, profileHash("long")))).toBe(false);
    }, 60_000);
  },
);

/** A `maia node start` waits up to 60 s for the Node it launched. */
const NODE_START_DEADLINE_MS = 70_000;
/** A hang guard for a Node that stops: it drains in well under a second idle. */
const STOP_DEADLINE_MS = 8000;
const MAX_OUTPUT_BYTES = 64 * 1024;

const startFolders = new Set<string>();
const startPids = new Set<number>();

const isProcessAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

afterEach(async () => {
  [...startPids].filter(isProcessAlive).forEach((pid) => {
    process.kill(pid, "SIGKILL");
  });
  startPids.clear();
  await Promise.all(
    [...startFolders].map((path) => rm(path, { force: true, recursive: true })),
  );
  startFolders.clear();
});

const temporaryFolder = async (prefix: string): Promise<string> => {
  const folder = await mkdtemp(join(tmpdir(), prefix));
  startFolders.add(folder);
  return folder;
};

/**
 * Resolves once `directory` no longer holds `name`, or rejects after the
 * stop deadline: a Node that stops removes its `instance.lock` last.
 */
const waitForFileRemoval = async (
  directory: string,
  name: string,
): Promise<void> => {
  const path = join(directory, name);
  const watcher = watch(directory, { persistent: false });
  let timer: NodeJS.Timeout | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`${name} was not removed in time.`));
      }, STOP_DEADLINE_MS);
      const inspect = (): void => {
        void access(path).then(undefined, (error: unknown) => {
          if (Predicate.hasProperty(error, "code") && error.code === "ENOENT")
            resolve();
          else
            reject(error instanceof Error ? error : new Error(String(error)));
        });
      };
      watcher.on("change", inspect);
      inspect();
    });
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    watcher.close();
  }
};

/**
 * The environment of a person's `maia node start` against the Node at
 * `root`: a `maia-node` on the PATH that runs this build, and a home and
 * user bus of its own, so `maia-node service start` finds no service and
 * never reads the real user's service manager.
 */
const nodeStartEnvironment = async (
  root: string,
): Promise<NodeJS.ProcessEnv> => {
  const home = await temporaryFolder("m-start-home-");
  const bin = join(home, "bin");
  await mkdir(bin);
  await writeFile(
    join(bin, "maia-node"),
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(NODE_BIN_PATH)} "$@"\n`,
    { mode: 0o755 },
  );
  const runtime = join(home, "run");
  await mkdir(runtime, { mode: 0o700 });
  return {
    ...process.env,
    ...builtNodeHomeEnvironment(join(home, "maia"), root),
    ["DBUS_SESSION_BUS_ADDRESS"]: `unix:path=${join(runtime, "bus")}`,
    ["HOME"]: home,
    ["MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE"]: "1",
    ["MAIA_TEST_MODE"]: "1",
    ["PATH"]: `${bin}${delimiter}${process.env.PATH ?? ""}`,
    ["XDG_CONFIG_HOME"]: join(home, "config"),
    ["XDG_RUNTIME_DIR"]: runtime,
    ["XDG_STATE_HOME"]: join(home, "state"),
  };
};

/** `maia --json node start` through the built CLI, and the Node it reports. */
const runNodeStart = (environment: NodeJS.ProcessEnv) => {
  const output = spawnSync(
    process.execPath,
    [CLI_BIN_PATH, "--json", "node", "start"],
    {
      encoding: "utf8",
      env: environment,
      maxBuffer: MAX_OUTPUT_BYTES,
      timeout: NODE_START_DEADLINE_MS,
    },
  );
  expect(output.error).toBeUndefined();
  expect(output.status, output.stderr).toBe(0);
  const body: unknown = JSON.parse(output.stdout);
  const started = Predicate.hasProperty(body, "result")
    ? Reflect.get(new Object(body.result), "result")
    : undefined;
  expect(started).toMatchObject({ lifecycle: "ready" });
  return {
    instanceId: String(Reflect.get(new Object(started), "instanceId")),
    started: Reflect.get(new Object(started), "started") === true,
  };
};

/** The one profile folder the Node made under `root`. */
const runtimeDirectoryOf = async (root: string): Promise<string> => {
  const entries = await readdir(root, { withFileTypes: true });
  const directories = entries.filter((entry) => entry.isDirectory());
  expect(directories).toHaveLength(1);
  return join(root, directories[0]?.name ?? "");
};

describe("maia node start on the built CLI and Node", () => {
  it.runIf(process.platform !== "win32")(
    "starts a new Node after the one before was killed, and leaves a live one running",
    async () => {
      const root = await temporaryFolder("m-");
      const environment = await nodeStartEnvironment(root);
      const location = { profile: "default", runtimeRootOverride: root };

      const first = runNodeStart(environment);
      expect(first.started).toBe(true);
      const crashed = await connectNodeApi(location);
      startPids.add(crashed.status.pid);
      process.kill(crashed.status.pid, "SIGKILL");
      const runtimeDirectory = await runtimeDirectoryOf(root);
      await expect(
        access(join(runtimeDirectory, "connection.json")),
      ).resolves.toBeUndefined();
      await expect(
        access(join(runtimeDirectory, "instance.lock")),
      ).resolves.toBeUndefined();

      const restarted = runNodeStart(environment);
      expect(restarted.started).toBe(true);
      expect(restarted.instanceId).not.toBe(first.instanceId);
      const recovered = await connectNodeApi(location);
      startPids.add(recovered.status.pid);
      expect(recovered.status.instanceId).toBe(restarted.instanceId);

      expect(runNodeStart(environment)).toEqual({
        instanceId: restarted.instanceId,
        started: false,
      });
      const shutdown = await recovered.client.shutdown({
        messageId: "node_start_after_kill_shutdown_01",
      });
      expect(shutdown).toMatchObject({ accepted: true });
      await waitForFileRemoval(runtimeDirectory, "instance.lock");
    },
    3 * NODE_START_DEADLINE_MS,
  );
});
