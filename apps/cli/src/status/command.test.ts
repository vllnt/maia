import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import test from "node:test";

import * as Effect from "effect/Effect";

import type { CliDependencies, CliIo } from "../command-line/index.js";
import { makeCli } from "../index.js";
import { runWithCliServices, unexpected } from "../testing/cli.js";
import { NODE_STATUS } from "../testing/node-status.js";

import { runNodeStatus } from "./command.js";
import { projectStatusResult } from "./output/index.js";

const makeDependencies = (
  readStatus: CliDependencies["readStatus"],
): CliDependencies => ({
  acknowledgeRunDelivery: unexpected,
  acquireTerminalController: unexpected,
  attachWorkspaceRepository: unexpected,
  cancelRunQuestion: unexpected,
  checkRunInbox: unexpected,
  closeTerminal: unexpected,
  createRun: unexpected,
  createSession: unexpected,
  createTerminal: unexpected,
  getReceipt: unexpected,
  interruptTurn: unexpected,
  listProjectContext: unexpected,
  listProjects: unexpected,
  listReceipts: unexpected,
  listRuns: unexpected,
  listSessionEvents: unexpected,
  listSessions: unexpected,
  listTasks: unexpected,
  listTerminalEvents: unexpected,
  listTerminals: unexpected,
  listWorkspaces: unexpected,
  openRunQuestion: unexpected,
  readStatus,
  readTerminal: unexpected,
  recordProjectContext: unexpected,
  registerProject: unexpected,
  releaseTerminalController: unexpected,
  replyRunQuestion: unexpected,
  requestTerminalController: unexpected,
  resizeTerminal: unexpected,
  sendTurn: unexpected,
  settleRunDispatchTerminal: unexpected,
  showCurrentContext: unexpected,
  showDispatch: unexpected,
  showProject: unexpected,
  showProjectContext: unexpected,
  showRun: unexpected,
  showSession: unexpected,
  showTask: unexpected,
  showTerminal: unexpected,
  showTerminalControllerRequest: unexpected,
  showTurn: unexpected,
  showWorkspace: unexpected,
  signalTerminal: unexpected,
  startSession: unexpected,
  writeTerminalInput: unexpected,
});

const createIo = () => {
  const stderr: string[] = [];
  const stdout: string[] = [];
  const io: CliIo = {
    stderr: (text) => stderr.push(text),
    stdout: (text) => stdout.push(text),
  };
  return { io, stderr, stdout };
};

void test("prints the monitor URL for humans and the exact bootstrap result for JSON", async () => {
  const result = {
    expiresAt: "2026-08-17T12:01:00.000Z",
    instanceId: "instance_monitor",
    method: "monitor.bootstrap.create",
    url: `http://127.0.0.1:43123/#bootstrap=${"a".repeat(43)}`,
  } as const;
  const dependencies = {
    ...makeDependencies(unexpected),
    createMonitorBootstrap: () =>
      Effect.succeed({ ok: true, value: result } as const),
  };
  const cli = makeCli(dependencies);
  const human = createIo();
  const json = createIo();
  assert.equal(
    await Effect.runPromise(cli(["node", "monitor"], "0.0.0", human.io)),
    0,
  );
  assert.deepEqual(human.stdout, [`${result.url}\n`]);
  assert.equal(
    await Effect.runPromise(
      cli(["node", "monitor", "--json"], "0.0.0", json.io),
    ),
    0,
  );
  assert.deepEqual(JSON.parse(json.stdout.join("")), {
    ok: true,
    result: { command: "monitor", result },
  });
});

void test("renders bounded human and JSON status results", async () => {
  const human = createIo();
  const json = createIo();
  const dependencies = makeDependencies(() => Effect.succeed(NODE_STATUS));

  assert.equal(
    await runWithCliServices(
      runNodeStatus([], {
        dependencies,
        io: human.io,
        json: false,
        version: "0.0.0",
      }),
    ),
    0,
  );
  assert.match(human.stdout.join(""), /Maia node ready/u);
  assert.match(human.stdout.join(""), /pid: 4242/u);
  assert.match(human.stdout.join(""), /process resources: healthy/u);
  assert.match(human.stdout.join(""), /0\/128 used/u);
  assert.match(human.stdout.join(""), /hard limits unavailable/u);
  assert.match(
    human.stdout.join(""),
    /observed-pressure termination: disabled/u,
  );
  assert.match(human.stdout.join(""), /inspect: --json compact; SDK lossless/u);
  assert.match(
    human.stdout.join(""),
    /not hard enforcement or automatic kill/u,
  );
  assert.match(human.stdout.join(""), /release qualified false/u);
  assert.match(human.stdout.join(""), /cpu-ms unavailable/u);
  assert.match(human.stdout.join(""), /rss-bytes unavailable/u);
  assert.equal(
    await runWithCliServices(
      runNodeStatus([], {
        dependencies,
        io: json.io,
        json: true,
        version: "0.0.0",
      }),
    ),
    0,
  );
  const compactOutput = json.stdout.join("");
  const compactBytes = Buffer.byteLength(compactOutput, "utf8");
  const fatOutput = `${JSON.stringify({
    ok: true,
    result: { command: "status", node: NODE_STATUS },
  })}\n`;
  const fatBytes = Buffer.byteLength(fatOutput, "utf8");
  const parsed = JSON.parse(compactOutput) as {
    ok: boolean;
    result: ReturnType<typeof projectStatusResult>;
  };
  assert.deepEqual(parsed, {
    ok: true,
    result: projectStatusResult(NODE_STATUS),
  });
  assert.deepEqual(Object.keys(parsed.result), [
    "command",
    "instanceId",
    "lifecycle",
    "pid",
    "processResources",
    "profile",
    "storage",
  ]);
  assert.deepEqual(Object.keys(parsed.result.processResources), [
    "admission",
    "capability",
    "nextStep",
    "pressure",
    "warningTrees",
  ]);
  assert.deepEqual(Object.keys(parsed.result.processResources.admission), [
    "capacity",
    "state",
    "usedTrees",
  ]);
  assert.deepEqual(Object.keys(parsed.result.processResources.capability), [
    "hardLimitEnforcement",
    "mode",
    "releaseQualified",
  ]);
  assert.deepEqual(Object.keys(parsed.result.storage), [
    "integrity",
    "journalMode",
    "schemaVersion",
  ]);
  assert.equal(parsed.result.processResources.warningTrees, 0);
  assert.equal("node" in parsed.result, false);
  assert.equal("method" in parsed.result, false);
  assert.equal("startedAt" in parsed.result, false);
  assert.doesNotMatch(
    compactOutput,
    /observations|schemaTag|startedAt|"method"/u,
  );
  assert.equal(compactBytes, 442);
  assert.equal(compactBytes <= Math.floor(fatBytes * 0.75), true);
  assert.equal(compactBytes <= 512, true);
  assert.equal(compactBytes <= 64 * 1024, true);
  assert.equal(fatBytes, 1740);
  assert.deepEqual(human.stderr, []);
  assert.deepEqual(json.stderr, []);
});

void test("isolates simultaneous profile-selected CLI invocations", async () => {
  const selected: (string | undefined)[] = [];
  const cli = makeCli((profile) => {
    selected.push(profile);
    return makeDependencies(() =>
      Effect.succeed({ ...NODE_STATUS, profile: profile ?? "default" }),
    );
  });
  const first = createIo();
  const second = createIo();
  const defaultCapture = createIo();

  const [firstExit, secondExit, defaultExit] = await Effect.runPromise(
    Effect.all(
      [
        cli(["--profile", "alpha", "status", "--json"], "0.0.0", first.io),
        cli(["--json", "--profile", "beta", "status"], "0.0.0", second.io),
        cli(["status", "--json"], "0.0.0", defaultCapture.io),
      ],
      { concurrency: "unbounded" },
    ),
  );

  assert.deepEqual([firstExit, secondExit, defaultExit], [0, 0, 0]);
  assert.deepEqual(
    selected.toSorted(),
    ["alpha", "beta", undefined].toSorted(),
  );
  assert.equal(JSON.parse(first.stdout.join("")).result.profile, "alpha");
  assert.equal(JSON.parse(second.stdout.join("")).result.profile, "beta");
  assert.equal(
    JSON.parse(defaultCapture.stdout.join("")).result.profile,
    "default",
  );
});

void test("returns a stable unavailable result", async () => {
  const capture = createIo();
  const dependencies = makeDependencies(() =>
    Effect.fail(new Error("private detail")),
  );

  assert.equal(
    await runWithCliServices(
      runNodeStatus([], {
        dependencies,
        io: capture.io,
        json: true,
        version: "0.0.0",
      }),
    ),
    69,
  );
  assert.deepEqual(capture.stdout, []);
  assert.deepEqual(JSON.parse(capture.stderr.join("")), {
    error: {
      code: "node_unavailable",
      message:
        "The local Maia node is unavailable: start it with 'maia-node --desktop', or 'pnpm dev:node' in a dev worktree, then retry.",
      retryable: true,
    },
    ok: false,
  });
});
