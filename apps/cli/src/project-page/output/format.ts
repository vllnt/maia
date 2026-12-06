import type {
  ProjectPage,
  ProjectPageActor,
  ProjectPageArchiveResult,
  ProjectPageBlock,
  ProjectPageCreateResult,
  ProjectPageHistoryResult,
  ProjectPageListResult,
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

/** A person, a bot or the Node, and the Session and Agent when one acted; the Node names itself once. */
export const actorText = ({
  agent,
  principal,
  sessionId,
}: ProjectPageActor): string =>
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

const metricText = ({ body }: BlockOf<"metric">): string =>
  listed([
    body.value === undefined || body.measuredAt === undefined
      ? "Not measured yet."
      : tab([
          [String(body.value), ...optional(body.unit)].join(" "),
          `measured ${body.measuredAt}`,
          ...(body.freshness === undefined
            ? []
            : [`fresh for ${body.freshness}`]),
        ]),
  ]);

const linksText = ({ body }: BlockOf<"links">): string =>
  listed(body.items.map((item) => tab([cell(item.label), cell(item.url)])));

const liveText = ({ body }: BlockOf<"live">): string =>
  listed([`Live: ${body.operation}, shown as ${body.view}.`]);

/** A block's body as lines of text, one item, row or link per line. */
const bodyText = (entry: ProjectPageBlock): string => {
  switch (entry.type) {
    case "markdown":
      return markdownText(entry);
    case "status":
      return statusText(entry);
    case "table":
      return tableText(entry);
    case "metric":
      return metricText(entry);
    case "links":
      return linksText(entry);
    case "live":
      return liveText(entry);
  }
};

const blockText = (entry: ProjectPageBlock): string =>
  `\n${tab([
    entry.id,
    entry.type,
    `revision ${entry.revision}`,
    `kept by ${entry.keeper}`,
    ...(entry.editors === undefined || entry.editors.length === 0
      ? []
      : [`edited by ${entry.editors.join(", ")}`]),
  ])}\n  ${cell(entry.purpose)}\n${bodyText(entry)}`;

const formatShow = ({ page }: ProjectPageShowResult): string =>
  `${fields([
    ["Title", page.title],
    ["Slug", page.slug],
    ["Page", page.id],
    ["State", page.state],
    ["Revision", page.revision],
    ["Updated", page.updatedAt],
    ["By", actorText(page.updatedBy)],
    ["Purpose", page.purpose],
  ])}${page.blocks.map(blockText).join("")}`;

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
