import assert from "node:assert/strict";
import test from "node:test";

import { CLI_COMMAND_NAMES } from "../cli/index.js";
import {
  CLI_NODE_OPERATION_INVENTORY,
  CLI_NODE_STREAM_INVENTORY,
} from "../testing/node-operation-registry.js";

import {
  commandTree,
  createTreeDigest,
  findNode,
  legacyUsage,
  TREE_SECTIONS,
  type TreeNode,
  treeNodes,
  treeUsages,
} from "./tree.js";

/**
 * The grammar identity: every usage line in tree order. A change here is a
 * change to a command's path or arguments; re-measure it once per slice.
 */
const STABLE_TREE_DIGEST =
  "sha256:2fdd5121d7e6c31381afda1e05ce0b1c57e6a2ebbe025fd3d0ebe26622ef47e9";
/** Leaves that also hold subcommands, until slice 2 reshapes them. */
const LEAVES_WITH_SUBCOMMANDS = [
  "agent",
  "login",
  "terminal controller request",
] as const;
/** Leaves with more than one usage; every other leaf has one. */
const LEAVES_WITH_FORMS = ["login", "agent"] as const;
/** Surfaces the CLI does not offer and its help must not mention. */
const ABSENT_FRAGMENTS = [
  "observer",
  "controller renew",
  "restart",
  "delete",
  "--fields",
] as const;
const MAXIMUM_DEPTH = 4;
const MAXIMUM_SUMMARY_LENGTH = 72;

const leaves = (): TreeNode[] =>
  treeNodes().filter((node) => node.forms.length > 0);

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
    const path = node.path.join(" ");
    const count = node.operations.length;
    const unknown = node.operations.filter((method) => !callable.has(method));
    return [
      ...unknown.map((method) => `${path}: ${method} is not CLI-callable`),
      ...((node.kind === "operation" || node.kind === "discriminant") &&
      count !== 1
        ? [`${path}: ${node.kind} names ${String(count)} operations`]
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
    nodes.length > 1 &&
    nodes.filter(
      (node) => node.kind !== "discriminant" && node.kind !== "composite",
    ).length > 1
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

void test("dispatches every root command and nothing outside the tree", () => {
  assert.deepEqual(
    commandTree()
      .children.map((node) => node.name)
      .toSorted(),
    [...CLI_COMMAND_NAMES].toSorted(),
  );
});

void test("orders every root command into exactly one help section", () => {
  const sectioned = TREE_SECTIONS.flatMap(([, names]) => names);
  assert.equal(new Set(sectioned).size, sectioned.length);
  assert.deepEqual(
    commandTree().children.map((node) => node.name),
    sectioned,
  );
});

void test("keeps groups summarised and leaves within the tree's shape", () => {
  const nodes = treeNodes();
  assert.deepEqual(
    nodes.flatMap((node) => {
      const path = node.path.join(" ");
      return [
        ...(node.summary === "" ? [`${path}: no summary`] : []),
        ...(node.summary.length > MAXIMUM_SUMMARY_LENGTH
          ? [`${path}: summary too long`]
          : []),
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
      .map((node) => node.path.join(" "))
      .toSorted(),
    [...LEAVES_WITH_SUBCOMMANDS],
  );
});

void test("gives more than one usage only to the declared leaves, and no absent surface", () => {
  assert.deepEqual(
    treeNodes()
      .filter((node) => node.forms.length > 1)
      .map((node) => node.path.join(" ")),
    [...LEAVES_WITH_FORMS],
  );
  const usages = treeUsages();
  assert.deepEqual(
    ABSENT_FRAGMENTS.filter((fragment) =>
      usages.some((usage) => usage.includes(fragment)),
    ),
    [],
  );
  assert.equal(
    usages.some((usage) => /--agent(?=[\s\]]|$)/u.test(usage)),
    false,
  );
});

void test("finds the deepest node the leading tokens name", () => {
  assert.deepEqual(findNode(["session", "show", "session_1"]).consumed, 2);
  assert.equal(findNode(["session", "show"]).node.kind, "operation");
  assert.equal(findNode(["sesion"]).node.path.length, 0);
  assert.equal(findNode([]).consumed, 0);
});

void test("keeps every usage unique and the grammar identity stable", () => {
  const usages = treeUsages().map(legacyUsage);
  assert.equal(new Set(usages).size, usages.length);
  assert.equal(
    legacyUsage("session show <session-id>"),
    "maia [--json] [--profile <name>] session show <session-id>",
  );
  assert.equal(
    legacyUsage("agent extension digest <path>").startsWith("maia agent"),
    true,
  );
  assert.equal(createTreeDigest(), STABLE_TREE_DIGEST);
  assert.notEqual(createTreeDigest(usages.toReversed()), STABLE_TREE_DIGEST);
});
