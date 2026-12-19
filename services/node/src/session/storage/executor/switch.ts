import type { DatabaseSync, SQLInputValue } from "node:sqlite";

import * as p from "@maiaos/protocol";
import { type Effect, Option, Schema } from "effect";

import { commandReceiptFromPersisted } from "../../../command-receipt/storage/index.js";
import { requireAdmission } from "../../../hold/index.js";
import * as e from "../../../runtime/errors/index.js";
import * as journal from "../../../storage/journal/index.js";
import { markSessionActivity } from "../../activity/index.js";
import { requireResumeSlot } from "../../spawn-caps/index.js";
import * as pr from "../projection/index.js";

type Db = DatabaseSync;
type Ex = NonNullable<p.Session["executor"]>;
type Ef = NonNullable<Ex["effort"]>;
type SS = pr.StoredSession;
type SwitchResult = Extract<
  p.SessionResult,
  { readonly method: "session.switch.confirm" }
>;
export type InPlaceSwitchDeps = {
  readonly clearSessionUsageLimit: (db: Db, id: string) => void;
  readonly insertSessionExecutorBinding: (
    db: Db,
    input: {
      readonly executor: Ex;
      readonly recordedAt: string;
      readonly sessionId: string;
    },
  ) => void;
  readonly inTransaction: <T>(db: Db, fn: () => T) => T;
  readonly nextSession: (
    s: SS,
    input: { readonly recordedAt: string; readonly state: SS["state"] },
  ) => SS;
  readonly openQuestionSql: (column: string) => string;
  readonly pendingApprovalSql: (column: string) => string;
  readonly readSession: (db: Db, id: string) => SS;
  readonly refuseHeldSwitchFence: (db: Db, id: string) => void;
  readonly requireActiveCapacity: (db: Db) => void;
  readonly requireBindableConnection: (
    db: Db,
    input: {
      readonly connectionId: string;
      readonly effort?: Ef;
      readonly executor?: string;
      readonly model?: string;
    },
  ) => Ex;
  readonly requireExecutorCapacity: (
    db: Db,
    x: Pick<Ex, "connectionId" | "kind">,
    input: { readonly ignoreSessionId?: string; readonly recordedAt: string },
  ) => void;
  readonly requireHostAccount: (db: Db, x: Ex) => void;
  readonly requireNotArchived: (db: Db, id: string) => void;
  readonly requirePiProvider: (
    provider: InPlaceSwitchInput["provider"],
  ) => void;
  readonly requireWorkAdmission: (
    db: Db,
    input: { readonly connectionId: string; readonly projectId: string },
  ) => void;
  readonly selectExecutorConnection: (
    db: Db,
    input: {
      readonly kind: string;
      readonly projectId: string;
      readonly recordedAt: string;
      readonly systemDefault: boolean;
    },
  ) => Ex;
  readonly sessionRuntimeProfile: (s: SS) => {
    readonly profile: string;
    readonly runtime: string;
  };
  readonly updateSessionState: (db: Db, next: SS, at: string) => void;
  readonly withEffort: (x: Ex, effort: Ef | undefined) => Ex;
};
export type InPlaceSwitchInput = {
  readonly expectedRevision?: string;
  readonly isSourceCommand?: (text: string) => boolean;
  readonly isTargetCommand?: (text: string) => boolean;
  readonly provider?: {
    readonly model: string;
    readonly poolId: string;
    readonly providerId: string;
  };
  readonly sessionId: string;
  readonly target: {
    readonly connectionId?: string;
    readonly effort?: Ef;
    readonly kind: string;
    readonly model?: string;
  };
  readonly targetSupportsAttachments: boolean;
};
type FenceInput = InPlaceSwitchInput & { readonly commandId: string };
type CommitInput = FenceInput & {
  readonly actorId: string;
  readonly expectedRevision: string;
  readonly requestDigest: string;
  readonly stopRevision: string;
};
/** One switch's hold on a Session's fence: its command ID and the stop epoch it set. */
export type FenceTarget = {
  readonly commandId: string;
  readonly sessionId: string;
  readonly stopRevision: string;
};
type ReplayInput = Pick<
  CommitInput,
  "actorId" | "commandId" | "requestDigest" | "sessionId"
>;
type Context = {
  readonly at: string;
  readonly deps: InPlaceSwitchDeps;
};

const AGGREGATE = "session" as const;
const ENDED = new Set(["failed", "stopped"]);

const LIVE = new Set(["launching", "queued", "ready", "recovering"]);
const S = Schema.String;
const dQueued = Schema.decodeUnknownSync(
  Schema.Struct({ a: Schema.Number, c: S, r: Schema.NullOr(S), t: S }),
);
const dAct = Schema.decodeUnknownSync(
  Schema.Struct({ cid: S, model: Schema.NullOr(S), status: S, wd: S }),
);
const dStored = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      goalCarried: Schema.optional(Schema.Boolean),
      session: Schema.Unknown,
    }),
  ),
);
const nil = Option.getOrNull(Option.none<string>());
const q1 = (db: Db, sql: string, ...values: SQLInputValue[]) =>
  db.prepare(sql).get(...values);
const exec = (db: Db, sql: string, values: readonly SQLInputValue[]) =>
  db.prepare(sql).run(...values);
const fail = (
  code: Parameters<typeof e.makeNodeRuntimeError>[0],
  message: string,
): never => {
  throw e.makeNodeRuntimeError(code, message, code === "storage_conflict");
};
const grantOf = (s: pr.StoredSession) => ({
  hostAuthority: s.containment !== undefined,
  ...(s.permission ? { permission: s.permission } : {}),
});
const hasGoal = (db: Db, id: string) =>
  q1(
    db,
    "SELECT 1 FROM session_goals WHERE session_id=? AND text IS NOT NULL",
    id,
  ) !== undefined;
const stopRevOf = (db: Db, id: string) => {
  const row = q1(
    db,
    "SELECT CAST(COALESCE(stop_revision,0) AS TEXT) v FROM sessions WHERE session_id=?",
    id,
  );
  return typeof row?.v === "string" ? row.v : "0";
};
const SQL_HOLDS =
  "SELECT 1 FROM sessions WHERE session_id=? AND switch_fence=? AND CAST(COALESCE(stop_revision,0) AS TEXT)=?";
const holds = (db: Db, target: FenceTarget) =>
  q1(db, SQL_HOLDS, target.sessionId, target.commandId, target.stopRevision) !==
  undefined;
const release = (db: Db, id: string) =>
  exec(db, "UPDATE sessions SET switch_fence=NULL WHERE session_id=?", [id]);
const readAct = (db: Db, id: string) => {
  const row = q1(
    db,
    "SELECT command_id cid, status, working_directory wd, model FROM session_runtime_activations WHERE session_id=?",
    id,
  );
  return row ? dAct(row) : undefined;
};
const endOf = (x?: Ex, pv?: { readonly model: null | string }) => {
  const model = x?.model ?? pv?.model;
  return {
    ...(x?.connectionId ? { connectionId: x.connectionId } : {}),
    executor: x?.kind ?? p.EXECUTOR_IDS.pi,
    ...(model ? { model } : {}),
  };
};

const busySql = (deps: InPlaceSwitchDeps) =>
  `SELECT EXISTS (SELECT 1 FROM session_turns WHERE session_id=? AND state IN ('dispatching','running')) t, (${deps.pendingApprovalSql("sessions.session_id")} OR ${deps.openQuestionSql("sessions.session_id")}) w FROM sessions WHERE session_id=?`;
const SQL_Q =
  "SELECT command_id c, input_text t, resume_text r, EXISTS (SELECT 1 FROM session_turn_attachments a WHERE a.turn_id=session_turns.turn_id) a FROM session_turns WHERE session_id=? AND state='queued' ORDER BY sequence";
const SQL_INS_ACT =
  "INSERT INTO session_runtime_activations(session_id,command_id,runtime,profile,status,working_directory,provider_pool_id,provider_id,model,created_at,updated_at) VALUES (?,?,?,?,'queued',?,?,?,?,?,?)";
const SQL_FENCE_A =
  "UPDATE session_runtime_activations SET status='stopped', updated_at=max(?, strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0.001 seconds')) WHERE session_id=?";

const checkQueued = (db: Db, input: InPlaceSwitchInput, id: string) => {
  db.prepare(SQL_Q)
    .all(id)
    .forEach((raw) => {
      const q = dQueued(raw);
      if (q.r !== null)
        fail("storage_conflict", "Cut-turn continuation queued.");
      if (q.c.startsWith("selfwake_"))
        fail("storage_conflict", "Queued native wake.");
      if (
        /^\/goal(?:\s|$)/u.test(q.t.trimStart()) ||
        input.isSourceCommand?.(q.t) ||
        input.isTargetCommand?.(q.t)
      )
        fail("storage_conflict", "Queued native command.");
      if (q.a && !input.targetSupportsAttachments)
        fail("command_not_implemented", "Target lacks attachments.");
    });
};

const requireIdle = (db: Db, input: InPlaceSwitchInput, ctx: Context) => {
  const { at, deps } = ctx;
  const s = deps.readSession(db, input.sessionId);
  deps.requireNotArchived(db, s.id);
  if (input.expectedRevision && s.revision !== input.expectedRevision)
    fail("storage_conflict", "Session changed since switch preview.");
  const busy = q1(db, busySql(deps), s.id, at, at, at, s.id);
  if (Number(busy?.t) > 0 || Number(busy?.w) > 0)
    fail("storage_conflict", "Wait for active turns, approvals and questions.");
  checkQueued(db, input, s.id);
  const pid = s.parentSessionId;
  if (pid && q1(db, "SELECT 1 FROM sessions WHERE session_id=?", pid)) {
    const parent = deps.readSession(db, pid);
    if (!p.sessionGrantWithin(grantOf(s), grantOf(parent)))
      fail(p.SESSION_SPAWN_WIDER_ERROR_CODE, "Child grant exceeds parent.");
  }
  return s;
};

const pickVendor = (
  db: Db,
  s: pr.StoredSession,
  ctx: {
    readonly at: string;
    readonly deps: InPlaceSwitchDeps;
    readonly target: InPlaceSwitchInput["target"];
  },
) => {
  const { connectionId, effort, kind, model } = ctx.target;
  if (connectionId)
    return ctx.deps.requireBindableConnection(db, {
      connectionId,
      ...(effort ? { effort } : {}),
      executor: kind,
      ...(model ? { model } : {}),
    });
  const picked = ctx.deps.selectExecutorConnection(db, {
    kind,
    projectId: s.projectId,
    recordedAt: ctx.at,
    systemDefault: s.containment !== undefined,
  });
  return ctx.deps.withEffort(
    { ...picked, ...(model ? { model } : {}) },
    effort,
  );
};

const resolveVendor = (
  db: Db,
  s: pr.StoredSession,
  ctx: {
    readonly at: string;
    readonly deps: InPlaceSwitchDeps;
    readonly live: boolean;
    readonly target: InPlaceSwitchInput["target"];
  },
) => {
  const next = pickVendor(db, s, ctx);
  if (s.containment) ctx.deps.requireHostAccount(db, next);
  ctx.deps.requireWorkAdmission(db, {
    connectionId: next.connectionId,
    projectId: s.projectId,
  });
  const ignore = ctx.live && s.executor?.connectionId === next.connectionId;
  ctx.deps.requireExecutorCapacity(db, next, {
    ...(ignore ? { ignoreSessionId: s.id } : {}),
    recordedAt: ctx.at,
  });
  return next;
};

const requirePiTarget = (
  db: Db,
  s: SS,
  ctx: {
    readonly deps: InPlaceSwitchDeps;
    readonly input: InPlaceSwitchInput;
  },
) => {
  if (ctx.input.target.connectionId || s.containment)
    fail("configuration_invalid", "Session cannot switch to Pi.");
  const bound =
    s.agentDefinitionRef ??
    q1(db, "SELECT 1 FROM session_agents WHERE session_id=?", s.id);
  if (bound)
    fail("command_not_implemented", "Bound Agent Session cannot switch to Pi.");
  ctx.deps.requirePiProvider(ctx.input.provider);
  requireAdmission(db, { projectId: s.projectId });
};

const validate = (db: Db, input: InPlaceSwitchInput, ctx: Context) => {
  const s = requireIdle(db, input, ctx);
  const act = readAct(db, s.id);
  const live = act !== undefined && LIVE.has(act.status);
  if (act && !live) {
    if (s.parentSessionId !== undefined && ENDED.has(s.state))
      requireResumeSlot(db, s.parentSessionId, { inferLocalParent: true });
    ctx.deps.requireActiveCapacity(db);
  }
  if (input.target.kind !== p.EXECUTOR_IDS.pi) {
    const next = resolveVendor(db, s, { ...ctx, live, target: input.target });
    return {
      act,
      next,
      profile: "codex" as const,
      runtime: "codex" as const,
      s,
    };
  }
  requirePiTarget(db, s, { deps: ctx.deps, input });
  const runtime = p.EXECUTOR_IDS.pi;
  return { act, next: undefined, profile: "pi-rpc" as const, runtime, s };
};

const toResult = (
  cid: string,
  sid: string,
  persisted: journal.PersistedCommandResult,
): SwitchResult => {
  const { goalCarried, session } = dStored(persisted.resultJson);
  return {
    delivery: persisted.duplicate ? "duplicate" : "new",
    ...(goalCarried ? { goalCarried: true } : {}),
    method: "session.switch.confirm",
    mode: "in-place",
    path: "context-handoff",
    receipt: commandReceiptFromPersisted(cid, persisted),
    session: pr.projectPersistedSession(session),
    sourceSessionId: sid,
  };
};

const insertActivation = (
  db: Db,
  input: CommitInput,
  st: {
    readonly at: string;
    readonly profile: string;
    readonly runtime: string;
    readonly wd: string;
  },
) => {
  const pv = input.provider;
  const row = [
    input.sessionId,
    input.commandId,
    st.runtime,
    st.profile,
    st.wd,
    pv?.poolId ?? nil,
    pv?.providerId ?? nil,
    pv?.model ?? nil,
    st.at,
    st.at,
  ];
  exec(db, SQL_INS_ACT, row);
};

const updateSwitchSession = (
  db: Db,
  input: CommitInput,
  st: ReturnType<typeof validate> & { readonly at: string },
) => {
  const { act, at, profile, runtime, s } = st;
  const rev = journal.advanceSignedSqliteInteger(s.revision);
  const state = act ? "starting" : s.state;
  const upd = [
    runtime,
    profile,
    state,
    rev,
    at,
    s.id,
    BigInt(input.expectedRevision),
  ];
  const { changes } = exec(
    db,
    "UPDATE sessions SET runtime=?,profile=?,state=?,revision=?,updated_at=?,executor_model=NULL,executor_effort=NULL,executor_effort_default=0 WHERE session_id=? AND revision=?",
    upd,
  );
  if (changes !== 1 && changes !== 1n)
    fail("storage_conflict", "Session changed before commit.");
  markSessionActivity(db, s.id, at);
};

const applyRows = (
  db: Db,
  input: CommitInput,
  st: ReturnType<typeof validate> & {
    readonly at: string;
    readonly deps: InPlaceSwitchDeps;
  },
) => {
  const { act, at, deps, next, profile, runtime, s } = st;
  const sid = s.id;
  if (next)
    deps.insertSessionExecutorBinding(db, {
      executor: next,
      recordedAt: at,
      sessionId: sid,
    });
  if (act)
    exec(db, "DELETE FROM session_runtime_activations WHERE session_id=?", [
      sid,
    ]);
  deps.clearSessionUsageLimit(db, sid);
  updateSwitchSession(db, input, st);
  if (act) insertActivation(db, input, { at, profile, runtime, wd: act.wd });
};

const switchRecord = (
  input: CommitInput,
  st: ReturnType<typeof validate>,
  out: { readonly goalCarried: boolean; readonly session: p.Session },
) => ({
  actorId: input.actorId,
  aggregateId: st.s.id,
  aggregateType: AGGREGATE,
  commandId: input.commandId,
  eventPayloadJson: JSON.stringify({
    from: endOf(st.s.executor, st.act),
    goalCarried: out.goalCarried,
    profile: st.profile,
    runtime: st.runtime,
    to: endOf(st.next, input.provider),
  }),
  eventType: "session.executor.switched" as const,
  method: "session.switch.confirm" as const,
  requestDigest: input.requestDigest,
  resultJson: JSON.stringify({
    ...(out.goalCarried ? { goalCarried: true } : {}),
    session: out.session,
  }),
  targetId: st.s.id,
  targetType: AGGREGATE,
});

const writeSwitch = (db: Db, input: CommitInput, ctx: Context) => {
  const st = validate(db, input, ctx);
  const goalCarried = hasGoal(db, st.s.id);
  applyRows(db, input, { ...st, at: ctx.at, deps: ctx.deps });
  const session = pr.projectStoredSession(ctx.deps.readSession(db, st.s.id));
  const record = switchRecord(input, st, { goalCarried, session });
  return journal.commitCommandInCurrentTransaction(db, record, ctx.at);
};

/**
 * Takes the Session's one fence for this switch: it names the switch as its
 * owner, moves the stop epoch so older launches end, and stops a live
 * activation while the Session stays live. Another switch's fence refuses
 * it, before it drains anything.
 */
const fenceTx = (db: Db, input: FenceInput, ctx: Context) =>
  ctx.deps.inTransaction(db, () => {
    const { act, s } = validate(db, input, ctx);
    ctx.deps.refuseHeldSwitchFence(db, s.id);
    const prior = BigInt(stopRevOf(db, s.id));
    const rev = BigInt(s.revision);
    const stop = prior >= rev ? prior + 1n : rev;
    exec(
      db,
      "UPDATE sessions SET stop_revision=?, switch_fence=? WHERE session_id=?",
      [stop, input.commandId, s.id],
    );
    if (act && act.status !== "stopped" && act.status !== "failed")
      exec(db, SQL_FENCE_A, [ctx.at, s.id]);
    return { stopRevision: stop.toString() };
  });

const stopEvent = (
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

const isLive = (s: SS) =>
  s.state === "running" || s.state === "starting" || s.state === "recovering";

/** Releases the fence and stops the live Session it fenced, which no runtime serves now. */
const settleFence = (db: Db, s: SS, ctx: Pick<Context, "at" | "deps">) => {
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
const stopFencedTx = (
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
const settleOrphansTx = (db: Db, ctx: Pick<Context, "at" | "deps">) => {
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

const findCommand = (db: Db, input: ReplayInput) =>
  journal.findPersistedCommand(db, {
    actorId: input.actorId,
    commandId: input.commandId,
    method: "session.switch.confirm",
    requestDigest: input.requestDigest,
  });

/** A retry replays its receipt first; a fresh commit needs its own fence, which it releases. */
const commitHeld = (db: Db, input: CommitInput, ctx: Context) => {
  if (!holds(db, input))
    fail("storage_conflict", "The switch no longer holds the Session's fence.");
  const written = writeSwitch(db, input, ctx);
  release(db, input.sessionId);
  return written;
};

const commitTx = (db: Db, input: CommitInput, ctx: Context) =>
  toResult(
    input.commandId,
    input.sessionId,
    ctx.deps.inTransaction(
      db,
      () => findCommand(db, input) ?? commitHeld(db, input, ctx),
    ),
  );

const replayTx = (db: Db, input: ReplayInput) => {
  const found = findCommand(db, input);
  return found ? toResult(input.commandId, input.sessionId, found) : undefined;
};

type RunSwitch = <T>(
  message: string,
  fn: (at: string) => T,
) => Effect.Effect<T, e.NodeRuntimeError>;
type SwitchStore = {
  readonly db: Db;
  readonly deps: InPlaceSwitchDeps;
};

export const makeInPlaceSwitchOps = (store: SwitchStore, run: RunSwitch) => {
  const { db, deps } = store;
  const ctx = (at: string) => ({ at, deps });
  return {
    commit: (input: CommitInput) =>
      run("Switch commit failed.", (at) => commitTx(db, input, ctx(at))),
    fence: (input: FenceInput) =>
      run("Switch fence failed.", (at) => fenceTx(db, input, ctx(at))),
    holds: (target: FenceTarget) =>
      run("Switch fence read failed.", () => holds(db, target)),
    markStopped: (target: FenceTarget) =>
      run("Switch fence stop failed.", (at) => {
        stopFencedTx(db, target, { at, deps });
      }),
    preview: (input: InPlaceSwitchInput) =>
      run("Switch preview failed.", (at) => ({
        goalCarried: hasGoal(db, validate(db, input, ctx(at)).s.id),
      })),
    refuseHeld: (sessionId: string) =>
      run("Switch fence read failed.", () => {
        deps.refuseHeldSwitchFence(db, sessionId);
      }),
    replay: (input: ReplayInput) =>
      run("Switch replay failed.", () => replayTx(db, input)),
    settleOrphans: () =>
      run("Switch fence settle failed.", (at) => {
        settleOrphansTx(db, { at, deps });
      }),
  };
};
