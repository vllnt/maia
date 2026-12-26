import type { TreeLeafKind } from "./row/index.js";
import {
  commandTree,
  createTreeDigest,
  findNode,
  TREE_SECTIONS,
  type TreeAvailability,
  type TreeLeafForm,
  type TreeNode,
  treeNodes,
} from "./tree/index.js";
import { exampleFor, parseUsage, type TreeArgument } from "./usage/index.js";

/** The stable machine contract every command keeps; text may change, this may not. */
export const CLI_CONTRACT = {
  envelope: {
    failure:
      '{"ok":false,"error":{"code","message","retryable"},"usage"?,"hint"?,"recovery"?} on stderr',
    success: '{"ok":true,"resolved"?,"result":{"command","result"}} on stdout',
  },
  exitCodes: [
    [0, "done"],
    [64, "invalid usage"],
    [66, "unknown ID"],
    [69, "Node unavailable"],
    [70, "other failure: read the message"],
    [74, "deadline reached"],
    [75, "retry later: revision changed, full, limited or held"],
    [76, "outcome unknown: run maia receipt show <command-id>"],
    [77, "not permitted"],
    [130, "interrupted by a signal"],
  ],
  grammar:
    "<x> is a value, [x] optional, (a | b) one of, <a|b> a choice, <1..100> an integer range, <duration> 30s, 10m or 1h, x... repeats; 'maia <command> --help --json' lists typed arguments.",
  idempotency:
    "A mutation that guards a revision takes the current --expected-revision (or a named --expected-*-revision); --command-id <id> names the mutation, and a retry with the same command ID replays the first result.",
  input:
    "Prompts appear only when stdin and stderr are terminals and --json and --no-input (MAIA_NO_INPUT=1) are absent; otherwise a command that confirms fails (exit 64) and names its flags. A two-phase command previews with --dry-run, confirms that preview from stdin with --confirm-stdin, or does both in one run with --yes; the Node still checks the confirmation.",
  pagination:
    "Lists take --limit and --after <cursor>; pass the result's nextCursor as --after.",
  precedence:
    "A flag wins over its environment variable (MAIA_PROFILE, MAIA_NODE, MAIA_NO_INPUT), which wins over the default.",
  references:
    "A resource argument takes a full ID, a unique ID prefix of 4+ hex digits or a unique name or Session title; an ambiguous one fails (exit 64) listing candidates. A missing required --project or --workspace comes from the current folder, then the selected Workspace. 'resolved' lists each argument the CLI resolved and how.",
  version: 3,
} as const;

const GLOBAL_OPTIONS = [
  "--json",
  "--profile <name>",
  "--node <name>",
  "--no-input",
  "-h|--help",
] as const;
const GLOBAL_LINE = `Global options: ${GLOBAL_OPTIONS.join(", ")} (anywhere before --)`;

type HelpChild = {
  /** The node's status: a leaf's own usages, a group's commands. */
  readonly availability: TreeAvailability;
  readonly kind: "group" | TreeLeafKind;
  readonly name: string;
  readonly summary: string;
};

type HelpForm = {
  /** Typed arguments, in one node's help; the whole tree gives the usage alone. */
  readonly args?: readonly TreeArgument[];
  readonly availability: TreeAvailability;
  readonly summary?: string;
  readonly usage: string;
};

/** One command node: a group lists its children; a leaf its usage, or each of its forms. */
export type CliHelpNode = HelpChild &
  Partial<Omit<HelpForm, "summary">> & {
    readonly children?: readonly (CliHelpNode | HelpChild)[];
    readonly example?: string;
    readonly forms?: readonly HelpForm[];
    readonly operations?: readonly string[];
  };

export type CliHelpTreeResult = {
  readonly command: "help";
  readonly commands: readonly CliHelpNode[];
  readonly contract: typeof CLI_CONTRACT;
  readonly globalOptions: typeof GLOBAL_OPTIONS;
  readonly name: "maia";
  readonly registryDigest: string;
  readonly version: string;
};

export type CliHelpNodeResult = CliHelpNode & {
  readonly command: "help";
  readonly path: string;
  readonly version: string;
};

export type CliHelpResult = CliHelpNodeResult | CliHelpTreeResult;

/**
 * Every node has a status (HLS-1): implemented when one of its usages is, and
 * a source candidate otherwise. A leaf reads its own usages, each of which
 * keeps its own status; a group reads the usages of every command under it.
 */
const nodeAvailability = (node: TreeNode): TreeAvailability =>
  (node.forms.length > 0
    ? node.forms
    : treeNodes(node).flatMap((child) => child.forms)
  ).some((form) => form.availability === "implemented")
    ? "implemented"
    : "source_implemented_candidate";

const describeChild = (node: TreeNode): HelpChild => ({
  availability: nodeAvailability(node),
  kind: node.kind ?? "group",
  name: node.name,
  summary: node.summary,
});

/** The example a person sees: hand-written, or generated from the first form. */
export const leafExample = (node: TreeNode): string | undefined => {
  const form = node.forms[0];
  if (node.example !== undefined) return node.example;
  return form === undefined ? undefined : exampleFor(parseUsage(form.usage));
};

const formFields = (form: TreeLeafForm, typed: boolean): HelpForm => ({
  ...(typed ? { args: parseUsage(form.usage).args } : {}),
  availability: form.availability,
  usage: `maia ${form.usage}`,
});

const describeLeaf = (node: TreeNode, typed: boolean): Partial<CliHelpNode> => {
  const [first] = node.forms;
  if (first === undefined) return {};
  return {
    ...(node.forms.length === 1
      ? formFields(first, typed)
      : {
          forms: node.forms.map((form) => ({
            ...formFields(form, typed),
            summary: form.summary,
          })),
        }),
    example: leafExample(node) ?? "",
    operations: node.operations,
  };
};

const describeNode = (node: TreeNode, deep: boolean): CliHelpNode => ({
  ...describeChild(node),
  ...describeLeaf(node, !deep),
  ...(node.children.length === 0
    ? {}
    : {
        children: node.children.map((child) =>
          deep ? describeNode(child, true) : describeChild(child),
        ),
      }),
});

const pad = (rows: readonly (readonly [string, string])[]): string[] => {
  const width = Math.max(...rows.map(([left]) => left.length)) + 2;
  return rows.map(([left, right]) => `  ${left.padEnd(width)}${right}`);
};

const candidateMark = (node: TreeNode): string =>
  nodeAvailability(node) === "source_implemented_candidate"
    ? " (candidate)"
    : "";

const childLines = (node: TreeNode): string[] =>
  pad(
    node.children.map((child) => [
      child.name,
      `${child.summary}${candidateMark(child)}`,
    ]),
  );

const describeArgument = (argument: TreeArgument): string => {
  const bounds =
    argument.min === undefined
      ? ""
      : ` ${String(argument.min)}..${String(argument.max)}`;
  const flag = argument.name.startsWith("-") && argument.value === undefined;
  return [
    `${argument.type ?? (flag ? "flag" : "text")}${bounds}`,
    ...(argument.required === undefined || argument.oneOf !== undefined
      ? []
      : ["required"]),
    ...(argument.repeated === undefined ? [] : ["repeatable"]),
    ...(argument.oneOf === undefined
      ? []
      : [
          `one of ${argument.required === undefined ? "" : "required "}group ${String(argument.oneOf)}`,
        ]),
  ].join(", ");
};

const operationLine = (node: TreeNode): string => {
  if (node.operations.length === 0) return `Kind: ${node.kind ?? "local"}`;
  const label = node.operations.length > 1 ? "Operations" : "Operation";
  const kind = node.kind === "operation" ? "" : ` (${node.kind ?? ""})`;
  return `${label}: ${node.operations.join(", ")}${kind}`;
};

const argumentLines = (node: TreeNode): string[] => {
  const entries = node.forms
    .flatMap((form) => parseUsage(form.usage).args)
    .filter(
      (argument, index, all) =>
        all.findIndex((other) => other.name === argument.name) === index,
    );
  return entries.length === 0
    ? []
    : [
        "",
        "Arguments:",
        ...pad(
          entries.map((argument) => [
            argument.value === undefined
              ? argument.name
              : `${argument.name} ${argument.value}`,
            describeArgument(argument),
          ]),
        ),
      ];
};

const usageLines = (node: TreeNode): string[] => {
  const [form] = node.forms;
  if (node.forms.length === 1 && form !== undefined)
    return [
      `Usage: maia ${form.usage}`,
      `${form.summary}${candidateMark(node)}`,
    ];
  return [
    `${node.summary}${candidateMark(node)}`,
    "",
    "Usage:",
    ...node.forms.map((each) => `  maia ${each.usage}\n    ${each.summary}`),
  ];
};

const formatLeaf = (node: TreeNode): string[] => [
  ...usageLines(node),
  ...argumentLines(node),
  "",
  "Example:",
  `  ${leafExample(node) ?? ""}`,
  operationLine(node),
];

const formatGroup = (node: TreeNode): string[] => [
  ...(node.forms.length === 0
    ? [`Usage: maia ${node.path.join(" ")} <command>`, node.summary]
    : []),
  "",
  "Commands:",
  ...childLines(node),
  "",
  `Run 'maia ${node.path.join(" ")} <command> --help' for details.`,
];

/** Human help for one node below the root. */
export const formatNodeHelp = (node: TreeNode): string =>
  `${[
    ...(node.forms.length === 0 ? [] : formatLeaf(node)),
    ...(node.children.length === 0 ? [] : formatGroup(node)),
    GLOBAL_LINE,
  ].join("\n")}\n`;

/** Human root help: one line per root command, by section. */
export const formatRootHelp = (version: string): string => {
  const root = commandTree();
  const sections = TREE_SECTIONS.flatMap(([title, names]) => [
    "",
    title,
    ...pad(
      names.map((name) => {
        const node = root.children.find((child) => child.name === name);
        return [name, node === undefined ? "" : node.summary];
      }),
    ),
  ]);
  return `${[
    `Maia CLI ${version}`,
    "",
    `Usage: maia [--json] [--profile <name>] [--node <name>] [--no-input] <command> [-h|--help]`,
    ...sections,
    "",
    "Run 'maia <command> --help' for one command; 'maia help --json' describes every command.",
  ].join("\n")}\n`;
};

/** The whole tree with the contract, for `maia help --json`. */
export const createHelpTree = (version: string): CliHelpTreeResult => ({
  command: "help",
  commands: commandTree().children.map((child) => describeNode(child, true)),
  contract: CLI_CONTRACT,
  globalOptions: GLOBAL_OPTIONS,
  name: "maia",
  registryDigest: createTreeDigest(),
  version,
});

/** One node's help, for `maia help <path>` and `maia <path> --help`. */
export const createNodeHelp = (
  version: string,
  node: TreeNode,
): CliHelpNodeResult => ({
  command: "help",
  ...describeNode(node, false),
  path: node.path.join(" "),
  version,
});

/** What a usage error adds: the nearest node's usage lines and where to read more. */
export const usageHint = (
  tokens: readonly string[],
): { readonly hint: string; readonly usage: readonly string[] } => {
  const { node } = findNode(tokens);
  const path = node.path.join(" ");
  const usage = [
    ...node.forms.map((form) => `maia ${form.usage}`),
    ...(node.children.length > 0 || node.path.length === 0
      ? [`maia ${path === "" ? "" : `${path} `}<command>`]
      : []),
  ];
  const example = leafExample(node);
  return {
    hint: `${example === undefined ? "" : `Example: ${example}\n`}Run 'maia ${path === "" ? "" : `${path} `}--help' for details.`,
    usage,
  };
};
