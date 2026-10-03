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
 * A row's quiet second part: its Node in a view over more than one Node,
 * the executor where the title is the Project,
 * then when it last changed, measured from the Node's last observation
 * (`now`), never the client's clock. The exact ID stays in the spoken name.
 */
export const rowDetail = (
  row: PortfolioRow,
  inProject: boolean,
  now?: string,
): string => {
  const age = now === undefined ? [] : [ago(row.updatedAt, Date.parse(now))];
  return [
    ...(row.node === undefined ? [] : [row.node]),
    ...(inProject ? [] : [executorName(row.executor)]),
    ...age,
  ].join(" · ");
};

/** The last characters of a Session ID, enough to tell two rows apart. */
export const shortSessionId = (sessionId: string): string =>
  `…${sessionId.slice(-4)}`;

/**
 * The detail of each row in a list, with a short ID added where two
 * rows would otherwise read the same.
 */
export const distinctDetails = (
  rows: readonly PortfolioRow[],
  detail: (row: PortfolioRow) => string,
  title: (row: PortfolioRow) => string,
): ReadonlyMap<string, string> => {
  const texts = rows.map((row) => ({
    detail: detail(row),
    key: `${title(row)}\u0000${detail(row)}`,
    row,
  }));
  const seen = texts.reduce<ReadonlyMap<string, number>>(
    (counts, text) =>
      new Map(counts).set(text.key, (counts.get(text.key) ?? 0) + 1),
    new Map(),
  );
  return new Map(
    texts.map((text) => [
      text.row.sessionId,
      (seen.get(text.key) ?? 0) > 1
        ? [text.detail, shortSessionId(text.row.sessionId)]
            .filter((part) => part !== "")
            .join(" · ")
        : text.detail,
    ]),
  );
};
