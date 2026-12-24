import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import * as Effect from "effect/Effect";
import ts from "typescript";

import { makeCliDependencies } from "../cli/index.js";
import { exitCodeOf, TWO_PHASE_FLAGS } from "../command-line/index.js";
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
import { assertPinned } from "./pins.js";
import { registeredNode } from "./remote-node.js";
import {
  exactReference,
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
/** Leaves whose generated example stops at input or confirmation before the Node: stdin, a person, a file to read, or a cross-field rule. */
const GATED_LEAVES = {
  confirmation: 26,
  file: 2,
  input: 19,
  person: 7,
  stdin: 12,
};
const NODE_NAME = "probe-node";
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

void test("derives the leaves --node applies to from the command tree, as pinned", (context) => {
  const labels = REMOTE_LEAVES.map(label);
  assert.equal(new Set(labels).size, labels.length);
  assertPinned(context, labels, "testing/pinned/remote-leaves.pin.txt");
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

void test("a pinned leaf that reaches this machine's Node sends the same operations over the remote transport, and only a registry lookup to this machine, under --node", async (context) => {
  const [named, local] = await Promise.all([NAMED_RUN, LOCAL_RUN]);
  const routed = local.filter(
    ({ leaf, observed }) =>
      reached(observed) && !SIGNS_IN_OVER_SSH.has(label(leaf)),
  );
  assertPinned(
    context,
    routed.map(({ leaf }) => label(leaf)),
    "testing/pinned/reaching-leaves.pin.txt",
  );
  assert.deepEqual(
    routed.flatMap(({ leaf, observed }) => {
      const seen = named.find((item) => item.leaf === leaf)?.observed;
      // A leaf may send its reads concurrently, `project propose` among them, so the order each transport saw them in varies; compare the operations, not the order.
      const sameOperations =
        JSON.stringify(seen?.remote.toSorted()) ===
        JSON.stringify(observed.local.toSorted());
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

/** Why a generated example stops before the Node: it reads standard input (or invalid JSON from it), a person confirms, a person must act, or it reads a file the example does not have (`migrate plan`). */
const GATES = [
  ["stdin", /standard input/iu],
  ["confirmation", /No person can confirm|Preview with/u],
  ["person", /Only a person can/u],
  ["file", /must name a readable JSON file/u],
  ["input", /Invalid (?:interaction|presentation) input|input is invalid/u],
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
    const refused = line.error?.code === "permission_denied";
    assert.equal(seen.code, refused ? 77 : 64, label(leaf));
    assert.equal(
      line.error?.code,
      refused ? "permission_denied" : "invalid_argument",
      label(leaf),
    );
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
      file: gates.filter(([, gate]) => gate === "file").length,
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
  assert.equal(report.ok, report.result?.ok);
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
  ["connection/node-call/system-call.ts", "writes JSON when --json is set"],
  ["connection/setup/setup.ts", "prints the plan text only without --json"],
  ["remote-node/commands.ts", "writes JSON when --json is set"],
  ["session/attach.ts", "writes one JSON frame per line when --json is set"],
  [
    "terminal/commands.ts",
    "terminal shell-integration writes shell text, not a result",
  ],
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

/**
 * A command of the contributor workflow: a package-manager script, a package
 * runner or a script of the repository. A person who installed the package
 * has none of them; a global install (`pnpm add -g`) is theirs.
 */
const CONTRIBUTOR_COMMAND =
  /\bpnpm\s+(?!add\s+-g\b)[\w:.@/-]+|\bnpm\s+(?:run|test|ci|exec|start)\b|\bnpx\s+\S+|\bnode\s+(?:\.\/)?scripts\/\S*/u;

/** The text of every string and template literal of a source file, with its line. */
const literalsOf = (
  path: string,
): readonly (readonly [line: number, text: string])[] => {
  const file = ts.createSourceFile(
    path,
    readFileSync(path, "utf8"),
    ts.ScriptTarget.Latest,
  );
  const found: (readonly [number, string])[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddleOrTemplateTail(node)
    )
      found.push([
        file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1,
        node.text,
      ]);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
};

void test("the contributor-command pattern finds a workspace script and passes what a person installed", () => {
  [
    "start it with 'pnpm dev:node' in a dev worktree",
    "run pnpm --filter @maiaos/cli test",
    "npm run build",
    "npx tsx tool.ts",
    "node scripts/quality/registry-parity.mjs --inventory",
  ].forEach((text) => {
    assert.match(text, CONTRIBUTOR_COMMAND);
  });
  [
    "pnpm add -g @maiaos/cli@canary",
    "on the npm registry",
    "start it with 'maia-node --desktop'",
  ].forEach((text) => {
    assert.doesNotMatch(text, CONTRIBUTOR_COMMAND);
  });
});

void test("no text a person reads names a contributor command", () => {
  const files = sources(SOURCE_ROOT);
  assert.ok(files.length > 300, `scanned ${String(files.length)} files`);
  const found = files.flatMap((path) =>
    literalsOf(path).flatMap(([line, text]) => {
      const command = CONTRIBUTOR_COMMAND.exec(text)?.[0];
      return command === undefined
        ? []
        : [`${relative(SOURCE_ROOT, path)}:${String(line)} names '${command}'`];
    }),
  );
  assert.deepEqual(
    found,
    [],
    "A person who installed the package cannot run a contributor command: name the installed command (maia or maia-node) instead, or remove the text.",
  );
});

/** The leaves that succeed against `accept`. Plain `login` stays out: without `--node` it lists this machine's accounts, and with it the command asks for a vendor (its own test below). */
const SUCCEEDING_LEAVES = [
  "status",
  "inbox list",
  "session approval list",
  "routine list",
  "trigger list",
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
  "mcp server list",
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
 * (connection/node-call/system-call.ts) and `node list`
 * (remote-node/commands.ts, which manages this machine and so refuses
 * --node). The other writers print no JSON success: session/attach.ts
 * streams NDJSON frames, bootstrap/run.ts writes install failures, and
 * `completion` prints shell text.
 */
void test("setup and node list print one ok:true line under --json", async () => {
  const local = await execSetup([
    "--json",
    "setup",
    "--no-project",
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

/**
 * The confirmation contract of every two-phase usage in the tree: it takes
 * `--dry-run`, `--confirm-stdin` and `--yes` one at a time, `--no-input`
 * without one fails and names them, and `--yes` counts as a confirmation. The
 * tree supplies the table, so a new two-phase leaf cannot skip the contract.
 *
 * The Node here answers every request with an error, so no run applies a
 * change. The shared engine test and each family's tests prove that `--yes`
 * previews, then confirms with the digest the preview returned.
 */
const TWO_PHASE_USAGES = treeNodes()
  .flatMap((node) =>
    node.forms.map((form) => ({
      path: node.path.join(" "),
      usage: form.usage,
    })),
  )
  .filter(({ usage }) => TWO_PHASE_FLAGS.some((flag) => usage.includes(flag)));
const REFUSAL = /No person can confirm|Preview with/u;
const ONE_OF = /Use one of '--confirm-stdin', '--dry-run', '--yes'\./u;
const UNKNOWN_OPTION = /unknown option/iu;
/** These preview before they refuse, because no change or an unreachable host needs no confirmation; their own tests hold the refusal. */
const PREVIEWS_FIRST = new Set([
  "connection install",
  "connection update",
  "connection update-policy set",
  "node install",
  "node remove",
  "setup",
]);
/** The reads a leaf makes to name its target before it reads its confirmation mode. */
const LOOKUPS = new Set(["node.remote.list", "reference.resolve"]);
/** Examples whose placeholders the grammar leaves free but the command checks: a Session adopts by a native ID in a Workspace, a grant names a connection ID, a spawn names an executor. */
const CONFIRM_EXAMPLES = new Map([
  [
    "connection grant set",
    "connection grant set connection_1 --project project_1",
  ],
  [
    "routine move",
    "routine move routine_1 --project project_1 --expected-revision 1",
  ],
  [
    "session adopt",
    "session adopt claude:00000000-0000-4000-8000-000000000001 --workspace workspace_1",
  ],
  [
    "session attach",
    "session attach --runtime claude-code --external-id 00000000-0000-4000-8000-000000000001",
  ],
  [
    "session spawn",
    "session spawn session_1 --harness codex-cli --workspace workspace_1",
  ],
]);

/** The usage's generated example without its confirmation flags: the arguments a person types first. */
const confirmationArguments = (path: string, usage: string) =>
  (
    CONFIRM_EXAMPLES.get(path) ??
    exampleFor(parseUsage(usage)).replace(/^maia /u, "")
  )
    .split(" ")
    .filter((token) => !TWO_PHASE_FLAGS.includes(token));

const confirmationRun = async (
  path: string,
  usage: string,
  flags: readonly string[],
) => {
  const requests: string[] = [];
  const out = { stderr: "", stdout: "" };
  const node = scriptedConnector(
    scriptedConnection(
      scriptedTransport((payload) => {
        const method = methodOf(payload);
        requests.push(method);
        return (
          exactReference(payload) ??
          (method === REGISTRY_LOOKUP
            ? { ok: true, result: { method, nodes: [] } }
            : PROTOCOL_ERROR)
        );
      }),
    ),
  );
  const code = await Effect.runPromise(
    makeCli(makeCliDependencies(node))(
      [...confirmationArguments(path, usage), ...flags, "--no-input"],
      VERSION,
      {
        stderr: (text) => void (out.stderr += text),
        stdin: () => Effect.succeed("{}"),
        stdout: (text) => void (out.stdout += text),
      },
    ),
  );
  return {
    ...out,
    code,
    writes: requests.filter((method) => !LOOKUPS.has(method)),
  };
};

void test("every two-phase leaf in the tree is covered by the confirmation contract", () => {
  const covered = new Set(TWO_PHASE_USAGES.map(({ usage }) => usage));
  assert.equal(covered.size, TWO_PHASE_USAGES.length);
  assert.deepEqual(
    treeNodes()
      .filter((node) => node.kind === "two-phase")
      .flatMap((node) => node.forms.map((form) => form.usage))
      .filter((usage) => !covered.has(usage)),
    [],
  );
});

TWO_PHASE_USAGES.forEach(({ path, usage }) => {
  void test(`${path}: ${TWO_PHASE_FLAGS.join(", ")} take one at a time`, async () => {
    await Promise.all(
      [
        ["--dry-run", "--yes"],
        ["--confirm-stdin", "--yes"],
        ["--confirm-stdin", "--dry-run"],
      ].map(async (pair) => {
        const seen = await confirmationRun(path, usage, pair);
        assert.equal(seen.code, 64, `${pair.join(" ")}: ${seen.stderr}`);
        assert.match(seen.stderr, ONE_OF, pair.join(" "));
        assert.deepEqual(seen.writes, [], pair.join(" "));
      }),
    );
  });

  void test(`${path}: --no-input without a flag fails and names the flags`, async () => {
    const seen = await confirmationRun(path, usage, []);
    assert.equal(seen.stdout, "");
    if (PREVIEWS_FIRST.has(path)) return;
    assert.equal(seen.code, 64, seen.stderr);
    assert.match(seen.stderr, REFUSAL, seen.stderr);
    TWO_PHASE_FLAGS.forEach((flag) => {
      assert.ok(seen.stderr.includes(flag), `${flag}: ${seen.stderr}`);
    });
    assert.deepEqual(seen.writes, []);
  });

  void test(`${path}: --yes and --dry-run count as confirmation under --no-input`, async () => {
    await Promise.all(
      ["--yes", "--dry-run"].map(async (flag) => {
        const seen = await confirmationRun(path, usage, [flag]);
        assert.doesNotMatch(seen.stderr, REFUSAL, `${flag}: ${seen.stderr}`);
        assert.doesNotMatch(seen.stderr, ONE_OF, flag);
        assert.doesNotMatch(seen.stderr, UNKNOWN_OPTION, flag);
      }),
    );
  });
});
