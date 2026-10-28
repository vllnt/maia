import assert from "node:assert/strict";
import test from "node:test";

import type { Connection } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import { type CliDependencies, type CliIo, makeCli } from "../index.js";
import { FORGED, leaksForged } from "../testing/fixtures/index.js";
import {
  type ScriptedAnswer,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../testing/scripted-node.js";

import { nameFromHost } from "./commands.js";
import { remoteSignInScript } from "./connector.js";
import { fakeSsh, registeredNode } from "./testing/fake-ssh.js";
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
  host: "vps-master",
  launcherPath: "/home/u/.maia/profiles/default/bridge",
  maiaVersion: "0.1.0",
  name: "vps-master",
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
  target: { id: "vps-master", type: "remote_node" },
  updatedAt: at,
});
const ready = {
  actorId: "actor_local_user",
  commandId: "command_01",
  expiresAt: later,
  inputDigest: digest,
  issuedAt: at,
  method: "node.remote.install.preview",
  name: "vps-master",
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
  "vps-master",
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
  assert.match(result.stdout, /Plan \(install\) for vps-master/u);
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
    /vps-master is ready: maia-node 0\.1\.0 on vps-master\./u,
  );
  const confirms = node.calls.filter(
    (call) => call.method === "node.remote.install.confirm",
  );
  assert.equal(confirms.length, 2);
  assert.deepEqual(confirms[0], confirms[1]);
  assert.deepEqual(confirms[0]?.parameters, {
    commandId: "command_01",
    host: "vps-master",
    inputDigest: digest,
    keep: 3,
    name: "vps-master",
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
          host: "vps-master",
          inputDigest: digest,
          issuedAt: at,
          method: "node.remote.remove.preview",
          name: "vps-master",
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
      "vps-master",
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
      name: "vps-master",
      purge: true,
    },
  );
});

void test("--node names a registered Node for Node-backed commands only", async () => {
  const node = scriptedNode();
  const cases = [
    ["--node", "vps", "node", "list"],
    ["--node", "Bad_Name", "status"],
    ["--node", "vps", "version"],
    ["--node", "vps", "--node", "other", "status"],
  ];
  const codes = await Promise.all(
    cases.map((argv) => runCli(argv, node).then((result) => result.code)),
  );
  assert.deepEqual(codes, [64, 64, 64, 64]);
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
  assert.equal(nameFromHost("ubuntu@10.0.0.5"), "10-0-0-5");
  assert.equal(nameFromHost("VPS-Master"), "vps-master");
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

/** A fleet of two over a fake ssh: `up` greets, ssh refuses `down` and prints why, with a secret beside it. */
const fleet = () => {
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
        },
      ],
    ],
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
  const [header, up, down] = result.stdout
    .trimEnd()
    .split("\n")
    .map((line) => line.split(/ {2,}/u));
  assert.deepEqual(header, [
    "NODE",
    "HOST",
    "STATE",
    "VERSION",
    "HEALTH",
    "TREES",
    "REACHABLE",
  ]);
  assert.deepEqual(up?.slice(0, 6), [
    "up",
    "ubuntu@up",
    "ready",
    "0.1.0-nightly.20261023.1",
    "ready healthy",
    "0/128",
  ]);
  assert.match(up?.[6] ?? "", /^reachable pid 4242 \d+ ms$/u);
  assert.deepEqual(down?.slice(4, 6), ["-", "-"]);
  assert.match(
    down?.[6] ?? "",
    /^unreachable: .*The host refused the connection\./u,
  );
  assert.equal(
    /SECRET123|\/home\/maia|token=|debug1/u.test(result.stdout),
    false,
  );
});

void test("node list text never calls a host ready that did not answer, and shows an unknown version as -", () => {
  const rows = listText([
    {
      ...registeredNode("quiet", { maiaVersion: "0.0.0" }),
      reachability: { reason: "no answer within 12s", state: "unknown" },
    },
    {
      ...registeredNode("old"),
      reachability: { reason: "it answers as another release", state: "stale" },
    },
    {
      ...registeredNode("new", { state: "installing" }),
      reachability: { reason: "it is installing", state: "not_checked" },
    },
  ])
    .trimEnd()
    .split("\n")
    .slice(1)
    .map((line) => line.split(/ {2,}/u));
  assert.deepEqual(
    rows.map(([name, , state, version]) => [name, state, version]),
    [
      ["quiet", "unreachable", "-"],
      ["old", "stale", "0.1.0-nightly.20261023.1"],
      ["new", "installing", "0.1.0-nightly.20261023.1"],
    ],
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
