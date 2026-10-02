import type { PortfolioRow } from "@maiaos/client-core/cockpit";

const EXECUTORS: ReadonlyMap<string, string> = new Map([
  ["claude-code", "Claude Code"],
  ["codex-cli", "Codex"],
]);

/** The executor a Session runs, in its product name. */
export const executorName = (kind?: string): string =>
  kind === undefined ? "Session" : (EXECUTORS.get(kind) ?? kind);

/**
 * A row's title: its Project across Projects; inside one Project, where
 * every row shares it, the executor that runs the Session.
 */
export const rowTitle = (row: PortfolioRow, inProject: boolean): string =>
  inProject ? executorName(row.executor) : row.projectName;
