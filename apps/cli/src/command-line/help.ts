import { createHash } from "node:crypto";

import { CliArgumentError } from "./input/index.js";

export const HELP_FAMILY_NAMES = [
  "context",
  "execution",
  "help",
  "project",
  "receipt",
  "run",
  "session",
  "status",
  "terminal",
  "version",
  "workspace",
  "monitor",
  "turn",
  "agent",
  "provider",
  "recovery",
  "container",
  "interaction",
  "presentation",
  "connection",
  "integration",
  "mcp",
  "login",
  "port",
  "hold",
  "import",
  "node",
  "setup",
  "approvals",
] as const;

type CliHelpFamilyName = (typeof HELP_FAMILY_NAMES)[number];

type CliHelpAvailability = "implemented" | "source_implemented_candidate";

type CliHelpIndexCommand = {
  readonly candidateUsageCount: number;
  readonly implementedUsageCount: number;
  readonly name: CliHelpFamilyName;
  readonly summary: string;
};

export type CliHelpIndexResult = {
  readonly command: "help";
  readonly commands: readonly CliHelpIndexCommand[];
  readonly name: "maia";
  readonly registryDigest: string;
  readonly version: string;
};

type CliHelpFamilyUsage = {
  readonly availability: CliHelpAvailability;
  readonly usage: string;
};

export type CliHelpFamilyResult = {
  readonly command: "help";
  readonly family: CliHelpFamilyName;
  readonly name: "maia";
  readonly usage: readonly CliHelpFamilyUsage[];
  readonly version: string;
};

export type CliHelpResult = CliHelpFamilyResult | CliHelpIndexResult;

type HelpUsageSource = readonly [
  availability: CliHelpAvailability,
  family: HelpFamily,
  usageTail: string,
];

type HelpFamily =
  | 0
  | 1
  | 3
  | 4
  | 5
  | 6
  | 7
  | 8
  | 9
  | 10
  | 11
  | 12
  | 13
  | 14
  | 15
  | 16
  | 17
  | 18
  | 19
  | 20
  | 21
  | 22
  | 23
  | 24
  | 25
  | 26
  | 27
  | 28;

const implemented = "implemented";
const candidate = "source_implemented_candidate";
const usagePrefix = "maia [--json] [--profile <name>] ";
const dependencyFreeUsagePrefix = "maia [--json] ";
const commandIdOption = " [--command-id <id>]";
const expectedRevisionOption = " --expected-revision <revision>";
const pageOptions = " [--limit <1..100>] [--after <cursor>]";
const coordinatorOption = " --coordinator-epoch 1";
const orchestrationRevisionOptions =
  " --expected-run-revision <revision> --expected-dispatch-revision <revision>";
const terminalGenerationOption = " --terminal-generation <1..65535>";

const terminalFencedUsage = (prefix: string): string =>
  `${prefix} --controller-id <id> --controller-epoch <epoch> --controller-revision <revision> --controller-expires-at <timestamp>${terminalGenerationOption}${expectedRevisionOption}${commandIdOption}`;

export const AGENT_HELP_USAGE = [
  "maia agent [--continue] [-e|--extension <path>] [-ne|--no-extensions] [--model <provider/model>] [--thinking <level>] [extension flags] [--] [prompt]",
  "maia agent --print [--no-session] [-e|--extension <path>] [-ne|--no-extensions] [--model <provider/model>] [--thinking <level>] [extension flags] [--] <prompt>",
  "maia agent --json-events [--no-session] [-e|--extension <path>] [-ne|--no-extensions] [--model <provider/model>] [--thinking <level>] [extension flags] [--] <prompt>",
  "maia agent extension digest <path>",
] as const;

export const RECOVERY_HELP_USAGE = ["maia [--json] recovery"] as const;

/** One server that projects the coordinator tool registry, not one Node operation. */
export const MCP_HELP_USAGE = [
  "maia [--json] [--profile <name>] mcp [--worker]",
] as const;

/** One sign-in: Node worker accounts through the vendor's own login, and the Maia agent's Pi model providers. */
export const LOGIN_HELP_USAGE = [
  "maia [--json] [--profile <name>] login",
  "maia [--json] [--profile <name>] login <claude|codex> [--name <name>] [--device-code] [--max-sessions <1..16>]",
  "maia [--json] [--profile <name>] login <model-provider> [--api-key-stdin]",
] as const;

const HELP_USAGE_ROWS = [
  [
    implemented,
    13,
    "agent [--continue] [-e|--extension <path>] [-ne|--no-extensions] [--model <provider/model>] [--thinking <level>] [extension flags] [--] [prompt]",
  ],
  [
    implemented,
    13,
    "agent --print [--no-session] [-e|--extension <path>] [-ne|--no-extensions] [--model <provider/model>] [--thinking <level>] [extension flags] [--] <prompt>",
  ],
  [
    implemented,
    13,
    "agent --json-events [--no-session] [-e|--extension <path>] [-ne|--no-extensions] [--model <provider/model>] [--thinking <level>] [extension flags] [--] <prompt>",
  ],
  [implemented, 13, "agent extension digest <path>"],
  [implemented, 7, "status"],
  [implemented, 11, "monitor"],
  [candidate, 18, "presentation catalog"],
  [candidate, 18, "presentation directory --input-stdin"],
  [candidate, 18, "presentation projects --input-stdin"],
  [candidate, 18, "presentation sessions --input-stdin"],
  [candidate, 16, `container list${pageOptions}`],
  [candidate, 16, `container show <container-id>${pageOptions}`],
  [candidate, 16, "container create-preview --input-stdin"],
  [candidate, 16, "container create-confirm --input-stdin"],
  [candidate, 16, "container rename-preview --input-stdin"],
  [candidate, 16, "container rename-confirm --input-stdin"],
  [candidate, 24, `hold list [--state <active|released>]${pageOptions}`],
  [candidate, 24, "hold place-preview --input-stdin"],
  [candidate, 24, "hold place-confirm --input-stdin"],
  [candidate, 24, "hold release-preview --input-stdin"],
  [candidate, 24, "hold release-confirm --input-stdin"],
  [candidate, 17, "interaction create --input-stdin"],
  [
    candidate,
    17,
    `interaction list <project-id> <session-id> [--status <pending|answered|cancelled|expired>]${pageOptions}`,
  ],
  [candidate, 17, "interaction show <interaction-id>"],
  [candidate, 17, "interaction respond --input-stdin"],
  [candidate, 17, "interaction cancel --input-stdin"],
  [
    candidate,
    19,
    `connection create --name <name> --executor <codex-cli|claude-code> --root <maia-managed|system-default> [--max-sessions <1..16>]${commandIdOption}`,
  ],
  [candidate, 19, `connection list${pageOptions}`],
  [candidate, 19, "connection show <connection-id>"],
  [candidate, 19, "connection login <connection-id> [--device-code]"],
  [
    candidate,
    19,
    `connection enable <connection-id>${expectedRevisionOption}${commandIdOption}`,
  ],
  [
    candidate,
    19,
    `connection disable <connection-id>${expectedRevisionOption}${commandIdOption}`,
  ],
  [
    candidate,
    19,
    `connection limit <connection-id> --max-sessions <1..16>${expectedRevisionOption}${commandIdOption}`,
  ],
  [candidate, 19, "connection usage <connection-id> [--refresh]"],
  [
    candidate,
    22,
    "login gateway --name <name> --base-url <url> --api-key-stdin [--max-sessions <1..16>] [--command-id <id>]",
  ],
  [candidate, 19, "connection models <connection-id>"],
  [
    candidate,
    19,
    `connection signin <connection-id> [--device-code]${commandIdOption}`,
  ],
  [candidate, 19, "connection detect"],
  [candidate, 27, `setup [--max-sessions <1..16>] [--yes]${commandIdOption}`],
  [
    candidate,
    28,
    "approvals list [--session <session-id>] [--all] [--limit <1..50>]",
  ],
  [candidate, 28, "approvals show <approval-id>"],
  [candidate, 28, `approve <approval-id> [--for-session]${commandIdOption}`],
  [candidate, 28, `deny <approval-id> [--reason <text>]${commandIdOption}`],
  [
    candidate,
    28,
    `answer <approval-id> (--text <answer> | --option <option-id>)${commandIdOption}`,
  ],
  [
    candidate,
    23,
    `port lease --purpose <label> [--session <session-id>] [--count <1..8>] [--preferred <port>]${commandIdOption}`,
  ],
  [
    candidate,
    23,
    `port renew <lease-id>${expectedRevisionOption}${commandIdOption}`,
  ],
  [candidate, 23, `port release <lease-id>${commandIdOption}`],
  [candidate, 23, `port list [--session <session-id>]${pageOptions}`],
  [candidate, 20, "integration codex plan"],
  [candidate, 20, "integration codex status"],
  [candidate, 20, `integration codex apply <plan-id>${commandIdOption}`],
  [candidate, 20, `integration codex remove${commandIdOption}`],
  [candidate, 20, "integration claude-code plan"],
  [candidate, 20, "integration claude-code status"],
  [candidate, 20, `integration claude-code apply <plan-id>${commandIdOption}`],
  [candidate, 20, `integration claude-code remove${commandIdOption}`],
  [candidate, 0, "context show [--attached]"],
  [candidate, 1, "execution catalog"],
  [
    candidate,
    1,
    `execution command run <instance-id>${expectedRevisionOption}${commandIdOption} -- <absolute-executable> [arguments...]`,
  ],
  [
    candidate,
    1,
    `execution file read <instance-id> <relative-path>${expectedRevisionOption}${commandIdOption}`,
  ],
  [
    candidate,
    1,
    "execution checkpoint create <instance-id> --expected-instance-revision <revision> [--command-id <id>]",
  ],
  [candidate, 1, "execution checkpoint show <checkpoint-id>"],
  [
    candidate,
    1,
    "execution worktree create <project-id> <repository-id> <base-revision> --expected-project-revision <revision> [--command-id <id>]",
  ],
  [
    candidate,
    1,
    "execution worktree import <project-id> <repository-id> <root-path> --expected-project-revision <revision> [--command-id <id>]",
  ],
  [candidate, 1, "execution worktree status <workspace-id>"],
  [
    candidate,
    1,
    "execution worktree reconcile <operation-id> --expected-operation-revision <revision> [--command-id <id>]",
  ],
  [candidate, 1, "execution worktree remove plan <workspace-id>"],
  [
    candidate,
    1,
    "execution worktree remove apply <workspace-id> <plan-id> --plan-digest <digest> --expected-workspace-revision <revision> [--command-id <id>]",
  ],
  [
    candidate,
    1,
    `execution placement create session <session-id> <instance-id> --expected-session-revision <revision> --expected-workspace-revision <revision> --expected-instance-revision <revision>${commandIdOption}`,
  ],
  [
    candidate,
    1,
    `execution placement create attempt <run-id> <task-id> <attempt-id> <instance-id> --expected-attempt-revision <revision> --expected-workspace-revision <revision> --expected-instance-revision <revision>${commandIdOption}`,
  ],
  [candidate, 1, "execution placement show session <session-id>"],
  [candidate, 1, "execution placement show attempt <attempt-id>"],
  [
    candidate,
    26,
    `node add <host> --release <maia-node.release.json> --node-runtime <node> [--name <name>] [--root <dir>] [--profile <name>] [--keep <2..8>] [--codex-bin <path>] [--claude-bin <path>] [--yes]${commandIdOption}`,
  ],
  [candidate, 26, "node list [--all]"],
  [candidate, 26, `node remove <name> [--purge] [--yes]${commandIdOption}`],
  [
    implemented,
    3,
    `project add <repository> [--name <name>]${commandIdOption}`,
  ],
  [candidate, 3, "project create-preview --input-stdin"],
  [candidate, 3, "project create-confirm --input-stdin"],
  [candidate, 3, "project rename-preview --input-stdin"],
  [candidate, 3, "project rename-confirm --input-stdin"],
  [candidate, 3, "project guard show <project-id>"],
  [
    candidate,
    3,
    `project guard preview <project-id>${expectedRevisionOption} --max-depth <1..4> --max-live-children <1..64> --max-messages-per-minute <1..600> --max-leases-per-session <1..64>${commandIdOption}`,
  ],
  [candidate, 3, "project guard confirm --input-stdin"],
  [implemented, 3, `project list${pageOptions}`],
  [implemented, 3, "project show <project-id>"],
  [
    implemented,
    3,
    `project context record <project-id> --body-stdin${commandIdOption}`,
  ],
  [implemented, 3, `project context list <project-id>${pageOptions}`],
  [implemented, 3, "project context show <note-id>"],
  [candidate, 14, "provider list"],
  [
    implemented,
    4,
    "receipt list [--limit <1..32>] [--after <cursor>] [--actor <actor-id>] [--method <method>] [--since <recorded-at>] [--until <recorded-at>]",
  ],
  [implemented, 4, "receipt show <command-id>"],
  [
    candidate,
    5,
    `run create <workspace-id> <terminal-id> --graph-stdin${commandIdOption}`,
  ],
  [
    candidate,
    5,
    "run list --workspace <workspace-id> [--limit <1..100>] [--after <cursor>]",
  ],
  [candidate, 5, "run show <run-id>"],
  [candidate, 5, "run task list <run-id> [--limit <1..32>] [--after <cursor>]"],
  [candidate, 5, "run task show <run-id> <task-id>"],
  [
    candidate,
    5,
    "run inbox check <run-id> --owner <run|dispatch> --owner-id <id> --coordinator-epoch 1 [--limit <1..16>]",
  ],
  [
    candidate,
    5,
    `run inbox ack <run-id> --owner <run|dispatch> --owner-id <id> --delivery-id <id> --expected-mailbox-revision <revision> --coordinator-epoch 1${commandIdOption}`,
  ],
  [
    candidate,
    5,
    `run question open <run-id> <dispatch-id> --subject <text> --body-stdin${orchestrationRevisionOptions}${coordinatorOption}${commandIdOption}`,
  ],
  [
    candidate,
    5,
    `run question reply <run-id> <dispatch-id> <question-id> --answer-stdin${orchestrationRevisionOptions} --expected-question-revision <revision>${coordinatorOption}${commandIdOption}`,
  ],
  [
    candidate,
    5,
    `run question cancel <run-id> <dispatch-id> <question-id>${orchestrationRevisionOptions} --expected-question-revision <revision>${coordinatorOption}${commandIdOption}`,
  ],
  [candidate, 5, "run dispatch show <run-id>"],
  [
    candidate,
    5,
    `run dispatch settle-terminal <run-id> <dispatch-id>${orchestrationRevisionOptions}${coordinatorOption}${commandIdOption}`,
  ],
  [
    candidate,
    5,
    `run ledger create <workspace-id> --graph-stdin${commandIdOption}`,
  ],
  [
    candidate,
    5,
    "run ledger list --workspace <workspace-id> [--limit <1..100>] [--after <cursor>]",
  ],
  [candidate, 5, "run ledger task list <run-id> [--ready]"],
  [candidate, 5, "run ledger task show <run-id> <task-id>"],
  [
    candidate,
    5,
    `run ledger task dispatch <run-id> <task-id> --session <session-id> --expected-task-revision <revision> --expected-session-revision <revision>${commandIdOption}`,
  ],
  [
    candidate,
    5,
    `run ledger task settle <run-id> <task-id> --session <session-id> --outcome <succeeded|failed> --expected-task-revision <revision> --evidence-stdin [--turn <turn-id>]${commandIdOption}`,
  ],
  [
    candidate,
    6,
    `session archive <session-id>${expectedRevisionOption}${commandIdOption}`,
  ],
  [
    implemented,
    6,
    `session create (<workspace-id> | --workspace <workspace-id> | --project <project-id>)${commandIdOption} [--role <worker|orchestrator>] [--connection <connection-id> [--executor <codex-cli|claude-code>] [--model <id>] | --executor <codex-cli|claude-code> | --agent-definition <key> --agent-definition-version <version> --agent-definition-digest <sha256>] [--base <branch-tag-or-commit>] [--message <text> | --prompt-stdin | --from-file <path>]`,
  ],
  [candidate, 6, "session diff <session-id> [--stat]"],
  [
    implemented,
    6,
    "session events <session-id> [--limit <1..32>] [--after <session-cursor>]",
  ],
  [
    candidate,
    6,
    `session inbox ack <delivery-id> --attached --expected-mailbox-revision <revision>${commandIdOption}`,
  ],
  [candidate, 6, "session agent-permission preview --input-stdin"],
  [candidate, 6, "session agent-permission confirm --input-stdin"],
  [candidate, 6, "session inbox check --attached [--limit <1..16>]"],
  [
    implemented,
    6,
    `session list (--project <project-id> | --all) [--state <state>[,<state>...]] [--attention]${pageOptions}`,
  ],
  [
    candidate,
    6,
    `session message send <recipient-session-id> --attached --subject <text> --body-stdin${commandIdOption}`,
  ],
  [
    implemented,
    6,
    "session observe [<session-id>...] [--stall-after <10..86400 seconds>]",
  ],
  [
    candidate,
    6,
    `session resume <session-id>${expectedRevisionOption}${commandIdOption}`,
  ],
  [implemented, 6, "session show <session-id>"],
  [
    candidate,
    6,
    `session start <session-id>${expectedRevisionOption}${commandIdOption} [--wait]`,
  ],
  [
    candidate,
    6,
    `session stop <session-id>${expectedRevisionOption}${commandIdOption}`,
  ],
  [
    candidate,
    6,
    "session relocate plan <session-id> --expected-session-revision <revision> --expected-placement-revision <revision> --expected-epoch <epoch>",
  ],
  [
    candidate,
    6,
    `session relocate apply <session-id> <plan-id> --plan-digest <digest> --expected-session-revision <revision> --expected-placement-revision <revision> --expected-epoch <epoch>${commandIdOption}`,
  ],
  [candidate, 6, "session relocate show <relocation-id>"],
  [
    candidate,
    6,
    `session relocate reconcile <relocation-id> --expected-operation-revision <revision>${commandIdOption}`,
  ],
  [
    candidate,
    8,
    `terminal create <workspace-id> [--interactive --columns <2..500> --rows <2..300>]${commandIdOption}`,
  ],
  [
    candidate,
    8,
    `terminal controller request <terminal-id>${terminalGenerationOption} --lease-ms <1000..30000>${commandIdOption}`,
  ],
  [
    candidate,
    8,
    `terminal controller request show <terminal-id> <controller-request-id>${terminalGenerationOption}`,
  ],
  [
    candidate,
    8,
    `terminal controller acquire <terminal-id> <controller-request-id>${terminalGenerationOption}${expectedRevisionOption}${commandIdOption}`,
  ],
  [
    candidate,
    8,
    terminalFencedUsage("terminal controller release <terminal-id>"),
  ],
  [
    candidate,
    8,
    "terminal events <terminal-id> [--limit <1..32>] [--after <terminal-cursor>]",
  ],
  [
    candidate,
    8,
    terminalFencedUsage(
      "terminal input write <terminal-id> --input-stdin --input-id <id> --input-sequence <1..2147483647>",
    ),
  ],
  [candidate, 8, `terminal list --workspace <workspace-id>${pageOptions}`],
  [
    candidate,
    8,
    "terminal read <terminal-id> [--limit <1..8>] [--after <chunk-cursor>]",
  ],
  [
    candidate,
    8,
    terminalFencedUsage(
      "terminal resize <terminal-id> --columns <2..500> --rows <2..300>",
    ),
  ],
  [candidate, 8, "terminal show <terminal-id>"],
  [
    candidate,
    8,
    terminalFencedUsage(
      "terminal signal <terminal-id> --signal <hangup|interrupt|terminate>",
    ),
  ],
  [candidate, 8, terminalFencedUsage("terminal close <terminal-id>")],
  [
    candidate,
    12,
    `turn interrupt <turn-id>${expectedRevisionOption}${commandIdOption}`,
  ],
  [
    candidate,
    12,
    `turn send <session-id> --prompt-stdin${expectedRevisionOption}${commandIdOption}`,
  ],
  [candidate, 12, "turn show <turn-id> [--include-content]"],
  [
    candidate,
    12,
    "turn wait <turn-id>... [--any] [--timeout <1..86400 seconds>]",
  ],
  [candidate, 10, "workspace context show"],
  [implemented, 10, `workspace list --project <project-id>${pageOptions}`],
  [
    candidate,
    10,
    `workspace membership attach <workspace-id> <project-id> <repository-id> --expected-workspace-revision <revision> --expected-context-revision <revision>${commandIdOption}`,
  ],
  [
    candidate,
    10,
    `workspace select <workspace-id> <project-id> <repository-id> --expected-active-workspace-id <workspace-id> --expected-active-context-revision <revision> --expected-workspace-revision <revision> --expected-context-revision <revision>${commandIdOption}`,
  ],
  [candidate, 10, "workspace execution show <workspace-id>"],
  [
    candidate,
    10,
    `workspace execution set <workspace-id> (--profile <profile-id> | --policy <policy-id>)${expectedRevisionOption}${commandIdOption}`,
  ],
  [
    candidate,
    10,
    `workspace execution clear <workspace-id>${expectedRevisionOption}${commandIdOption}`,
  ],
  [implemented, 10, "workspace show <workspace-id>"],
  [
    implemented,
    10,
    `workspace repo add <workspace-id> <repository>${expectedRevisionOption} [--name <name>]${commandIdOption}`,
  ],
  [
    candidate,
    25,
    "import scan [--source claude,codex] [--since <days>d] [--root <path>] [--include-content] [--limit <1..100>] [--cursor <cursor>]",
  ],
  [
    candidate,
    6,
    "session adopt <claude|codex>:<native-id> --workspace <workspace-id> [--attest-ended] [--command-id <id>]",
  ],
  [candidate, 6, "session adopt-confirm <adopt-preview-id>"],
  [
    candidate,
    6,
    "session history <session-id|claude:<id>|codex:<id>> [--offset <n>] [--limit <1..50>]",
  ],
  // Node stream operations follow the unary inventory, in the same order.
  [
    candidate,
    6,
    "session attach <session-id> [--after <epoch>:<sequence>] [--no-follow]",
  ],
  [implemented, 9, "version"],
  [implemented, 15, "recovery"],
  [candidate, 21, "mcp [--worker]"],
  [candidate, 22, "login"],
  [
    candidate,
    22,
    "login <claude|codex> [--name <name>] [--device-code] [--max-sessions <1..16>]",
  ],
  [candidate, 22, "login <model-provider> [--api-key-stdin]"],
] as const satisfies readonly HelpUsageSource[];

const fullUsage = (tail: string): string => {
  if (tail.startsWith("agent ")) return `maia ${tail}`;
  return `${
    tail === "recovery" || tail === "version"
      ? dependencyFreeUsagePrefix
      : usagePrefix
  }${tail}`;
};

export const HELP_USAGE = HELP_USAGE_ROWS.map((row) => fullUsage(row[2]));

const HELP_SUMMARIES = [
  "Context.",
  "Execution.",
  "Show command index.",
  "Projects.",
  "Results.",
  "Runs.",
  "Sessions.",
  "Inspect Maia node.",
  "Terminal.",
  "Version.",
  "Workspaces.",
  "Monitor.",
  "Turns.",
  "First-party Pi agent.",
  "Provider pools.",
  "Check this Maia installation.",
  "Workspace containers.",
  "Record-only questions.",
  "Read-only view specifications.",
  "Executor accounts.",
  "Approve vendor executables.",
  "Coordinator or Session worker MCP server.",
  "Worker accounts and model providers.",
  "Advisory port leases.",
  "Emergency holds.",
  "Find Claude Code and Codex sessions to adopt.",
  "Remote Nodes over SSH (--node <name>).",
  "Use the installed vendor CLIs.",
  "What workers wait on a person for; approve, deny or answer.",
] as const;

export const createHelpRegistryDigest = (
  usages: readonly string[] = HELP_USAGE,
): string =>
  `sha256:${createHash("sha256").update(usages.join("\n")).digest("hex")}`;

const countAvailability = (
  family: number,
  availability: CliHelpAvailability,
): number =>
  HELP_USAGE_ROWS.filter((row) => row[1] === family && row[0] === availability)
    .length;

export const createHelpIndex = (version: string): CliHelpIndexResult => ({
  command: "help",
  commands: HELP_FAMILY_NAMES.map((name, index) => ({
    candidateUsageCount: countAvailability(index, candidate),
    implementedUsageCount: countAvailability(index, implemented),
    name,
    summary: HELP_SUMMARIES[index] as string,
  })),
  name: "maia",
  registryDigest: createHelpRegistryDigest(),
  version,
});

export const createHelpFamily = (
  version: string,
  family: CliHelpFamilyName,
): CliHelpFamilyResult => ({
  command: "help",
  family,
  name: "maia",
  usage: HELP_USAGE_ROWS.filter(
    (row) => HELP_FAMILY_NAMES[row[1]] === family,
  ).map((row) => ({ availability: row[0], usage: fullUsage(row[2]) })),
  version,
});

export const parseHelpFamily = (
  tokens: readonly string[],
): CliHelpFamilyName | undefined => {
  if (tokens.length > 1) {
    throw new CliArgumentError("Help accepts at most one command family.");
  }
  const family = tokens[0] as CliHelpFamilyName | undefined;
  if (
    tokens.length === 1 &&
    (family === undefined || !HELP_FAMILY_NAMES.includes(family))
  ) {
    throw new CliArgumentError("Help does not include that command family.");
  }
  return family;
};

export const createHelpResult = (
  version: string,
  tokens: readonly string[],
): CliHelpResult => {
  const family = parseHelpFamily(tokens);
  return family === undefined
    ? createHelpIndex(version)
    : createHelpFamily(version, family);
};

export const helpUsageAvailability = (
  usage: string,
): CliHelpAvailability | undefined =>
  HELP_USAGE_ROWS[HELP_USAGE.indexOf(usage)]?.[0];
