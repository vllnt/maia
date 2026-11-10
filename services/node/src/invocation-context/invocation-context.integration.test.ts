import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chdir } from "node:process";
import { fileURLToPath } from "node:url";

import {
  invocationContextShowResultSchema,
  nodeApiReadyRecordSchema,
} from "@maiaos/protocol";
import { connectNodeApi } from "@maiaos/sdk/node";
import { afterEach, expect, it } from "vitest";

import { builtNodeHeadroomEnvironment } from "../testing/built-node-environment.js";

const roots = new Set<string>();
const builtChildren = new Set<ChildProcess>();
const builtNodePath = fileURLToPath(
  new URL("../../dist/bin/maia-node.mjs", import.meta.url),
);
const builtCliPath = fileURLToPath(
  new URL("../../../../apps/cli/dist/bin/maia.mjs", import.meta.url),
);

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
    await withDeadline(waitForExit(child), "built node cleanup");
  } catch {
    child.kill("SIGKILL");
    await waitForExit(child);
  }
};

afterEach(async () => {
  await Promise.all([...builtChildren].map(stopChild));
  await Promise.all(
    [...roots].map((path) => rm(path, { force: true, recursive: true })),
  );
  roots.clear();
  builtChildren.clear();
});

const withDeadline = async <T>(
  promise: Promise<T>,
  label: string,
): Promise<T> => {
  let timeout: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => {
      reject(new Error(`${label} timed out.`));
    }, 8000);
  });
  try {
    return await Promise.race([promise, deadline]);
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
  }
};

const waitForBuiltNodeReadiness = (child: ChildProcess, stderr: () => string) =>
  withDeadline(
    new Promise<unknown>((resolve, reject) => {
      let output = "";
      const onData = (chunk: Buffer): void => {
        output += chunk.toString("utf8");
        const newline = output.indexOf("\n");
        if (newline < 0) return;
        child.stdout?.off("data", onData);
        try {
          resolve(JSON.parse(output.slice(0, newline)) as unknown);
        } catch (error) {
          reject(
            error instanceof Error
              ? error
              : new Error("Built node readiness was invalid."),
          );
        }
      };
      child.stdout?.on("data", onData);
      child.once("exit", (code) => {
        reject(new Error(`maia-node exited ${String(code)}: ${stderr()}`));
      });
    }),
    "built node readiness",
  );

const startBuiltNode = async (root: string) => {
  let stderr = "";
  const child = spawn(
    process.execPath,
    [builtNodePath, "--desktop", "--json"],
    {
      env: {
        ...process.env,
        ...builtNodeHeadroomEnvironment,
        ["MAIA_NODE_COMPILE_CACHE"]: "0",
        ["MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE"]: "1",
        ["MAIA_NODE_TEST_MODE"]: "1",
        ["MAIA_NODE_TEST_RUNTIME_ROOT"]: root,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  builtChildren.add(child);
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
  });
  nodeApiReadyRecordSchema.parse(
    await waitForBuiltNodeReadiness(child, () => stderr),
  );
  return child;
};

const runContextShow = (
  root: string,
  extra: {
    readonly arguments_?: readonly string[];
    readonly cwd?: string;
    readonly env?: Readonly<NodeJS.ProcessEnv>;
  } = {},
) =>
  spawnSync(
    process.execPath,
    [builtCliPath, "context", "show", "--json", ...(extra.arguments_ ?? [])],
    {
      cwd: extra.cwd,
      encoding: "utf8",
      env: {
        ...process.env,
        ["MAIA_CLI_TEST_MODE"]: "1",
        ["MAIA_CLI_TEST_RUNTIME_ROOT"]: root,
        ["MAIA_NODE_COMPILE_CACHE"]: "0",
        ...extra.env,
      },
      timeout: 8000,
    },
  );

const compactResult = {
  actorId: "actor_local_user",
  allowedActions: ["context.show"],
  command: "context.show",
  contextRevision: "1",
  principal: { id: "client_local", kind: "client" },
} as const;

it.skipIf(process.platform === "win32")(
  "returns the authenticated Client context through built CLI, SDK, and node",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "m-ctx-"));
    roots.add(root);
    const child = await startBuiltNode(root);
    const connection = await connectNodeApi({
      profile: "default",
      runtimeRootOverride: root,
    });
    const started = process.hrtime.bigint();
    const sdkResult = await connection.client.showCurrentContext(
      {},
      { messageId: "request_context_show_sdk" },
    );
    const sdkNanoseconds = process.hrtime.bigint() - started;
    expect(invocationContextShowResultSchema.parse(sdkResult)).toEqual({
      actorId: "actor_local_user",
      allowedActions: ["context.show"],
      attachmentUsed: false,
      contextRevision: "1",
      method: "context.show",
      principal: { id: "client_local", kind: "client" },
      schemaVersion: "maia.invocation-context/v1",
    });
    expect(sdkResult.attachmentUsed).toBe(false);
    expect("nodeId" in sdkResult).toBe(false);
    expect(JSON.stringify(sdkResult)).not.toMatch(
      /socket|credential|\.sock|token|node_local/u,
    );
    expect(Number(sdkNanoseconds) / 1_000_000).toBeLessThan(150);

    const cli = runContextShow(root);
    expect(cli.error).toBeUndefined();
    expect(cli.status, cli.stderr).toBe(0);
    expect(cli.stderr).toBe("");
    expect(JSON.parse(cli.stdout)).toEqual({ ok: true, result: compactResult });
    expect(Buffer.byteLength(cli.stdout, "utf8")).toBeLessThanOrEqual(2048);
    expect(cli.stdout).not.toMatch(
      /attachmentUsed|schemaVersion|related|nodeId|node_local/u,
    );

    await connection.client.shutdown({
      messageId: "request_context_show_shutdown",
    });
    expect(await waitForExit(child)).toBe(0);
  },
  15_000,
);

it.skipIf(process.platform === "win32")(
  "ignores cwd, MAIA_SESSION_ID, and repository .maia when resolving Client context",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "m-ctx-"));
    const cwd = join(root, "cwd");
    roots.add(root);
    await mkdir(join(cwd, ".maia"), { mode: 0o700, recursive: true });
    await writeFile(join(cwd, ".maia", "session"), "session_from_repo\n");
    const child = await startBuiltNode(root);
    const previousCwd = process.cwd();
    chdir(cwd);
    try {
      const cli = runContextShow(root, {
        cwd,
        env: { ["MAIA_SESSION_ID"]: "session_from_env" },
      });
      expect(cli.status, cli.stderr).toBe(0);
      expect(JSON.parse(cli.stdout)).toEqual({
        ok: true,
        result: compactResult,
      });
    } finally {
      chdir(previousCwd);
    }
    const extra = runContextShow(root, {
      arguments_: ["--session-id", "session_argv"],
    });
    expect(extra.status).toBe(64);
    expect(JSON.parse(extra.stderr).error.code).toBe("invalid_argument");
    const connection = await connectNodeApi({
      profile: "default",
      runtimeRootOverride: root,
    });
    await connection.client.shutdown({
      messageId: "request_context_show_spoof_shutdown",
    });
    expect(await waitForExit(child)).toBe(0);
  },
  15_000,
);

it.skipIf(process.platform === "win32")(
  "returns node_context_unavailable when no authenticated node is reachable",
  () => {
    const cli = spawnSync(
      process.execPath,
      [builtCliPath, "context", "show", "--json"],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          ["MAIA_CLI_TEST_MODE"]: "1",
          ["MAIA_CLI_TEST_RUNTIME_ROOT"]: join(tmpdir(), "m-context-missing"),
          ["MAIA_NODE_COMPILE_CACHE"]: "0",
        },
        timeout: 8000,
      },
    );
    expect(cli.status).toBe(69);
    expect(cli.stdout).toBe("");
    expect(JSON.parse(cli.stderr)).toEqual({
      error: {
        code: "node_context_unavailable",
        message: "The authenticated Maia node is unavailable.",
        retryable: true,
      },
      ok: false,
    });
  },
);
