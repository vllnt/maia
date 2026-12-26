import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import test from "node:test";

import {
  CLI_CONTRACT,
  createHelpTree,
  createNodeHelp,
  formatNodeHelp,
  formatRootHelp,
  leafExample,
  usageHint,
} from "./help.js";
import {
  NODE_HELP_BUDGET_BYTES,
  ROOT_HELP_BUDGET_BYTES,
  TREE_HELP_BUDGET_BYTES,
} from "./testing/help-budgets.js";
import { findNode, treeNodes } from "./tree/index.js";

const ESCAPE = "\u001B";
/** A nightly version, the longest shape a release reports, so the budgets hold for it. */
const RELEASE_VERSION = "0.1.0-nightly.20261024.1";

const encoded = (result: unknown): string =>
  `${JSON.stringify({ ok: true, result })}\n`;

void test("digest help names Skills and marks the old spelling for one canary (SEC-2c)", () => {
  ["skill", "extension"].forEach((noun) => {
    const path = ["agent", noun, "digest"];
    const { node } = findNode(path);
    assert.deepEqual(node.path, path);
    assert.match(formatNodeHelp(node), /Skill/u);
    assert.match(createNodeHelp("0.0.0", node).summary, /Skill/u);
  });
  assert.match(
    formatNodeHelp(findNode(["agent", "extension", "digest"]).node),
    /Deprecated.*one canary/u,
  );
});

void test("answers help on every node within one budget, without ANSI escapes", () => {
  const pages = [
    formatRootHelp(RELEASE_VERSION),
    encoded(createHelpTree(RELEASE_VERSION)),
    ...treeNodes().flatMap((node) => [
      formatNodeHelp(node),
      encoded(createNodeHelp(RELEASE_VERSION, node)),
    ]),
  ];
  assert.equal(
    pages.some((page) => page.includes(ESCAPE)),
    false,
  );
  assert.ok(
    Buffer.byteLength(formatRootHelp(RELEASE_VERSION)) <=
      ROOT_HELP_BUDGET_BYTES,
  );
  assert.ok(
    Buffer.byteLength(encoded(createHelpTree(RELEASE_VERSION))) <=
      TREE_HELP_BUDGET_BYTES,
  );
  assert.deepEqual(
    treeNodes().flatMap((node) =>
      [formatNodeHelp(node), encoded(createNodeHelp(RELEASE_VERSION, node))]
        .filter((page) => Buffer.byteLength(page) > NODE_HELP_BUDGET_BYTES)
        .map(() => node.path.join(" ")),
    ),
    [],
  );
});

void test("gives every leaf an example that runs its own path", () => {
  assert.deepEqual(
    treeNodes()
      .filter((node) => node.forms.length > 0)
      .filter(
        (node) =>
          !` ${leafExample(node) ?? ""} `.includes(` ${node.path.join(" ")} `),
      )
      .map((node) => node.path.join(" ")),
    [],
  );
});

void test("prints a leaf's usage, typed arguments, example and operation", () => {
  const { node } = findNode(["session", "start"]);
  const text = formatNodeHelp(node);
  assert.match(
    text,
    /^Usage: maia session start <session-id> \[--expected-revision <revision>\]/u,
  );
  assert.match(text, /<session-id> +id, required/u);
  assert.match(text, /--expected-revision <revision> +integer\n/u);
  assert.match(text, /Example:\n {2}maia --json session start session_1/u);
  assert.match(text, /Operation: session\.start/u);
  assert.match(text, /Global options: --json, --profile <name>/u);
  const json = createNodeHelp("0.0.0", node);
  assert.equal(json.path, "session start");
  assert.deepEqual(json.operations, ["session.start"]);
  assert.equal(
    json.args?.find((argument) => argument.name === "--wait")?.required,
    undefined,
  );
});

void test("lists a group's children and a leaf's several forms", () => {
  const session = formatNodeHelp(findNode(["session"]).node);
  assert.match(session, /^Usage: maia session <command>/u);
  assert.match(session, /\n {2}turn +Turns sent to a Session\./u);
  assert.equal(
    formatNodeHelp(findNode(["login"]).node).includes("\n\n\n"),
    false,
  );
  const login = createNodeHelp("0.0.0", findNode(["login"]).node);
  assert.equal(login.forms?.length, 3);
  assert.deepEqual(
    login.children?.map((child) => child.name),
    ["gateway"],
  );
});

void test("describes the whole tree once with the stable contract", () => {
  const tree = createHelpTree("1.2.3");
  assert.equal(tree.version, "1.2.3");
  assert.equal(tree.contract, CLI_CONTRACT);
  assert.deepEqual(
    tree.contract.exitCodes.map(([code]) => code),
    [0, 64, 66, 69, 70, 74, 75, 76, 77, 130],
  );
  const run = tree.commands.find((command) => command.name === "run");
  const ledger = run?.children?.find((child) => child.name === "ledger");
  assert.equal(ledger?.kind, "group");
  assert.equal(
    JSON.stringify(tree).includes('"args"'),
    false,
    "the whole tree leaves typed arguments to each command's help",
  );
});

const STATUSES: ReadonlySet<unknown> = new Set([
  "implemented",
  "source_implemented_candidate",
]);

type StatusRecord = {
  readonly availability?: unknown;
  readonly children?: readonly StatusRecord[];
  readonly forms?: readonly StatusRecord[];
  readonly name?: string;
  readonly usage?: string;
};

/** Every command, usage and child record under a help record, with its path. */
const statusRecords = (
  record: StatusRecord,
  path: string,
): (readonly [string, StatusRecord])[] => [
  [path, record],
  ...(record.forms ?? []).map(
    (form) => [`${path}: ${form.usage ?? ""}`, form] as const,
  ),
  ...(record.children ?? []).flatMap((child) =>
    statusRecords(child, `${path} ${child.name ?? ""}`),
  ),
];

void test("states the status of every node of the JSON help (HLS-1)", () => {
  const tree = createHelpTree("0.0.0");
  const whole = tree.commands.flatMap((command) =>
    statusRecords(command, command.name),
  );
  const pages = treeNodes().flatMap((node) =>
    statusRecords(
      createNodeHelp("0.0.0", node),
      `${node.path.join(" ")} --help`,
    ),
  );
  assert.ok(whole.length >= treeNodes().length);
  assert.ok(pages.length > treeNodes().length);
  assert.deepEqual(
    [...whole, ...pages]
      .filter(([, record]) => !STATUSES.has(record.availability))
      .map(([path]) => path),
    [],
  );
  assert.deepEqual(
    whole
      .filter(
        ([, record]) =>
          record.usage === undefined && record.forms === undefined,
      )
      .filter(
        ([path, record]) =>
          (record.availability === "implemented") !==
          statusRecords(record, path).some(
            ([, under]) =>
              (under.usage !== undefined || under.forms !== undefined) &&
              under.availability === "implemented",
          ),
      )
      .map(([path]) => path),
    [],
    "a group is implemented when one command under it is",
  );
  const statusOf = (path: readonly string[]): unknown =>
    createNodeHelp("0.0.0", findNode(path).node).availability;
  assert.equal(statusOf(["session"]), "implemented");
  assert.equal(statusOf(["presentation"]), "source_implemented_candidate");
  assert.match(
    formatNodeHelp(findNode(["presentation"]).node),
    /\n {2}catalog +The presentation view catalog\. \(candidate\)\n/u,
  );
});

void test("points a usage error at the nearest command", () => {
  assert.deepEqual(usageHint(["session", "show"]), {
    hint: "Example: maia --json session show session_1\nRun 'maia session show --help' for details.",
    usage: ["maia session show <session-id>"],
  });
  assert.deepEqual(usageHint(["project", "nope"]).usage, [
    "maia project <command>",
  ]);
  assert.equal(usageHint(["nope"]).hint, "Run 'maia --help' for details.");
});
