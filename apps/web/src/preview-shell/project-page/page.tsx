"use client";

import type { ProjectPageBlock } from "@maiaos/protocol";
import { cn } from "@vllnt/ui";

import { HomeSection, META_TEXT, MUTED, PAD_X, ROW_TEXT } from "../dock";
import { SkeletonRows } from "../onboarding";
import { ActionButton, Notice, StatusChip } from "../settings";

import {
  actorText,
  agoOf,
  type PageHistoryEntry,
  type PageView,
  TONE_OF,
} from "./model";
import { usePageReader } from "./slot";

type BlockOf<TType extends ProjectPageBlock["type"]> = Extract<
  ProjectPageBlock,
  { readonly type: TType }
>;

const LINK = "underline underline-offset-2";

const StatusBody = ({ body }: BlockOf<"status">) => (
  <ul className="space-y-1">
    {body.items.map((item) => (
      <li className="flex flex-wrap items-center gap-x-2" key={item.label}>
        <StatusChip plain tone={TONE_OF[item.tone]}>
          {item.link === undefined ? (
            item.label
          ) : (
            <a
              className={LINK}
              href={item.link}
              rel="noreferrer"
              target="_blank"
            >
              {item.label}
            </a>
          )}
        </StatusChip>
        {item.detail === undefined ? null : (
          <span className={MUTED}>{item.detail}</span>
        )}
      </li>
    ))}
  </ul>
);

const TableBody = ({ body }: BlockOf<"table">) => (
  <div className="overflow-x-auto">
    <table className="w-full text-left">
      <thead>
        <tr>
          {body.columns.map((column) => (
            <th className={cn(MUTED, "pr-3 font-normal")} key={column.key}>
              {column.label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {body.rows.map((row, index) => (
          <tr key={index}>
            {row.map((cell, column) => (
              <td className="pr-3 tabular-nums" key={column}>
                {String(cell)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);

const MetricBody = ({
  body,
  now,
}: BlockOf<"metric"> & { readonly now?: number }) =>
  body.value === undefined || body.measuredAt === undefined ? (
    <p className={MUTED}>Not measured yet.</p>
  ) : (
    <p>
      <span className="text-base tabular-nums">
        {String(body.value)}
        {body.unit === undefined ? "" : ` ${body.unit}`}
      </span>{" "}
      <span className={MUTED}>measured {agoOf(body.measuredAt, now)}</span>
    </p>
  );

const LinksBody = ({ body }: BlockOf<"links">) => (
  <ul className="space-y-1">
    {body.items.map((item) => (
      <li key={item.url}>
        <a className={LINK} href={item.url} rel="noreferrer" target="_blank">
          {item.label}
        </a>
      </li>
    ))}
  </ul>
);

/** A block's body in its type's shape; text stays text, never markup. */
const BlockBody = ({
  block,
  now,
}: {
  readonly block: ProjectPageBlock;
  readonly now?: number;
}) => {
  switch (block.type) {
    case "markdown":
      return (
        <p className="whitespace-pre-wrap break-words">{block.body.text}</p>
      );
    case "status":
      return <StatusBody {...block} />;
    case "table":
      return <TableBody {...block} />;
    case "metric":
      return <MetricBody {...block} {...(now === undefined ? {} : { now })} />;
    case "links":
      return <LinksBody {...block} />;
    case "live":
      return (
        <p className={MUTED}>
          Live from {block.body.operation}: the app does not show live blocks
          yet.
        </p>
      );
  }
};

const Block = ({
  block,
  now,
}: {
  readonly block: ProjectPageBlock;
  readonly now?: number;
}) => (
  <article
    aria-label={block.purpose}
    className={cn(PAD_X, ROW_TEXT, "space-y-1 py-2")}
    data-block={block.id}
  >
    <h4 className={cn(META_TEXT, MUTED)}>{block.purpose}</h4>
    <BlockBody block={block} {...(now === undefined ? {} : { now })} />
  </article>
);

const Revision = ({
  entry,
  now,
}: {
  readonly entry: PageHistoryEntry;
  readonly now?: number;
}) => (
  <li className={cn(PAD_X, ROW_TEXT, "py-1")} data-revision={entry.revision}>
    <span className="tabular-nums">Revision {entry.revision}</span>
    <span className={MUTED}>
      {" "}
      · {actorText(entry.actor)}
      {now === undefined ? "" : ` · ${agoOf(entry.at, now)}`}
    </span>
    <p className={cn(META_TEXT, MUTED, "break-words")}>{entry.diffSummary}</p>
  </li>
);

const Ready = ({
  now,
  view,
}: {
  readonly now?: number;
  readonly view: PageView;
}) => {
  const { history, olderRevisions, page } = view;
  return (
    <div className="pb-3">
      <header className={cn(PAD_X, "space-y-1 py-3")}>
        <h3 className="text-base font-medium">{page.title}</h3>
        <p className={cn(META_TEXT, MUTED)}>{page.purpose}</p>
        <p className={META_TEXT} data-testid="page-updated">
          Revision {page.revision}, last changed by {actorText(page.updatedBy)}{" "}
          <time dateTime={page.updatedAt} title={page.updatedAt}>
            {agoOf(page.updatedAt, now)}
          </time>
        </p>
      </header>
      {page.blocks.map((block) => (
        <Block
          block={block}
          key={block.id}
          {...(now === undefined ? {} : { now })}
        />
      ))}
      <HomeSection
        count={`${String(history.length)}${olderRevisions ? "+" : ""}`}
        title="History"
      >
        <ol aria-label="Revisions, newest first">
          {history.map((entry) => (
            <Revision
              entry={entry}
              key={entry.revision}
              {...(now === undefined ? {} : { now })}
            />
          ))}
        </ol>
      </HomeSection>
    </div>
  );
};

/**
 * A Project's Page tab: its Home page as people and agents keep it, when and
 * by whom it last changed, and its latest revisions. The page reads again
 * while the tab shows, so a routine's rebuild appears without a reload.
 */
export const ProjectPage = ({ projectId }: { readonly projectId: string }) => {
  const reader = usePageReader();
  const read = reader.usePage(projectId);
  const now = reader.useNow();
  if (read.status === "loading") return <SkeletonRows />;
  if (read.status === "failed") {
    const { retry, text } = read;
    return (
      <div className={cn(PAD_X, "space-y-2 py-3")}>
        <Notice live>{text}</Notice>
        {retry === undefined ? null : (
          <ActionButton onClick={retry}>Try again</ActionButton>
        )}
      </div>
    );
  }
  return <Ready view={read.view} {...(now === undefined ? {} : { now })} />;
};
