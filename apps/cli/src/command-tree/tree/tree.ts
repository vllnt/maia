import { createHash } from "node:crypto";

import { AGENTS_TREE } from "../../agents/tree/index.js";
import { BOARD_TREE } from "../../board/tree/index.js";
import { CONNECTION_TREE } from "../../connection/tree/index.js";
import { EDITOR_TREE } from "../../editor/tree/index.js";
import { EVENTS_TREE } from "../../events/tree/index.js";
import { EXECUTION_TREE } from "../../execution/tree/index.js";
import { PR_TREE } from "../../github/tree/index.js";
import { GOAL_TREE } from "../../goal/tree/index.js";
import { SAFETY_TREE } from "../../hold/tree/index.js";
import { INTEGRATION_TREE } from "../../integration/tree/index.js";
import { MIGRATE_TREE } from "../../migrate/tree/index.js";
import { RUN_TREE } from "../../orchestration/tree/index.js";
import { PANEL_TREE } from "../../panel/tree/index.js";
import { PRINCIPAL_TREE } from "../../principal/tree/index.js";
import { PROJECT_TREE } from "../../project-workspace/tree/index.js";
import { PROVIDER_TREE } from "../../provider/tree/index.js";
import { REFERENCE_TREE } from "../../reference/tree/index.js";
import { NODE_TREE } from "../../remote-node/tree/index.js";
import { ROUTINE_TREE } from "../../routine/tree/index.js";
import { SECRET_TREE } from "../../secret/tree/index.js";
import { SESSION_TREE } from "../../session/tree/index.js";
import { SKILLS_SYNC_TREE } from "../../skills-sync/tree/index.js";
import { SOURCE_CONTROL_TREE } from "../../source-control/tree/index.js";
import { TERMINAL_TREE } from "../../terminal/tree/index.js";
import { TRIGGER_TREE } from "../../trigger/tree/index.js";
import { WEBHOOKS_TREE } from "../../webhooks/tree/index.js";
import type {
  LeafRow,
  RunnerReference,
  TreeFragment,
  TreeLeafKind,
  TreeOperation,
} from "../row/index.js";
import type { LeafRoute } from "../usage/index.js";

import { LOCAL_TREE } from "./local.js";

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
  /** A local check before routing and reference resolution: a `LeafGate`. */
  readonly gate?: RunnerReference;
  /** The leaf refuses the global `--json`. */
  readonly json?: false;
  readonly kind?: TreeLeafKind;
  readonly name: string;
  /** A local leaf that still reaches a Node. */
  readonly node?: true;
  readonly operations: readonly TreeOperation[];
  readonly path: readonly string[];
  /** `--node` does not apply. */
  readonly remote?: false;
  /** The argument, or one of the alternative arguments, whose exact ID selects the Node that holds it. */
  readonly route?: LeafRoute;
  readonly run?: RunnerReference;
  readonly summary: string;
};

/** Every feature's fragment; each owns its root commands. */
export const TREE_FRAGMENTS: readonly TreeFragment[] = [
  NODE_TREE,
  CONNECTION_TREE,
  INTEGRATION_TREE,
  PROVIDER_TREE,
  SESSION_TREE,
  RUN_TREE,
  BOARD_TREE,
  ROUTINE_TREE,
  PROJECT_TREE,
  REFERENCE_TREE,
  EVENTS_TREE,
  TERMINAL_TREE,
  EXECUTION_TREE,
  SAFETY_TREE,
  SECRET_TREE,
  AGENTS_TREE,
  WEBHOOKS_TREE,
  PR_TREE,
  GOAL_TREE,
  TRIGGER_TREE,
  PANEL_TREE,
  SKILLS_SYNC_TREE,
  SOURCE_CONTROL_TREE,
  EDITOR_TREE,
  PRINCIPAL_TREE,
  MIGRATE_TREE,
  LOCAL_TREE,
];

/** Root commands in help order, by section. */
export const TREE_SECTIONS = [
  ["Start and sign in", ["setup", "login", "status", "migrate"]],
  [
    "Work",
    [
      "inbox",
      "session",
      "run",
      "board",
      "routine",
      "pr",
      "goal",
      "trigger",
      "import",
    ],
  ],
  [
    "Resources",
    [
      "project",
      "workspace",
      "container",
      "terminal",
      "execution",
      "port",
      "reference",
      "agents",
      "skills",
      "webhooks",
    ],
  ],
  [
    "Accounts and Nodes",
    [
      "connection",
      "executors",
      "integration",
      "provider",
      "source-control",
      "node",
      "principal",
    ],
  ],
  ["Safety and audit", ["hold", "secret", "receipt", "events", "context"]],
  [
    "Clients and local",
    [
      "presentation",
      "mcp",
      "dashboard",
      "panel",
      "editor",
      "agent",
      "help",
      "version",
      "doctor",
      "completion",
    ],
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
  gate?: RunnerReference;
  json?: false;
  kind?: TreeLeafKind;
  name: string;
  node?: true;
  operations: TreeOperation[];
  path: string[];
  remote?: false;
  route?: LeafRoute;
  run?: RunnerReference;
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
  node.kind = extra.kind ?? "operation";
  node.run = extra.run;
  if (extra.gate !== undefined) node.gate = extra.gate;
  if (extra.json !== undefined) node.json = extra.json;
  if (extra.node !== undefined) node.node = extra.node;
  if (extra.remote !== undefined) node.remote = extra.remote;
  if (extra.route !== undefined) node.route = extra.route;
  if (extra.example !== undefined) node.example = extra.example;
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
  TREE_FRAGMENTS.forEach((fragment) => {
    fragment.leaves.forEach((row) => {
      addLeaf(root, row);
    });
  });
  TREE_FRAGMENTS.forEach((fragment) => {
    fragment.groups.forEach(([path, summary]) => {
      nodeAt(root, path.split(" ")).summary = summary;
    });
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

/** A leaf reaches a Node, so it admits `--profile` and `--node`. */
export const isNodeBacked = (node: TreeNode): boolean =>
  node.forms.length > 0 && (node.kind !== "local" || node.node === true);

/** Every usage form in tree order. */
export const treeUsages = (): string[] =>
  treeNodes().flatMap((node) => node.forms.map((form) => form.usage));

/** The identity of the command grammar: every usage line, in tree order. */
export const createTreeDigest = (
  usages: readonly string[] = treeUsages(),
): string =>
  `sha256:${createHash("sha256").update(usages.join("\n")).digest("hex")}`;
