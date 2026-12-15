import type { ProjectPageActor, ProjectPageBlock } from "@maiaos/protocol";
import { Schema } from "effect";

import { storeConnection } from "../storage/transaction/index.js";

import * as stored from "./stored/index.js";

/** A Project's Operator Profile Page as stored: each block with the actor the Node recorded as its last writer. */
export type OperatorProfilePage = {
  readonly archived: boolean;
  readonly blocks: readonly {
    readonly block: ProjectPageBlock;
    readonly writer?: ProjectPageActor;
  }[];
  readonly projectId: string;
};

const PROJECT_SQL = `SELECT w.project_id AS projectId FROM sessions s
  JOIN workspaces w ON w.workspace_id = s.workspace_id WHERE s.session_id = ?`;
const decodeProject = Schema.decodeUnknownSync(
  Schema.Struct({ projectId: Schema.String }),
);

/** The Operator Profile Page of a Session's Project, or nothing when the Project never had one. */
export const readSessionOperatorProfile = (
  database: stored.NodeConnection,
  sessionId: string,
): OperatorProfilePage | undefined => {
  const db = storeConnection(database);
  const row = db.prepare(PROJECT_SQL).get(sessionId);
  if (row === undefined) return undefined;
  const { projectId } = decodeProject(row);
  const slug = stored.OPERATOR_PROFILE_SLUG;
  const pageId = stored.readPageRowBySlug(db, projectId, slug)?.pageId;
  const page =
    pageId === undefined ? undefined : stored.currentPage(db, pageId);
  if (pageId === undefined || page === undefined) return undefined;
  const blocks = page.snapshot.blocks.map((block) => {
    const writer = stored.lastWriterOf(db, pageId, block.id);
    return writer === undefined ? { block } : { block, writer };
  });
  return { archived: page.row.state === "archived", blocks, projectId };
};
