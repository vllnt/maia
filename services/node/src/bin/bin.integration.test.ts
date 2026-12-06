import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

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

/** Starts the built Node with `environment` alone and waits for its readiness record. */
const startOnly = async (
  environment: Readonly<Record<string, string>>,
  profile: string,
) => {
  const node = spawn(
    process.execPath,
    [NODE_BIN_PATH, "--profile", profile, "--json"],
    { env: environment, stdio: ["ignore", "pipe", "pipe"] },
  );
  others.push(node);
  const ready = JSON.parse(await readReadiness(node)) as {
    readonly instanceId: string;
    readonly profile: string;
  };
  return { node, ready };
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
