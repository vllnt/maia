import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { teamWorkspaceBootstrapApplyResultSchema } from "@maiaos/protocol";
import { afterEach, expect, it, vi } from "vitest";

import { builtNodeHeadroomEnvironment } from "../testing/built-node-environment.js";

import { PTY_RUNNER } from "./testing/pty-runner.js";

const NODE_BIN = fileURLToPath(
  new URL("../../dist/bin/maia-node.mjs", import.meta.url),
);
const CLI_BIN = fileURLToPath(
  new URL("../../../../apps/cli/dist/bin/maia.mjs", import.meta.url),
);
const PROFILE = "boot";
const AMBIENT = new Set(["MAIA_NO_INPUT", "MAIA_NODE", "MAIA_PROFILE"]);
const children = new Set<ChildProcess>();
const roots = new Set<string>();

const hasPseudoTerminal =
  process.platform !== "win32" &&
  spawnSync("python3", ["-I", "-c", "import pty"]).status === 0;
const terminalIt = it.skipIf(!hasPseudoTerminal);

vi.setConfig({ testTimeout: 90_000 });

type Workspace = {
  readonly environment: NodeJS.ProcessEnv;
  readonly root: string;
};

type TerminalRun = {
  readonly answered: boolean;
  readonly exitCode: number;
  readonly output: string;
};

type Answer = "confirm" | "none" | "wrong";

const waitForExit = (child: ChildProcess): Promise<null | number> =>
  child.exitCode === null
    ? new Promise((resolve) => child.once("exit", resolve))
    : Promise.resolve(child.exitCode);

afterEach(async () => {
  await Promise.all(
    [...children].map(async (child) => {
      if (child.exitCode === null) child.kill("SIGKILL");
      await waitForExit(child);
    }),
  );
  await Promise.all(
    [...roots].map((root) => rm(root, { force: true, recursive: true })),
  );
  children.clear();
  roots.clear();
});

const makeWorkspace = async (): Promise<Workspace> => {
  const root = await mkdtemp(join(tmpdir(), "mbs-"));
  roots.add(root);
  const shim = join(root, "shim");
  await mkdir(shim);
  await writeFile(
    join(shim, "maia-node"),
    `#!/bin/sh\nexec "${process.execPath}" "${NODE_BIN}" "$@"\n`,
    { mode: 0o755 },
  );
  const environment: NodeJS.ProcessEnv = {
    ...Object.fromEntries(
      Object.entries(process.env).filter(([name]) => !AMBIENT.has(name)),
    ),
    ...Object.fromEntries([
      ["MAIA_CLI_TEST_MODE", "1"],
      ["MAIA_CLI_TEST_RUNTIME_ROOT", root],
      ...Object.entries(builtNodeHeadroomEnvironment),
      ["MAIA_NODE_COMPILE_CACHE", "0"],
      ["MAIA_NODE_TEST_MODE", "1"],
      ["MAIA_NODE_TEST_RUNTIME_ROOT", root],
      ["PATH", `${shim}:${process.env.PATH ?? ""}`],
    ]),
  };
  return { environment, root };
};

const bootstrapArguments = (commandId?: string): readonly string[] => [
  "--json",
  "--profile",
  PROFILE,
  "node",
  "bootstrap",
  "--owner-name",
  "Ada",
  "--workspace-name",
  "Ada's Workspace",
  ...(commandId === undefined ? [] : ["--command-id", commandId]),
];

const parseTerminalRun = (text: string): TerminalRun => {
  const parsed: unknown = JSON.parse(text);
  if (
    typeof parsed === "object" &&
    parsed !== null &&
    "answered" in parsed &&
    "exitCode" in parsed &&
    "output" in parsed &&
    typeof parsed.answered === "boolean" &&
    typeof parsed.exitCode === "number" &&
    typeof parsed.output === "string"
  )
    return {
      answered: parsed.answered,
      exitCode: parsed.exitCode,
      output: parsed.output,
    };
  throw new Error("The terminal runner returned no result.");
};

const inTerminal = (
  workspace: Workspace,
  cliArguments: readonly string[],
  options: { readonly answer: Answer; readonly controlling?: boolean },
): TerminalRun => {
  const result = spawnSync("python3", ["-I", "-c", PTY_RUNNER], {
    encoding: "utf8",
    env: {
      ...workspace.environment,
      ...Object.fromEntries([
        ["MAIA_PTY_ANSWER", options.answer],
        [
          "MAIA_PTY_ARGV",
          JSON.stringify([process.execPath, CLI_BIN, ...cliArguments]),
        ],
        ["MAIA_PTY_CONTROLLING", options.controlling === false ? "0" : "1"],
      ]),
    },
    maxBuffer: 1024 * 1024,
    timeout: 80_000,
  });
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(0);
  return parseTerminalRun(result.stdout);
};

const lastJson = (output: string): unknown => {
  const line = output
    .split(/\r?\n/u)
    .findLast((candidate) => candidate.startsWith('{"ok":'));
  return line === undefined ? undefined : JSON.parse(line);
};

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null
    ? Object.fromEntries(Object.entries(value))
    : {};

const resultOf = (output: string): unknown =>
  record(record(lastJson(output)).result).result;

const waitForReady = (child: ChildProcess): Promise<void> =>
  new Promise((resolve, reject) => {
    let output = "";
    const timer = setTimeout(() => {
      reject(new Error("Node readiness timed out."));
    }, 8000);
    child.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
      if (!output.includes('"maia.node-api.ready"')) return;
      clearTimeout(timer);
      resolve();
    });
    child.once("exit", () => {
      clearTimeout(timer);
      reject(new Error("Node exited before readiness."));
    });
  });

const startOrdinaryNode = async (
  workspace: Workspace,
): Promise<ChildProcess> => {
  const child = spawn(
    process.execPath,
    [NODE_BIN, "--desktop", "--profile", PROFILE, "--json"],
    { env: workspace.environment, stdio: ["ignore", "pipe", "pipe"] },
  );
  children.add(child);
  child.stderr?.resume();
  await waitForReady(child);
  return child;
};

const stopNode = async (child: ChildProcess): Promise<void> => {
  child.kill("SIGTERM");
  await waitForExit(child);
};

const confirmed = (workspace: Workspace, commandId?: string) => {
  const run = inTerminal(workspace, bootstrapArguments(commandId), {
    answer: "confirm",
  });
  expect(run.answered).toBe(true);
  expect(run.exitCode).toBe(0);
  return resultOf(run.output);
};

terminalIt(
  "a person at the controlling terminal bootstraps the first owner exactly once",
  async () => {
    const workspace = await makeWorkspace();
    const applied = confirmed(workspace, "command_bootstrap_one");
    const parsed = teamWorkspaceBootstrapApplyResultSchema.safeParse(applied);
    expect(parsed.success).toBe(true);
    expect(parsed.success ? parsed.data : undefined).toMatchObject({
      commandId: "command_bootstrap_one",
      delivery: "new",
      method: "team-workspace.bootstrap.apply",
      role: "owner",
    });

    const second = inTerminal(workspace, bootstrapArguments(), {
      answer: "confirm",
    });
    expect(second.exitCode).toBe(70);
    expect(second.answered).toBe(false);
    expect(second.output).toContain("This Node already has an owner.");
  },
);

terminalIt(
  "the stored receipt reconstructs the exact apply result",
  async () => {
    const workspace = await makeWorkspace();
    const applied = confirmed(workspace, "command_bootstrap_two");
    const node = await startOrdinaryNode(workspace);
    const shown = spawnSync(
      process.execPath,
      [
        CLI_BIN,
        "--json",
        "--profile",
        PROFILE,
        "receipt",
        "show",
        "command_bootstrap_two",
      ],
      { encoding: "utf8", env: workspace.environment, timeout: 15_000 },
    );
    await stopNode(node);
    expect(shown.status).toBe(0);
    const stored = record(resultOf(shown.stdout));
    expect(stored.method).toBe("receipt.get");
    expect(applied).toEqual({
      ...record(stored.result),
      receipt: stored.receipt,
    });
  },
);

terminalIt(
  "a different phrase cancels and leaves the Node unowned",
  async () => {
    const workspace = await makeWorkspace();
    const wrong = inTerminal(workspace, bootstrapArguments(), {
      answer: "wrong",
    });
    expect(wrong.answered).toBe(true);
    expect(wrong.exitCode).toBe(1);
    expect(wrong.output).toContain("Cancelled; nothing changed.");
    expect(lastJson(wrong.output)).toBeUndefined();
    expect(confirmed(workspace)).toMatchObject({ delivery: "new" });
  },
);

terminalIt(
  "a terminal that is not the controlling terminal cannot confirm",
  async () => {
    const workspace = await makeWorkspace();
    const run = inTerminal(workspace, bootstrapArguments(), {
      answer: "confirm",
      controlling: false,
    });
    expect(run.exitCode).toBe(64);
    expect(run.answered).toBe(false);
    expect(run.output).toContain("No controlling terminal");
    expect(confirmed(workspace)).toMatchObject({ delivery: "new" });
  },
);

terminalIt(
  "an ordinary Node already running for the profile is never bootstrapped",
  async () => {
    const workspace = await makeWorkspace();
    const node = await startOrdinaryNode(workspace);
    const refused = inTerminal(workspace, bootstrapArguments(), {
      answer: "confirm",
    });
    await stopNode(node);
    expect(refused.exitCode).toBe(70);
    expect(refused.answered).toBe(false);
    expect(refused.output).toContain(
      "This Node was not started with a bootstrap channel.",
    );
    expect(confirmed(workspace)).toMatchObject({ delivery: "new" });
  },
);

it("standard input that is not a terminal is refused before a Node starts", async () => {
  const workspace = await makeWorkspace();
  const result = spawnSync(
    process.execPath,
    [CLI_BIN, ...bootstrapArguments()],
    {
      encoding: "utf8",
      env: workspace.environment,
      input: `YES preview_anything\n`,
      timeout: 15_000,
    },
  );
  expect(result.status).toBe(64);
  expect(result.stderr).toContain("A person must confirm at a terminal");
  expect(await readdir(workspace.root)).toEqual(["shim"]);
});
