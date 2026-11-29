import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import * as Effect from "effect/Effect";
import { constVoid } from "effect/Function";

import { type CliIo, makeCli } from "../index.js";
import { connectLocalNode } from "../local-node/index.js";
import { NODE_STATUS } from "../testing/node-status.js";
import {
  scriptedConnection,
  scriptedDependencies,
  scriptedTransport,
} from "../testing/scripted-node.js";

const at = "2026-11-29T12:00:00.000Z";
const busy = {
  createdAt: at,
  id: "session_busy",
  projectId: "project_01",
  revision: "3",
  schemaVersion: 4,
  state: "running",
  updatedAt: at,
  workspaceId: "workspace_01",
  workspaceRevision: "1",
} as const;

/** An empty runtime folder: the real SDK discovery there finds no Node. */
const EMPTY_RUNTIME = mkdtempSync(join(tmpdir(), "maia-cli-lifecycle-"));
test.after(() => {
  rmSync(EMPTY_RUNTIME, { force: true, recursive: true });
});

type Launch = { readonly exits?: number; readonly serves: boolean };

/**
 * One machine's Node as the CLI sees it: discovery finds it while it runs and
 * finds nothing otherwise, the real SDK client asks it for its active
 * Sessions and its shutdown, and each launch starts a new instance unless the
 * test makes it exit first.
 */
const fakeMachine = (
  input: {
    readonly launches?: readonly Launch[];
    readonly running?: boolean;
    readonly sessions?: readonly (typeof busy)[];
  } = {},
) => {
  const state = {
    instance: input.running === true ? 1 : 0,
    launched: [] as (string | undefined)[],
    methods: [] as string[],
    onList: constVoid,
    refuseShutdown: false,
    running: input.running === true,
    sessions: input.sessions ?? [],
  };
  const transport = scriptedTransport((payload) => {
    const method = String(Reflect.get(new Object(payload), "method"));
    state.methods.push(method);
    if (method === "node.shutdown" && state.refuseShutdown)
      return {
        error: { code: "role_denied", message: "Denied.", retryable: false },
        ok: false,
      };
    if (method === "node.shutdown") {
      state.running = false;
      return { ok: true, result: { accepted: true, method } };
    }
    const items = state.sessions;
    state.onList();
    return { ok: true, result: { items, method } };
  });
  const dependencies = scriptedDependencies(
    (options) =>
      state.running
        ? Effect.succeed(
            scriptedConnection(transport, {
              ...NODE_STATUS,
              instanceId: `instance_${String(state.instance)}`,
            }),
          )
        : connectLocalNode({ ...options, runtimeRootOverride: EMPTY_RUNTIME }),
    {
      startLocalNode: (profile) =>
        Effect.sync(() => {
          state.launched.push(profile);
          const launch = input.launches?.[state.launched.length - 1] ?? {
            serves: true,
          };
          if (launch.serves) {
            state.instance += 1;
            state.running = true;
          }
          return {
            exited:
              launch.exits === undefined
                ? Effect.never
                : Effect.succeed(launch.exits),
          };
        }),
    },
  );
  return { dependencies, state };
};

const run = (
  argv: readonly string[],
  machine: ReturnType<typeof fakeMachine>,
  io: Partial<CliIo> = {},
) => {
  const out: string[] = [];
  const error: string[] = [];
  return Effect.runPromise(
    makeCli(machine.dependencies)(argv, "0.0.0-test", {
      stderr: (text) => error.push(text),
      stdout: (text) => out.push(text),
      ...io,
    }),
  ).then((code) => ({ code, stderr: error.join(""), stdout: out.join("") }));
};

void test("node start on a running Node changes nothing and says so", async () => {
  const machine = fakeMachine({ running: true });
  const result = await run(["--json", "node", "start"], machine);
  assert.equal(result.code, 0);
  assert.deepEqual(JSON.parse(result.stdout), {
    ok: true,
    result: {
      command: "node.start",
      result: {
        instanceId: "instance_1",
        lifecycle: "ready",
        profile: "default",
        started: false,
      },
    },
  });
  assert.deepEqual(machine.state.launched, []);
  const text = await run(["node", "start"], machine);
  assert.equal(
    text.stdout,
    "The Node of profile default is already running (instance instance_1); nothing changed.\n",
  );
  assert.deepEqual(machine.state.launched, []);
});

void test("node start launches one Node for the profile and waits until it answers ready", async () => {
  const machine = fakeMachine();
  const result = await run(["--profile", "work", "node", "start"], machine);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(machine.state.launched, ["work"]);
  assert.equal(
    result.stdout,
    "Started the Node of profile default (instance instance_1).\n",
  );
  const again = await run(["--profile", "work", "node", "start"], machine);
  assert.equal(again.code, 0);
  assert.deepEqual(machine.state.launched, ["work"]);
});

void test("node start counts a Node that another start won as running when its own launch loses the lock, and launches no second one", async () => {
  const machine = fakeMachine({ launches: [{ exits: 75, serves: true }] });
  const result = await run(["--json", "node", "start"], machine);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /"instanceId":"instance_1"/u);
  assert.match(result.stdout, /"started":false/u);
  assert.equal(machine.state.launched.length, 1);
});

void test("node start launches again while a launch exits with a temporary failure and nothing serves", async () => {
  const machine = fakeMachine({
    launches: [
      { exits: 75, serves: false },
      { exits: 75, serves: false },
    ],
  });
  const result = await run(["--json", "node", "start"], machine);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(machine.state.launched.length, 3);
  assert.match(result.stdout, /"started":true/u);
});

void test("node start reports at once a Node that exits before it is ready with any other code", async () => {
  const machine = fakeMachine({ launches: [{ exits: 70, serves: false }] });
  const result = await run(
    ["--json", "--profile", "work", "node", "start"],
    machine,
  );
  assert.equal(result.code, 69);
  assert.equal(machine.state.launched.length, 1);
  assert.match(result.stderr, /"code":"node_unavailable"/u);
  assert.match(result.stderr, /exited with code 70/u);
  assert.match(result.stderr, /'maia-node --profile work'/u);
});

void test("node start refuses arguments", async () => {
  const machine = fakeMachine({ running: true });
  const result = await run(["node", "start", "now"], machine);
  assert.equal(result.code, 64);
});

void test("node restart with a busy Session shows the preview and, with no person and no flag, exits 64", async () => {
  const machine = fakeMachine({ running: true, sessions: [busy] });
  const result = await run(["node", "restart"], machine);
  assert.equal(result.code, 64);
  assert.equal(
    result.stdout,
    [
      "Restart the Node of profile default (instance instance_1).",
      "It cuts 1 active Session:",
      "  session_busy  running  project_01",
      "",
    ].join("\n"),
  );
  assert.match(result.stderr, /No person can confirm here/u);
  assert.equal(machine.state.methods.includes("node.shutdown"), false);
  assert.deepEqual(machine.state.launched, []);
});

void test("node restart in JSON with no person and no flag writes nothing to stdout and names --dry-run", async () => {
  const machine = fakeMachine({ running: true, sessions: [busy] });
  const result = await run(["--json", "node", "restart"], machine);
  assert.equal(result.code, 64);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /--dry-run/u);
  assert.equal(machine.state.methods.includes("node.shutdown"), false);
});

void test("node restart --yes refuses when the Session set changes between its preview and the stop", async () => {
  const machine = fakeMachine({ running: true, sessions: [busy] });
  machine.state.onList = () => {
    machine.state.sessions = [];
  };
  const result = await run(["--json", "node", "restart", "--yes"], machine);
  assert.equal(result.code, 70);
  assert.match(result.stderr, /"code":"storage_conflict"/u);
  assert.equal(machine.state.methods.includes("node.shutdown"), false);
  assert.deepEqual(machine.state.launched, []);
});

void test("node restart reports a refused shutdown and starts nothing", async () => {
  const machine = fakeMachine({ running: true });
  machine.state.refuseShutdown = true;
  const result = await run(["--json", "node", "restart", "--yes"], machine);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /"code":"role_denied"/u);
  assert.deepEqual(machine.state.launched, []);
});

void test("node restart --yes cuts the previewed Sessions, stops the Node once and starts a new one", async () => {
  const machine = fakeMachine({ running: true, sessions: [busy] });
  const result = await run(["--json", "node", "restart", "--yes"], machine);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    ok: true,
    result: {
      command: "node.restart",
      result: {
        instanceId: "instance_2",
        lifecycle: "ready",
        previousInstanceId: "instance_1",
        profile: "default",
        sessionsCut: 1,
      },
    },
  });
  assert.equal(
    machine.state.methods.filter((method) => method === "node.shutdown").length,
    1,
  );
  assert.deepEqual(machine.state.launched, [undefined]);
});

void test("node restart --dry-run piped to --confirm-stdin restarts; a changed Session set refuses", async () => {
  const machine = fakeMachine({ running: true, sessions: [busy] });
  const preview = await run(
    ["--json", "node", "restart", "--dry-run"],
    machine,
  );
  assert.equal(preview.code, 0);
  assert.deepEqual(JSON.parse(preview.stdout).result, {
    command: "node.restart.preview",
    result: {
      instanceId: "instance_1",
      profile: "default",
      sessions: [
        { id: "session_busy", projectId: "project_01", state: "running" },
      ],
    },
  });
  machine.state.sessions = [];
  const refused = await run(
    ["--json", "node", "restart", "--confirm-stdin"],
    machine,
    { stdin: () => Effect.succeed(preview.stdout) },
  );
  assert.equal(refused.code, 70);
  assert.match(refused.stderr, /"code":"storage_conflict"/u);
  assert.equal(machine.state.methods.includes("node.shutdown"), false);
  machine.state.sessions = [busy];
  const confirmed = await run(
    ["--json", "node", "restart", "--confirm-stdin"],
    machine,
    { stdin: () => Effect.succeed(preview.stdout) },
  );
  assert.equal(confirmed.code, 0, confirmed.stderr);
  assert.match(confirmed.stdout, /"previousInstanceId":"instance_1"/u);
  assert.deepEqual(machine.state.launched, [undefined]);
});

void test("node restart asks a person, and a no changes nothing", async () => {
  const machine = fakeMachine({ running: true, sessions: [busy] });
  const asked: string[] = [];
  const result = await run(["node", "restart"], machine, {
    interactive: true,
    prompt: (question) => {
      asked.push(question);
      return Effect.succeed("n");
    },
  });
  assert.equal(result.code, 1);
  assert.deepEqual(asked, ["Restart the Node and cut 1 Session? [y/N] "]);
  assert.equal(machine.state.methods.includes("node.shutdown"), false);
});

void test("node restart with no Node running names the start command", async () => {
  const machine = fakeMachine();
  const result = await run(
    ["--json", "--profile", "work", "node", "restart", "--yes"],
    machine,
  );
  assert.equal(result.code, 69);
  assert.match(result.stderr, /maia --profile work node start/u);
  assert.deepEqual(machine.state.launched, []);
});
