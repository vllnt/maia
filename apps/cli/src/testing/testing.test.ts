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
  type ScriptedAnswer,
  scriptedConnection,
  scriptedConnector,
  scriptedTransport,
} from "./scripted-node.js";

/** Every Node-backed leaf `--node` applies to: the five registry leaves manage this machine. */
const REMOTE_LEAVES = treeNodes().filter(
  (node) => isNodeBacked(node) && node.remote !== false,
);
const REMOTE_LEAF_COUNT = 181;
/** Leaves whose generated example stops at input or confirmation before the Node: stdin, a person, or a cross-field rule. */
const GATED_LEAVES = { confirmation: 17, input: 6, person: 3, stdin: 6 };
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
/** An attached Session reaches the Node of its own credential, so these refuse `--node` by design (https://maia-os.vllnt.com/en/docs/reference/cli). */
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
const REACHING_LEAF_COUNT = 142;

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
const accept = (payload: unknown): ScriptedAnswer => ({
  ok: true,
  result: methodOf(payload).endsWith(".list")
    ? { items: [], method: methodOf(payload) }
    : { method: methodOf(payload) },
});

const runArguments = (
  argv: readonly string[],
  answer: (payload: unknown) => ScriptedAnswer,
): Effect.Effect<Observed> =>
  Effect.gen(function* () {
    const { local, registry, ssh } = transports(answer);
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

const observe = (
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

const label = (leaf: TreeNode) => leaf.path.join(" ");
const reached = (seen: Observed) => seen.local.length + seen.remote.length > 0;

const LOCAL_RUN = observe(["--json"]);
const NAMED_RUN = observe(["--node", NODE_NAME, "--json"]);
const ACCEPTED_RUN = observe(["--json"], accept);
const ACCEPTED_NAMED_RUN = observe(["--node", NODE_NAME, "--json"], accept);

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

/** Writers of the output stream besides `command-line/emit/output.ts`, each with why it stays JSON-correct. */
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

void test("only command-line/emit/output.ts and the listed writers call io.stdout", () => {
  const writers = sources(SOURCE_ROOT)
    .map((path) => relative(SOURCE_ROOT, path))
    .filter((path) => path !== "command-line/emit/output.ts")
    .filter((path) =>
      /\bio\.stdout\(/u.test(readFileSync(join(SOURCE_ROOT, path), "utf8")),
    );
  assert.deepEqual(
    writers.toSorted(),
    STDOUT_WRITERS.map(([path]) => path).toSorted(),
  );
});

/** The leaves that succeed against `accept`. Plain `login` stays out: without `--node` it lists this machine's accounts, and with it the command asks for a vendor (its own test below). */
const SUCCEEDING_LEAVES = [
  "status",
  "session approval list",
  "routine list",
  "project list",
  "container list",
  "container index list",
  "webhooks list",
  "connection list",
  "connection grant list",
  "connection pool list",
  "node status",
  "hold list",
  "receipt list",
];

/** One `ok:true` JSON line on stdout and nothing on stderr. */
const assertOneSuccessLine = (seen: Observed, name: string) => {
  const lines = seen.stdout.split("\n");
  assert.equal(lines.length, 2, `${name}: ${seen.stdout}`);
  assert.equal(lines[1], "", name);
  assert.equal(JSON.parse(lines[0] ?? "").ok, true, name);
  assert.equal(seen.stderr, "", name);
};

void test("under --json every leaf that succeeds prints one ok:true line on stdout and nothing else, with and without --node", async () => {
  const runs = await Promise.all([ACCEPTED_RUN, ACCEPTED_NAMED_RUN]);
  runs.forEach((observed) => {
    assert.deepEqual(
      observed
        .filter(({ observed: seen }) => seen.code === -1)
        .map(({ leaf }) => label(leaf)),
      [],
      "a leaf timed out",
    );
    const succeeded = observed.filter(
      ({ leaf, observed: seen }) =>
        seen.code === 0 &&
        !OWN_CONTRACT.has(label(leaf)) &&
        label(leaf) !== "login",
    );
    assert.deepEqual(
      succeeded.map(({ leaf }) => label(leaf)),
      SUCCEEDING_LEAVES,
    );
    succeeded.forEach(({ leaf, observed: seen }) => {
      assertOneSuccessLine(seen, label(leaf));
    });
  });
});

const CODEX_ACCOUNT = {
  configRoot: { kind: "maia-managed", path: "/private/maia/accounts/c1" },
  connectionId: "connection_c1",
  createdAt: "2026-10-01T10:00:00.000Z",
  executor: "codex-cli",
  limitedUntil: JSON.parse("null") as null,
  maxConcurrentSessions: 2,
  name: "codex-1",
  revision: "1",
  schemaVersion: "maia.connection/v1",
  state: "enabled",
  updatedAt: "2026-10-01T10:00:00.000Z",
};

/** A Node that keeps one Codex account and starts its device-code sign-in. */
const loginNode = (payload: unknown): ScriptedAnswer => {
  const method = methodOf(payload);
  if (method === "connection.list")
    return { ok: true, result: { items: [CODEX_ACCOUNT], method } };
  const at = CODEX_ACCOUNT.createdAt;
  const parameters = Reflect.get(payload as object, "parameters") as {
    readonly commandId: string;
    readonly expectedRevision: string;
  };
  return method === "connection.login.start"
    ? {
        ok: true,
        result: {
          commandId: parameters.commandId,
          connection: { ...CODEX_ACCOUNT, revision: "2" },
          delivery: "new",
          expectedRevision: parameters.expectedRevision,
          login: {
            expiresAt: at,
            loginId: "login_1",
            userCode: "ABCD-EFGH",
            verificationUrl: "https://auth.openai.com/codex/device",
          },
          method,
          receipt: {
            actorId: "actor_local_user",
            aggregateRevision: "2",
            commandId: parameters.commandId,
            createdAt: at,
            eventCursor: "1",
            method,
            receiptId: "receipt_01",
            schemaVersion: 1,
            state: "succeeded",
            target: { id: "connection_c1", type: "connection" },
            updatedAt: at,
          },
        },
      }
    : PROTOCOL_ERROR;
};

void test("login codex --name … --json under --node signs in on the remote Node and prints one ok:true line", async () => {
  const seen = await Effect.runPromise(
    runArguments(
      ["--node", NODE_NAME, "--json", "login", "codex", "--name", "codex-1"],
      loginNode,
    ),
  );
  assert.equal(seen.bound.includes(NODE_NAME), true);
  assert.deepEqual(seen.remote, ["connection.list", "connection.login.start"]);
  assert.deepEqual(
    seen.local.filter((method) => method !== REGISTRY_LOOKUP),
    [],
  );
  assert.equal(seen.code, 0, `${seen.stderr} ${JSON.stringify(seen.remote)}`);
  assertOneSuccessLine(seen, "login");
});

const PREVIEW_PROOF = "p".repeat(43);

/** A Node whose setup preview has nothing left to do: Codex has its account and Claude signed out. */
const setupNode = (payload: unknown): ScriptedAnswer =>
  methodOf(payload) === "connection.system.preview"
    ? {
        ok: true,
        result: {
          actorId: "actor_local_user",
          commandId: "command_setup",
          expiresAt: "2026-10-02T10:01:00.000Z",
          inputDigest: `sha256:${"b".repeat(64)}`,
          issuedAt: "2026-10-02T10:00:00.000Z",
          items: [
            {
              auth: "vendor-login",
              executor: "claude-code",
              reason: "signed-out",
            },
            {
              auth: "vendor-login",
              connection: {
                action: "existing",
                connectionId: "connection_codex",
                maxConcurrentSessions: 4,
                name: "codex",
              },
              executable: {
                action: "existing",
                path: "/usr/local/bin/codex",
              },
              executor: "codex-cli",
            },
          ],
          method: "connection.system.preview",
          proof: PREVIEW_PROOF,
        },
      }
    : PROTOCOL_ERROR;

const execSetup = (argv: readonly string[]) =>
  Effect.runPromise(runArguments(argv, setupNode));

/**
 * The JSON success writers besides `command-line/emit/output.ts`: `setup`
 * (connection/system.ts) and `node list` (remote-node/commands.ts, which
 * manages this machine and so refuses --node). The other writers print no
 * JSON success: session/attach.ts streams NDJSON frames, bootstrap/run.ts
 * writes install failures, and `completion` prints shell text.
 */
void test("setup and node list print one ok:true line under --json", async () => {
  const local = await execSetup([
    "--json",
    "setup",
    "--command-id",
    "command_setup",
  ]);
  const named = await execSetup([
    "--node",
    NODE_NAME,
    "--json",
    "setup",
    "--command-id",
    "command_setup",
  ]);
  const list = await execSetup(["--json", "node", "list"]);
  assert.equal(local.code, 0, local.stderr);
  assertOneSuccessLine(local, "setup");
  assertOneSuccessLine(named, "setup --node");
  assertOneSuccessLine(list, "node list");
  assert.deepEqual(local.local, ["connection.system.preview"]);
  assert.deepEqual(named.remote, ["connection.system.preview"]);
});
