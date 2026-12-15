import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import * as Effect from "effect/Effect";

import type { CliDependencies, CliIo } from "../command-line/index.js";
import { makeCli } from "../index.js";
import { makeCliNodeOperations } from "../local-node/index.js";
import { runWithCliServices, unexpected } from "../testing/cli.js";
import {
  measured,
  NODE_STATUS,
  twoTreeStatus,
  unmeasured,
} from "../testing/node-status.js";

import { makeStatusClient } from "./client.js";
import { runNodeStatus } from "./command.js";
import { formatHumanStatus, projectStatusResult } from "./output/index.js";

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

void test("human status shows budgeted metrics, including unmeasured ones, and hides the unbudgeted", () => {
  const text = formatHumanStatus({
    command: "status",
    node: twoTreeStatus(
      {
        cpuTimeMilliseconds: measured(120),
        fileDescriptorCount: measured(10, 0, "unavailable_not_declared"),
        ioReadBytes: measured(7, 0, "unavailable_not_declared"),
        ioWriteBytes: unmeasured("unavailable_not_declared"),
        observedPeakRssBytes: {
          availableTrees: 1,
          budget: "declared_per_tree_limit",
          maximumValue: 5,
          state: "partial",
          unavailableTrees: 1,
          warningTrees: 0,
        },
        processCount: unmeasured(),
        rssBytes: measured(1_048_576, 1),
      },
      {
        nextStep: "inspect_observed_pressure",
        pressure: "observed_pressure",
      },
    ),
  });
  assert.match(
    text,
    /observations: cpu-ms max 120; rss-bytes max 1048576, 1 warning; peak-rss-bytes max 5, 1 of 2 unmeasured; processes 2 of 2 unmeasured\n/u,
  );
  assert.doesNotMatch(text, /fds|io-|ownership/u);
  assert.match(text, /capacity: 2\/128 process trees in use\n/u);
  assert.match(text, /next step: inspect per-tree pressure warnings/u);
});

void test("human status shows a degraded capacity and the ownership counts when cleanup is unknown", () => {
  const text = formatHumanStatus({
    command: "status",
    node: twoTreeStatus(
      {},
      {
        activeTrees: 1,
        admission: {
          ...NODE_STATUS.processResources.admission,
          availableTrees: 126,
          state: "degraded",
          usedTrees: 2,
        },
        cleanupUnknownTrees: 1,
        fencedTrees: 1,
        nextStep: "inspect_cleanup_unknown",
        pressure: "cleanup_unknown",
        // The Node removes the fenced tree's watcher.
        supervision: { trackedTrees: 2, watcherFibers: 1 },
      },
    ),
  });
  assert.match(text, /capacity: 2\/128 process trees in use; degraded\n/u);
  assert.match(text, /ownership: 1 fenced; 1 cleanup unknown\n/u);
  assert.match(text, /next step: inspect cleanup-unknown terminals/u);
});

void test("status names the Sessions behind CPU and memory pressure, for humans and JSON", () => {
  const node = {
    ...NODE_STATUS,
    hostHealth: {
      contributors: [
        {
          cpuPercent: 182.4,
          projectId: "project-1",
          rssBytes: 3 * 1024 ** 3,
          sampleWindowMs: 5000,
          sessionId: "s-1",
          title: "Build the index",
        },
        { projectId: "project-2", rssBytes: 1024 ** 3, sessionId: "s-2" },
      ],
      observedAt: "2026-08-01T12:00:00.000Z",
      pressure: { level: "overloaded", resources: ["cpu", "memory"] } as const,
    },
  };
  const text = formatHumanStatus({ command: "status", node });
  assert.match(
    text,
    /\n {2}pressure from Session s-1 "Build the index" \(Project project-1\): CPU 182% over 5 s, RAM 3\.0 GiB\n {2}pressure from Session s-2 \(Project project-2\): CPU unknown, RAM 1\.0 GiB\n/u,
  );
  assert.deepEqual(
    projectStatusResult(node).hostHealth?.contributors,
    node.hostHealth.contributors,
  );
  assert.doesNotMatch(
    formatHumanStatus({ command: "status", node: NODE_STATUS }),
    /pressure from Session/u,
  );
});

void test("human status reports storage a failed rollback retired as unavailable", () => {
  const text = formatHumanStatus({
    command: "status",
    node: {
      ...NODE_STATUS,
      storage: { ...NODE_STATUS.storage, integrity: "unavailable" },
    },
  });
  assert.match(text, /storage: unavailable \(wal\)\n/u);
});

void test("status names the Node's version and source commit, for humans and JSON, and neither when the Node sends none", async () => {
  const commit = "0123456789abcdef0123456789abcdef01234567";
  const built = { ...NODE_STATUS, commit, version: "0.1.0-canary.1" };
  const text = formatHumanStatus({ command: "status", node: built });
  assert.match(
    text,
    /\n {2}version: 0\.1\.0-canary\.1\n {2}commit: 0123456789abcdef0123456789abcdef01234567\n/u,
  );
  assert.doesNotMatch(
    formatHumanStatus({ command: "status", node: NODE_STATUS }),
    /version:|commit:/u,
  );

  const json = createIo();
  assert.equal(
    await runWithCliServices(
      runNodeStatus([], {
        dependencies: makeDependencies(() => Effect.succeed(built)),
        io: json.io,
        json: true,
        version: "0.0.0",
      }),
    ),
    0,
  );
  const parsed = JSON.parse(json.stdout.join("")) as {
    result: ReturnType<typeof projectStatusResult>;
  };
  assert.deepEqual(
    [parsed.result.version, parsed.result.commit],
    ["0.1.0-canary.1", commit],
  );
  const bare = projectStatusResult(NODE_STATUS);
  assert.equal("commit" in bare || "version" in bare, false);
});

void test("text status ends with this machine's runtime and state folders", async () => {
  const text = createIo();
  const status = runNodeStatus([], {
    dependencies: makeDependencies(() => Effect.succeed(NODE_STATUS)),
    io: text.io,
    json: false,
    version: "0.0.0",
  });
  assert.equal(await runWithCliServices(status), 0);
  assert.match(
    text.stdout.join(""),
    /\n {2}runtime folder \(this machine\): \S+\n {2}state folder \(this machine\): \S+[/\\]state[/\\][0-9a-f]+\n$/u,
  );
});

void test("status names a dev Node's checkout, for humans and JSON, and a detached one without a branch", () => {
  const commit = "0123456789abcdef0123456789abcdef01234567";
  const branched = {
    ...NODE_STATUS,
    checkout: { branch: "wt/fix-login", commit },
  };
  assert.match(
    formatHumanStatus({ command: "status", node: branched }),
    /\n {2}checkout: wt\/fix-login at 0123456789abcdef0123456789abcdef01234567\n/u,
  );
  assert.match(
    formatHumanStatus({
      command: "status",
      node: { ...NODE_STATUS, checkout: { commit } },
    }),
    /\n {2}checkout: \(detached\) at 0123/u,
  );
  assert.doesNotMatch(
    formatHumanStatus({ command: "status", node: NODE_STATUS }),
    /checkout:/u,
  );
  assert.deepEqual(projectStatusResult(branched).checkout, branched.checkout);
  assert.equal("checkout" in projectStatusResult(NODE_STATUS), false);
});

void test("status names missing cgroup delegation instead of hard limits, for humans and JSON", async () => {
  const undelegated = {
    ...NODE_STATUS,
    processResources: {
      ...NODE_STATUS.processResources,
      admission: {
        ...NODE_STATUS.processResources.admission,
        state: "unavailable",
      },
      capability: {
        hardLimitEnforcement: "unavailable",
        metricSampling: "unavailable",
        mode: "unavailable",
        observedPressureTermination: "disabled",
        releaseQualified: false,
        sourceCandidate: false,
      },
      nextStep: "run_node_in_delegated_cgroup",
      pressure: "cgroup_delegation_unavailable",
    },
  } as const;
  const text = formatHumanStatus({ command: "status", node: undelegated });
  assert.match(
    text,
    /process resources: cgroup_delegation_unavailable \(unavailable; hard limits unavailable\)\n/u,
  );
  assert.match(text, /capacity: 0\/128 process trees in use; unavailable\n/u);
  assert.match(
    text,
    /next step: restart the Node in a cgroup delegated to its user: a systemd user unit with Delegate=yes and DelegateSubgroup=node, or systemd-run --user -p Delegate=yes -p DelegateSubgroup=node\n/u,
  );
  assert.doesNotMatch(text, /healthy|enforced/u);

  const json = createIo();
  assert.equal(
    await runWithCliServices(
      runNodeStatus([], {
        dependencies: makeDependencies(() => Effect.succeed(undelegated)),
        io: json.io,
        json: true,
        version: "0.0.0",
      }),
    ),
    0,
  );
  const parsed = JSON.parse(json.stdout.join("")) as {
    result: ReturnType<typeof projectStatusResult>;
  };
  assert.deepEqual(parsed.result.processResources, {
    admission: { capacity: 128, state: "unavailable", usedTrees: 0 },
    capability: {
      hardLimitEnforcement: "unavailable",
      mode: "unavailable",
      releaseQualified: false,
    },
    nextStep: "run_node_in_delegated_cgroup",
    pressure: "cgroup_delegation_unavailable",
    warningTrees: 0,
  });
});

void test("status lists each vendor sandbox prerequisite of a Linux Node with its fix, for humans and JSON", async () => {
  const linux = {
    ...NODE_STATUS,
    executorHost: {
      bubblewrap: "missing",
      socat: "found",
      userNamespaces: "no_nesting",
    },
  } as const;
  const text = formatHumanStatus({ command: "status", node: linux });
  assert.match(
    text,
    /\n {2}bubblewrap: missing \(refuses Codex and coding Claude Code Sessions\); next step: the owner installs the bubblewrap package\n {2}socat: found\n {2}user namespaces: no_nesting \(refuses coding Claude Code Sessions\); next step: the owner sets kernel\.apparmor_restrict_unprivileged_userns=0 and stops enforcing the unpriv_bwrap AppArmor profile\n$/u,
  );
  assert.match(
    formatHumanStatus({
      command: "status",
      node: {
        ...linux,
        executorHost: { ...linux.executorHost, userNamespaces: "restricted" },
      },
    }),
    /user namespaces: restricted \(refuses Codex and coding Claude Code Sessions\); next step: the owner sets kernel\.apparmor_restrict_unprivileged_userns=0\n/u,
  );
  assert.match(
    formatHumanStatus({
      command: "status",
      node: {
        ...linux,
        executorHost: {
          ...linux.executorHost,
          procEnvironMitigation: { state: "gateway_only" },
        },
      },
    }),
    /\n {2}sandbox \/proc mitigation: gateway Connections only \(coding Claude Code Sessions on other Connections may fail commands on the \/proc race\)\n/u,
  );
  assert.match(
    formatHumanStatus({
      command: "status",
      node: {
        ...linux,
        executorHost: {
          ...linux.executorHost,
          procEnvironMitigation: {
            reason:
              "/etc/claude-code/managed-settings.json sets 'env', which Maia does not check",
            state: "withheld",
          },
        },
      },
    }),
    /\n {2}sandbox \/proc mitigation: withheld \(\/etc\/claude-code\/managed-settings\.json sets 'env', which Maia does not check\); next step: the owner removes that setting or narrows it to hooks and permissions\n/u,
  );
  assert.match(
    formatHumanStatus({
      command: "status",
      node: {
        ...linux,
        executorHost: { ...linux.executorHost, readDenials: "inside_tmp" },
      },
    }),
    /\n {2}read denials: inside \/tmp \(refuses Codex Sessions\); next step: the owner sets XDG_RUNTIME_DIR and XDG_STATE_HOME, or runtime\.root \(and MAIA_HOME, if the auth file is there\), to private folders outside \/tmp and restarts the Node\n/u,
  );
  assert.match(
    formatHumanStatus({
      command: "status",
      node: {
        ...linux,
        executorHost: { ...linux.executorHost, readDenials: "outside_tmp" },
      },
    }),
    /\n {2}read denials: outside \/tmp\n/u,
  );
  assert.match(
    formatHumanStatus({
      command: "status",
      node: {
        ...linux,
        executorHost: { ...linux.executorHost, readDenials: "unreadable" },
      },
    }),
    /\n {2}read denials: unreadable, a link in their paths cannot be resolved \(refuses Codex Sessions\); next step: /u,
  );
  // Other platforms send no host, and show no such line.
  assert.doesNotMatch(
    formatHumanStatus({ command: "status", node: NODE_STATUS }),
    /bubblewrap|socat|user namespaces/u,
  );

  const json = createIo();
  assert.equal(
    await runWithCliServices(
      runNodeStatus([], {
        dependencies: makeDependencies(() => Effect.succeed(linux)),
        io: json.io,
        json: true,
        version: "0.0.0",
      }),
    ),
    0,
  );
  const parsed = JSON.parse(json.stdout.join("")) as {
    result: ReturnType<typeof projectStatusResult>;
  };
  assert.deepEqual(parsed.result.executorHost, linux.executorHost);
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
  assert.match(
    human.stdout.join(""),
    /capacity: 0\/128 process trees in use\n/u,
  );
  assert.match(human.stdout.join(""), /hard limits unavailable/u);
  assert.match(human.stdout.join(""), /observations: none yet/u);
  assert.doesNotMatch(
    human.stdout.join(""),
    /cpu-ms|budget|inspect:|next step|get started|release qualified|ownership|watcher|queued|observed-pressure termination|samples are advisory/u,
  );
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
        "The local Maia node is unavailable: start it with 'maia node start', then retry.",
      retryable: true,
    },
    ok: false,
  });
});

void test("status reports why a local discovery failed and the one command to type", async () => {
  const capture = createIo();
  const root = await mkdtemp(join(tmpdir(), "maia-cli-status-"));
  const { readStatus } = makeStatusClient(
    makeCliNodeOperations({
      discoveryOptions: { profile: "node-a", runtimeRootOverride: root },
    }),
  );

  try {
    assert.equal(
      await runWithCliServices(
        runNodeStatus([], {
          dependencies: makeDependencies(readStatus),
          io: capture.io,
          json: false,
          version: "0.0.0",
        }),
      ),
      69,
    );
  } finally {
    await rm(root, { force: true, recursive: true });
  }
  assert.deepEqual(capture.stdout, []);
  assert.match(
    capture.stderr.join(""),
    /The local Maia node is unavailable: No Maia Node is running for this profile\. Start the Node: maia --profile node-a node start\n/u,
  );
});

void test("status names a kernel below Landlock ABI 6 and the upgrade, for humans", () => {
  const oldKernel = {
    ...NODE_STATUS,
    processResources: {
      ...NODE_STATUS.processResources,
      admission: {
        ...NODE_STATUS.processResources.admission,
        state: "unavailable",
      },
      capability: {
        hardLimitEnforcement: "unavailable",
        metricSampling: "unavailable",
        mode: "unavailable",
        observedPressureTermination: "disabled",
        releaseQualified: false,
        sourceCandidate: false,
      },
      nextStep: "upgrade_kernel",
      pressure: "landlock_scoped_unavailable",
    },
  } as const;
  const text = formatHumanStatus({ command: "status", node: oldKernel });
  assert.match(
    text,
    /process resources: landlock_scoped_unavailable \(unavailable; hard limits unavailable\)\n/u,
  );
  assert.match(
    text,
    /next step: upgrade the Linux kernel to 6\.12 or newer\n/u,
  );
  assert.doesNotMatch(text, /healthy|enforced/u);
});

void test("status shows whether the Node's owner enabled host-authority Sessions", () => {
  assert.doesNotMatch(
    formatHumanStatus({ command: "status", node: NODE_STATUS }),
    /host authority/u,
  );
  (["disabled", "enabled"] as const).map((hostAuthority) => {
    const node = { ...NODE_STATUS, hostAuthority };
    assert.match(
      formatHumanStatus({ command: "status", node }),
      new RegExp(`\\n  host authority: ${hostAuthority}\\n`, "u"),
    );
    assert.equal(projectStatusResult(node).hostAuthority, hostAuthority);
  });
});

void test("status names the Node's host, for humans and JSON, and no line for a Node that names none", () => {
  const named = { ...NODE_STATUS, hostName: "build-box" };
  assert.match(
    formatHumanStatus({ command: "status", node: named }),
    /\n {2}host: build-box\n/u,
  );
  assert.doesNotMatch(
    formatHumanStatus({ command: "status", node: NODE_STATUS }),
    /host:/u,
  );
  assert.equal(projectStatusResult(named).hostName, "build-box");
  assert.equal("hostName" in projectStatusResult(NODE_STATUS), false);
});
