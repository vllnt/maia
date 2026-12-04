import {
  executorReadinessOf,
  REMOTE_NODE_STATE_TONE,
} from "@maiaos/client-core/status-tone";
import { EXECUTOR_IDS } from "@maiaos/protocol";
import type {
  ConnectionDetectResult,
  ConnectionListResult,
  ConnectionSystemPreviewResult,
  DiscoverySessionsListResult,
  InstalledHarnessListResult,
  ProjectListResult,
  RemoteNodeListResult,
} from "@maiaos/sdk";

import { executorNameOf } from "../../preview-shell/executor-icon";
import {
  type AccountPlan,
  type Blocked,
  CUSTOM_ENDPOINT_WORDS,
  type ExecutorRow,
  type HarnessRow,
  type ImportGroup,
  type ImportView,
  type MachinesView,
  type OnboardingFacts,
  type ProjectsView,
  type SignIn,
} from "../../preview-shell/onboarding";

type Detected = ConnectionDetectResult["executors"][number];
type Connection = ConnectionListResult["items"][number];
type Discovered = DiscoverySessionsListResult["items"][number];
type Group = DiscoverySessionsListResult["groups"][number];
type RemoteRecord = RemoteNodeListResult["nodes"][number];
type SetupItem = ConnectionSystemPreviewResult["items"][number];

/** What the browser cannot do yet, in the person's words, with the CLI line that does it. */
export const BLOCKED = {
  install: {
    command: "maia node install <host> --release <maia-node.release.json>",
    reason:
      "Installing Maia on another machine runs only from the Node's own CLI: the Node keeps it host-only.",
  },
  pair: {
    command: "maia node pair --role <operator|reader>",
    reason: "The Node does not let a browser session create a pairing yet.",
  },
  register: {
    command: "maia node register <host>",
    reason:
      "The Node does not let a browser session register a running machine yet.",
  },
  signIn: {
    command: "maia connection login start <account>",
    reason:
      "The Node does not let a browser session start a sign-in yet. Sign the CLI in on the Node's machine, then read again.",
  },
  worktrees: {
    reason:
      "The Node does not let a browser session import an existing worktree yet.",
  },
} as const satisfies Readonly<Record<string, Blocked>>;

/** The import sources the Node has no reader for: listed, muted, with why. */
export const MISSING_SOURCES = [
  {
    label: "Threads and projects of other coding apps",
    reason:
      "The Node discovers Claude Code and Codex sessions only. Sessions another app ran through those CLIs are listed under them.",
  },
  {
    label: "Chat bot setups",
    reason: "No Node operation reads a bot's setup yet.",
  },
  {
    label: "MCP servers, Skills, instructions and CLI settings",
    reason: "Importing a CLI's own configuration isn't available yet.",
  },
] as const;

const signInOf = (auth: Detected["auth"]): SignIn => {
  switch (auth) {
    case "custom-endpoint":
      return "custom-endpoint";

    case "none":
      return "signed-out";

    case "unknown":
      return "unknown";

    case "vendor-login":
      return "signed-in";
  }
};

const usable = (connection: Connection | undefined, now: number) =>
  connection?.state === "enabled" &&
  !(Date.parse(connection.limitedUntil ?? "") > now);

/** The account the Node runs an executor's Sessions on: its system default, else its first. */
const accountOf = (detected: Detected, connections: readonly Connection[]) =>
  connections.find(
    ({ connectionId }) => connectionId === detected.connection?.connectionId,
  ) ?? connections.find(({ executor }) => executor === detected.executor);

/** The name `maia integration` takes for each executor. */
const INTEGRATION_NAME: Readonly<Record<Detected["executor"], string>> = {
  [EXECUTOR_IDS.claudeCode]: EXECUTOR_IDS.claudeCode,
  [EXECUTOR_IDS.codex]: "codex",
};

/** Where a detected CLI stands with Maia, from what the Node reported and its account. */
const readinessOf = (
  found: Detected,
  account: Connection | undefined,
  now: number,
) =>
  executorReadinessOf({
    ...(account === undefined
      ? {}
      : { account: { usable: usable(account, now) } }),
    approved: found.executableApproved,
    customEndpoint: found.auth === "custom-endpoint",
    installed: found.binary.found,
    updateAvailable: found.upkeep?.proposal?.kind === "update-available",
  });

/** Each vendor CLI `connection.detect` reports, with its account. */
export const executorRowsOf = (
  detected: ConnectionDetectResult,
  connections: readonly Connection[],
  now: number,
): readonly ExecutorRow[] =>
  detected.executors.map((found) => {
    const account = accountOf(found, connections);
    return {
      ...(account === undefined
        ? {}
        : { account: { name: account.name, usable: usable(account, now) } }),
      approved: found.executableApproved,
      ...(found.binary.found && !found.executableApproved
        ? {
            approveCommand: `maia integration plan ${INTEGRATION_NAME[found.executor]}`,
          }
        : {}),
      executorId: found.executor,
      installed: found.binary.found,
      label: executorNameOf(found.executor),
      readiness: readinessOf(found, account, now),
      signIn: signInOf(found.auth),
      ...(found.binary.found && found.binary.version !== undefined
        ? { version: found.binary.version }
        : {}),
    };
  });

/** The other harness CLIs the Node looked for. */
export const harnessRowsOf = (
  result: InstalledHarnessListResult,
): readonly HarnessRow[] =>
  result.items.map(({ displayName, harnessId, status }) => ({
    id: harnessId,
    label: displayName,
    status,
  }));

/** Why the Node's preview leaves a CLI alone, in the person's words. */
const skipWords = (reason: NonNullable<SetupItem["reason"]>): string => {
  switch (reason) {
    case "approval-unavailable":
      return "This Node cannot approve the CLI's executable";

    case "auth-unknown":
      return "The Node could not read the CLI's sign-in";

    case "env-key-endpoint":
    case "settings-endpoint":
      return CUSTOM_ENDPOINT_WORDS;

    case "missing":
      return "The CLI is not installed";

    case "name-taken":
      return "An account of that name exists";

    case "not-on-node-path":
      return "The Node's own PATH does not find this CLI first";

    case "signed-out":
      return "The CLI is signed out";
  }
};

/** The Node's account setup preview, one line per executor. */
export const accountPlanOf = (
  preview: ConnectionSystemPreviewResult,
): AccountPlan => ({
  expiresAt: preview.expiresAt,
  lines: preview.items.map((item) => {
    const label = executorNameOf(item.executor);
    if (item.reason !== undefined)
      return {
        detail: `Left alone: ${skipWords(item.reason)}`,
        executorId: item.executor,
        label,
        ready: false,
      };
    const account =
      item.connection?.action === "create"
        ? `Creates the account ${item.connection.name}`
        : `Uses the account ${item.connection?.name ?? ""}`;
    const executable =
      item.executable?.action === "approve"
        ? `, approves ${item.executable.path}`
        : "";
    return {
      detail: `${account}${executable}`,
      executorId: item.executor,
      label,
      ready: true,
    };
  }),
});

const SOURCE_EXECUTOR = {
  claude: EXECUTOR_IDS.claudeCode,
  codex: EXECUTOR_IDS.codex,
} as const;

const keyOf = (group: Group): string =>
  group.repository?.gitCommonDirectory ?? group.cwd ?? `orphaned-${group.kind}`;

const baseName = (path: string) =>
  path.split("/").findLast((part) => part !== "") ?? path;

/** The sessions the listing names in a group. */
export const sessionsIn = (
  group: Group,
  items: readonly Discovered[],
): readonly Discovered[] =>
  items.filter((item) => {
    if (group.repository !== undefined)
      return (
        item.repository?.gitCommonDirectory ===
        group.repository.gitCommonDirectory
      );
    if (group.kind === "orphaned") return item.orphaned;
    return item.repository === undefined && item.cwd === group.cwd;
  });

/**
 * Whether the import can take a session now: one Maia did not adopt, whose
 * directory still exists and that no process holds. A session with no
 * liveness evidence (Codex) needs the person's word that nothing holds it.
 */
export const importable = (item: Discovered, attest: boolean): boolean =>
  item.adoptedSessionId === undefined &&
  !item.orphaned &&
  (item.liveness === "ended" || (item.liveness === "unknown" && attest));

const groupNote = (group: Group): string | undefined => {
  if (group.kind === "orphaned") return "Their directories no longer exist";
  return group.kind === "directory"
    ? "Not a Git repository: a Project needs one"
    : undefined;
};

/** The count of a group's sessions each source found, leaving out sources with none. */
const sourceCounts = (inGroup: readonly Discovered[]) =>
  (["claude", "codex"] as const)
    .map((source) => ({
      count: inGroup.filter(({ sources }) => sources.includes(source)).length,
      executorId: SOURCE_EXECUTOR[source],
    }))
    .filter(({ count }) => count > 0);

const groupOf = (
  group: Group,
  items: readonly Discovered[],
  attest: boolean,
): ImportGroup => {
  const inGroup = sessionsIn(group, items);
  const path = group.repository?.rootPath ?? group.cwd;
  const note = groupNote(group);
  return {
    importable:
      note === undefined
        ? inGroup.filter((item) => importable(item, attest)).length
        : 0,
    key: keyOf(group),
    kind: group.kind,
    name: path === undefined ? "Removed directories" : baseName(path),
    ...(note === undefined ? {} : { note }),
    ...(path === undefined ? {} : { path }),
    ...(group.registeredProjectId === undefined
      ? {}
      : { projectId: group.registeredProjectId }),
    sessions: group.sessionCount,
    sources: sourceCounts(inGroup),
  };
};

/** A CLI the Node could not read, in plain words; the Node's own words go to the row's tooltip. */
const SOURCE_ERROR_LINE: Readonly<
  Record<DiscoverySessionsListResult["sourceErrors"][number]["code"], string>
> = {
  ["executable_unauthorized"]: "Maia may not run this CLI to read its sessions",
  ["source_unavailable"]: "Couldn't read this CLI's sessions",
};

/** What the Import step shows of one `discovery.sessions.list` page. */
export const importViewOf = (
  result: DiscoverySessionsListResult,
  attest: boolean,
): ImportView => ({
  groups: result.groups.map((group) => groupOf(group, result.items, attest)),
  missing: MISSING_SOURCES,
  needsAttest: result.items.filter(
    (item) =>
      item.adoptedSessionId === undefined &&
      !item.orphaned &&
      item.liveness === "unknown",
  ).length,
  since: result.since,
  sources: (["claude", "codex"] as const).map((source) => {
    const error = result.sourceErrors.find((entry) => entry.source === source);
    return {
      ...(error === undefined
        ? {}
        : { error: SOURCE_ERROR_LINE[error.code], errorDetail: error.message }),
      executorId: SOURCE_EXECUTOR[source],
      id: source,
      label: executorNameOf(SOURCE_EXECUTOR[source]),
      sessions: result.summary.bySource[source],
      truncated: result.truncatedSources?.includes(source) === true,
    };
  }),
  total: result.summary.total,
});

/** The registered Projects, and the repositories the found sessions worked in that none holds. */
export const projectsViewOf = (
  projects: ProjectListResult["items"],
  discovery: DiscoverySessionsListResult | undefined,
): ProjectsView => ({
  projects: projects.map(({ id, name }) => ({ id, name })),
  suggestions: (discovery?.groups ?? []).flatMap((group) =>
    group.kind === "repository" &&
    group.repository !== undefined &&
    group.registeredProjectId === undefined
      ? [
          {
            name: baseName(group.repository.rootPath),
            path: group.repository.rootPath,
          },
        ]
      : [],
  ),
  worktrees: BLOCKED.worktrees,
});

const MACHINE_STATE: Readonly<Record<RemoteRecord["state"], string>> = {
  ["install_failed"]: "Install failed",
  installing: "Installing",
  ready: "Ready",
  ["remove_failed"]: "Removal failed",
  removed: "Removed",
  removing: "Removing",
};

/** The machines this Node registered, as `node.remote.list` reports them. */
export const machinesViewOf = (
  remote?: RemoteNodeListResult,
): MachinesView => ({
  install: BLOCKED.install,
  machines: (remote?.nodes ?? []).map((node) => ({
    executors: node.executors
      .filter(({ state }) => state === "available")
      .map(({ executor }) => executorNameOf(executor)),
    name: node.name,
    state: MACHINE_STATE[node.state],
    tone: REMOTE_NODE_STATE_TONE[node.state],
    ...(node.maiaVersion === undefined ? {} : { version: node.maiaVersion }),
  })),
  pair: BLOCKED.pair,
  register: BLOCKED.register,
});

/** What decides the steps' progress, from the Node's answers: a part it did not give stays unknown. */
export const factsOf = (input: {
  readonly connections?: readonly Connection[];
  readonly discovery?: DiscoverySessionsListResult;
  readonly now: number;
  readonly projects?: number;
  readonly remote?: RemoteNodeListResult;
}): OnboardingFacts => ({
  ...(input.discovery === undefined
    ? {}
    : {
        adopted: input.discovery.items.filter(
          ({ adoptedSessionId }) => adoptedSessionId !== undefined,
        ).length,
      }),
  ...(input.remote === undefined
    ? {}
    : {
        machines: input.remote.nodes.filter(({ state }) => state === "ready")
          .length,
      }),
  ...(input.projects === undefined ? {} : { projects: input.projects }),
  ...(input.connections === undefined
    ? {}
    : {
        usableAccounts: input.connections.filter(
          (connection) =>
            connection.executor !== "gateway" && usable(connection, input.now),
        ).length,
      }),
});
