import type {
  ProjectPage,
  ProjectPageActor,
  ProjectPageArchiveResult,
  ProjectPageBlock,
  ProjectPageCreateResult,
  ProjectPageHistoryResult,
  ProjectPageListResult,
  ProjectPageLive,
  ProjectPageMoveResult,
  ProjectPagePatchResult,
  ProjectPageRestoreResult,
  ProjectPageShowResult,
} from "@maiaos/sdk";

import {
  block,
  cell,
  fields,
  formatRows,
  tab,
} from "../../command-line/emit/index.js";

export type ProjectPageResult =
  | ProjectPageArchiveResult
  | ProjectPageCreateResult
  | ProjectPageHistoryResult
  | ProjectPageListResult
  | ProjectPageMoveResult
  | ProjectPagePatchResult
  | ProjectPageRestoreResult
  | ProjectPageShowResult;

/** JSON output is the lossless SDK result; text is what a person reads. */
export type CliProjectPageResult = {
  readonly command: ProjectPageResult["method"];
  readonly result: ProjectPageResult;
};

/**
 * Who made a revision, by the name the Node gives: the Session's title (with
 * the routine that drove it), the person, a bot or the Node. The raw ids stay
 * in `--json`; an older Node's actor without a name reads as its kinds and ids.
 */
export const actorText = ({
  agent,
  name,
  principal,
  sessionId,
}: ProjectPageActor): string =>
  name ??
  [
    agent === undefined ? undefined : `agent ${agent}`,
    sessionId === undefined ? undefined : `session ${sessionId}`,
    principal.kind === principal.id
      ? principal.kind
      : `${principal.kind} ${principal.id}`,
  ]
    .filter((part) => part !== undefined)
    .join(" via ");

const listed = (lines: readonly string[]): string =>
  lines.map((line) => `  ${line}\n`).join("");

type BlockOf<TType extends ProjectPageBlock["type"]> = Extract<
  ProjectPageBlock,
  { readonly type: TType }
>;

const optional = (value: string | undefined): readonly string[] =>
  value === undefined ? [] : [cell(value)];

const markdownText = ({ body }: BlockOf<"markdown">): string =>
  listed(block(body.text).replace(/\n$/u, "").split("\n"));

const statusText = ({ body }: BlockOf<"status">): string =>
  listed(
    body.items.map((item) =>
      tab([
        item.tone,
        cell(item.label),
        ...optional(item.detail),
        ...optional(item.link),
      ]),
    ),
  );

const tableText = ({ body }: BlockOf<"table">): string =>
  listed([
    tab(body.columns.map(({ label }) => cell(label))),
    ...body.rows.map((row) => tab(row.map((value) => cell(String(value))))),
  ]);

/** A measured metric whose freshness ran out, by the Node's clock, ends its line with `stale`; an unmeasured one says so already. */
const metricText = ({ body }: BlockOf<"metric">, stale: boolean): string =>
  listed([
    body.value === undefined || body.measuredAt === undefined
      ? "Not measured yet."
      : tab([
          [String(body.value), ...optional(body.unit)].join(" "),
          `measured ${body.measuredAt}`,
          ...(body.freshness === undefined
            ? []
            : [`fresh for ${body.freshness}`]),
          ...(stale ? ["stale"] : []),
          ...(body.sparkline === undefined || body.sparkline.length === 0
            ? []
            : [`trend ${body.sparkline.join(" ")}`]),
        ]),
  ]);

const calloutText = ({ body }: BlockOf<"callout">): string =>
  listed([tab([body.tone, ...optional(body.title), cell(body.text)])]);

const kvText = ({ body }: BlockOf<"kv">): string =>
  listed(body.items.map((item) => tab([cell(item.key), cell(item.value)])));

/** The chart's summary, then one line per series: its label, range and latest point. */
const chartText = ({ body }: BlockOf<"chart">): string =>
  listed([
    cell(body.summary),
    ...body.series.map(({ label, points }) =>
      tab([
        cell(label),
        `${String(Math.min(...points))}..${String(Math.max(...points))}`,
        `latest ${[String(points.at(-1)), ...optional(body.unit)].join(" ")}`,
      ]),
    ),
  ]);

const linksText = ({ body }: BlockOf<"links">): string =>
  listed(body.items.map((item) => tab([cell(item.label), cell(item.url)])));

type LiveResult = Extract<
  ProjectPageLive,
  { readonly result: unknown }
>["result"];

type ResultOf<TMethod extends LiveResult["method"]> = Extract<
  LiveResult,
  { readonly method: TMethod }
>;

const goalRows = ({ items }: ResultOf<"goal.list">): readonly string[] =>
  items.map((goal) =>
    tab([
      goal.state,
      goal.sessionId,
      `${String(goal.dod.done)}/${String(goal.dod.total)} done`,
      cell(goal.text),
    ]),
  );

const pullRows = ({ statuses }: ResultOf<"pr.status">): readonly string[] =>
  statuses.map(({ link, observation }) =>
    tab([
      `#${String(link.number)}`,
      observation?.state ?? "not observed",
      link.linkId,
    ]),
  );

/** One line per row the bound read returned: its state first, then what names it. */
const liveRows = (result: LiveResult): readonly string[] => {
  switch (result.method) {
    case "board.task.list":
      return result.items.map((task) =>
        tab([task.state, cell(task.title), task.id]),
      );
    case "goal.list":
      return goalRows(result);
    case "inbox.list":
      return result.items.map((item) =>
        tab([item.state, item.kind, cell(item.title ?? "-"), item.itemId]),
      );
    case "pr.status":
      return pullRows(result);
    case "routine.list":
      return result.items.map((routine) =>
        tab([routine.state, cell(routine.name), routine.id]),
      );
    case "session.list":
      return result.items.map((session) =>
        tab([session.state, cell(session.title ?? "-"), session.id]),
      );
  }
};

/** What the Node read for the reader: the rows, or the code it refused the read with. */
const liveText = (
  { body }: BlockOf<"live">,
  live: ProjectPageLive | undefined,
): string => {
  const heading = `Live: ${body.operation}, shown as ${body.view}.`;
  if (live === undefined) return listed([heading]);
  if ("refused" in live)
    return listed([`${heading} Refused: ${live.refused}.`]);
  const rows = liveRows(live.result);
  return listed([heading, ...(rows.length === 0 ? ["No rows."] : rows)]);
};

/** A block's body as lines of text, one item, row or link per line. */
const bodyText = (
  entry: ProjectPageBlock,
  shown: Pick<ProjectPageShowResult, "live" | "metrics">,
): string => {
  switch (entry.type) {
    case "markdown":
      return markdownText(entry);
    case "status":
      return statusText(entry);
    case "table":
      return tableText(entry);
    case "metric":
      return metricText(entry, shown.metrics[entry.id]?.stale === true);
    case "links":
      return linksText(entry);
    case "callout":
      return calloutText(entry);
    case "kv":
      return kvText(entry);
    case "chart":
      return chartText(entry);
    case "live":
      return liveText(entry, shown.live[entry.id]);
  }
};

const blockText =
  (shown: Pick<ProjectPageShowResult, "live" | "metrics">) =>
  (entry: ProjectPageBlock): string =>
    `\n${tab([
      entry.id,
      entry.type,
      `revision ${entry.revision}`,
      `kept by ${entry.keeper}`,
      ...(entry.editors === undefined || entry.editors.length === 0
        ? []
        : [`edited by ${entry.editors.join(", ")}`]),
    ])}\n  ${cell(entry.purpose)}\n${bodyText(entry, shown)}`;

const formatShow = (shown: ProjectPageShowResult): string => {
  const { page } = shown;
  return `${fields([
    ["Title", page.title],
    ["Slug", page.slug],
    ["Page", page.id],
    ["State", page.state],
    ["Revision", page.revision],
    ["Updated", page.updatedAt],
    ["By", actorText(page.updatedBy)],
    ["Purpose", page.purpose],
  ])}${page.blocks.map(blockText(shown)).join("")}`;
};

const formatList = ({ pages }: ProjectPageListResult): string =>
  formatRows(
    pages,
    (page) =>
      tab([
        page.slug,
        cell(page.title),
        page.state,
        page.revision,
        page.updatedAt,
        page.id,
      ]),
    {
      empty: "No pages.",
      headers: ["SLUG", "TITLE", "STATE", "REVISION", "UPDATED", "PAGE"],
    },
  );

const formatHistory = ({
  entries,
  nextBeforeRevision,
}: ProjectPageHistoryResult): string =>
  `${formatRows(
    entries,
    (entry) =>
      tab([
        entry.revision,
        entry.at,
        entry.operation,
        cell(actorText(entry.actor)),
        cell(entry.diffSummary),
      ]),
    {
      empty: "No earlier revisions.",
      headers: ["REVISION", "AT", "OPERATION", "BY", "CHANGE"],
    },
  )}${nextBeforeRevision === undefined ? "" : `next: --before ${nextBeforeRevision}\n`}`;

/** What a write left: the Page, its revision, and the receipt to reconcile with. */
const formatWritten = (result: {
  readonly delivery: "duplicate" | "new";
  readonly page: ProjectPage;
  readonly receipt: { readonly receiptId: string };
}): string =>
  fields([
    ["Page", result.page.id],
    ["Slug", result.page.slug],
    ["State", result.page.state],
    ["Revision", result.page.revision],
    ["Structure", result.page.structureRevision],
    ["Receipt", result.receipt.receiptId],
    ...(result.delivery === "duplicate"
      ? ([["Delivery", "duplicate: the first receipt"]] as const)
      : []),
  ]);

/** A conflict names each block another writer changed, so the person reads it again and merges. */
const formatPatch = (result: ProjectPagePatchResult): string => {
  if (result.outcome === "applied")
    return `${formatWritten(result)}Changed: ${result.blockIds.join(", ")}\n`;
  const lines = result.conflicts.map((conflict) =>
    tab([
      conflict.blockId,
      `expected ${conflict.expectedRevision}`,
      conflict.current === undefined
        ? "archived"
        : `now ${conflict.current.revision}`,
      ...(conflict.changedBy === undefined
        ? []
        : [cell(actorText(conflict.changedBy))]),
      conflict.diff.join(", "),
    ]),
  );
  const structure =
    result.structure === undefined
      ? []
      : [
          `structure expected ${result.structure.expected}, now ${result.structure.current}`,
        ];
  return `Conflict: nothing changed. Read the page, merge and send again with a new command id.\n${listed([...structure, ...lines])}`;
};

const formatMove = ({ pages, receipt }: ProjectPageMoveResult): string =>
  `${formatRows(
    pages,
    (page) => tab([String(page.order), page.slug, page.id]),
    {
      empty: "No pages.",
      headers: ["ORDER", "SLUG", "PAGE"],
    },
  )}Receipt: ${receipt.receiptId}\n`;

export const formatProjectPageResult = ({
  result,
}: CliProjectPageResult): string => {
  switch (result.method) {
    case "project.page.list":
      return formatList(result);
    case "project.page.show":
      return formatShow(result);
    case "project.page.history":
      return formatHistory(result);
    case "project.page.patch":
      return formatPatch(result);
    case "project.page.move":
      return formatMove(result);
    case "project.page.archive":
    case "project.page.create":
    case "project.page.restore":
      return formatWritten(result);
  }
};
