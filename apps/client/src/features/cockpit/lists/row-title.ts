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

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How long ago an ISO time was, in the fewest words: "now", "5m ago", "2h ago", "3d ago". */
export const ago = (iso: string, now: number): string => {
  const elapsed = now - Date.parse(iso);
  if (!Number.isFinite(elapsed) || elapsed < MINUTE) return "now";
  if (elapsed < HOUR) return `${String(Math.floor(elapsed / MINUTE))}m ago`;
  if (elapsed < DAY) return `${String(Math.floor(elapsed / HOUR))}h ago`;
  return `${String(Math.floor(elapsed / DAY))}d ago`;
};

/**
 * A row's quiet second part: the executor where the title is the Project,
 * then when it last changed, measured from the Node's last observation
 * (`now`), never the client's clock. The exact ID stays in the spoken name.
 */
export const rowDetail = (
  row: PortfolioRow,
  inProject: boolean,
  now?: string,
): string => {
  const age = now === undefined ? [] : [ago(row.updatedAt, Date.parse(now))];
  return [...(inProject ? [] : [executorName(row.executor)]), ...age].join(
    " · ",
  );
};
