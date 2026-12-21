import type { Session } from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../../../runtime/errors/index.js";
import type { StoredSession } from "../../projection/index.js";

/** The public worktree of a coding Session, as the Session row projects it. */
export type SessionWorktreeProjection = NonNullable<Session["worktree"]>;

const projectionSchema = Schema.Struct({
  baseRef: Schema.String,
  baseRevision: Schema.String,
  branch: Schema.String,
  setup: Schema.Literals(["failed", "none", "pending", "succeeded"]),
  skills: Schema.NullOr(
    Schema.Array(Schema.Struct({ digest: Schema.String, name: Schema.String })),
  ),
  state: Schema.Literals(["active", "archived", "removed"]),
});
const decodeProjection = Schema.decodeUnknownSync(
  Schema.fromJsonString(projectionSchema),
  { onExcessProperty: "error" },
);

/** SQL expression returning the public worktree as JSON, or NULL. */
export const sessionWorktreeJsonColumn = `(SELECT json_object('baseRef', base_ref,
    'baseRevision', base_revision, 'branch', branch, 'setup', setup_state,
    'skills', json(worker_skills_json), 'state', state)
    FROM session_worktrees WHERE session_id = sessions.session_id) AS worktreeJson`;

const corrupt = () =>
  makeNodeRuntimeError("storage_corrupt", "The Session worktree is invalid.");

export const worktreeFromJson = (
  value: null | string,
): SessionWorktreeProjection | undefined => {
  if (value === null) return;
  try {
    const { skills, ...worktree } = decodeProjection(value);
    return skills === null ? worktree : { ...worktree, skills };
  } catch {
    throw corrupt();
  }
};

export const worktreeProjection = (
  value: null | string,
): Pick<StoredSession, "worktree"> => {
  const worktree = worktreeFromJson(value);
  return worktree === undefined ? {} : { worktree };
};
