"use client";

import type { ProjectPage, ProjectPageSummary } from "@maiaos/protocol";
import { cn } from "@vllnt/ui";

import { META_TEXT, PAD_X } from "../dock";
import { SkeletonRows } from "../onboarding";
import { ActionButton, Notice } from "../settings";

import { Author } from "./author";
import { PageForm } from "./forms";
import {
  HOME_SLUG,
  type PageChange,
  type PageChanged,
  type PageRead,
  type PageWriter,
  stepOf,
} from "./model";
import { type HomeShared, type PageActions, PageBody } from "./page";
import { usePageReader } from "./slot";

/** Runs one change; `after` runs once the Node made it. */
export type RunChange = (
  change: PageChange,
  after?: (changed: PageChanged) => void,
) => void;

export type OpenPageProps = {
  readonly onArchive: (page: ProjectPageSummary) => void;
  /** The page's id; the Home's when absent. */
  readonly pageId?: string;
  readonly pages: readonly ProjectPageSummary[];
  readonly projectId: string;
  readonly renaming: boolean;
  readonly run: RunChange;
  readonly setRenaming: (renaming: boolean) => void;
  /** Given on the Home: the views it shows in place of its Sessions and goals blocks. */
  readonly shared?: HomeShared;
  readonly writer: PageWriter;
};

/** The Session list without its own header, as one column with the page. */
const SHARED_LIST =
  "[&>section>div]:overflow-visible [&>section>header]:hidden [&>section]:h-auto";

/** The Home's Sessions and goals while its page reads or when it cannot: the Home always lists them. */
const SharedOnly = ({ shared }: { readonly shared: HomeShared }) => (
  <>
    <div className={SHARED_LIST}>{shared.sessions}</div>
    {shared.goals === undefined ? null : (
      <div className="mt-[var(--shell-thread-group-gap)] border-t border-[oklch(var(--shell-divider))] px-[var(--shell-thread-pad-x)] pt-1">
        {shared.goals}
      </div>
    )}
  </>
);

/** Why a read gave nothing, in the Node's words, with Try again where there is a Node to ask. */
export const ReadFailure = ({
  retry,
  text,
}: {
  readonly retry?: () => void;
  readonly text: string;
}) => (
  <div className={cn(PAD_X, "space-y-2 py-3")}>
    <Notice live>{text}</Notice>
    {retry === undefined ? null : (
      <ActionButton onClick={retry}>Try again</ActionButton>
    )}
  </div>
);

/** A rename at the structure revision read; a refusal keeps the text and names who changed the page last. */
const RenameForm = ({
  done,
  page,
  run,
  writer,
}: {
  readonly done: (renamed: boolean) => void;
  readonly page: ProjectPage;
  readonly run: RunChange;
  readonly writer: PageWriter;
}) => {
  const { reset, state } = writer;
  return (
    <>
      <PageForm
        busy={state.status === "running"}
        initial={{ purpose: page.purpose, title: page.title }}
        label={`Rename ${page.title}`}
        onCancel={() => {
          reset();
          done(false);
        }}
        onSave={({ purpose, title }) => {
          const { id, structureRevision } = page;
          const change = {
            kind: "rename",
            pageId: id,
            structureRevision,
          } as const;
          run({ ...change, purpose, title } as const, () => {
            done(true);
          });
        }}
        saveLabel="Save"
      />
      {state.status === "failed" ? (
        <div className={cn(PAD_X, META_TEXT, "space-y-1 pt-2")}>
          <Notice live>{state.text}</Notice>
          <p>
            Last changed by <Author actor={page.updatedBy} />.
          </p>
        </div>
      ) : null}
    </>
  );
};

/** What a person may do to the open page from its header: rename, move one step and archive (never the Home). */
const actionsOf = (
  page: ProjectPage,
  { onArchive, pages, run, setRenaming, writer }: OpenPageProps,
): PageActions => {
  const step = (direction: "left" | "right") => {
    const place = stepOf(pages, page.id, direction);
    return place === undefined
      ? {}
      : {
          [direction === "left" ? "onMoveLeft" : "onMoveRight"]: () => {
            run({ kind: "move", pageId: page.id, place });
          },
        };
  };
  const summary = pages.find(({ id }) => id === page.id);
  return {
    onRename: () => {
      writer.reset();
      setRenaming(true);
    },
    ...step("left"),
    ...step("right"),
    ...(summary === undefined || page.slug === HOME_SLUG
      ? {}
      : {
          onArchive: () => {
            onArchive(summary);
          },
        }),
  };
};

/** The open page as read, with the header's actions and History's Restore where the person may change it. */
const ReadyPage = ({
  props,
  read,
}: {
  readonly props: OpenPageProps;
  readonly read: Extract<PageRead, { readonly status: "ready" }>;
}) => {
  const now = usePageReader().useNow();
  const { renaming, run, setRenaming, shared, writer } = props;
  const { page } = read.view;
  const restore = (toRevision: string) => {
    const { id, revision } = page;
    run({ kind: "restore", pageId: id, revision, toRevision }, read.refresh);
  };
  return (
    <>
      {renaming ? (
        <RenameForm
          done={(renamed) => {
            if (renamed) read.refresh();
            setRenaming(false);
          }}
          page={page}
          run={run}
          writer={writer}
        />
      ) : null}
      <PageBody
        view={read.view}
        {...(now === undefined ? {} : { now })}
        {...(shared === undefined ? {} : { shared })}
        {...(writer.offered
          ? { actions: actionsOf(page, props), onRestore: restore }
          : {})}
      />
    </>
  );
};

/** The open page: its read, why there is none, or the page with what a person may do to it. */
export const OpenPage = (props: OpenPageProps) => {
  const { pageId, projectId, shared } = props;
  const read = usePageReader().usePage(projectId, pageId);
  if (read.status === "ready") return <ReadyPage props={props} read={read} />;
  const failed =
    read.status === "failed" ? (
      <ReadFailure
        text={read.text}
        {...(read.retry === undefined ? {} : { retry: read.retry })}
      />
    ) : null;
  if (shared === undefined) return failed ?? <SkeletonRows />;
  return (
    <>
      {failed}
      <SharedOnly shared={shared} />
    </>
  );
};
