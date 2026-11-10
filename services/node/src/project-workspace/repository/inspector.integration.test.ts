import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { watch } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { nodeApiReadyRecordSchema } from "@maiaos/protocol";
import { MaiaClientError } from "@maiaos/sdk";
import { connectNodeApi } from "@maiaos/sdk/node";
import { afterEach, describe, expect, it } from "vitest";

import { builtNodeHeadroomEnvironment } from "../../testing/built-node-environment.js";

const NODE_BIN_PATH = fileURLToPath(
  new URL("../../../dist/bin/maia-node.mjs", import.meta.url),
);
const PROCESS_DEADLINE_MS = 8000;
const PROCESS_MAX_OUTPUT_BYTES = 64 * 1024;
const children = new Set<ChildProcess>();
const roots = new Set<string>();

const withDeadline = async <TValue>(
  promise: Promise<TValue>,
  label: string,
): Promise<TValue> => {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`${label} exceeded its deadline.`));
    }, PROCESS_DEADLINE_MS);
  });
  try {
    return await Promise.race([promise, deadline]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
};

const waitForExit = (child: ChildProcess): Promise<null | number> => {
  if (child.exitCode !== null) return Promise.resolve(child.exitCode);
  return new Promise((resolve) => {
    child.once("exit", resolve);
  });
};

const stopChild = async (child: ChildProcess): Promise<void> => {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  try {
    await withDeadline(waitForExit(child), "node cleanup");
  } catch {
    child.kill("SIGKILL");
    await waitForExit(child);
  }
};

afterEach(async () => {
  await Promise.all([...children].map((child) => stopChild(child)));
  await Promise.all(
    [...roots].map((root) => rm(root, { force: true, recursive: true })),
  );
  children.clear();
  roots.clear();
});

const runGit = (git: string, root: string, arguments_: readonly string[]) => {
  const result = spawnSync(git, ["-C", root, ...arguments_], {
    encoding: "utf8",
    maxBuffer: PROCESS_MAX_OUTPUT_BYTES,
    timeout: PROCESS_DEADLINE_MS,
  });
  expect(result.error).toBeUndefined();
  expect(result.signal).toBeNull();
  expect(result.status, result.stderr).toBe(0);
};

const resolveGitExecutable = (): string => {
  const result = spawnSync("git", ["--version"], {
    encoding: "utf8",
    maxBuffer: PROCESS_MAX_OUTPUT_BYTES,
    timeout: PROCESS_DEADLINE_MS,
  });
  expect(result.error).toBeUndefined();
  expect(result.signal).toBeNull();
  expect(result.status, result.stderr).toBe(0);
  return "git";
};

const makeRepository = async (parent: string, name: string, git: string) => {
  const root = join(parent, name);
  await mkdir(root, { mode: 0o700 });
  runGit(git, root, ["init", "--quiet"]);
  runGit(git, root, ["config", "user.email", "maia@example.invalid"]);
  runGit(git, root, ["config", "user.name", "Maia Test"]);
  await writeFile(join(root, "README.md"), `# ${name}\n`, "utf8");
  runGit(git, root, ["add", "README.md"]);
  runGit(git, root, ["commit", "--quiet", "--message", "initial"]);
  return root;
};

const waitForMatchingFiles = async (
  directory: string,
  prefix: string,
  count: number,
): Promise<readonly string[]> => {
  const watchedDirectory = await realpath(directory);
  let watcher: ReturnType<typeof watch> | undefined;
  try {
    return await withDeadline(
      new Promise((resolve, reject) => {
        const inspect = (): void => {
          void readdir(watchedDirectory)
            .then((entries) => {
              const matches = entries.filter((entry) =>
                entry.startsWith(prefix),
              );
              if (matches.length >= count) resolve(matches);
            })
            .catch(reject);
        };
        watcher = watch(watchedDirectory, { persistent: false }, inspect);
        watcher.once("error", reject);
        inspect();
      }),
      `files matching ${prefix}`,
    );
  } finally {
    watcher?.close();
  }
};

const waitForReadiness = (child: ChildProcess, readStderr: () => string) =>
  withDeadline(
    new Promise<ReturnType<typeof nodeApiReadyRecordSchema.parse>>(
      (resolve, reject) => {
        let output = "";
        const onData = (chunk: Buffer): void => {
          output += chunk.toString("utf8");
          const newline = output.indexOf("\n");
          if (newline < 0) return;
          child.stdout?.off("data", onData);
          try {
            resolve(
              nodeApiReadyRecordSchema.parse(
                JSON.parse(output.slice(0, newline)) as unknown,
              ),
            );
          } catch (error) {
            reject(
              error instanceof Error
                ? error
                : new Error("The readiness record is invalid."),
            );
          }
        };
        child.stdout?.on("data", onData);
        child.once("exit", (code) => {
          reject(
            new Error(`maia-node exited ${String(code)}: ${readStderr()}`),
          );
        });
      },
    ),
    "node readiness",
  );

const startNode = async (root: string, gitDriver: string) => {
  let stderr = "";
  const child = spawn(
    process.execPath,
    [NODE_BIN_PATH, "--desktop", "--json"],
    {
      env: {
        ...process.env,
        ...builtNodeHeadroomEnvironment,
        ["MAIA_NODE_COMPILE_CACHE"]: "0",
        ["MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE"]: "1",
        ["MAIA_NODE_TEST_GIT_DRIVER"]: gitDriver,
        ["MAIA_NODE_TEST_MODE"]: "1",
        ["MAIA_NODE_TEST_REPOSITORY_CLEANUP_BARRIER"]: "1",
        ["MAIA_NODE_TEST_RUNTIME_ROOT"]: root,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  children.add(child);
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
  });
  await waitForReadiness(child, () => stderr);
  return child;
};

const makeControllableGit = async (
  directory: string,
  realGit: string,
): Promise<{ readonly allowPath: string; readonly driverPath: string }> => {
  const allowPath = join(directory, "allow-real-git");
  const driverPath = join(directory, "git-driver.cjs");
  await writeFile(
    driverPath,
    `const fs = require("node:fs"); const { spawn, spawnSync } = require("node:child_process"); const path = require("node:path"); if (fs.existsSync(${JSON.stringify(allowPath)})) { const result = spawnSync(${JSON.stringify(realGit)}, process.argv.slice(2), { env: process.env, stdio: "inherit" }); process.exit(result.status ?? 1); } const child = spawn(process.execPath, ["--eval", "setInterval(() => undefined, 1000)"], { detached: false, stdio: ["ignore", process.stdout, "ignore"] }); const receipt = path.join(${JSON.stringify(directory)}, "git-process-" + String(process.pid) + ".json"); const prepared = path.join(${JSON.stringify(directory)}, ".git-process-prepared-" + String(process.pid) + ".json"); fs.writeFileSync(prepared, JSON.stringify([process.pid, child.pid]), { encoding: "utf8", flag: "wx", mode: 0o600 }); fs.renameSync(prepared, receipt); setInterval(() => undefined, 1000);\n`,
    "utf8",
  );
  return { allowPath, driverPath };
};

const readRecordedProcessIds = async (path: string): Promise<number[]> => {
  const content = await readFile(path, "utf8");
  const parsed = JSON.parse(content) as unknown;
  if (
    !Array.isArray(parsed) ||
    parsed.some(
      (value) => typeof value !== "number" || !Number.isSafeInteger(value),
    )
  ) {
    throw new TypeError("The recorded Git process identifiers are invalid.");
  }
  return parsed.filter((value): value is number => typeof value === "number");
};

const processIsRunning = (processId: number): boolean => {
  const observation = spawnSync(
    "/bin/ps",
    ["-o", "state=", "-p", String(processId)],
    { encoding: "utf8", maxBuffer: 4096, timeout: 1000 },
  );
  const state = observation.stdout.trim();
  if (observation.status === 1 && state === "") return false;
  if (observation.error !== undefined || observation.status !== 0) {
    throw observation.error ?? new Error("The process state is unavailable.");
  }
  return !state.startsWith("Z");
};

const waitForProcessesStopped = (processIds: readonly number[]) =>
  withDeadline(
    new Promise<void>((resolve, reject) => {
      const poll = (): void => {
        try {
          if (processIds.every((processId) => !processIsRunning(processId))) {
            resolve();
            return;
          }
          setTimeout(poll, 25);
        } catch (error) {
          reject(
            error instanceof Error
              ? error
              : new Error("The process state could not be inspected."),
          );
        }
      };
      poll();
    }),
    "Git process-tree cleanup",
  );

describe("project workspace IPC cancellation", () => {
  it(
    "reaps Git trees, restores inspector permits, and keeps the node healthy",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "m-"));
      roots.add(root);
      const repositories = join(root, "repositories");
      const gitDirectory = join(root, "git-bin");
      await mkdir(repositories, { mode: 0o700 });
      await mkdir(gitDirectory, { mode: 0o700 });
      const realGit = resolveGitExecutable();
      const first = await makeRepository(repositories, "first", realGit);
      const second = await makeRepository(repositories, "second", realGit);
      const control = await makeControllableGit(gitDirectory, realGit);
      const child = await startNode(root, control.driverPath);
      const connection = await connectNodeApi({
        profile: "default",
        runtimeRootOverride: root,
      });
      const abort = new AbortController();
      const cancelled = connection.client.registerProject(
        {
          commandId: "command_cancelled_git_inspection",
          expectedRevision: "0",
          name: "Cancelled",
          rootPath: first,
        },
        { messageId: "request_cancelled_git_inspection", signal: abort.signal },
      );
      const processFiles = await waitForMatchingFiles(
        gitDirectory,
        "git-process-",
        2,
      );
      abort.abort();
      await expect(cancelled).rejects.toBeInstanceOf(MaiaClientError);
      await waitForMatchingFiles(root, "repository-cleanup-", 2);
      const recordedProcessIds = await Promise.all(
        processFiles.map((file) =>
          readRecordedProcessIds(join(gitDirectory, file)),
        ),
      );
      expect(
        recordedProcessIds.every((processIds) => processIds.length === 2),
      ).toBe(true);
      await waitForProcessesStopped(recordedProcessIds.flat());

      await writeFile(control.allowPath, "allow\n", "utf8");
      const [firstResult, secondResult] = await Promise.all([
        connection.client.registerProject(
          {
            commandId: "command_after_cancel_first",
            expectedRevision: "0",
            name: "First",
            rootPath: first,
          },
          { messageId: "request_after_cancel_first" },
        ),
        connection.client.registerProject(
          {
            commandId: "command_after_cancel_second",
            expectedRevision: "0",
            name: "Second",
            rootPath: second,
          },
          { messageId: "request_after_cancel_second" },
        ),
      ]);
      expect(firstResult.delivery).toBe("new");
      expect(secondResult.delivery).toBe("new");
      await expect(
        connection.client.status({ messageId: "request_after_cancel_status" }),
      ).resolves.toMatchObject({ lifecycle: "ready" });
      await connection.client.shutdown({
        messageId: "request_after_cancel_shutdown",
      });
      expect(await waitForExit(child)).toBe(0);
    },
    PROCESS_DEADLINE_MS * 2,
  );
});
