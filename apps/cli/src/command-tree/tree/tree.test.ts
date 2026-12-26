import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { TWO_PHASE_FLAGS } from "../../command-line/index.js";
import {
  CLI_NODE_OPERATION_INVENTORY,
  CLI_NODE_STREAM_INVENTORY,
} from "../../testing/node-operation-registry.js";
import { assertPinned } from "../../testing/pins.js";
import {
  parseUsage,
  REFERENCE_PLACEHOLDER,
  REFERENCE_USAGE,
  ROUTE_ARGUMENT,
} from "../usage/index.js";

import {
  commandTree,
  createTreeDigest,
  findNode,
  isNodeBacked,
  TREE_FRAGMENTS,
  TREE_SECTIONS,
  type TreeNode,
  treeNodes,
  treeUsages,
} from "./tree.js";

/** Operations that create, revise and disable, or apply and roll back, share, each leaf fixing the kind of one change. */
const SHARED_TWO_PHASE: ReadonlySet<string> = new Set([
  "agents.change.confirm",
  "agents.change.preview",
  "mcp.servers.change.confirm",
  "mcp.servers.change.preview",
  "node.pairing.confirm",
  "node.pairing.preview",
  "node.principal.confirm",
  "node.principal.preview",
  "node.reach.confirm",
  "node.reach.preview",
  "project.links.change.confirm",
  "project.links.change.preview",
  "skills.sync.confirm",
  "skills.sync.preview",
  "webhooks.change.confirm",
  "webhooks.change.preview",
]);
/**
 * Leaves that also hold subcommands: `agent skill`, `login gateway`, `node
 * pair list`, `revoke` and `redeem`, and `session turn queue`.
 */
const LEAVES_WITH_SUBCOMMANDS = [
  "agent",
  "login",
  "mcp",
  "node pair",
  "session turn queue",
] as const;
/** Leaves with more than one usage; every other leaf has one. `board tasks create` takes text or a thread id. */
const LEAVES_WITH_FORMS = ["login", "board tasks create", "agent"] as const;
/** Surfaces the CLI does not offer and its help must not mention. */
const ABSENT_FRAGMENTS = [
  "observer",
  "controller renew",
  "restart",
  "delete",
  "--fields",
] as const;
/** A leaf ends in one of these verbs, or names an enumerated vendor; `board tasks needs` replaces a task's needs, and `principal add bot` names the kind of principal it adds. */
const LEAF_VERBS = new Set([
  "ack",
  "act",
  "add",
  "acquire",
  "adopt",
  "answer",
  "antigravity",
  "apply",
  "approve",
  "archive",
  "assign",
  "attach",
  "bootstrap",
  "bot",
  "cancel",
  "check",
  "claim",
  "claude-code",
  "clear",
  "close",
  "codex",
  "complete",
  "create",
  "delegate",
  "deliveries",
  "deny",
  "detach",
  "detect",
  "diff",
  "digest",
  "disable",
  "discover",
  "dispatch",
  "edit",
  "enable",
  "fail",
  "fork",
  "grok-cli",
  "import",
  "install",
  "interrupt",
  "link",
  "list",
  "maia-agent",
  "mark",
  "merge",
  "monitor",
  "move",
  "navigate",
  "needs",
  "observe",
  "open",
  "pair",
  "patch",
  "pause",
  "pi",
  "pin",
  "place",
  "plan",
  "post",
  "promote",
  "propose",
  "queue",
  "read",
  "reconcile",
  "redeliver",
  "record",
  "redeem",
  "register",
  "release",
  "remove",
  "rename",
  "renew",
  "reopen",
  "rerun",
  "restore",
  "reply",
  "request",
  "resize",
  "resolve",
  "respond",
  "restore",
  "resume",
  "revise",
  "revoke",
  "rm",
  "rollback",
  "run",
  "runs",
  "scan",
  "screen",
  "screenshot",
  "search",
  "select",
  "send",
  "set",
  "settle",
  "settle-terminal",
  "ship",
  "show",
  "signal",
  "snapshot",
  "snooze",
  "spawn",
  "start",
  "status",
  "steer",
  "stop",
  "switch",
  "test",
  "transition",
  "unarchive",
  "unlink",
  "unsnooze",
  "update",
  "verify",
  "wait",
  "watch",
  "write",
]);
/** Paths off the rule, each with a reason: an AI gateway signs in at `login`, and `terminal shell-integration` prints static opt-in shell hooks like `completion`. */
const PATH_OVERRIDES: ReadonlySet<string> = new Set([
  "login gateway",
  "terminal shell-integration",
]);
/** Root leaves outside the verb rule: sign-in, the status shortcut and local commands. */
const ROOT_LEAVES: ReadonlySet<string> = new Set([
  "agent",
  "completion",
  "dashboard",
  "doctor",
  "help",
  "login",
  "mcp",
  "setup",
  "status",
  "version",
]);
/** The scope flags a list leaf may take; no other. */
const SCOPE_FLAGS = new Set([
  "--all",
  "--all-nodes",
  "--connection",
  "--container",
  "--in-project",
  "--instance",
  "--project",
  "--routine",
  "--run",
  "--session",
  "--terminal",
  "--workspace",
]);
/** Filters and paging a list leaf may take besides its scopes, and `--refresh` to read each source now. */
const LIST_FILTERS = new Set([
  "--actor",
  "--after",
  "--attention",
  "--draft",
  "--idle-for",
  "--kind",
  "--label",
  "--limit",
  "--method",
  "--mine",
  "--parent",
  "--path",
  "--query",
  "--ready",
  "--refresh",
  "--settled",
  "--since",
  "--snoozed",
  "--state",
  "--status",
  "--until",
]);
/** The agent a board leaf names as acting for its principal: echoed on a read, never a scope or a grant. */
const ACTING_AGENT_FLAGS = new Set(["--as"]);
const MAXIMUM_DEPTH = 4;
const MAXIMUM_SUMMARY_LENGTH = 72;

const leaves = (): TreeNode[] =>
  treeNodes().filter((node) => node.forms.length > 0);

const pathOf = (node: TreeNode): string => node.path.join(" ");

/** A two-phase leaf previews then confirms: declared so, or a usage names a confirmation flag. */
const isTwoPhase = (node: TreeNode): boolean =>
  node.kind === "two-phase" ||
  node.forms.some((form) =>
    TWO_PHASE_FLAGS.some((flag) => form.usage.includes(flag)),
  );

type Availability = "implemented" | "source_implemented_candidate";

const availabilityOf = (classification: string): Availability | undefined => {
  if (classification === "callable_foundation") return "implemented";
  if (classification === "callable_source_candidate_release_disabled")
    return "source_implemented_candidate";
  return undefined;
};

const callable = new Map<string, Availability>([
  ...CLI_NODE_OPERATION_INVENTORY.flatMap(
    (entry): (readonly [string, Availability])[] => {
      const availability = availabilityOf(entry.classification);
      return availability === undefined ? [] : [[entry.method, availability]];
    },
  ),
  ...CLI_NODE_STREAM_INVENTORY.map((entry): readonly [string, Availability] => [
    entry.operationId,
    "source_implemented_candidate",
  ]),
]);

void test("maps every leaf to one operation, or a declared kind", () => {
  const findings = leaves().flatMap((node) => {
    const path = pathOf(node);
    const count = node.operations.length;
    const unknown = node.operations.filter((method) => !callable.has(method));
    return [
      ...unknown.map((method) => `${path}: ${method} is not CLI-callable`),
      ...((node.kind === "operation" ||
        node.kind === "discriminant" ||
        node.kind === "shortcut") &&
      count !== 1
        ? [`${path}: ${node.kind ?? ""} names ${String(count)} operations`]
        : []),
      ...(node.kind === "local" && count !== 0
        ? [`${path}: a local leaf names operations`]
        : []),
      ...(node.kind === "two-phase" &&
      !(
        count === 2 &&
        node.operations[0]?.endsWith(".preview") === true &&
        node.operations[1]?.endsWith(".confirm") === true
      )
        ? [`${path}: two-phase needs a preview and a confirm`]
        : []),
    ];
  });
  assert.deepEqual(findings, []);
});

void test("gives every CLI-callable operation a leaf, shared only by declared kinds", () => {
  const owners = new Map<string, TreeNode[]>();
  leaves().forEach((node) => {
    node.operations.forEach((method) => {
      owners.set(method, [...(owners.get(method) ?? []), node]);
    });
  });
  assert.deepEqual(
    [...callable.keys()].filter((method) => !owners.has(method)),
    [],
  );
  const shared = [...owners].flatMap(([method, nodes]) =>
    nodes.filter(
      (node) =>
        node.kind !== "discriminant" &&
        node.kind !== "composite" &&
        node.kind !== "shortcut",
    ).length > 1 && !SHARED_TWO_PHASE.has(method)
      ? [method]
      : [],
  );
  assert.deepEqual(shared, []);
});

void test("states each leaf's availability as its operations are classified", () => {
  const findings = leaves().flatMap((node) =>
    node.operations.flatMap((method) =>
      node.forms
        .filter((form) => form.availability !== callable.get(method))
        .map((form) => `${form.usage}: ${method}`),
    ),
  );
  assert.deepEqual(findings, []);
});

void test("dispatches every leaf to an exported runner of its feature", async () => {
  const findings = await Promise.all(
    leaves().map(async (node) => {
      if (node.run === undefined) return [`${pathOf(node)}: no runner`];
      const [load, name] = node.run;
      const runner: unknown = Reflect.get(await load(), name);
      return typeof runner === "function"
        ? []
        : [`${pathOf(node)}: ${name} is not exported`];
    }),
  );
  assert.deepEqual(findings.flat(), []);
});

void test("orders every root command into exactly one help section and one fragment", () => {
  const sectioned = TREE_SECTIONS.flatMap(([, names]) => names);
  assert.equal(new Set(sectioned).size, sectioned.length);
  assert.deepEqual(
    commandTree().children.map((node) => node.name),
    sectioned,
  );
  const owners = TREE_FRAGMENTS.map(
    (fragment) =>
      new Set(fragment.leaves.map(([usage]) => usage.split(" ")[0] ?? "")),
  );
  const roots = owners.flatMap((owned) => [...owned]);
  assert.equal(new Set(roots).size, roots.length);
});

void test("keeps groups summarised and leaves within the tree's shape", () => {
  const nodes = treeNodes();
  assert.deepEqual(
    nodes.flatMap((node) => {
      const path = pathOf(node);
      return [
        ...(node.summary === "" ? [`${path}: no summary`] : []),
        ...(node.summary.length > MAXIMUM_SUMMARY_LENGTH
          ? [`${path}: summary too long`]
          : []),
        ...(/^[A-Z].*\.$/u.test(node.summary)
          ? []
          : [`${path}: summary is not one sentence`]),
        ...(node.path.length > MAXIMUM_DEPTH ? [`${path}: too deep`] : []),
        ...(node.forms.length === 0 && node.children.length === 0
          ? [`${path}: empty group`]
          : []),
      ];
    }),
    [],
  );
  assert.deepEqual(
    nodes
      .filter((node) => node.forms.length > 0 && node.children.length > 0)
      .map(pathOf)
      .toSorted(),
    [...LEAVES_WITH_SUBCOMMANDS],
  );
});

void test("ends every leaf below the root in a verb or an enumerated vendor", () => {
  assert.deepEqual(
    leaves()
      .filter((node) =>
        node.path.length === 1
          ? !ROOT_LEAVES.has(node.name)
          : !LEAF_VERBS.has(node.name) && !PATH_OVERRIDES.has(pathOf(node)),
      )
      .map(pathOf),
    [],
  );
});

void test("takes at most one positional reference, none on a list, scopes as flags", () => {
  const findings = leaves()
    .filter((node) => node.kind !== "local" && node.kind !== "composite")
    .flatMap((node) =>
      node.forms.flatMap((form) => {
        const { args } = parseUsage(form.usage);
        const references = args.filter(
          (argument) =>
            argument.name.startsWith("<") &&
            argument.type === "id" &&
            argument.repeated === undefined,
        );
        const unscoped = args.filter(
          (argument) =>
            argument.name.startsWith("--") &&
            !SCOPE_FLAGS.has(argument.name) &&
            !LIST_FILTERS.has(argument.name) &&
            !ACTING_AGENT_FLAGS.has(argument.name),
        );
        return [
          ...(references.length > 1
            ? [`${form.usage}: ${String(references.length)} positional IDs`]
            : []),
          ...(node.name === "list" && references.length > 0
            ? [`${form.usage}: a list takes scopes as flags`]
            : []),
          ...(node.name === "list"
            ? unscoped.map(
                (argument) => `${form.usage}: ${argument.name} is no scope`,
              )
            : []),
        ];
      }),
    );
  assert.deepEqual(findings, []);
});

void test("offers --dry-run, --confirm-stdin and --yes on every two-phase leaf", () => {
  const findings = leaves()
    .filter(isTwoPhase)
    .flatMap((node) => {
      const usage = node.forms.map((form) => form.usage).join(" ");
      return TWO_PHASE_FLAGS.filter((flag) => !usage.includes(flag)).map(
        (flag) => `${pathOf(node)}: two-phase without ${flag}`,
      );
    });
  assert.deepEqual(findings, []);
});

void test("uses long kebab-case flags, durations and no leaf --profile or --node", () => {
  const findings = leaves()
    .filter(
      (node) =>
        node.name !== "agent" && pathOf(node) !== "agent extension digest",
    )
    .flatMap((node) =>
      node.forms.flatMap((form) =>
        parseUsage(form.usage)
          .args.filter((argument) => argument.name.startsWith("-"))
          .flatMap((argument) => [
            ...(/^--[a-z][a-z0-9-]*$/u.test(argument.name) ||
            argument.name === "--"
              ? []
              : [`${form.usage}: ${argument.name} is not a long kebab flag`]),
            ...(argument.name === "--profile" || argument.name === "--node"
              ? [`${form.usage}: ${argument.name} is global`]
              : []),
            ...((argument.name === "--timeout" ||
              argument.name === "--stall-after") &&
            argument.type !== "duration"
              ? [`${form.usage}: ${argument.name} takes a duration`]
              : []),
          ]),
      ),
    );
  assert.deepEqual(findings, []);
});

void test("gives more than one usage only to the declared leaves, and no absent surface", () => {
  assert.deepEqual(
    treeNodes()
      .filter((node) => node.forms.length > 1)
      .map(pathOf),
    [...LEAVES_WITH_FORMS],
  );
  const usages = treeUsages();
  assert.deepEqual(
    ABSENT_FRAGMENTS.filter((fragment) =>
      usages.some((usage) => usage.includes(fragment)),
    ),
    [],
  );
});

void test("finds the deepest node the leading tokens name, and which reach a Node", () => {
  assert.deepEqual(findNode(["session", "show", "session_1"]).consumed, 2);
  assert.equal(findNode(["session", "show"]).node.kind, "operation");
  assert.equal(findNode(["sesion"]).node.path.length, 0);
  assert.equal(findNode([]).consumed, 0);
  assert.equal(isNodeBacked(findNode(["session", "show"]).node), true);
  assert.equal(isNodeBacked(findNode(["mcp"]).node), true);
  assert.equal(isNodeBacked(findNode(["doctor"]).node), true);
  assert.equal(isNodeBacked(findNode(["version"]).node), false);
  assert.equal(isNodeBacked(findNode(["session"]).node), false);
});

/**
 * The grammar: every usage line, pinned in `usages.pin.txt`. A change there
 * is a change to a command's path or arguments. The digest the CLI reports
 * hashes the lines in tree order, so a new order is a new grammar identity.
 */
void test("keeps every usage unique and the grammar pinned", (context) => {
  const usages = treeUsages();
  assert.equal(new Set(usages).size, usages.length);
  assertPinned(context, usages, "command-tree/tree/usages.pin.txt");
  assert.notEqual(createTreeDigest(usages.toReversed()), createTreeDigest());
});

void test("starts every option after a space, bracket, parenthesis or bar", () => {
  assert.deepEqual(
    treeUsages().filter((usage) => /[^\s[(|]--/u.test(usage)),
    [],
  );
});

/** Changes that read the revision themselves when the person names none (UXF-1a, UXF-1b). */
const READS_ITS_REVISION = [
  "session start",
  "session turn send",
  "session pause",
  "session command send",
  "inbox settle",
  "inbox snooze",
  "node update policy set",
  "routine run",
  "routine pause",
  "routine resume",
  "routine update",
  "routine move",
  "routine disable",
] as const;

void test("a change that reads its revision takes --expected-revision as an option, never as a required argument", () => {
  const revisions = READS_ITS_REVISION.map((path) =>
    findNode(path.split(" "))
      .node.forms.flatMap(({ usage }) => parseUsage(usage).args)
      .filter(({ name }) => name === "--expected-revision")
      .map(({ required }) => required ?? false),
  );
  assert.deepEqual(
    revisions,
    READS_ITS_REVISION.map(() => [false]),
  );
});

void test("every route names arguments of its leaf's usage that take an ID of a routed kind, alternatives of one group", () => {
  const routed = treeNodes().filter((node) => node.route !== undefined);
  assert.ok(routed.length > 0);
  const wrong = routed.flatMap(({ forms, path, route = [] }) => {
    const arguments_ = parseUsage(forms[0]?.usage ?? "").args;
    const named = [route].flat().map((name) => ({
      argument: arguments_.find((argument) => argument.name === name),
      kind: ROUTE_ARGUMENT.exec(name)?.[1],
    }));
    const groups = new Set(named.map(({ argument }) => argument?.oneOf));
    const routable = named.every(({ argument, kind }) => {
      const placeholder = argument?.value ?? argument?.name ?? "";
      return (
        kind !== undefined &&
        placeholder.startsWith("<") &&
        ROUTE_ARGUMENT.exec(placeholder)?.[1] === kind
      );
    });
    return routable &&
      forms.length === 1 &&
      (named.length === 1 || (groups.size === 1 && !groups.has(undefined)))
      ? []
      : [path.join(" ")];
  });
  assert.deepEqual(wrong, []);
});

void test("node install takes --node-runtime as an option, since it has a default", () => {
  const usage = treeUsages().find((line) => line.startsWith("node install "));
  assert.notEqual(usage, undefined);
  const runtime = parseUsage(usage ?? "").args.find(
    (argument) => argument.name === "--node-runtime",
  );
  assert.equal(runtime?.required, undefined);
});

void test("the dispatcher's reference check agrees with the resolver's placeholders on every leaf", () => {
  const disagreeing = treeNodes()
    .flatMap((node) => node.forms.map((form) => form.usage))
    .filter(
      (usage) =>
        REFERENCE_USAGE.test(usage) !==
        parseUsage(usage).args.some((argument) =>
          REFERENCE_PLACEHOLDER.test(argument.value ?? argument.name),
        ),
    );
  assert.deepEqual(disagreeing, []);
});

const CHECKS = new URL("../../../../../scripts/quality/cli/", import.meta.url);

const GRAMMAR_LINT_PATH = fileURLToPath(new URL("cli-grammar.mjs", CHECKS));

const runGrammarLint = (...arguments_: readonly string[]) =>
  spawnSync(process.execPath, [GRAMMAR_LINT_PATH, ...arguments_], {
    encoding: "utf8",
    env: { ["PATH"]: process.env.PATH ?? "" },
    maxBuffer: 1_048_576,
    timeout: 20_000,
  });

const SURFACE_CHECK_PATH = fileURLToPath(
  new URL("headless-surface.mjs", CHECKS),
);

void test("the headless surface check reads exactly the leaves, statuses, marks and options of the tree", () => {
  const read = spawnSync(process.execPath, [SURFACE_CHECK_PATH, "--leaves"], {
    encoding: "utf8",
    env: { ["PATH"]: process.env.PATH ?? "" },
    maxBuffer: 1_048_576,
    timeout: 20_000,
  });
  assert.equal(read.status, 0, read.stderr);
  const printed: unknown = JSON.parse(read.stdout);
  assert.deepEqual(printed, {
    flags: TWO_PHASE_FLAGS,
    leaves: leaves()
      .map((node) => ({
        json: node.json !== false,
        leaf: pathOf(node),
        options: [
          ...new Set(
            node.forms.flatMap((form) =>
              parseUsage(form.usage)
                .args.map((argument) => argument.name)
                .filter((name) => /^--[a-z]/u.test(name)),
            ),
          ),
        ].toSorted(),
        status: node.forms.some((form) => form.availability === "implemented")
          ? "implemented"
          : "candidate",
      }))
      .toSorted((left, right) => (left.leaf < right.leaf ? -1 : 1)),
  });
});

void test("the grammar lint reads exactly the usages of the tree and finds none to fix", () => {
  const read = runGrammarLint("--usages");
  assert.equal(read.status, 0, read.stderr);
  assert.deepEqual(
    read.stdout.trimEnd().split("\n").toSorted(),
    treeUsages().toSorted(),
  );
  const linted = runGrammarLint();
  assert.equal(linted.status, 0, linted.stderr);
  assert.equal(linted.stderr, "");
});

void test("each MCP server change goes through a preview and a confirmation, and the list reads only", () => {
  assert.deepEqual(
    TREE_FRAGMENTS.flatMap(({ leaves }) => leaves)
      .filter(([usage]) => usage.startsWith("mcp server "))
      .map(([usage, , operations]) => [
        usage.split(" ").slice(0, 3).join(" "),
        operations,
      ]),
    [
      ["mcp server list", "mcp.servers.list"],
      [
        "mcp server add",
        ["mcp.servers.change.preview", "mcp.servers.change.confirm"],
      ],
      [
        "mcp server remove",
        ["mcp.servers.change.preview", "mcp.servers.change.confirm"],
      ],
    ],
  );
});

void test("parses every authored usage into a path and named arguments", () => {
  treeUsages().forEach((usage) => {
    const form = parseUsage(usage);
    assert.ok(form.path.length > 0, usage);
    assert.ok(
      form.args.every((argument) => argument.name.length > 0),
      usage,
    );
  });
});
