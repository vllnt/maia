import * as journal from "../../../../storage/journal/index.js";
import type * as pr from "../../projection/index.js";

import type {
  Context,
  Db,
  FenceTarget,
  InPlaceSwitchDeps,
  SS,
} from "./contract.js";
import { AGGREGATE, exec, q1, readAct, SQL_FENCE_A } from "./statements.js";

export const SQL_HOLDS =
  "SELECT 1 FROM sessions WHERE session_id=? AND switch_fence=? AND CAST(COALESCE(stop_revision,0) AS TEXT)=?";

export const holds = (db: Db, target: FenceTarget) =>
  q1(db, SQL_HOLDS, target.sessionId, target.commandId, target.stopRevision) !==
  undefined;

export const release = (db: Db, id: string) =>
  exec(db, "UPDATE sessions SET switch_fence=NULL WHERE session_id=?", [id]);

export const stopEvent = (
  s: pr.StoredSession,
  next: pr.StoredSession,
  ctx: { readonly commandId: string; readonly deps: InPlaceSwitchDeps },
) => ({
  aggregateId: s.id,
  aggregateType: AGGREGATE,
  commandId: ctx.commandId,
  eventPayloadJson: JSON.stringify(ctx.deps.sessionRuntimeProfile(next)),
  eventType: "session.stopped" as const,
  expectedRevision: BigInt(s.revision),
});

export const isLive = (s: SS) =>
  s.state === "running" || s.state === "starting" || s.state === "recovering";

/** Releases the fence and stops the live Session it fenced, which no runtime serves now. */
export const settleFence = (
  db: Db,
  s: SS,
  ctx: Pick<Context, "at" | "deps">,
) => {
  const { at, deps } = ctx;
  release(db, s.id);
  const act = readAct(db, s.id);
  if (!act || !isLive(s)) return;
  exec(db, SQL_FENCE_A, [at, s.id]);
  const next = deps.nextSession(s, { recordedAt: at, state: "stopped" });
  journal.appendFollowUpEventWithMutation({
    database: db,
    event: stopEvent(s, next, { commandId: act.cid, deps }),
    mutate: () => {
      deps.updateSessionState(db, next, at);
    },
    recordedAt: at,
  });
};

/** An abort settles the fence while its switch still holds it; a stale one never stops a replacement. */
export const stopFencedTx = (
  db: Db,
  target: FenceTarget,
  ctx: Pick<Context, "at" | "deps">,
) => {
  ctx.deps.inTransaction(db, () => {
    if (!holds(db, target)) return;
    settleFence(db, ctx.deps.readSession(db, target.sessionId), ctx);
  });
};

/** At startup no switch runs: every fence left held is an orphan its owner never settled. */
export const settleOrphansTx = (db: Db, ctx: Pick<Context, "at" | "deps">) => {
  ctx.deps.inTransaction(db, () => {
    db.prepare(
      "SELECT session_id id FROM sessions WHERE switch_fence IS NOT NULL",
    )
      .all()
      .forEach((row) => {
        settleFence(db, ctx.deps.readSession(db, String(row.id)), ctx);
      });
  });
};
