import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import * as Effect from "effect/Effect";

import { makeCliDependencies } from "../cli/index.js";
import { exitCodeOf } from "../command-line/index.js";
import {
  exampleFor,
  isNodeBacked,
  parseUsage,
  type TreeNode,
  treeNodes,
} from "../command-tree/index.js";
import type { CliDependencyResolver } from "../index.js";
import { makeCli } from "../index.js";

import { fakeSsh } from "./fake-ssh.js";
import { registeredNode } from "./remote-node.js";
import {
  NO_REMOTE_NODES,
  scriptedConnection,
  scriptedConnector,
  scriptedTransport,
} from "./scripted-node.js";

/** Every Node-backed leaf `--node` applies to: the five registry leaves manage this machine. */
const REMOTE_LEAVES = treeNodes().filter(
  (node) => isNodeBacked(node) && node.remote !== false,
);
const REMOTE_LEAF_COUNT = 168;
/** Leaves whose generated example stops at input or confirmation before the Node: stdin, a person, or a cross-field rule. */
const GATED_LEAVES = { confirmation: 12, input: 6, person: 3, stdin: 5 };
const NODE_NAME = "probe-node";
const HEX = "0123456789abcdef0123456789abcdef";
/** Examples whose generated placeholders the grammar leaves free but the command checks: an ID's shape, a vendor reference, an owner that equals its Run. */
const EXAMPLES = new Map<string, string>([
  ["agents show", `agents show agent_${HEX}`],
  ["reference resolve", "reference resolve session fixbuild"],
  ["routine pause", `routine pause routine_${HEX} --expected-revision 1`],
  ["routine resume", `routine resume routine_${HEX} --expected-revision 1`],
  ["routine show", `routine show routine_${HEX}`],
  [
    "run inbox ack",
    "run inbox ack delivery_1 --run run_1 --owner run --owner-id run_1 --expected-mailbox-revision 1 --coordinator-epoch 1",
  ],
  [
    "run inbox check",
    "run inbox check --run run_1 --owner run --owner-id run_1 --coordinator-epoch 1",
  ],
  ["session history read", "session history read claude:native-1"],
]);

const exampleArguments = (leaf: TreeNode): readonly string[] =>
  (
    EXAMPLES.get(leaf.path.join(" ")) ??
    exampleFor(parseUsage(leaf.forms[0]?.usage ?? "")).replace(/^maia /u, "")
  ).split(" ");
const PROTOCOL_ERROR = {
  error: { code: "resource_not_found", message: "Not here.", retryable: false },
  ok: false,
} as const;

/** `maia mcp` speaks the stdio protocol and `maia doctor` reports its checks as a result: a test below holds each to its own contract. */
const OWN_CONTRACT = new Set(["doctor", "mcp"]);
/** An attached Session reaches the Node of its own credential, so these refuse `--node` by design (cli.md). */
const ATTACHED_ONLY = REMOTE_LEAVES.filter((leaf) =>
  ["session inbox ack", "session inbox check", "session message send"].includes(
    leaf.path.join(" "),
  ),
);
/** The vendor sign-in runs on the remote host over `ssh -t`, never as a request to a Node, so a transport sees none of it. */
const SIGNS_IN_OVER_SSH = new Set(["login"]);
/** A local Node that has registered no remote Node. */
const NO_NODE_CONNECTOR = scriptedConnector(
  scriptedConnection(
    scriptedTransport(() => ({
      ok: true,
      result: { method: "node.remote.list", nodes: [] },
    })),
  ),
);
const BODY_FROM_STDIN = () => Effect.succeed("body");
const REACHING_LEAF_COUNT = 135;

const VERSION = "0.1.0-nightly.20261023.1";

type Observed = {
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

const methodOf = (payload: unknown): string => {
  const method =
    typeof payload === "object" && payload !== null
      ? Reflect.get(payload, "method")
      : undefined;
  return typeof method === "string" ? method : "";
};

/** The registry lookup that resolves a name to its host, the one request a remote invocation sends to this machine. */
const REGISTRY_LOOKUP = "node.remote.list";

/**
 * Two transports: this machine's Node, whose registry lists the probe Node,
 * and a fake `ssh` to the probe Node's host. The real remote connector sits
 * between them.
 */
const transports = () => {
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
          : PROTOCOL_ERROR;
      }),
    ),
  );
  const ssh = fakeSsh([
    [
      `ubuntu@${NODE_NAME}`,
      { answer: () => PROTOCOL_ERROR, kind: "ready", version: VERSION },
    ],
  ]);
  return { local, registry, ssh };
};

const run = (
  leaf: TreeNode,
  extra: readonly string[],
): Effect.Effect<Observed> =>
  Effect.gen(function* () {
    const { local, registry, ssh } = transports();
    const bound: (string | undefined)[] = [];
    const served: (string | undefined)[] = [];
    const resolver: CliDependencyResolver = (profile, remote) => {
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
    const out = { stderr: "", stdout: "" };
    const finished = yield* makeCli(resolver)(
      [...extra, ...exampleArguments(leaf)],
      "0.0.0",
      {
        stderr: (text) => void (out.stderr += text),
        stdout: (text) => void (out.stdout += text),
      },
    ).pipe(Effect.timeoutOption(2000));
    return {
      bound,
      code: finished._tag === "None" ? -1 : finished.value,
      local,
      remote: ssh.frames.map((frame) => methodOf(frame.envelope.payload)),
      served,
      ...out,
    };
  });

const observe = (extra: readonly string[]) =>
  Effect.runPromise(
    Effect.forEach(
      REMOTE_LEAVES,
      (leaf) =>
        Effect.map(run(leaf, extra), (observed) => ({ leaf, observed })),
      { concurrency: 1 },
    ),
  );

const label = (leaf: TreeNode) => leaf.path.join(" ");
const reached = (seen: Observed) => seen.local.length + seen.remote.length > 0;

const LOCAL_RUN = observe(["--json"]);
const NAMED_RUN = observe(["--node", NODE_NAME, "--json"]);

void test("derives the leaves --node applies to from the command tree", () => {
  assert.equal(REMOTE_LEAVES.length, REMOTE_LEAF_COUNT);
  assert.equal(new Set(REMOTE_LEAVES.map(label)).size, REMOTE_LEAF_COUNT);
});

void test("every Node-backed leaf binds the Node --node names, and the local Node without it", async () => {
  const [named, local] = await Promise.all([NAMED_RUN, LOCAL_RUN]);
  assert.deepEqual(
    named
      .filter(({ observed }) => !observed.bound.includes(NODE_NAME))
      .map(({ leaf }) => label(leaf)),
    [],
  );
  assert.deepEqual(
    local
      .filter(({ observed }) =>
        observed.bound.some((name) => name !== undefined),
      )
      .map(({ leaf }) => label(leaf)),
    [],
  );
});

void test("a leaf that reaches this machine's Node sends the same operations over the remote transport, and only a registry lookup to this machine, under --node", async () => {
  const [named, local] = await Promise.all([NAMED_RUN, LOCAL_RUN]);
  const routed = local.filter(
    ({ leaf, observed }) =>
      reached(observed) && !SIGNS_IN_OVER_SSH.has(label(leaf)),
  );
  assert.equal(routed.length, REACHING_LEAF_COUNT);
  assert.deepEqual(
    routed.flatMap(({ leaf, observed }) => {
      const seen = named.find((item) => item.leaf === leaf)?.observed;
      const sameOperations =
        JSON.stringify(seen?.remote) === JSON.stringify(observed.local);
      const lookupOnly = seen?.local.every(
        (method) => method === REGISTRY_LOOKUP,
      );
      const untouched = observed.remote.length === 0;
      return sameOperations && lookupOnly === true && untouched
        ? []
        : [label(leaf)];
    }),
    [],
  );
});

void test("the commands of the attached Session refuse --node with their reason", async () => {
  await Promise.all(
    ATTACHED_ONLY.map(async (leaf) => {
      const capture = { stderr: "", stdout: "" };
      const code = await Effect.runPromise(
        makeCli(makeCliDependencies(NO_NODE_CONNECTOR))(
          ["--node", NODE_NAME, "--json", ...exampleArguments(leaf)],
          "0.0.0",
          {
            stderr: (text) => void (capture.stderr += text),
            stdin: BODY_FROM_STDIN,
            stdout: (text) => void (capture.stdout += text),
          },
        ),
      );
      assert.equal(code, 64, `${label(leaf)}: ${capture.stderr}`);
      assert.match(capture.stderr, /cannot run with --node/u, label(leaf));
    }),
  );
});

const jsonErrorLine = (stderr: string) => {
  const lines = stderr.split("\n").filter((line) => line !== "");
  assert.equal(lines.length, 1, stderr);
  return JSON.parse(lines[0] ?? "{}") as {
    error?: { code?: string; message?: string; retryable?: boolean };
    ok?: boolean;
  };
};

void test("under --json every failing leaf prints one error line on stderr and nothing on stdout", async () => {
  const observed = await LOCAL_RUN;
  const checked = observed.filter(({ leaf }) => !OWN_CONTRACT.has(label(leaf)));
  checked.forEach(({ leaf, observed: seen }) => {
    const name = label(leaf);
    if (seen.code === 0) {
      assert.equal(JSON.parse(seen.stdout.trim()).ok, true, name);
      return;
    }
    assert.equal(seen.stdout, "", `${name} wrote stdout`);
    const line = jsonErrorLine(seen.stderr);
    assert.equal(line.ok, false, name);
    assert.equal(typeof line.error?.message, "string", name);
    assert.equal(typeof line.error?.retryable, "boolean", name);
    assert.equal(
      seen.code,
      exitCodeOf({
        code: line.error?.code ?? "",
        message: "",
        retryable: false,
      }),
      name,
    );
  });
});

/** Why a generated example stops before the Node: it reads standard input (or invalid JSON from it), a person confirms, or a person must act. */
const GATES = [
  ["stdin", /standard input/iu],
  ["confirmation", /No person can confirm|Preview with/u],
  ["person", /Only a person can/u],
  ["input", /Invalid (?:interaction|presentation) input/u],
] as const;

void test("a leaf that stops before the Node names the input or confirmation it needs", async () => {
  const observed = await LOCAL_RUN;
  const gated = observed.filter(
    ({ leaf, observed: seen }) =>
      !reached(seen) &&
      seen.code !== 0 &&
      !OWN_CONTRACT.has(label(leaf)) &&
      !ATTACHED_ONLY.includes(leaf),
  );
  const gates = gated.map(({ leaf, observed: seen }) => {
    const line = jsonErrorLine(seen.stderr);
    assert.equal(seen.code, 64, label(leaf));
    assert.equal(line.error?.code, "invalid_argument", label(leaf));
    return [
      label(leaf),
      GATES.find(([, pattern]) => pattern.test(line.error?.message ?? ""))?.[0],
    ] as const;
  });
  assert.deepEqual(
    gates.filter(([, gate]) => gate === undefined).map(([name]) => name),
    [],
  );
  assert.deepEqual(
    {
      confirmation: gates.filter(([, gate]) => gate === "confirmation").length,
      input: gates.filter(([, gate]) => gate === "input").length,
      person: gates.filter(([, gate]) => gate === "person").length,
      stdin: gates.filter(([, gate]) => gate === "stdin").length,
    },
    GATED_LEAVES,
  );
});

void test("doctor and mcp keep their own contracts under --node", async () => {
  const named = await NAMED_RUN;
  const find = (name: string) =>
    named.find(({ leaf }) => label(leaf) === name)?.observed;
  const doctor = find("doctor");
  const report = JSON.parse(doctor?.stdout.trim() ?? "{}") as {
    ok?: boolean;
    result?: { checks?: { scope?: string }[]; node?: string; ok?: boolean };
  };
  assert.equal(report.ok, true);
  assert.equal(report.result?.node, NODE_NAME);
  assert.equal(doctor?.stderr, "");
  assert.equal(
    report.result?.checks?.every(({ scope }) => scope !== undefined),
    true,
  );
  assert.equal(doctor?.code, report.result?.ok === true ? 0 : 70);
  assert.deepEqual(find("mcp")?.served, [NODE_NAME]);
  assert.equal(find("mcp")?.code, 0);
});

const SOURCE_ROOT = fileURLToPath(new URL("../../src/", import.meta.url));

const sources = (directory: string): readonly string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory())
      return entry.name === "testing" ? [] : sources(path);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")
      ? [path]
      : [];
  });

/** Writers of the output stream besides `command-line/output.ts`, each with why it stays JSON-correct. */
const STDOUT_WRITERS: readonly (readonly [path: string, why: string])[] = [
  ["bootstrap/run.ts", "the installation failure writes its own JSON result"],
  [
    "command-tree/commands.ts",
    "a completion script is shell text, not a result",
  ],
  ["connection/system.ts", "writes JSON when --json is set"],
  ["remote-node/commands.ts", "writes JSON when --json is set"],
  ["session/attach.ts", "writes one JSON frame per line when --json is set"],
];

void test("only command-line/output.ts and the listed writers call io.stdout", () => {
  const writers = sources(SOURCE_ROOT)
    .map((path) => relative(SOURCE_ROOT, path))
    .filter((path) => path !== "command-line/output.ts")
    .filter((path) =>
      /\bio\.stdout\(/u.test(readFileSync(join(SOURCE_ROOT, path), "utf8")),
    );
  assert.deepEqual(
    writers.toSorted(),
    STDOUT_WRITERS.map(([path]) => path).toSorted(),
  );
});
