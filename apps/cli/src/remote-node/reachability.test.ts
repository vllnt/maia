import assert from "node:assert/strict";
import test from "node:test";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { TestClock } from "effect/testing";

import { type BridgeRequestFrame, fakeSsh } from "../testing/fake-ssh.js";
import { NODE_STATUS } from "../testing/node-status.js";
import { registeredNode } from "../testing/remote-node.js";

import { withReachability } from "./reachability.js";

const VERSION = "0.1.0-nightly.20261023.1";

/** Runs the fan-out on a test clock, advancing it one second at a time past every deadline. */
const observe = (
  nodes: Parameters<typeof withReachability>[0],
  ssh: ReturnType<typeof fakeSsh>,
  seconds = 0,
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(withReachability(nodes, ssh.layer));
      yield* Effect.forEach(
        Array.from({ length: seconds }),
        () => TestClock.adjust("1 second"),
        { discard: true },
      );
      return yield* Fiber.join(fiber);
    }).pipe(
      Effect.provide(TestClock.layer()),
      Effect.provide(NodeCrypto.layer),
    ),
  );

const STRICT_OPTIONS = [
  "BatchMode=yes",
  "ConnectTimeout=15",
  "StrictHostKeyChecking=yes",
  "ForwardAgent=no",
  "ForwardX11=no",
  "-T",
];

void test("a host is reached with one strict, fixed ssh command and reports what its Node greeted with", async () => {
  const ssh = fakeSsh([["ubuntu@a", { kind: "ready", version: VERSION }]]);
  const [observed] = await observe([registeredNode("a")], ssh);
  assert.deepEqual(observed?.reachability, {
    latencyMs: 0,
    lifecycle: "ready",
    pid: NODE_STATUS.pid,
    pressure: "healthy",
    state: "reachable",
    trees: { capacity: 128, used: 0 },
    version: VERSION,
  });
  assert.equal(ssh.spawned.length, 1);
  const [spawn] = ssh.spawned;
  assert.equal(spawn?.command, "ssh");
  assert.equal(spawn?.host, "ubuntu@a");
  assert.equal(spawn?.script, "exec '/home/u/.maia/profiles/default/bridge'");
  const options = spawn?.args.slice(0, spawn.args.indexOf("--")) ?? [];
  assert.deepEqual(
    STRICT_OPTIONS.filter((option) => !options.includes(option)),
    [],
  );
  assert.equal(
    spawn?.args.some(
      (word) => word.includes("MAIA_") || word.includes("token"),
    ),
    false,
  );
});

void test("one refusing host and one silent host do not hide the others, and each has its own verdict", async () => {
  const ssh = fakeSsh([
    ["ubuntu@old", { kind: "ready", version: "0.1.0-nightly.20261001.1" }],
    ["ubuntu@quiet", { kind: "silent" }],
    [
      "ubuntu@refused",
      { kind: "refuse", stderr: "Host key verification failed." },
    ],
    ["ubuntu@up", { kind: "ready", version: VERSION }],
  ]);
  const observed = await observe(
    [
      registeredNode("up"),
      registeredNode("refused"),
      registeredNode("quiet"),
      registeredNode("installing", { state: "installing" }),
      registeredNode("old"),
    ],
    ssh,
    13,
  );
  assert.deepEqual(
    observed.map((node) => [node.name, node.reachability.state]),
    [
      ["up", "reachable"],
      ["refused", "unreachable"],
      ["quiet", "unknown"],
      ["installing", "not_checked"],
      ["old", "stale"],
    ],
  );
  assert.match(
    JSON.stringify(observed[1]?.reachability),
    /The host key is not trusted\./u,
  );
  assert.match(JSON.stringify(observed[2]?.reachability), /no answer within/u);
  assert.deepEqual(ssh.spawned.map((spawn) => spawn.host).toSorted(), [
    "ubuntu@old",
    "ubuntu@quiet",
    "ubuntu@refused",
    "ubuntu@up",
  ]);
});

const SECRET = "token=sk-live-SECRET123 /home/maia/.ssh/id_ed25519_private";

const HOST = {
  diskFreePercent: 41,
  loadPerCpu: 0.37,
  memoryAvailablePercent: 62,
};
const RUNNING = {
  createdAt: "2026-10-02T12:00:00.000Z",
  id: "session_01",
  projectId: "project_01",
  revision: "1",
  schemaVersion: 4,
  state: "running",
  updatedAt: "2026-10-02T12:00:00.000Z",
  workspaceId: "workspace_01",
  workspaceRevision: "2",
};

const asksSessions = ({ envelope: { payload } }: BridgeRequestFrame) =>
  typeof payload === "object" &&
  payload !== null &&
  "method" in payload &&
  payload.method === "session.list";

/** A Node that measured its host at `observedAt` and runs `sessions`; the test clock starts at epoch 0. */
const measuring = (observedAt: string, sessions: readonly object[] = []) => {
  const status = {
    ...NODE_STATUS,
    host: { ...HOST, observedAt },
    version: VERSION,
  };
  return {
    answer: (frame: BridgeRequestFrame) =>
      asksSessions(frame)
        ? { ok: true, result: { items: sessions, method: "session.list" } }
        : { ok: true, result: status },
    kind: "ready",
    status,
    version: VERSION,
  } as const;
};

void test("one reachable and one unreachable Node: the reachable one reads live, the other is unknown", async () => {
  const ssh = fakeSsh([
    ["ubuntu@up", measuring("1970-01-01T00:00:00.000Z", [RUNNING])],
    [
      "ubuntu@down",
      { kind: "refuse", stderr: "Host key verification failed." },
    ],
  ]);
  const [up, down] = await observe(
    [registeredNode("up"), registeredNode("down")],
    ssh,
  );
  assert.deepEqual(up?.reading, {
    activeSessions: 1,
    diskFreePercent: 41,
    lifecycle: "ready",
    loadPerCpu: 0.37,
    memoryAvailablePercent: 62,
    observedAt: "1970-01-01T00:00:00.000Z",
    state: "live",
    version: VERSION,
  });
  assert.deepEqual(down?.reading, {
    reason: "The bridge closed before it greeted. The host key is not trusted.",
    state: "unknown",
  });
});

void test("a frozen reading, a host sample older than the ask deadline, reads stale and keeps its own time", async () => {
  const frozen = "1969-12-31T23:59:30.000Z";
  const ssh = fakeSsh([["ubuntu@frozen", measuring(frozen)]]);
  const [node] = await observe([registeredNode("frozen")], ssh);
  assert.equal(node?.reachability.state, "reachable");
  assert.deepEqual(
    node?.reading.state === "stale" && node.reading.observedAt,
    frozen,
  );
});

void test("a Node that answers its status but not its Sessions shows no count, never a zero", async () => {
  const ssh = fakeSsh([
    [
      "ubuntu@old",
      {
        ...measuring("1970-01-01T00:00:00.000Z"),
        answer: (frame: BridgeRequestFrame) =>
          asksSessions(frame)
            ? {
                error: {
                  code: "unsupported_method",
                  message: "No session.list here.",
                  retryable: false,
                },
                ok: false,
              }
            : { ok: true, result: NODE_STATUS },
      },
    ],
  ]);
  const [node] = await observe([registeredNode("old")], ssh);
  assert.equal(node?.reading.state, "live");
  assert.equal(
    node?.reading.state === "live" && "activeSessions" in node.reading,
    false,
  );
});

void test("what ssh printed never reaches the verdict, only a fixed reason for the failure it names", async () => {
  const ssh = fakeSsh([
    [
      "ubuntu@known",
      {
        kind: "refuse",
        stderr: `debug1: ${SECRET}\nHost key verification failed.`,
      },
    ],
    [
      "ubuntu@odd",
      {
        kind: "refuse",
        stderr: `kex_exchange_identification: ${SECRET}`,
      },
    ],
  ]);
  const observed = await observe(
    [registeredNode("known"), registeredNode("odd")],
    ssh,
  );
  const output = JSON.stringify(observed.map((node) => node.reachability));
  assert.equal(
    /SECRET123|\/home\/maia|token=|kex_|debug1/u.test(output),
    false,
  );
  assert.deepEqual(
    observed.map((node) => node.reachability),
    [
      {
        reason:
          "The bridge closed before it greeted. The host key is not trusted.",
        state: "unreachable",
      },
      {
        reason:
          "The bridge closed before it greeted. The connection failed; connect with ssh to see why.",
        state: "unreachable",
      },
    ],
  );
});

void test("a host-key warning is found after more than 512 characters of other output, even split across chunks", async () => {
  const noise = "proxy: still connecting through the jump host\n".repeat(30);
  const ssh = fakeSsh([
    [
      "ubuntu@whole",
      { kind: "refuse", stderr: `Host key verification failed.\n${noise}` },
    ],
    [
      "ubuntu@split",
      {
        kind: "refuse",
        stderr: ["Host key verif", `ication failed.\n${noise}`],
      },
    ],
  ]);
  const observed = await observe(
    [registeredNode("whole"), registeredNode("split")],
    ssh,
  );
  assert.equal(noise.length > 512, true);
  assert.deepEqual(
    observed.map((node) => node.reachability),
    Array.from({ length: 2 }, () => ({
      reason:
        "The bridge closed before it greeted. The host key is not trusted.",
      state: "unreachable",
    })),
  );
});

void test("at most four hosts are checked at once, and every check cleans up its ssh", async () => {
  const hosts = ["a", "b", "c", "d", "e", "f"];
  const ssh = fakeSsh(
    hosts.map((name) => [`ubuntu@${name}`, { kind: "silent" }]),
  );
  const observed = await observe(
    hosts.map((name) => registeredNode(name)),
    ssh,
    40,
  );
  assert.equal(ssh.spawned.length, 6);
  assert.equal(ssh.peak(), 4);
  assert.equal(ssh.running(), 0);
  assert.deepEqual(
    observed.map((node) => [node.name, node.reachability.state]),
    hosts.map((name) => [name, "unknown"]),
  );
});

void test("a Node that greets as another profile is unreachable, never trusted", async () => {
  const ssh = fakeSsh([
    [
      "ubuntu@a",
      {
        kind: "ready",
        status: { ...NODE_STATUS, profile: "other" },
        version: VERSION,
      },
    ],
  ]);
  const [observed] = await observe([registeredNode("a")], ssh);
  assert.equal(observed?.reachability.state, "unreachable");
});

void test("a greeting with a version Maia did not build shows none of its text", async () => {
  const ssh = fakeSsh([
    ["ubuntu@a", { kind: "ready", version: `0.1.0-${SECRET}` }],
  ]);
  const [observed] = await observe(
    [registeredNode("a", { maiaVersion: VERSION })],
    ssh,
  );
  const output = JSON.stringify(observed?.reachability);
  assert.equal(observed?.reachability.state, "unreachable");
  assert.equal(/SECRET123|\/home\/maia|token=/u.test(output), false);
});

void test("an unavailable bridge shows Maia's words for its reason, never the host's message", async () => {
  const ssh = fakeSsh([
    [
      "ubuntu@a",
      {
        kind: "unavailable",
        message: `no Node: ${SECRET}`,
        reason: "node_unavailable",
      },
    ],
    [
      "ubuntu@b",
      {
        kind: "unavailable",
        message: `no key: ${SECRET}`,
        reason: "credential_unavailable",
      },
    ],
  ]);
  const observed = await observe(
    [registeredNode("a"), registeredNode("b")],
    ssh,
  );
  assert.deepEqual(
    observed.map((node) => node.reachability),
    [
      {
        reason: "No ready Maia Node answers behind the bridge.",
        state: "unreachable",
      },
      {
        reason: "The bridge could not read the Node's local credential.",
        state: "unreachable",
      },
    ],
  );
});
