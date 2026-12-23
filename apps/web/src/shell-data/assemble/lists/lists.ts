import { MAX_INBOX_PAGE_SIZE } from "@maiaos/sdk";
import { type EveryPage, readEveryPage } from "@maiaos/sdk/browser/effect";
import { Effect } from "effect";

import { readNode } from "../../../connection";
import type { ProjectBoard } from "../../goals";
import type { LiveContainer } from "../snapshot";

/** The largest page the Node serves for a list. */
const PAGE_SIZE = 100;

/** A page as `readEveryPage` takes it: the rows, and the cursor of the next page when the Node names one. */
const pageOf = <TItem>({
  items,
  nextCursor,
}: {
  readonly items: readonly TItem[];
  readonly nextCursor?: string;
}) => ({ items, ...(nextCursor === undefined ? {} : { nextCursor }) });

/** The cursor field of a page request: none for the first page. */
const after = (afterCursor: string | undefined) =>
  afterCursor === undefined ? {} : { afterCursor };

/** The lists of the reads as one, holding more when any of them does. */
const joined = <TItem>(
  lists: readonly EveryPage<TItem>[],
): EveryPage<TItem> => ({
  items: lists.flatMap(({ items }) => items),
  more: lists.some(({ more }) => more),
});

/** The Agents of the Projects: every page of each Project's list. */
export const listAgents = (projectIds: readonly string[]) =>
  Effect.forEach(
    projectIds,
    (projectId) =>
      readEveryPage((afterCursor) =>
        readNode((client, options) =>
          client.listAgents(
            { ...after(afterCursor), limit: PAGE_SIZE, projectId },
            options,
          ),
        ).pipe(Effect.map(pageOf)),
      ),
    { concurrency: 4 },
  ).pipe(Effect.map(joined));

/**
 * The Routines of the Projects: every page of each Project's list
 * (`routine.list` with its Project), so each Project's count is its own and
 * a crowded Project never caps another's. The Projects whose list runs past
 * the pages read come back with them. The page's read gate caps the reads
 * that wait on the Node at once.
 */
export const listRoutines = (projectIds: readonly string[]) =>
  Effect.forEach(
    projectIds,
    (projectId) =>
      readEveryPage((afterCursor) =>
        readNode((client, options) =>
          client.listRoutines(
            { ...after(afterCursor), limit: PAGE_SIZE, projectId },
            options,
          ),
        ).pipe(Effect.map(pageOf)),
      ).pipe(Effect.map((list) => ({ ...list, projectId }))),
    { concurrency: 4 },
  ).pipe(
    Effect.map((lists) => ({
      items: lists.flatMap(({ items }) => items),
      past: new Set(
        lists.filter(({ more }) => more).map(({ projectId }) => projectId),
      ),
    })),
  );

/** The names of the MCP servers the Node registered (`mcp.servers.list`), which a new Session may start with. */
export const listMcpServers = readNode((client, options) =>
  client.listMcpServers({}, options),
).pipe(Effect.map(({ items }) => items.map(({ name }) => name)));

/** The person's open Inbox items (`inbox.list`): the newest page the Node serves. */
export const listInbox = readNode((client, options) =>
  client.listInbox({ limit: MAX_INBOX_PAGE_SIZE, state: "open" }, options),
).pipe(Effect.map(({ items }) => items));

/** The newest page of every Routine's fires (`routine.runs`): each Routine's last run, when it ran within the page. */
export const listRuns = readNode((client, options) =>
  client.listRoutineRuns({ limit: PAGE_SIZE }, options),
).pipe(Effect.map(({ items }) => items));

/** The largest page of Workspace → Project rows the Node serves (`container.index.list`). */
const INDEX_PAGE_ROWS = 500;

/**
 * The Node's Workspaces (the protocol's containers) with the Projects each
 * groups: every page. A page ends after a row, so a Workspace's Projects can
 * go on in the next page's first entry; the entries of one Workspace join.
 */
export const listContainers = readEveryPage((afterCursor) =>
  readNode((client, options) =>
    client.listContainerIndex(
      { ...after(afterCursor), limit: INDEX_PAGE_ROWS },
      options,
    ),
  ).pipe(Effect.map(pageOf)),
).pipe(
  Effect.map(({ items }): readonly LiveContainer[] =>
    [...Map.groupBy(items, ({ container }) => container.id)].map(
      ([id, entries]) => ({
        id,
        name: entries[0]?.container.name ?? id,
        projectIds: entries.flatMap(({ projects }) =>
          projects.map((project) => project.id),
        ),
      }),
    ),
  ),
);

/** The tasks of one Workspace's board: every page, oldest first. */
const listTasks = (workspaceId: string) =>
  readEveryPage((afterCursor) =>
    readNode((client, options) =>
      client.listBoardTasks(
        { ...after(afterCursor), limit: PAGE_SIZE, workspaceId },
        options,
      ),
    ).pipe(Effect.map(pageOf)),
  ).pipe(Effect.map(({ items }) => items));

/** The Workspaces of one Project: every page (`workspace.list`). */
const listWorkspaces = (projectId: string) =>
  readEveryPage((afterCursor) =>
    readNode((client, options) =>
      client.listWorkspaces(
        { ...after(afterCursor), limit: PAGE_SIZE, projectId },
        options,
      ),
    ).pipe(Effect.map(pageOf)),
  ).pipe(Effect.map(({ items }) => items));

/**
 * The goal board of every Project: the tasks of each of its Workspaces'
 * boards. A refusal of any read fails the whole, so the goals show none
 * rather than part of a board.
 */
export const listBoards = (projectIds: readonly string[]) =>
  Effect.forEach(projectIds, listWorkspaces, { concurrency: 4 }).pipe(
    Effect.map((pages) => pages.flat()),
    Effect.flatMap((workspaces) =>
      Effect.forEach(
        workspaces,
        ({ id, projectId }) =>
          listTasks(id).pipe(
            Effect.map((tasks): ProjectBoard => ({
              projectId,
              tasks,
              workspaceId: id,
            })),
          ),
        { concurrency: 4 },
      ),
    ),
  );
