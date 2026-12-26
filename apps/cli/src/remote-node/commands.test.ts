import assert from "node:assert/strict";
import test from "node:test";

import type { Connection, RemoteNodeListResult } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import { type CliDependencies, type CliIo, makeCli } from "../index.js";
import { fakeSsh } from "../testing/fake-ssh.js";
import { FORGED, leaksForged } from "../testing/fixtures/index.js";
import { NODE_STATUS } from "../testing/node-status.js";
import { registeredNode } from "../testing/remote-node.js";
import {
  type ScriptedAnswer,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../testing/scripted-node.js";

import { nameFromHost, nodeRuntimeOf } from "./commands.js";
import { remoteSignInScript } from "./connector.js";
import { unknownReading } from "./reading/index.js";
import { listText } from "./text.js";

const at = "2026-10-02T12:00:00.000Z";
const later = "2026-10-02T12:02:00.000Z";
const digest = `sha256:${"b".repeat(64)}`;
const proof = "p".repeat(43);
const record = {
  createdAt: at,
  executors: [
    {
      executor: "codex-cli",
      interpreter: { path: "/home/u/.nvm/bin/node", sha256: "e".repeat(64) },
      path: "/home/u/.nvm/bin/codex",
      realPath: "/home/u/.nvm/lib/node_modules/@openai/codex/bin/codex.js",
      sha256: "a".repeat(64),
      source: "discovered",
      state: "available",
    },
    {
      executor: "claude-code",
      reason: "not found",
      source: "discovered",
      state: "unavailable",
    },
  ],
  host: "node-a",
  launcherPath: "/home/u/.maia/profiles/default/bridge",
  maiaVersion: "0.1.0",
  name: "node-a",
  profile: "default",
  releaseId: "0.1.0-abcdefabcdef",
  revision: "1",
  root: "/home/u/.maia",
  schemaVersion: "maia.remote-node/v1",
  state: "installing",
  unitName: "maia-node-default.service",
  updatedAt: at,
} as const;
const receipt = (method: string) => ({
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: "command_01",
  createdAt: at,
  eventCursor: "1",
  method,
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: "node-a", type: "remote_node" },
  updatedAt: at,
});
const ready = {
  actorId: "actor_local_user",
  commandId: "command_01",
  expiresAt: later,
  inputDigest: digest,
  issuedAt: at,
  method: "node.remote.install.preview",
  name: "node-a",
  plan: {
    cli: {
      path: `${record.root}/versions/${record.releaseId}/bin/maia`,
      sha256: "d".repeat(64),
    },
    executorChanges: [],
    executors: record.executors,
    keep: 3,
    launcherPath: record.launcherPath,
    maiaVersion: "0.1.0",
    mode: "install",
    path: "/home/u/.nvm/bin:/home/u/.maia/runtime/node-a/bin:/usr/local/bin:/usr/bin:/bin",
    profile: "default",
    prune: { releases: [], runtimes: [] },
    releaseId: record.releaseId,
    root: record.root,
    runtimeId: "node-abcdefabcdef",
    unitName: record.unitName,
    uploadBytes: 1_048_576,
  },
  planDigest: digest,
  proof,
  state: "ready",
};
const confirmed = (state: string) => ({
  actorId: "actor_local_user",
  commandId: "command_01",
  delivery: "new",
  inputDigest: digest,
  method: "node.remote.install.confirm",
  node: { ...record, revision: state === "ready" ? "2" : "1", state },
  receipt: receipt("node.remote.install.confirm"),
});

type Call = { readonly method: string; readonly parameters: unknown };

/** A local Node that answers each method from its queue, the last answer repeating. */
const scriptedNode = (
  answers: readonly (readonly [string, readonly unknown[]])[] = [],
) => {
  const queues = new Map(answers);
  const calls: Call[] = [];
  const counts = new Map<string, number>();
  const answer = (payload: unknown): ScriptedAnswer => {
    const call = payload as Call;
    calls.push(call);
    const queue = queues.get(call.method) ?? [];
    const index = counts.get(call.method) ?? 0;
    counts.set(call.method, index + 1);
    return { ok: true, result: queue[Math.min(index, queue.length - 1)] };
  };
  return { calls, connection: scriptedConnection(scriptedTransport(answer)) };
};

/** Runs the CLI against a scripted local Node, with `overrides` replacing default dependencies. */
const runCliWith =
  (overrides: Partial<CliDependencies>) =>
  (
    argv: readonly string[],
    node: ReturnType<typeof scriptedNode>,
    io: Partial<CliIo> = {},
  ) => {
    const out: string[] = [];
    const error: string[] = [];
    const cli = makeCli(
      scriptedDependencies(scriptedConnector(node.connection), overrides),
    );
    return Effect.runPromise(
      cli(argv, "0.0.0-test", {
        stderr: (text) => error.push(text),
        stdout: (text) => out.push(text),
        ...io,
      }),
    ).then((code) => ({ code, stderr: error.join(""), stdout: out.join("") }));
  };

const runCli = runCliWith({});

const ADD = [
  "node",
  "install",
  "node-a",
  "--release",
  "/stage/maia-node.release.json",
  "--node-runtime",
  "/stage/node",
  "--command-id",
  "command_01",
];

void test("node add previews until the probe settles, confirms once and waits for readiness", async () => {
  const node = scriptedNode([
    [
      "node.remote.install.confirm",
      [confirmed("installing"), confirmed("ready")],
    ],
    [
      "node.remote.install.preview",
      [
        {
          commandId: "command_01",
          method: "node.remote.install.preview",
          state: "probing",
        },
        ready,
      ],
    ],
  ]);
  const result = await runCli([...ADD, "--yes"], node);
  assert.equal(result.code, 0);
  assert.match(result.stdout, /Plan \(install\) for node-a/u);
  assert.match(
    result.stdout,
    /codex +\/home\/u\/\.nvm\/bin\/codex sha256:aaaaaaaaaaaa \(node \/home\/u\/\.nvm\/bin\/node\)/u,
  );
  assert.match(
    result.stdout,
    /maia +\/home\/u\/\.maia\/versions\/0\.1\.0-abcdefabcdef\/bin\/maia \(worker MCP; maia\.mjs sha256:dddddddddddd\)/u,
  );
  assert.match(result.stdout, /claude +unavailable: not found/u);
  assert.match(
    result.stdout,
    /node-a is ready: maia-node 0\.1\.0 on node-a\./u,
  );
  const confirms = node.calls.filter(
    (call) => call.method === "node.remote.install.confirm",
  );
  assert.equal(confirms.length, 2);
  assert.deepEqual(confirms[0], confirms[1]);
  assert.deepEqual(confirms[0]?.parameters, {
    commandId: "command_01",
    host: "node-a",
    inputDigest: digest,
    keep: 3,
    name: "node-a",
    nodeRuntime: "/stage/node",
    planDigest: digest,
    profile: "default",
    proof,
    release: "/stage/maia-node.release.json",
    root: "~/.maia",
    waitMs: 3500,
  });
});

void test("node add needs a person or --yes, and a blocked host changes nothing", async () => {
  const node = scriptedNode([["node.remote.install.preview", [ready]]]);
  const refused = await runCli([...ADD, "--json"], node);
  assert.equal(refused.code, 64);
  assert.match(refused.stderr, /confirm at once with '--yes'/u);
  assert.equal(
    node.calls.some((call) => call.method === "node.remote.install.confirm"),
    false,
  );
  const blocked = await runCli(
    ADD,
    scriptedNode([
      [
        "node.remote.install.preview",
        [
          {
            blockers: [
              {
                code: "linger_disabled",
                message: "Lingering is off for u.",
                remedy: "An administrator runs: sudo loginctl enable-linger u",
              },
            ],
            commandId: "command_01",
            facts: {
              arch: "x86_64",
              distro: "Ubuntu 25.10",
              home: "/home/u",
              kernel: "6.17.0",
              linger: "no",
              os: "Linux",
              root: "/home/u/.maia",
              rootState: "absent",
              user: "u",
            },
            method: "node.remote.install.preview",
            state: "blocked",
          },
        ],
      ],
    ]),
  );
  assert.equal(blocked.code, 69);
  assert.match(blocked.stdout, /linger_disabled: Lingering is off/u);
});

const BY_DEFAULT = ADD.filter(
  (argument) =>
    argument !== "--release" && argument !== "/stage/maia-node.release.json",
);

void test("node add without --release leaves the release to the Node, in the preview and the confirmation", async () => {
  const node = scriptedNode([
    ["node.remote.install.confirm", [confirmed("ready")]],
    ["node.remote.install.preview", [ready]],
  ]);

  const result = await runCli([...BY_DEFAULT, "--yes"], node);

  assert.equal(result.code, 0);
  assert.deepEqual(
    node.calls.map((call) => [
      call.method,
      Object.hasOwn(call.parameters as object, "release"),
    ]),
    [
      ["node.remote.install.preview", false],
      ["node.remote.install.confirm", false],
    ],
  );
});

void test("node add without --release shows why the Node has no default release and what to type", async () => {
  const message =
    "Release 0.1.0-canary.2 is not installed on this machine: run 'maia-node release install 0.1.0-canary.2', or pass --release <maia-node.release.json>.";
  const calls: Call[] = [];
  const refusing = {
    calls,
    connection: scriptedConnection(
      scriptedTransport((payload) => {
        calls.push(payload as Call);
        return {
          error: { code: "configuration_invalid", message, retryable: false },
          ok: false,
        };
      }),
    ),
  };

  const refused = await runCli([...BY_DEFAULT, "--yes"], refusing);

  assert.notEqual(refused.code, 0);
  assert.equal(refused.stdout, "");
  assert.ok(refused.stderr.includes(message), refused.stderr);
  assert.deepEqual(
    calls.map((call) => call.method),
    ["node.remote.install.preview"],
  );
});

void test("text a host chose cannot start a line, a cell or an escape in human output", async () => {
  const facts = {
    arch: "x86_64",
    distro: "Ubuntu 25.10",
    home: "/home/u",
    kernel: "6.17.0",
    linger: "no",
    os: "Linux",
    root: "/home/u/.maia",
    rootState: "absent",
    user: "u",
  };
  const blockedPreview = {
    blockers: [
      { code: "linger_disabled", message: FORGED, remedy: FORGED },
      { code: "tools_missing", message: FORGED },
    ],
    commandId: "command_01",
    facts,
    method: "node.remote.install.preview",
    state: "blocked",
  };
  const unavailable = {
    executor: "claude-code",
    reason: FORGED,
    source: "discovered",
    state: "unavailable",
  };
  const failed = {
    ...record,
    error: { code: "not_ready", message: FORGED },
    maiaVersion: FORGED,
    state: "install_failed",
  };
  const outputs = await Promise.all([
    runCli(
      ADD,
      scriptedNode([["node.remote.install.preview", [blockedPreview]]]),
    ),
    runCli(
      [...ADD, "--yes"],
      scriptedNode([
        [
          "node.remote.install.preview",
          [{ ...ready, plan: { ...ready.plan, executors: [unavailable] } }],
        ],
        [
          "node.remote.install.confirm",
          [{ ...confirmed("install_failed"), node: failed }],
        ],
      ]),
    ),
    runCli(
      ["node", "list"],
      scriptedNode([
        ["node.remote.list", [{ method: "node.remote.list", nodes: [failed] }]],
      ]),
    ),
  ]);
  outputs.forEach((output) => {
    assert.equal(leaksForged(output.stdout + output.stderr), false);
  });
  const [blockedText, installText, listing] = outputs.map(
    (output) => output.stdout,
  );
  const shown = /before�APPROVED�operator�{2}\[2J�{4}after/u;
  assert.match(
    blockedText ?? "",
    new RegExp(`linger_disabled: ${shown.source}`, "u"),
  );
  assert.match(
    installText ?? "",
    new RegExp(`unavailable: ${shown.source}`, "u"),
  );
  assert.match(
    installText ?? "",
    new RegExp(`not_ready: ${shown.source}`, "u"),
  );
  assert.match(
    listing ?? "",
    new RegExp(`install_failed +${shown.source}`, "u"),
  );
});

void test("node list reports a Node that is not ready as not checked", async () => {
  const node = scriptedNode([
    [
      "node.remote.list",
      [
        {
          method: "node.remote.list",
          nodes: [
            {
              ...record,
              error: { code: "not_ready", message: "The unit failed." },
              state: "install_failed",
            },
          ],
        },
      ],
    ],
  ]);
  const result = await runCli(["--json", "node", "list"], node);
  assert.equal(result.code, 0);
  const output = JSON.parse(result.stdout) as {
    readonly result: {
      readonly result: { readonly nodes: readonly { reachability: unknown }[] };
    };
  };
  assert.deepEqual(output.result.result.nodes[0]?.reachability, {
    reason: "it is install_failed",
    state: "not_checked",
  });
});

void test("node remove previews the exact revision and purge, then confirms it", async () => {
  const removing = {
    ...confirmed("removing"),
    commandId: "command_02",
    method: "node.remote.remove.confirm",
    receipt: {
      ...receipt("node.remote.remove.confirm"),
      commandId: "command_02",
    },
  };
  const node = scriptedNode([
    [
      "node.remote.list",
      [
        {
          method: "node.remote.list",
          nodes: [{ ...record, revision: "2", state: "ready" }],
        },
      ],
    ],
    [
      "node.remote.remove.confirm",
      [
        removing,
        {
          ...removing,
          node: {
            ...removing.node,
            remaining: ["auth.json"],
            state: "removed",
          },
        },
      ],
    ],
    [
      "node.remote.remove.preview",
      [
        {
          actorId: "actor_local_user",
          commandId: "command_02",
          expectedRevision: "2",
          expiresAt: later,
          host: "node-a",
          inputDigest: digest,
          issuedAt: at,
          method: "node.remote.remove.preview",
          name: "node-a",
          profile: "default",
          proof,
          purge: true,
          root: record.root,
          unitName: record.unitName,
        },
      ],
    ],
  ]);
  const result = await runCli(
    [
      "node",
      "remove",
      "node-a",
      "--purge",
      "--yes",
      "--command-id",
      "command_02",
    ],
    node,
  );
  assert.equal(result.code, 0);
  assert.match(result.stdout, /Kept on the host: auth\.json/u);
  assert.deepEqual(
    node.calls.find((call) => call.method === "node.remote.remove.preview")
      ?.parameters,
    {
      commandId: "command_02",
      expectedRevision: "2",
      name: "node-a",
      purge: true,
    },
  );
});

void test("node add and node remove preview, then refuse for nobody without confirming", async () => {
  const installing = scriptedNode([["node.remote.install.preview", [ready]]]);
  const removing = scriptedNode([
    [
      "node.remote.list",
      [
        {
          method: "node.remote.list",
          nodes: [{ ...record, revision: "2", state: "ready" }],
        },
      ],
    ],
    [
      "node.remote.remove.preview",
      [
        {
          actorId: "actor_local_user",
          commandId: "command_02",
          expectedRevision: "2",
          expiresAt: later,
          host: "node-a",
          inputDigest: digest,
          issuedAt: at,
          method: "node.remote.remove.preview",
          name: "node-a",
          profile: "default",
          proof,
          purge: false,
          root: record.root,
          unitName: record.unitName,
        },
      ],
    ],
  ]);
  const results = await Promise.all([
    runCli(ADD, installing),
    runCli(
      ["node", "remove", "node-a", "--command-id", "command_02"],
      removing,
    ),
  ]);
  results.forEach((result) => {
    assert.equal(result.code, 64);
    assert.match(
      result.stderr,
      /preview with '--dry-run', then pipe that preview to '--confirm-stdin', or confirm at once with '--yes'\./u,
    );
  });
  [installing, removing].forEach((node) => {
    assert.ok(node.calls.length > 0, "the plan is previewed first");
    assert.deepEqual(
      node.calls.filter((call) => call.method.endsWith(".confirm")),
      [],
    );
  });
});

void test("--node names a registered Node for Node-backed commands only", async () => {
  const node = scriptedNode();
  const cases = [
    ["--node", "vps", "node", "list"],
    ["--node", "vps", "node", "register", "lab-host"],
    ["--node", "Bad_Name", "status"],
    ["--node", "vps", "version"],
    ["--node", "vps", "--node", "other", "status"],
  ];
  const codes = await Promise.all(
    cases.map((argv) => runCli(argv, node).then((result) => result.code)),
  );
  assert.deepEqual(codes, [64, 64, 64, 64, 64]);
  assert.deepEqual(node.calls, []);
});

void test("no remote Node takes the name 'local', which names this machine's Node", async () => {
  const node = scriptedNode();
  const refusals = await Promise.all(
    [
      [...ADD, "--name", "local", "--json"],
      ["node", "install", "local", ...ADD.slice(3), "--json"],
    ].map((argv) => runCli(argv, node)),
  );
  refusals.forEach((refused) => {
    assert.equal(refused.code, 64);
    assert.match(refused.stderr, /'local' is this machine's Node/u);
  });
  assert.deepEqual(node.calls, []);
});

void test("names come from hosts, and a remote sign-in quotes every value", () => {
  assert.equal(nameFromHost("ubuntu@192.0.2.5"), "192-0-2-5");
  assert.equal(nameFromHost("Node-A"), "node-a");
  assert.throws(() => nameFromHost("@"), /--name/u);
  const connection = {
    configRoot: {
      kind: "maia-managed",
      path: "/home/u/.maia/connections/it's",
    },
    connectionId: "connection_01",
    createdAt: at,
    executor: "codex-cli",
    limitedUntil: JSON.parse("null") as null,
    maxConcurrentSessions: 2,
    name: "codex-1",
    revision: "1",
    schemaVersion: "maia.connection/v1",
    state: "enabled",
    updatedAt: at,
  } as const satisfies Connection;
  assert.equal(
    remoteSignInScript({ ...record, state: "ready" }, connection),
    "exec env PATH='/home/u/.nvm/bin:/home/u/.nvm/bin:/usr/local/bin:/usr/bin:/bin' CODEX_HOME='/home/u/.maia/connections/it'\\''s' '/home/u/.nvm/bin/codex' login --device-auth",
  );
  assert.equal(
    remoteSignInScript(
      { ...record, state: "ready" },
      {
        ...connection,
        executor: "claude-code",
      },
    ),
    undefined,
  );
});

void test("text output keeps lines and replaces terminal controls a host printed", async () => {
  const node = scriptedNode([
    [
      "node.remote.list",
      [
        {
          method: "node.remote.list",
          nodes: [
            {
              ...record,
              error: { code: "not_ready", message: "boom\u001B[2J" },
              state: "install_failed",
            },
          ],
        },
      ],
    ],
  ]);
  const result = await runCli(["node", "list"], node);
  assert.equal(result.code, 0);
  assert.equal(result.stdout.endsWith("\n"), true);
  assert.equal(result.stdout.includes("\u001B"), false);
});

const SECRET = "token=sk-live-SECRET123 /home/maia/.ssh/id_ed25519_private";

/**
 * A fleet of two over a fake ssh: `up` greets, ssh refuses `down` and prints
 * why, with a secret beside it. `listed` overrides what the Node lists.
 */
const fleet = (
  listed: Partial<Pick<RemoteNodeListResult, "local" | "nodes">> = {},
) => {
  const ssh = fakeSsh([
    [
      "ubuntu@down",
      {
        kind: "refuse",
        stderr: `debug1: ${SECRET}\nssh: connect to host down port 22: Connection refused`,
      },
    ],
    ["ubuntu@up", { kind: "ready", version: "0.1.0-nightly.20261023.1" }],
  ]);
  const node = scriptedNode([
    [
      "node.remote.list",
      [
        {
          method: "node.remote.list",
          nodes: [registeredNode("up"), registeredNode("down")],
          ...listed,
        },
      ],
    ],
    ["session.list", [{ items: [], method: "session.list" }]],
  ]);
  return {
    run: (argv: readonly string[]) =>
      runCliWith({ sshLayer: ssh.layer })(argv, node),
  };
};

void test("node list --json reports each Node's health and load beside a host that failed", async () => {
  const result = await fleet().run(["--json", "node", "list"]);
  assert.equal(result.code, 0);
  const output = JSON.parse(result.stdout) as {
    readonly result: {
      readonly result: {
        readonly nodes: readonly {
          readonly name: string;
          readonly reachability: {
            readonly latencyMs?: number;
            readonly reason?: string;
            readonly state: string;
          };
        }[];
      };
    };
  };
  const [up, down] = output.result.result.nodes;
  assert.equal(up?.name, "up");
  assert.deepEqual(
    { ...up?.reachability, latencyMs: typeof up?.reachability.latencyMs },
    {
      latencyMs: "number",
      lifecycle: "ready",
      pid: 4242,
      pressure: "healthy",
      state: "reachable",
      trees: { capacity: 128, used: 0 },
      version: "0.1.0-nightly.20261023.1",
    },
  );
  assert.equal(down?.reachability.state, "unreachable");
  assert.match(
    down?.reachability.reason ?? "",
    /The host refused the connection\./u,
  );
  assert.equal(
    /SECRET123|\/home\/maia|token=|debug1/u.test(result.stdout),
    false,
  );
});

void test("node list text lines up health, load and the reason a host failed", async () => {
  const result = await fleet().run(["node", "list"]);
  assert.equal(result.code, 0);
  const [header, , up, down] = result.stdout
    .trimEnd()
    .split("\n")
    .map((line) => line.split(/ {2,}/u));
  assert.deepEqual(header, [
    "NODE",
    "HOST",
    "STATE",
    "VERSION",
    "UPDATE",
    "HEALTH",
    "TREES",
    "READING",
    "PRESSURE",
    "SESSIONS",
    "CPU USED",
    "LOAD/CPU",
    "CORES",
    "MEM FREE",
    "DISK FREE",
    "OBSERVED",
    "REACHABLE",
  ]);
  assert.deepEqual(up?.slice(0, 7), [
    "up",
    "ubuntu@up",
    "ready",
    "0.1.0-nightly.20261023.1",
    "-",
    "ready healthy",
    "0/128",
  ]);
  assert.match(up?.at(-1) ?? "", /^reachable pid 4242 \d+ ms$/u);
  assert.deepEqual(down?.slice(5, 7), ["-", "-"]);
  assert.match(
    down?.at(-1) ?? "",
    /^unreachable: .*The host refused the connection\./u,
  );
  assert.equal(
    /SECRET123|\/home\/maia|token=|debug1/u.test(result.stdout),
    false,
  );
});

/** The `node list` JSON result: this machine's reading and each registered Node's. */
type Reading = {
  readonly activeSessions?: number;
  readonly reason?: string;
  readonly state: string;
};
type ListedReadings = {
  readonly local: { readonly name: string; readonly reading: Reading };
  readonly nodes: readonly {
    readonly name: string;
    readonly reading: Reading;
  }[];
};

void test("node list shows a Node that did not answer as unknown beside a live one, never healthy", async () => {
  const json = await fleet().run(["--json", "node", "list"]);
  const { local, nodes } = (
    JSON.parse(json.stdout) as {
      readonly result: { readonly result: ListedReadings };
    }
  ).result.result;
  assert.equal(local.name, "local");
  assert.equal(local.reading.state, "live");
  assert.deepEqual(
    nodes.map(({ name, reading }) => [name, reading.state]),
    [
      ["up", "live"],
      ["down", "unknown"],
    ],
  );
  assert.equal(nodes[0]?.reading.activeSessions, 0);
  assert.match(
    nodes[1]?.reading.reason ?? "",
    /The host refused the connection\./u,
  );
  const text = await fleet().run(["node", "list"]);
  const rows = text.stdout
    .trimEnd()
    .split("\n")
    .slice(1)
    .map((line) => line.split(/ {2,}/u));
  assert.deepEqual(
    rows.map((row) => [row[0], row[2], row[7], row[9]]),
    [
      ["local", "ready", "live", "0"],
      ["up", "ready", "live", "0"],
      ["down", "unreachable", "unknown", "-"],
    ],
  );
});

void test("node list shows a frozen host reading as stale beside the time the Node took it", async () => {
  const frozen = "2026-10-01T00:00:00.000Z";
  const ssh = fakeSsh([
    [
      "ubuntu@frozen",
      {
        kind: "ready",
        status: {
          ...NODE_STATUS,
          host: {
            diskFreePercent: 41,
            loadPerCpu: 0.37,
            memoryAvailablePercent: 62,
            observedAt: frozen,
          },
        },
        version: "0.1.0-nightly.20261023.1",
      },
    ],
  ]);
  const node = scriptedNode([
    [
      "node.remote.list",
      [{ method: "node.remote.list", nodes: [registeredNode("frozen")] }],
    ],
  ]);
  const result = await runCliWith({ sshLayer: ssh.layer })(
    ["node", "list"],
    node,
  );
  const frozenRow = result.stdout
    .trimEnd()
    .split("\n")
    .map((line) => line.split(/ {2,}/u))[2];
  assert.deepEqual(frozenRow?.slice(7, 16), [
    "stale",
    "unknown",
    "0",
    "-",
    "0.37",
    "-",
    "62%",
    "41%",
    frozen,
  ]);
});

void test("node list keeps each host's reported pressure and absolute readings", async () => {
  const version = "0.1.0-nightly.20261023.1";
  const hostHealth = {
    cpuCores: 4,
    cpuUsedPercent: 37.5,
    diskFreeGib: 12,
    diskFreePercent: 12,
    diskTotalGib: 100,
    loadPerCpu: 1.25,
    observedAt: at,
    pressure: { level: "overloaded", resources: ["cpu"] },
  } as const;
  const ssh = fakeSsh([
    [
      "ubuntu@loaded",
      {
        answer: ({ envelope: { payload } }) => {
          if (
            typeof payload !== "object" ||
            payload === null ||
            !("method" in payload)
          )
            return;
          if (payload.method === "session.list")
            return { ok: true, result: { items: [], method: "session.list" } };
          if (payload.method !== "node.status") return;
          const parameters =
            "parameters" in payload ? payload.parameters : undefined;
          const detailed =
            typeof parameters === "object" &&
            parameters !== null &&
            "hostHealth" in parameters &&
            parameters.hostHealth === "pressure";
          return {
            ok: true,
            result: {
              ...NODE_STATUS,
              version,
              ...(detailed ? { hostHealth } : {}),
            },
          };
        },
        kind: "ready",
        status: { ...NODE_STATUS, version },
        version,
      },
    ],
  ]);
  const run = (argv: readonly string[]) =>
    runCliWith({ sshLayer: ssh.layer })(
      argv,
      scriptedNode([
        [
          "node.remote.list",
          [{ method: "node.remote.list", nodes: [registeredNode("loaded")] }],
        ],
      ]),
    );
  const json = await run(["--json", "node", "list"]);
  assert.equal(json.code, 0);
  const { local, nodes } = (
    JSON.parse(json.stdout) as {
      readonly result: { readonly result: ListedReadings };
    }
  ).result.result;
  assert.equal("pressure" in local.reading, false);
  assert.deepEqual(nodes[0]?.reading, {
    ...hostHealth,
    activeSessions: 0,
    lifecycle: "ready",
    state: "stale",
    version,
  });
  const human = await run(["node", "list"]);
  assert.equal(human.code, 0);
  assert.match(
    human.stdout,
    /overloaded cpu +0 +38% +1\.25 +4 +- +12% \(12\.0\/100\.0 GiB\)/u,
  );
});

void test("node list text never calls a host ready that did not answer, and shows an unknown version as -", () => {
  const silent = unknownReading("no answer within 12s");
  const rows = listText(
    [
      {
        ...registeredNode("quiet", { maiaVersion: "0.0.0" }),
        reachability: { reason: "no answer within 12s", state: "unknown" },
        reading: silent,
      },
      {
        ...registeredNode("old"),
        reachability: {
          reason: "it answers as another release",
          state: "stale",
          version: "0.1.0-nightly.20261024.2",
        },
        reading: silent,
      },
      {
        ...registeredNode("new", { state: "installing" }),
        reachability: { reason: "it is installing", state: "not_checked" },
        reading: silent,
      },
    ],
    { name: "local", reading: silent },
  )
    .trimEnd()
    .split("\n")
    .slice(1)
    .map((line) => line.split(/ {2,}/u));
  assert.deepEqual(
    rows.map((row) => [row[0], row[2], row[3], row[7]]),
    [
      ["local", "unreachable", "-", "unknown"],
      ["quiet", "unreachable", "-", "unknown"],
      ["old", "stale", "0.1.0-nightly.20261024.2", "unknown"],
      ["new", "installing", "0.1.0-nightly.20261023.1", "unknown"],
    ],
  );
});

type Listed = Parameters<typeof listText>[0][number];
type Update = NonNullable<Listed["update"]>;

const SILENT = unknownReading("no answer within 12s");
const RELEASE = "0.1.0-nightly.20261023.1";
const NEWER_RELEASE = "0.1.0-nightly.20261024.2";

/** A listed Node that gave no reading, with the update state the Node's list gave it. */
const silentNode = (
  name: string,
  update?: Update,
  overrides: Partial<Listed> = {},
): Listed => ({
  ...registeredNode(name),
  reachability: { reason: "no answer within 12s", state: "unknown" },
  reading: SILENT,
  ...(update === undefined ? {} : { update }),
  ...overrides,
});

const recordedUpdate = (
  name: string,
  patch: Partial<Extract<Update, { state: "recorded" }>> = {},
): Update => ({
  name,
  paused: false,
  state: "recorded",
  version: RELEASE,
  ...patch,
});

const LOST = "The updater state file is invalid; repair or remove it.";

/** The reachability of a Node that answered with `version`. */
const greeted = (version: string): Listed["reachability"] => ({
  latencyMs: 3,
  lifecycle: "ready",
  pid: 1,
  pressure: "healthy",
  state: "reachable",
  trees: { capacity: 128, used: 0 },
  version,
});

void test("node list text puts the update state after the version in the words node update show uses", () => {
  const text = listText(
    [
      silentNode("idle", recordedUpdate("idle")),
      silentNode("held", recordedUpdate("held", { paused: true })),
      silentNode(
        "busy",
        recordedUpdate("busy", {
          installing: NEWER_RELEASE,
          watching: RELEASE,
        }),
      ),
      silentNode(
        "broken",
        recordedUpdate("broken", {
          failed: NEWER_RELEASE,
          repair: "Restore the backup by hand.",
          rollbackRequested: true,
        }),
      ),
      silentNode("lost", { reason: LOST, state: "unknown" }),
      silentNode("lost-too", { reason: LOST, state: "unknown" }),
      silentNode("none"),
    ],
    {
      name: "local",
      reading: SILENT,
      update: { reason: LOST, state: "unknown" },
    },
  );
  const [header, ...lines] = text.trimEnd().split("\n");
  const columns = header?.split(/ {2,}/u) ?? [];
  assert.equal(columns.indexOf("UPDATE"), columns.indexOf("VERSION") + 1);
  const rows = lines
    .slice(0, 8)
    .map((line) => line.split(/ {2,}/u))
    .map((row) => [row[0], row[4]]);
  assert.deepEqual(rows, [
    ["local", "unknown"],
    ["idle", "idle"],
    ["held", "paused"],
    ["busy", `installing ${NEWER_RELEASE}, watching ${RELEASE}`],
    ["broken", `rolled back ${NEWER_RELEASE}, rollback requested, repair open`],
    ["lost", "unknown"],
    ["lost-too", "unknown"],
    ["none", "-"],
  ]);
  assert.deepEqual(lines.slice(8), [
    "Repair broken: Restore the backup by hand.",
    `Update unknown for local, lost, lost-too: ${LOST}`,
  ]);
});

void test("node list text shows the version a Node greeted with, and the recorded one only when it did not", () => {
  const versions = listText(
    [
      silentNode("current", undefined, { reachability: greeted(RELEASE) }),
      silentNode("ahead", undefined, { reachability: greeted(NEWER_RELEASE) }),
      silentNode("silent"),
      silentNode("placeholder", undefined, { maiaVersion: "0.0.0" }),
    ],
    { name: "local", reading: SILENT },
  )
    .trimEnd()
    .split("\n")
    .slice(2)
    .map((line) => line.split(/ {2,}/u))
    .map((row) => [row[0], row[3]]);
  assert.deepEqual(versions, [
    ["current", RELEASE],
    ["ahead", NEWER_RELEASE],
    ["silent", RELEASE],
    ["placeholder", "-"],
  ]);
});

/** The property `key` of a parsed JSON value, or nothing when the value has none. */
const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, key)
    : undefined;

void test("node list shows this machine's and each Node's update state, and --json carries the full record", async () => {
  const local = recordedUpdate("main");
  const watched = recordedUpdate("up", {
    reachedAt: "2026-11-22T08:30:00.000Z",
    watching: RELEASE,
  });
  const listed = {
    local: { update: local },
    nodes: [
      { ...registeredNode("up"), update: watched },
      registeredNode("down"),
    ],
  };
  const text = await fleet(listed).run(["node", "list"]);
  assert.equal(text.code, 0);
  assert.deepEqual(
    text.stdout
      .trimEnd()
      .split("\n")
      .slice(1)
      .map((line) => line.split(/ {2,}/u))
      .map((row) => [row[0], row[4]]),
    [
      ["local", "idle"],
      ["up", `watching ${RELEASE}`],
      ["down", "-"],
    ],
  );
  const json = await fleet(listed).run(["--json", "node", "list"]);
  const result = field(field(JSON.parse(json.stdout), "result"), "result");
  assert.deepEqual(field(field(result, "local"), "update"), local);
  const nodes = field(result, "nodes");
  assert.ok(Array.isArray(nodes));
  assert.deepEqual(
    nodes.map((node) => field(node, "update")),
    [watched, undefined],
  );
});

void test("--node signs in only that Node's accounts and runs no attached operation here", async () => {
  const node = scriptedNode();
  const results = await Promise.all(
    [
      ["--node", "vps", "login"],
      ["--json", "--node", "vps", "login"],
      ["--node", "vps", "login", "openai"],
      ["--node", "vps", "context", "show", "--attached"],
    ].map((argv) => runCli(argv, node)),
  );
  assert.deepEqual(
    results.map((result) => result.code),
    [64, 64, 64, 64],
  );
  assert.match(results[2]?.stderr ?? "", /login <claude\|codex\|gateway>/u);
  assert.match(results[3]?.stderr ?? "", /cannot run with --node/u);
  assert.deepEqual(node.calls, []);
});

const registeredRecord = {
  createdAt: at,
  executors: [],
  host: "lab-1",
  launcherPath: "/lab/1/bridge",
  maiaVersion: "0.0.0",
  name: "lab-1",
  origin: "registered",
  profile: "dev-lab-1",
  revision: "1",
  schemaVersion: "maia.remote-node/v1",
  state: "ready",
  updatedAt: at,
} as const;
const registerPreview = {
  actorId: "actor_local_user",
  commandId: "command_03",
  expiresAt: later,
  inputDigest: digest,
  issuedAt: at,
  method: "node.remote.register.preview",
  name: "lab-1",
  plan: {
    host: "lab-1",
    instanceId: "instance_lab_1",
    launcherPath: "/lab/1/bridge",
    maiaVersion: "0.0.0",
    profile: "dev-lab-1",
  },
  planDigest: digest,
  proof,
};
const registerConfirmed = {
  actorId: "actor_local_user",
  commandId: "command_03",
  delivery: "new",
  inputDigest: digest,
  method: "node.remote.register.confirm",
  node: registeredRecord,
  receipt: {
    ...receipt("node.remote.register.confirm"),
    commandId: "command_03",
    target: { id: "lab-1", type: "remote_node" },
  },
};
const REGISTER = [
  "node",
  "register",
  "lab-1",
  "--launcher",
  "/lab/1/bridge",
  "--command-id",
  "command_03",
];
const callOf = (node: ReturnType<typeof scriptedNode>, method: string) =>
  node.calls.find((call) => call.method === method)?.parameters;
const registering = () =>
  scriptedNode([
    ["node.remote.register.confirm", [registerConfirmed]],
    ["node.remote.register.preview", [registerPreview]],
  ]);

void test("node register previews the running Node, and its piped preview confirms exactly that", async () => {
  const node = registering();
  const planned = await runCli([...REGISTER, "--json", "--dry-run"], node);
  assert.equal(planned.code, 0);
  assert.deepEqual(callOf(node, "node.remote.register.preview"), {
    commandId: "command_03",
    host: "lab-1",
    launcherPath: "/lab/1/bridge",
    name: "lab-1",
  });
  assert.equal(callOf(node, "node.remote.register.confirm"), undefined);
  const result = await runCli(
    ["node", "register", "--confirm-stdin", "--json"],
    node,
    { stdin: () => Effect.succeed(planned.stdout) },
  );
  assert.equal(result.code, 0);
  assert.deepEqual(callOf(node, "node.remote.register.confirm"), {
    commandId: "command_03",
    host: "lab-1",
    inputDigest: digest,
    launcherPath: "/lab/1/bridge",
    name: "lab-1",
    planDigest: digest,
    proof,
  });
  assert.match(result.stdout, /"origin":"registered"/u);
});

void test("node register without --launcher lets the Node find it, shows a person the record and asks", async () => {
  const node = registering();
  const asked: string[] = [];
  const result = await runCli(
    [
      "node",
      "register",
      "lab-1",
      "--remote-profile",
      "dev-lab-1",
      "--command-id",
      "command_03",
    ],
    node,
    {
      interactive: true,
      prompt: (question) => {
        asked.push(question);
        return Effect.succeed("y");
      },
    },
  );
  assert.equal(result.code, 0);
  assert.deepEqual(asked, ["Register the Node on lab-1 as lab-1? [y/N] "]);
  assert.equal(
    result.stdout,
    [
      "Register lab-1: maia-node 0.0.0 running on lab-1, profile dev-lab-1",
      "  bridge   /lab/1/bridge",
      "  instance instance_lab_1",
      "lab-1 is ready: maia-node 0.0.0 on lab-1.",
      "Next: maia --node lab-1 status",
      "",
    ].join("\n"),
  );
  assert.deepEqual(callOf(node, "node.remote.register.preview"), {
    commandId: "command_03",
    host: "lab-1",
    name: "lab-1",
    profile: "dev-lab-1",
  });
  assert.deepEqual(callOf(node, "node.remote.register.confirm"), {
    commandId: "command_03",
    host: "lab-1",
    inputDigest: digest,
    name: "lab-1",
    planDigest: digest,
    profile: "dev-lab-1",
    proof,
  });
});

void test("node register --yes previews, then confirms with the digest and proof that preview returned", async () => {
  const node = registering();
  const result = await runCli([...REGISTER, "--yes", "--json"], node);
  assert.equal(result.code, 0);
  assert.deepEqual(
    node.calls.map((call) => call.method),
    ["node.remote.register.preview", "node.remote.register.confirm"],
  );
  assert.deepEqual(callOf(node, "node.remote.register.confirm"), {
    commandId: "command_03",
    host: "lab-1",
    inputDigest: digest,
    launcherPath: "/lab/1/bridge",
    name: "lab-1",
    planDigest: digest,
    proof,
  });
});

void test("node register refuses the name local and a missing person before greeting any host", async () => {
  const node = registering();
  const local = await runCli(
    [...REGISTER, "--name", "local", "--dry-run"],
    node,
  );
  assert.equal(local.code, 64);
  assert.match(local.stderr, /The name 'local' is this machine's Node/u);
  const noPerson = await runCli(REGISTER, node);
  assert.equal(noPerson.code, 64);
  assert.match(
    noPerson.stderr,
    /preview with '--dry-run', then pipe that preview to '--confirm-stdin', or confirm at once with '--yes'\./u,
  );
  assert.deepEqual(node.calls, [], "no host is greeted for nobody");
});

void test("node register reports the Node's refusal and confirms nothing", async () => {
  const calls: Call[] = [];
  const refusing = {
    calls,
    connection: scriptedConnection(
      scriptedTransport((payload) => {
        calls.push(payload as Call);
        return {
          error: {
            code: "transport_failed",
            message:
              'ssh does not trust the host key of lab-1, and Maia never trusts one on first use. Verify its fingerprint, add it with "ssh lab-1", then retry.',
            retryable: false,
          },
          ok: false,
        };
      }),
    ),
  };
  const refused = await runCli([...REGISTER, "--dry-run", "--json"], refusing);
  assert.equal(refused.code, 70);
  assert.match(refused.stderr, /"code":"transport_failed"/u);
  assert.match(refused.stderr, /never trusts one on first use/u);
  assert.deepEqual(
    calls.map((call) => call.method),
    ["node.remote.register.preview"],
  );
});

void test("node remove forgets a registered Node and says it keeps running", async () => {
  const forgotten = {
    ...registerConfirmed,
    commandId: "command_04",
    method: "node.remote.remove.confirm",
    node: { ...registeredRecord, revision: "2", state: "removed" },
    receipt: {
      ...registerConfirmed.receipt,
      commandId: "command_04",
      method: "node.remote.remove.confirm",
    },
  };
  const node = scriptedNode([
    [
      "node.remote.list",
      [{ method: "node.remote.list", nodes: [registeredRecord] }],
    ],
    ["node.remote.remove.confirm", [forgotten]],
    [
      "node.remote.remove.preview",
      [
        {
          actorId: "actor_local_user",
          commandId: "command_04",
          expectedRevision: "1",
          expiresAt: later,
          host: "lab-1",
          inputDigest: digest,
          issuedAt: at,
          method: "node.remote.remove.preview",
          name: "lab-1",
          origin: "registered",
          profile: "dev-lab-1",
          proof,
          purge: false,
        },
      ],
    ],
  ]);
  const dry = await runCli(
    ["node", "remove", "lab-1", "--dry-run", "--command-id", "command_04"],
    node,
  );
  assert.equal(dry.code, 0);
  assert.equal(dry.stdout, "Forget lab-1? The Node on lab-1 keeps running.\n");
  const result = await runCli(
    ["node", "remove", "lab-1", "--yes", "--command-id", "command_04"],
    node,
  );
  assert.equal(result.code, 0);
  assert.equal(
    result.stdout,
    "lab-1 is forgotten; the Node on lab-1 keeps running.\n",
  );
});

void test("node install defaults --node-runtime to this Node.js only when it is the pinned linux-x64 build", () => {
  const linux = {
    arch: "x64",
    execPath: "/usr/bin/node",
    platform: "linux",
    version: "24.24.0",
  };
  assert.equal(nodeRuntimeOf("/stage/node", linux), "/stage/node");
  assert.equal(nodeRuntimeOf(undefined, linux), "/usr/bin/node");
  [
    { ...linux, platform: "darwin" },
    { ...linux, arch: "arm64" },
    { ...linux, version: "24.18.0" },
  ].forEach((other) => {
    assert.throws(
      () => nodeRuntimeOf(undefined, other),
      /--node-runtime is required: this Node\.js is \w+-\w+ 24\.\d+\.\d+, and a remote host needs a linux-x64 24\.24\.0 build\./u,
    );
  });
});

void test("node install is never routed, so the runtime default never meets another host", async () => {
  const node = scriptedNode([]);
  const result = await runCli(
    ["node", "install", "vps", "--release", "/stage/r.json", "--node", "lab-1"],
    node,
  );
  assert.notEqual(result.code, 0);
  assert.match(
    result.stderr,
    /'--node' does not apply to 'maia node install'/u,
  );
  assert.deepEqual(node.calls, []);
});
