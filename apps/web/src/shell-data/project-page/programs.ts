import { Effect } from "effect";

import { readNode } from "../../connection";
import type { PageView } from "../../preview-shell/project-page";

/** The revisions the tab lists: the latest 20, enough to see the last rebuilds and who made them. */
export const HISTORY_SIZE = 20;

/**
 * A Project's Home page (`project.page.show` by the slug `home`) and its
 * latest revisions (`project.page.history`; the Home's id is its Project's),
 * read together so the tab never shows a page beside another page's history.
 * The Node evaluates the live blocks and metric freshness in the same show.
 */
export const readProjectPage = (projectId: string) =>
  Effect.all(
    [
      readNode((client, options) =>
        client.showProjectPage({ projectId, slug: "home" }, options),
      ),
      readNode((client, options) =>
        client.listProjectPageHistory(
          { limit: HISTORY_SIZE, pageId: projectId, projectId },
          options,
        ),
      ),
    ],
    { concurrency: 2 },
  ).pipe(
    Effect.map(([shown, history]): PageView => ({
      history: history.entries,
      live: shown.live,
      metrics: shown.metrics,
      olderRevisions: history.nextBeforeRevision !== undefined,
      page: shown.page,
    })),
  );
