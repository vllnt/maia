import assert from "node:assert/strict";
import test from "node:test";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import type { RemoteNodeRecord } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  type CliNodeOperations,
  makeCliNodeOperations,
} from "../local-node/index.js";
import {
  scriptedConnection,
  scriptedConnector,
  scriptedTransport,
} from "../testing/scripted-node.js";

import { makeRemoteNodeConnector } from "./connector.js";
import { fakeSsh, registeredNode } from "./testing/fake-ssh.js";

const VERSION = "0.1.0-nightly.20261023.1";

/**
 * A local Node whose registry lists `nodes`, counting how often the CLI opens
 * it. Like a Node, it refuses the registry to a coordinator: node.remote.list
 * is no coordinator tool.
 */
const registry = (nodes: readonly RemoteNodeRecord[]) => {
  const opened = { count: 0 };
  const node = (marked: boolean) =>
    scriptedConnector(
      scriptedConnection(
        scriptedTransport(() =>
          marked
            ? {
                error: {
                  code: "role_denied",
                  message: "No.",
                  retryable: false,
                },
                ok: false,
              }
            : { ok: true, result: { method: "node.remote.list", nodes } },
        ),
      ),
    );
  const local: ReturnType<typeof node> = (options) => {
    opened.count += 1;
    return node(options.principal !== undefined)(options);
  };
  return { local, opened };
};

/** Routes to `name` as `--node` does, over a fake ssh; `failure` is the reason it failed, or "". */
const connect = async (input: {
  readonly name: string;
  readonly nodes: readonly RemoteNodeRecord[];
  readonly ssh: ReturnType<typeof fakeSsh>;
}) => {
  const { local, opened } = registry(input.nodes);
  const failure = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const connector = makeRemoteNodeConnector({
          local,
          name: input.name,
          scope: yield* Effect.scope,
          ssh: input.ssh.layer,
        });
        return yield* connector({}).pipe(
          Effect.match({
            onFailure: (error) =>
              error instanceof Error ? error.message : String(error),
            onSuccess: () => "",
          }),
        );
      }),
    ).pipe(Effect.provide(NodeCrypto.layer)),
  );
  return { failure, opened };
};

void test("a name that no registered Node has reaches no host, not even by prefix", async () => {
  const ssh = fakeSsh([
    ["ubuntu@vps-master", { kind: "ready", version: VERSION }],
  ]);
  const failures = await Promise.all(
    ["vps", "vps-master-2", "ghost"].map(async (name) => {
      const { failure } = await connect({
        name,
        nodes: [registeredNode("vps-master")],
        ssh,
      });
      return failure;
    }),
  );
  assert.deepEqual(
    failures.map((failure) => failure.includes("no Node has this name")),
    [true, true, true],
  );
  assert.deepEqual(ssh.spawned, []);
});

void test("a Node that is not ready is refused before ssh runs, and nothing falls back to this machine", async () => {
  const ssh = fakeSsh([["ubuntu@a", { kind: "ready", version: VERSION }]]);
  const { failure, opened } = await connect({
    name: "a",
    nodes: [registeredNode("a", { state: "install_failed" })],
    ssh,
  });
  assert.match(
    failure,
    /install_failed, not ready: remove it with 'maia node remove a'\./u,
  );
  assert.deepEqual(ssh.spawned, []);
  assert.equal(opened.count, 1);
});

void test("the named Node alone is reached, through its recorded bridge", async () => {
  const ssh = fakeSsh([
    ["ubuntu@a", { kind: "ready", version: VERSION }],
    ["ubuntu@b", { kind: "ready", version: VERSION }],
  ]);
  const { failure } = await connect({
    name: "b",
    nodes: [registeredNode("a"), registeredNode("b")],
    ssh,
  });
  assert.equal(failure, "");
  assert.deepEqual(
    ssh.spawned.map((spawn) => [spawn.host, spawn.script]),
    [["ubuntu@b", "exec '/home/u/.maia/profiles/default/bridge'"]],
  );
});

void test("a host whose key ssh refuses fails closed with a fixed reason, never what ssh printed", async () => {
  const ssh = fakeSsh([
    [
      "ubuntu@a",
      {
        kind: "refuse",
        stderr:
          "token=sk-live-SECRET123 /home/maia/.ssh/id_ed25519_private\nHost key verification failed.",
      },
    ],
  ]);
  const { failure } = await connect({
    name: "a",
    nodes: [registeredNode("a")],
    ssh,
  });
  assert.match(failure, /The host key is not trusted\./u);
  assert.equal(
    /SECRET123|\/home\/maia|token=|Host key verification/u.test(failure),
    false,
  );
});

/** One `node.status` request through `operations`. */
const status = (operations: CliNodeOperations) =>
  operations.runNodeClientOperation((client, options) =>
    client.status(options),
  );

void test("over one bridge, a coordinator's request carries the coordinator mark (maia --node a mcp) and an operator's carries none", async () => {
  const ssh = fakeSsh([["ubuntu@a", { kind: "ready", version: VERSION }]]);
  const { local } = registry([registeredNode("a")]);
  const answered = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const node = makeCliNodeOperations({
          connector: makeRemoteNodeConnector({
            local,
            name: "a",
            scope: yield* Effect.scope,
            ssh: ssh.layer,
          }),
          remote: true,
        });
        const coordinator = yield* status(node.asCoordinator());
        const operator = yield* status(node);
        return [coordinator.ok, operator.ok];
      }),
    ).pipe(Effect.provide(NodeCrypto.layer)),
  );
  assert.deepEqual(answered, [true, true]);
  assert.equal(ssh.spawned.length, 1);
  assert.deepEqual(
    ssh.frames.map((frame) => frame.principal),
    ["coordinator", undefined],
  );
});
