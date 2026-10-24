import type { Session } from "@maiaos/sdk";

import {
  type CommandDefinition,
  type CommandId,
  COMMANDS,
} from "../commands/index.js";

import type { SessionRuntime } from "./attention.js";
import { sessionStatusLabel } from "./overview.js";
import type { PortfolioIndex } from "./portfolio-index.js";
import {
  type CockpitScope,
  runtimeStatus,
  scopeProjects,
} from "./portfolio-list.js";

/**
 * One launcher choice, bound to an exact ID, never a display name. Choosing
 * a Workspace or Project narrows the cockpit; it changes no execution focus.
 */
export type LauncherResult =
  | {
      readonly commandId: CommandId;
      readonly detail: string;
      readonly kind: "command";
      readonly title: string;
      readonly unavailable?: string;
    }
  | {
      readonly detail: string;
      readonly kind: "project";
      readonly projectId: string;
      readonly title: string;
    }
  | {
      readonly detail: string;
      readonly kind: "session";
      readonly projectId: string;
      /** Matched by search but not shown: the exact Session ID. */
      readonly searchText: string;
      readonly sessionId: string;
      readonly title: string;
    }
  | {
      readonly detail: string;
      readonly kind: "workspace";
      readonly title: string;
      readonly workspaceId: string;
    };

export const MAX_LAUNCHER_RESULTS = 50;

const KIND_ORDER: readonly LauncherResult["kind"][] = [
  "command",
  "workspace",
  "project",
  "session",
];

/** Whether a command can run where the person is now. */
export type CommandAvailability = (commandId: CommandId) => boolean;

const commandResults = (
  available: CommandAvailability,
  commands: readonly CommandDefinition[],
): readonly LauncherResult[] =>
  commands
    .filter(
      (command) => command.unavailable === undefined && available(command.id),
    )
    .map((command) => ({
      commandId: command.id,
      detail: "Command",
      kind: "command",
      title: command.title,
      ...(command.unavailable === undefined
        ? {}
        : { unavailable: command.unavailable }),
    }));

const portfolioResults = (index: PortfolioIndex): readonly LauncherResult[] => [
  ...[...index.workspaces.values()].map((workspace): LauncherResult => ({
    detail: `Workspace · ${String(workspace.projectIds.length)} ${workspace.projectIds.length === 1 ? "Project" : "Projects"}`,
    kind: "workspace",
    title: workspace.name,
    workspaceId: workspace.id,
  })),
  ...[...index.projects.values()].map((project): LauncherResult => ({
    detail: `Project · ${project.workspaceIds
      .map((id) => index.workspaces.get(id)?.name ?? id)
      .join(", ")}`,
    kind: "project",
    projectId: project.id,
    title: project.name,
  })),
];

const EXECUTOR_NAMES: ReadonlyMap<string, string> = new Map([
  ["claude-code", "Claude Code"],
  ["codex-cli", "Codex"],
]);

/** The status the lists show: the Node's attention reason first. */
const statusOf = (
  index: PortfolioIndex,
  runtimes: ReadonlyMap<string, SessionRuntime>,
  session: Session,
): string => {
  const reason = index.attention.get(session.id);
  return sessionStatusLabel({
    ...(reason === undefined ? {} : { reason }),
    ...runtimeStatus(runtimes.get(session.id)),
    state: session.state,
  });
};

/** The last characters of a Session ID, enough to tell two Sessions apart. */
const shortId = (sessionId: string): string => `…${sessionId.slice(-4)}`;

/**
 * A Session reads as its Project; the quiet line names it by a short ID,
 * its executor and the status the lists show, so two Sessions of one
 * Project read apart. A search still matches its exact ID.
 */
const sessionResults = (
  index: PortfolioIndex,
  runtimes: ReadonlyMap<string, SessionRuntime>,
  scope: CockpitScope,
): readonly LauncherResult[] => {
  const projects = scopeProjects(index, scope);
  return [...index.sessions.values()]
    .filter(
      (session) => projects === undefined || projects.has(session.projectId),
    )
    .map((session) => ({
      detail: [
        `Session ${shortId(session.id)}`,
        ...(session.executor === undefined
          ? []
          : [
              EXECUTOR_NAMES.get(session.executor.kind) ??
                session.executor.kind,
            ]),
        statusOf(index, runtimes, session),
      ].join(" · "),
      kind: "session",
      projectId: session.projectId,
      searchText: `${session.id} ${session.title ?? ""}`,
      sessionId: session.id,
      title: index.projects.get(session.projectId)?.name ?? session.projectId,
    }));
};

/** 3 for a title prefix, 2 for a word prefix, 1 for a substring, else 0. */
const score = (result: LauncherResult, query: string): number => {
  const title = result.title.toLowerCase();
  if (title.startsWith(query)) return 3;
  if (title.split(/[\s._-]+/u).some((word) => word.startsWith(query))) return 2;
  const hidden = result.kind === "session" ? result.searchText : "";
  return `${title} ${result.detail.toLowerCase()} ${hidden}`.includes(query)
    ? 1
    : 0;
};

const candidates = (search: {
  readonly available: CommandAvailability;
  readonly commands: readonly CommandDefinition[];
  readonly commandsOnly: boolean;
  readonly index: PortfolioIndex;
  readonly query: string;
  readonly runtimes: ReadonlyMap<string, SessionRuntime>;
  readonly scope: CockpitScope;
}): readonly LauncherResult[] =>
  search.commandsOnly
    ? commandResults(search.available, search.commands)
    : [
        ...commandResults(search.available, search.commands),
        ...portfolioResults(search.index),
        ...(search.query === ""
          ? []
          : sessionResults(search.index, search.runtimes, search.scope)),
      ];

type Ranked = { readonly result: LauncherResult; readonly score: number };

/** Best score first, then kind, then title. */
const byRank = (left: Ranked, right: Ranked): number =>
  right.score - left.score ||
  KIND_ORDER.indexOf(left.result.kind) -
    KIND_ORDER.indexOf(right.result.kind) ||
  left.result.title.localeCompare(right.result.title);

type LauncherSearch = {
  readonly available?: CommandAvailability;
  readonly commands?: readonly CommandDefinition[];
  readonly input: string;
  /** Live runtimes, so a finished turn reads Idle as in the lists. */
  readonly runtimes?: ReadonlyMap<string, SessionRuntime>;
};

/**
 * Ranked choices for a query. Commands that cannot run here, or not on this
 * Node, stay hidden. A leading `>` searches commands alone, and a
 * Session search stays inside the current scope. Searching reads the
 * client's copy of the index and sends nothing to the Node. `commands` are
 * the ones this client offers, Desktop's `COMMANDS` by default.
 */
export const searchLauncher = (
  index: PortfolioIndex,
  scope: CockpitScope,
  {
    available = () => true,
    commands = COMMANDS,
    input,
    runtimes = new Map(),
  }: LauncherSearch,
): readonly LauncherResult[] => {
  const commandsOnly = input.startsWith(">");
  const query = (commandsOnly ? input.slice(1) : input).trim().toLowerCase();
  return candidates({
    available,
    commands,
    commandsOnly,
    index,
    query,
    runtimes,
    scope,
  })
    .map((result): Ranked => ({
      result,
      score: query === "" ? 1 : score(result, query),
    }))
    .filter((entry) => entry.score > 0)
    .toSorted(byRank)
    .slice(0, MAX_LAUNCHER_RESULTS)
    .map((entry) => entry.result);
};
