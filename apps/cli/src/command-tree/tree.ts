import { createHash } from "node:crypto";

import type {
  localNodeRequestPayloadSchema,
  SessionAttachFrame,
} from "@maiaos/sdk";

import {
  APPROVAL_GROUPS,
  APPROVAL_LEAVES,
  CONNECTION_GROUPS,
  CONNECTION_LEAVES,
  EXECUTION_GROUPS,
  EXECUTION_LEAVES,
  LOCAL_GROUPS,
  LOCAL_LEAVES,
  NODE_GROUPS,
  NODE_LEAVES,
  PROJECT_GROUPS,
  PROJECT_LEAVES,
  RUN_GROUPS,
  RUN_LEAVES,
  SAFETY_GROUPS,
  SAFETY_LEAVES,
  SESSION_GROUPS,
  SESSION_LEAVES,
  TERMINAL_GROUPS,
  TERMINAL_LEAVES,
} from "./features/index.js";

/** A Node request method or stream operation a leaf calls. */
export type TreeOperation =
  | ReturnType<typeof localNodeRequestPayloadSchema.parse>["method"]
  | SessionAttachFrame["operationId"];

/**
 * How a leaf maps to operations, declared on the leaf: one operation by
 * default; `discriminant` leaves share one operation and fix a parameter;
 * `two-phase` leaves preview then confirm; `composite` leaves add local work
 * to their operations; `local` leaves call no Node operation.
 */
export type TreeLeafKind =
  "composite" | "discriminant" | "local" | "operation" | "two-phase";

type LeafRow = readonly [
  usage: string,
  availability: 0 | 1,
  operations: "" | readonly TreeOperation[] | TreeOperation,
  summary: string,
  extra?: {
    readonly example?: string;
    readonly kind?: Exclude<TreeLeafKind, "operation">;
  },
];
type GroupRow = readonly [path: string, summary: string];

export type TreeAvailability = "implemented" | "source_implemented_candidate";

/** One usage of a leaf; `login` and `agent` list more than one. */
export type TreeLeafForm = {
  readonly availability: TreeAvailability;
  readonly summary: string;
  /** Path and grammar, without the `maia` program name or global options. */
  readonly usage: string;
};

export type TreeNode = {
  readonly children: readonly TreeNode[];
  readonly example?: string;
  /** Empty for a group; a node with forms and children is a leaf with subcommands. */
  readonly forms: readonly TreeLeafForm[];
  readonly kind?: TreeLeafKind;
  readonly name: string;
  readonly operations: readonly TreeOperation[];
  readonly path: readonly string[];
  readonly summary: string;
};

const LEAVES: readonly LeafRow[] = [
  ...NODE_LEAVES,
  ...CONNECTION_LEAVES,
  ...SESSION_LEAVES,
  ...APPROVAL_LEAVES,
  ...RUN_LEAVES,
  ...PROJECT_LEAVES,
  ...TERMINAL_LEAVES,
  ...EXECUTION_LEAVES,
  ...SAFETY_LEAVES,
  ...LOCAL_LEAVES,
] satisfies readonly LeafRow[];

const GROUPS: readonly GroupRow[] = [
  ...NODE_GROUPS,
  ...CONNECTION_GROUPS,
  ...SESSION_GROUPS,
  ...APPROVAL_GROUPS,
  ...RUN_GROUPS,
  ...PROJECT_GROUPS,
  ...TERMINAL_GROUPS,
  ...EXECUTION_GROUPS,
  ...SAFETY_GROUPS,
  ...LOCAL_GROUPS,
];

/** Root commands in help order, by section. */
export const TREE_SECTIONS = [
  ["Start and sign in", ["setup", "login", "status"]],
  [
    "Work",
    [
      "session",
      "turn",
      "approvals",
      "approve",
      "deny",
      "answer",
      "interaction",
      "run",
      "import",
    ],
  ],
  [
    "Resources",
    ["project", "workspace", "container", "terminal", "execution", "port"],
  ],
  [
    "Accounts and Nodes",
    ["connection", "integration", "provider", "node", "monitor"],
  ],
  ["Safety and audit", ["hold", "receipt", "context"]],
  [
    "Clients and local",
    ["presentation", "mcp", "agent", "help", "version", "recovery"],
  ],
] as const;

const PATH_WORD = /^[a-z][a-z0-9-]*$/u;

/** The leading path words of a usage. */
export const usagePath = (usage: string): readonly string[] => {
  const words = usage.split(" ");
  const end = words.findIndex((word) => !PATH_WORD.test(word));
  return words.slice(0, end === -1 ? words.length : end);
};

type MutableNode = {
  children: MutableNode[];
  example?: string;
  forms: TreeLeafForm[];
  kind?: TreeLeafKind;
  name: string;
  operations: TreeOperation[];
  path: string[];
  summary: string;
};

const nodeAt = (root: MutableNode, path: readonly string[]): MutableNode =>
  path.reduce((parent, name) => {
    const existing = parent.children.find((child) => child.name === name);
    if (existing !== undefined) return existing;
    const created: MutableNode = {
      children: [],
      forms: [],
      name,
      operations: [],
      path: [...parent.path, name],
      summary: "",
    };
    parent.children.push(created);
    return created;
  }, root);

const addLeaf = (root: MutableNode, row: LeafRow): void => {
  const [usage, availability, operations, summary, extra] = row;
  const node = nodeAt(root, usagePath(usage));
  node.forms.push({
    availability:
      availability === 0 ? "implemented" : "source_implemented_candidate",
    summary,
    usage,
  });
  if (node.forms.length > 1) return;
  node.summary = summary;
  node.operations = operations === "" ? [] : [operations].flat();
  node.kind = extra?.kind ?? "operation";
  if (extra?.example !== undefined) node.example = extra.example;
};

const sectionOrder: readonly string[] = TREE_SECTIONS.flatMap(
  ([, names]) => names,
);

const buildTree = (): TreeNode => {
  const root: MutableNode = {
    children: [],
    forms: [],
    name: "maia",
    operations: [],
    path: [],
    summary: "Maia OS command line.",
  };
  sectionOrder.forEach((name) => nodeAt(root, [name]));
  LEAVES.forEach((row) => {
    addLeaf(root, row);
  });
  GROUPS.forEach(([path, summary]) => {
    nodeAt(root, path.split(" ")).summary = summary;
  });
  return root;
};

/** The one command tree, assembled from the feature fragments when this module loads. */
export const COMMAND_TREE: TreeNode = buildTree();

/** The command tree. */
export const commandTree = (): TreeNode => COMMAND_TREE;

const descend = (
  node: TreeNode,
  tokens: readonly string[],
  consumed: number,
): { readonly consumed: number; readonly node: TreeNode } => {
  const child = node.children.find(
    (candidate) => candidate.name === tokens[consumed],
  );
  return child === undefined
    ? { consumed, node }
    : descend(child, tokens, consumed + 1);
};

/** The deepest node the leading tokens name, and the count of tokens it used. */
export const findNode = (
  tokens: readonly string[],
): { readonly consumed: number; readonly node: TreeNode } =>
  descend(COMMAND_TREE, tokens, 0);

/** Every node below the root, depth first. */
export const treeNodes = (node: TreeNode = commandTree()): TreeNode[] =>
  node.children.flatMap((child) => [child, ...treeNodes(child)]);

const NODE_USAGE_PREFIX = "maia [--json] [--profile <name>] ";

/** The usage line in its historical form, with the global options each family admitted. */
export const legacyUsage = (usage: string): string => {
  const root = usagePath(usage)[0];
  if (root === "agent") return `maia ${usage}`;
  if (root === "recovery" || root === "version" || root === "help")
    return `maia [--json] ${usage}`;
  return `${NODE_USAGE_PREFIX}${usage}`;
};

/** Every usage form in tree order. */
export const treeUsages = (): string[] =>
  treeNodes().flatMap((node) => node.forms.map((form) => form.usage));

/** The identity of the command grammar: every usage line, in tree order. */
export const createTreeDigest = (
  usages: readonly string[] = treeUsages().map(legacyUsage),
): string =>
  `sha256:${createHash("sha256").update(usages.join("\n")).digest("hex")}`;
