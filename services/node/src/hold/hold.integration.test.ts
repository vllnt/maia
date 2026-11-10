import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

import {
  holdPlaceConfirmResultSchema,
  holdPlacePreviewResultSchema,
  holdReleaseConfirmResultSchema,
  holdReleasePreviewResultSchema,
} from "@maiaos/protocol";
import { connectNodeApi } from "@maiaos/sdk/node";
import { afterEach, expect, it, vi } from "vitest";

import { builtNodeHeadroomEnvironment } from "../testing/built-node-environment.js";

const NODE_BIN = fileURLToPath(
  new URL("../../dist/bin/maia-node.mjs", import.meta.url),
);
const CLI_BIN = fileURLToPath(
  new URL("../../../../apps/cli/dist/bin/maia.mjs", import.meta.url),
);
const ADMISSION_BUDGET_MS = 100;
const TRIALS = 20;
const children = new Set<ChildProcess>();
const roots = new Set<string>();

vi.setConfig({ testTimeout: 60_000 });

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

const testEnvironment = (root: string, node: boolean): NodeJS.ProcessEnv => {
  const environment = { ...process.env };
  environment[`${node ? "MAIA_NODE" : "MAIA_CLI"}_TEST_MODE`] = "1";
  environment[`${node ? "MAIA_NODE" : "MAIA_CLI"}_TEST_RUNTIME_ROOT`] = root;
  if (node) {
    Object.assign(environment, builtNodeHeadroomEnvironment);
    environment.MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE = "1";
  }
  environment.MAIA_NODE_COMPILE_CACHE = "0";
  return environment;
};

/** Runs the built CLI with optional JSON stdin; never echoes stdout on failure. */
const runCli = (
  root: string,
  arguments_: readonly string[],
  input?: unknown,
) => {
  const result = spawnSync(process.execPath, [CLI_BIN, ...arguments_], {
    encoding: "utf8",
    env: testEnvironment(root, false),
    ...(input === undefined ? {} : { input: JSON.stringify(input) }),
    maxBuffer: 64 * 1024,
    timeout: 8000,
  });
  expect(result.error).toBeUndefined();
  return {
    status: result.status,
    stderr: result.stderr,
    stdout: result.stdout,
  };
};

/** The `result.result` payload of a successful `--json` run. */
const jsonResult = (output: {
  readonly status: null | number;
  readonly stdout: string;
}): unknown => {
  expect(output.status).toBe(0);
  const parsed: unknown = JSON.parse(output.stdout);
  const outer =
    typeof parsed === "object" && parsed !== null && "result" in parsed
      ? parsed.result
      : undefined;
  return typeof outer === "object" && outer !== null && "result" in outer
    ? outer.result
    : undefined;
};

const projectIdentity = (value: unknown) => {
  const record =
    typeof value === "object" && value !== null
      ? Object.fromEntries(Object.entries(value))
      : {};
  const { projectId, workspaceId } = record;
  if (typeof projectId !== "string" || typeof workspaceId !== "string")
    throw new Error("project add returned no identity");
  return { projectId, workspaceId };
};

const initializeRepository = async (root: string): Promise<string> => {
  const repository = join(root, "repository");
  await mkdir(repository);
  await writeFile(join(repository, "README.md"), "hold\n");
  const git = (arguments_: readonly string[]) =>
    spawnSync("/usr/bin/git", ["-C", repository, ...arguments_], {
      encoding: "utf8",
      timeout: 5000,
    });
  expect(git(["init", "--quiet"]).status).toBe(0);
  expect(git(["add", "README.md"]).status).toBe(0);
  expect(
    git([
      "-c",
      "user.name=Maia Test",
      "-c",
      "user.email=maia@example.invalid",
      "commit",
      "--quiet",
      "-m",
      "fixture",
    ]).status,
  ).toBe(0);
  return repository;
};

const percentile95 = (samples: readonly number[]): number =>
  samples.toSorted((left, right) => left - right)[
    Math.ceil(samples.length * 0.95) - 1
  ] ?? Number.POSITIVE_INFINITY;

type Sdk = Awaited<ReturnType<typeof connectNodeApi>>["client"];

const requestOptions = () => ({
  messageId: `request_${randomUUID().replaceAll("-", "")}`,
});

/** One SDK hold cycle over real HTTP: rejection latency after the receipt, then release. */
const measureAdmission = async (
  sdk: Sdk,
  input: { readonly projectId: string; readonly workspaceId: string },
): Promise<number> => {
  const commandId = `command_${randomUUID().replaceAll("-", "")}`;
  const preview = await sdk.previewHoldPlace(
    {
      commandId,
      reason: "Measured drill",
      running: "keep",
      targets: [{ id: input.projectId, kind: "project" }],
    },
    requestOptions(),
  );
  const placed = await sdk.confirmHoldPlace(
    {
      commandId,
      inputDigest: preview.inputDigest,
      proof: preview.proof,
      reason: preview.reason,
      running: preview.running,
      targets: preview.targets,
    },
    requestOptions(),
  );
  const receivedAt = performance.now();
  const create = {
    commandId: `command_${randomUUID().replaceAll("-", "")}`,
    expectedRevision: "0" as const,
    workspaceId: input.workspaceId,
  };
  await expect(
    sdk.createSession(create, requestOptions()),
  ).rejects.toMatchObject({ remoteError: { code: "held" } });
  const latency = performance.now() - receivedAt;
  const releaseId = `command_${randomUUID().replaceAll("-", "")}`;
  const release = await sdk.previewHoldRelease(
    { commandId: releaseId, expectedRevision: "1", holdId: placed.hold.id },
    requestOptions(),
  );
  await sdk.confirmHoldRelease(
    {
      commandId: releaseId,
      expectedRevision: "1",
      holdId: placed.hold.id,
      inputDigest: release.inputDigest,
      proof: release.proof,
    },
    requestOptions(),
  );
  return latency;
};

it("built CLI and SDK place, enforce and release a hold over the authenticated Node API", async () => {
  const root = await mkdtemp(join(tmpdir(), "maia-hold-"));
  roots.add(root);
  const child = spawn(process.execPath, [NODE_BIN, "--desktop", "--json"], {
    env: testEnvironment(root, true),
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.add(child);
  /* Drain diagnostics so a full stderr pipe never blocks the Node. */
  child.stderr?.resume();
  await waitForReady(child);
  const repository = await initializeRepository(root);
  const { projectId, workspaceId } = projectIdentity(
    jsonResult(runCli(root, ["--json", "project", "register", repository])),
  );

  const preview = holdPlacePreviewResultSchema.parse(
    jsonResult(
      runCli(root, ["--json", "hold", "place", "--input-stdin", "--dry-run"], {
        commandId: "command_built_hold",
        reason: "Built drill",
        running: "stop",
        targets: [{ id: projectId, kind: "project" }],
      }),
    ),
  );
  expect(preview.sessions).toEqual([]);
  const confirmed = runCli(
    root,
    ["--json", "hold", "place", "--confirm-stdin"],
    {
      commandId: preview.commandId,
      inputDigest: preview.inputDigest,
      proof: preview.proof,
      reason: preview.reason,
      running: preview.running,
      targets: preview.targets,
    },
  );
  const placed = holdPlaceConfirmResultSchema.parse(jsonResult(confirmed));
  expect(placed.receipt.target).toEqual({ id: preview.holdId, type: "hold" });
  expect(confirmed.stdout.includes(preview.proof)).toBe(false);

  const held = runCli(root, [
    "--json",
    "session",
    "create",
    "--workspace",
    workspaceId,
  ]);
  expect(held.status).toBe(75);
  expect(JSON.parse(held.stderr)).toMatchObject({
    error: { code: "held", retryable: false },
  });
  expect(held.stderr).toContain(preview.holdId);
  const listed = runCli(root, ["hold", "list", "--state", "active"]);
  expect(listed.status).toBe(0);
  expect(listed.stdout).toMatch(
    new RegExp(`^${preview.holdId} +active +stop `, "mu"),
  );

  const releasePreview = holdReleasePreviewResultSchema.parse(
    jsonResult(
      runCli(
        root,
        ["--json", "hold", "release", "--input-stdin", "--dry-run"],
        {
          commandId: "command_built_release",
          expectedRevision: "1",
          holdId: preview.holdId,
        },
      ),
    ),
  );
  const released = holdReleaseConfirmResultSchema.parse(
    jsonResult(
      runCli(root, ["--json", "hold", "release", "--confirm-stdin"], {
        commandId: releasePreview.commandId,
        expectedRevision: releasePreview.expectedRevision,
        holdId: releasePreview.holdId,
        inputDigest: releasePreview.inputDigest,
        proof: releasePreview.proof,
      }),
    ),
  );
  expect(released.hold).toMatchObject({ revision: "2", state: "released" });
  expect(
    runCli(root, ["--json", "session", "create", "--workspace", workspaceId])
      .status,
  ).toBe(0);

  const connection = await connectNodeApi({ runtimeRootOverride: root });
  const samples = await Array.from({ length: TRIALS }).reduce<
    Promise<readonly number[]>
  >(
    async (previous) => [
      ...(await previous),
      await measureAdmission(connection.client, { projectId, workspaceId }),
    ],
    Promise.resolve([]),
  );
  const p95Ms = percentile95(samples);
  process.stdout.write(
    `${JSON.stringify({ budgetMs: ADMISSION_BUDGET_MS, maxMs: Math.max(...samples), measure: "hold_admission_rejection_over_http", p95Ms, trials: samples.length })}\n`,
  );
  expect(p95Ms).toBeLessThan(ADMISSION_BUDGET_MS);

  await connection.client.shutdown(requestOptions());
  expect(await waitForExit(child)).toBe(0);
  children.delete(child);
});
