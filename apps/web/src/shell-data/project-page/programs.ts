import { PROJECT_PAGE_REVISION_CONFLICT } from "@maiaos/protocol";
import { Effect } from "effect";

import {
  type Connection,
  readNode,
  type WriteFailure,
  writeNode,
} from "../../connection";
import type {
  HistoryChunk,
  PageChange,
  PageChanged,
  PageView,
} from "../../preview-shell/project-page";

/** The revisions the tab lists at a time: the latest 20, then 20 more per "Older revisions". */
export const HISTORY_SIZE = 20;

/** One chunk of a page's revisions, newest first, before `beforeRevision` when given. */
const readHistory = (
  projectId: string,
  pageId: string,
  beforeRevision?: string,
) =>
  readNode((client, options) =>
    client.listProjectPageHistory(
      {
        limit: HISTORY_SIZE,
        pageId,
        projectId,
        ...(beforeRevision === undefined ? {} : { beforeRevision }),
      },
      options,
    ),
  ).pipe(
    Effect.map(({ entries, nextBeforeRevision }): HistoryChunk => ({
      entries,
      ...(nextBeforeRevision === undefined
        ? {}
        : { olderBefore: nextBeforeRevision }),
    })),
  );

/**
 * One of a Project's pages (`project.page.show` by its id, or the Home by
 * the slug `home` when the tab names none) and its latest revisions
 * (`project.page.history`; the Home's id is its Project's), read together so
 * the tab never shows a page beside another page's history. The Node
 * evaluates the live blocks and metric freshness in the same show.
 */
export const readProjectPage = (projectId: string, pageId?: string) =>
  Effect.all(
    [
      readNode((client, options) =>
        client.showProjectPage(
          pageId === undefined
            ? { projectId, slug: "home" }
            : { pageId, projectId },
          options,
        ),
      ),
      readHistory(projectId, pageId ?? projectId),
    ],
    { concurrency: 2 },
  ).pipe(
    Effect.map(([shown, history]): PageView => ({
      history: history.entries,
      live: shown.live,
      metrics: shown.metrics,
      ...(history.olderBefore === undefined
        ? {}
        : { olderBefore: history.olderBefore }),
      page: shown.page,
    })),
  );

/** Older revisions of a page (`project.page.history` before a revision), for the History drawer's next chunk. */
export const readOlderHistory = readHistory;

/** Every page of a Project, archived ones too (`project.page.list`), for the page tabs and the archived list. */
export const readProjectPages = (projectId: string) =>
  readNode((client, options) =>
    client.listProjectPages({ includeArchived: true, projectId }, options),
  ).pipe(Effect.map(({ pages }) => pages));

/** A rename the Node did not apply because someone changed the page first: the person's text stays to send again. */
const STALE_RENAME: WriteFailure = {
  code: PROJECT_PAGE_REVISION_CONFLICT,
  text: "Someone changed this page since you opened it, so Maia kept your text and changed nothing. Save again to apply it.",
};

type Change<TKind extends PageChange["kind"]> = Extract<
  PageChange,
  { readonly kind: TKind }
>;

type Write<TKind extends PageChange["kind"]> = (
  projectId: string,
  change: Change<TKind>,
) => Effect.Effect<PageChanged, WriteFailure, Connection>;

const archive: Write<"archive"> = (projectId, { pageId, revision }) =>
  writeNode((client, { commandId, options }) =>
    client.archiveProjectPage(
      { commandId, expectedRevision: revision, pageId, projectId },
      options,
    ),
  ).pipe(Effect.map(({ page }): PageChanged => ({ page })));

const create: Write<"create"> = (projectId, { purpose, slug, title }) =>
  writeNode((client, { commandId, options }) =>
    client.createProjectPage(
      { commandId, projectId, purpose, slug, title },
      options,
    ),
  ).pipe(Effect.map(({ page }): PageChanged => ({ page })));

const move: Write<"move"> = (projectId, { pageId, place }) =>
  writeNode((client, { commandId, options }) =>
    client.moveProjectPage({ ...place, commandId, pageId, projectId }, options),
  ).pipe(Effect.as<PageChanged>({}));

const rename: Write<"rename"> = (projectId, change) => {
  const { pageId, purpose, structureRevision, title } = change;
  // A shorthand property: surface:map reads an `ops:` list as the op names a screen places.
  const ops = [{ op: "page.set", purpose, title }] as const;
  return writeNode((client, { commandId, options }) =>
    client.patchProjectPage(
      {
        commandId,
        expectedStructureRevision: structureRevision,
        ops,
        pageId,
        projectId,
      },
      options,
    ),
  ).pipe(
    Effect.flatMap((result) =>
      result.outcome === "applied"
        ? Effect.succeed<PageChanged>({ page: result.page })
        : Effect.fail(STALE_RENAME),
    ),
  );
};

const restore: Write<"restore"> = (projectId, change) => {
  const { pageId, revision, toRevision } = change;
  return writeNode((client, { commandId, options }) =>
    client.restoreProjectPage(
      { commandId, expectedRevision: revision, pageId, projectId, toRevision },
      options,
    ),
  ).pipe(Effect.map(({ page }): PageChanged => ({ page })));
};

/**
 * One change a person makes to a Project's pages, each a reversible write
 * with its own command ID and receipt: create (`project.page.create`),
 * rename (`project.page.patch` with `page.set` at the structure revision
 * read), move (`project.page.move`), archive (`project.page.archive`) and
 * restore (`project.page.restore`, which also undoes an archive).
 */
export const changeProjectPage = (
  projectId: string,
  change: PageChange,
): Effect.Effect<PageChanged, WriteFailure, Connection> => {
  switch (change.kind) {
    case "archive":
      return archive(projectId, change);
    case "create":
      return create(projectId, change);
    case "move":
      return move(projectId, change);
    case "rename":
      return rename(projectId, change);
    case "restore":
      return restore(projectId, change);
  }
};
