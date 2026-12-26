import assert from "node:assert/strict";

import * as Effect from "effect/Effect";

import {
  exampleFor,
  isNodeBacked,
  parseUsage,
  type TreeNode,
  treeNodes,
} from "../../command-tree/index.js";
import type { CliDependencyResolver } from "../../index.js";
import { makeCli } from "../../index.js";
import { fakeSsh } from "../../testing/fake-ssh.js";
import { registeredNode } from "../../testing/remote-node.js";
import {
  NO_REMOTE_NODES,
  type ScriptedAnswer,
  scriptedConnection,
  scriptedConnector,
  scriptedTransport,
} from "../../testing/scripted-node.js";
import { makeCliDependencies } from "../index.js";

/** Every Node-backed leaf `--node` applies to: the five registry leaves manage this machine. */
export const REMOTE_LEAVES = treeNodes().filter(
  (node) => isNodeBacked(node) && node.remote !== false,
);
export const NODE_NAME = "probe-node";
const HEX = "0123456789abcdef0123456789abcdef";
/** Examples whose generated placeholders the grammar leaves free but the command checks: an ID's shape, a vendor reference, an owner that equals its Run. */
const EXAMPLES = new Map<string, string>([
  ["agents show", `agents show agent_${HEX}`],
  ["board tasks claim", "board tasks claim task_1 --expected-revision 1"],
  [
    "board tasks complete",
    `board tasks complete task_1 --claim-token-stdin --expected-revision 1`,
  ],
  [
    "board tasks create",
    "board tasks create --workspace workspace_1 --path dev --text Fix",
  ],
  ["board tasks delegate", "board tasks delegate task_1 --dry-run"],
  [
    "board tasks fail",
    `board tasks fail task_1 --reason Broke --claim-token-stdin --expected-revision 1`,
  ],
  ["board tasks list", "board tasks list --session session_1"],
  [
    "board tasks release",
    `board tasks release task_1 --claim-token-stdin --expected-revision 1`,
  ],
  [
    "board tasks renew",
    `board tasks renew task_1 --claim-token-stdin --expected-revision 1`,
  ],
  [
    "board tasks update",
    "board tasks update task_1 --priority high --expected-revision 1",
  ],
  ["inbox answer", `inbox answer inbox_${HEX} --text 'text'`],
  ["inbox approve", `inbox approve inbox_${HEX}`],
  ["inbox deny", `inbox deny inbox_${HEX}`],
  ["inbox settle", `inbox settle inbox_${HEX} --expected-revision 1`],
  ["inbox show", `inbox show inbox_${HEX}`],
  [
    "inbox snooze",
    `inbox snooze inbox_${HEX} --until 2026-01-01T00:00:00Z --expected-revision 1`,
  ],
  ["pr merge", "pr merge https://github.com/example/app/pull/7"],
  ["reference resolve", "reference resolve session fixbuild"],
  ["routine pause", `routine pause routine_${HEX} --expected-revision 1`],
  ["routine resume", `routine resume routine_${HEX} --expected-revision 1`],
  ["routine show", `routine show routine_${HEX}`],
  [
    "routine trigger add",
    `routine trigger add routine_${HEX} --filter action=opened --dry-run`,
  ],
  [
    "routine trigger disable",
    `routine trigger disable trigger_${HEX} --expected-revision 1`,
  ],
  ["routine trigger list", `routine trigger list --routine routine_${HEX}`],
  [
    "run inbox ack",
    "run inbox ack delivery_1 --run run_1 --owner run --owner-id run_1 --expected-mailbox-revision 1 --coordinator-epoch 1",
  ],
  [
    "run inbox check",
    "run inbox check --run run_1 --owner run --owner-id run_1 --coordinator-epoch 1",
  ],
  ["session history read", "session history read claude:native-1"],
  ["session history search", "session history search session_1 build failed"],
]);

export const exampleArguments = (leaf: TreeNode): readonly string[] =>
  (
    EXAMPLES.get(leaf.path.join(" ")) ??
    exampleFor(parseUsage(leaf.forms[0]?.usage ?? "")).replace(/^maia /u, "")
  ).split(" ");
export const PROTOCOL_ERROR = {
  error: { code: "resource_not_found", message: "Not here.", retryable: false },
  ok: false,
} as const;

/** `maia mcp` speaks the stdio protocol and `maia doctor` reports its checks as a result: a test below holds each to its own contract. */
export const OWN_CONTRACT = new Set(["doctor", "mcp"]);

export const VERSION = "0.1.0-nightly.20261023.1";

export type Observed = {
  readonly bound: readonly (string | undefined)[];
  readonly code: number;
  /** The operations that reached this machine's Node, registry lookups included. */
  readonly local: readonly string[];
  /** The operations that crossed the remote transport, the bridge `ssh` opens. */
  readonly remote: readonly string[];
  readonly served: readonly (string | undefined)[];
  readonly stderr: string;
  readonly stdout: string;
};

export const methodOf = (payload: unknown): string => {
  const method =
    typeof payload === "object" && payload !== null
      ? Reflect.get(payload, "method")
      : undefined;
  return typeof method === "string" ? method : "";
};

/** The registry lookup that resolves a name to its host, the one request a remote invocation sends to this machine. */
export const REGISTRY_LOOKUP = "node.remote.list";

/**
 * Two transports: this machine's Node, whose registry lists the probe Node,
 * and a fake `ssh` to the probe Node's host. The real remote connector sits
 * between them.
 */
const transports = (answer: (payload: unknown) => ScriptedAnswer) => {
  const local: string[] = [];
  const registry = scriptedConnector(
    scriptedConnection(
      scriptedTransport((payload) => {
        local.push(methodOf(payload));
        return methodOf(payload) === REGISTRY_LOOKUP
          ? {
              ok: true,
              result: {
                method: REGISTRY_LOOKUP,
                nodes: [registeredNode(NODE_NAME)],
              },
            }
          : answer(payload);
      }),
    ),
  );
  const ssh = fakeSsh([
    [
      `ubuntu@${NODE_NAME}`,
      {
        answer: (frame) => answer(frame.envelope.payload),
        kind: "ready",
        version: VERSION,
      },
    ],
  ]);
  return { local, registry, ssh };
};

const refuse = (): ScriptedAnswer => PROTOCOL_ERROR;
/** A Node that answers every list empty and every other request with its operation alone, so a command succeeds when its result needs nothing more. */
export const accept = (payload: unknown): ScriptedAnswer => ({
  ok: true,
  result: methodOf(payload).endsWith(".list")
    ? { items: [], method: methodOf(payload) }
    : { method: methodOf(payload) },
});

type Transports = ReturnType<typeof transports>;

/** Reaches this machine's Node through the registry and the probe Node through the fake `ssh`, noting each Node bound and each `maia mcp` served. */
const resolverFor =
  (
    { registry, ssh }: Pick<Transports, "registry" | "ssh">,
    bound: (string | undefined)[],
    served: (string | undefined)[],
  ): CliDependencyResolver =>
  (profile, remote) => {
    bound.push(remote?.name);
    return {
      ...makeCliDependencies(registry, ssh.layer)(profile, remote),
      ...NO_REMOTE_NODES,
      serveMcp: () =>
        Effect.sync(() => {
          served.push(remote?.name);
          return 0;
        }),
    };
  };

export const runArguments = (
  argv: readonly string[],
  answer: (payload: unknown) => ScriptedAnswer,
): Effect.Effect<Observed> =>
  Effect.gen(function* () {
    const { local, registry, ssh } = transports(answer);
    const bound: (string | undefined)[] = [];
    const served: (string | undefined)[] = [];
    const resolver = resolverFor({ registry, ssh }, bound, served);
    const out = { stderr: "", stdout: "" };
    const finished = yield* makeCli(resolver)(argv, "0.0.0", {
      stderr: (text) => void (out.stderr += text),
      stdout: (text) => void (out.stdout += text),
    }).pipe(Effect.timeoutOption(20_000)); // A hang reaches it; a loaded host needs more than 2 s for the first remote leaf.
    return {
      bound,
      code: finished._tag === "None" ? -1 : finished.value,
      local,
      remote: ssh.frames.map((frame) => methodOf(frame.envelope.payload)),
      served,
      ...out,
    };
  });

const run = (
  leaf: TreeNode,
  extra: readonly string[],
  answer: (payload: unknown) => ScriptedAnswer,
) => runArguments([...extra, ...exampleArguments(leaf)], answer);

export const observe = (
  extra: readonly string[],
  answer: (payload: unknown) => ScriptedAnswer = refuse,
) =>
  Effect.runPromise(
    Effect.forEach(
      REMOTE_LEAVES,
      (leaf) =>
        Effect.map(run(leaf, extra, answer), (observed) => ({
          leaf,
          observed,
        })),
      { concurrency: 1 },
    ),
  );

export const label = (leaf: TreeNode) => leaf.path.join(" ");

/** One `ok:true` JSON line on stdout and nothing on stderr. */
export const assertOneSuccessLine = (seen: Observed, name: string) => {
  const lines = seen.stdout.split("\n");
  assert.equal(lines.length, 2, `${name}: ${seen.stdout}`);
  assert.equal(lines[1], "", name);
  assert.equal((JSON.parse(lines[0] ?? "") as { ok?: boolean }).ok, true, name);
  assert.equal(seen.stderr, "", name);
};
