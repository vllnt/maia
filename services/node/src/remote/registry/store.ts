import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  REMOTE_NODE_AGGREGATE_TYPE,
  REMOTE_NODE_SCHEMA_VERSION,
  type RemoteNodeInstallPlan,
  remoteNodeInstallPlanSchema,
  type RemoteNodeRecord,
  remoteNodeRecordSchema,
  type RemoteNodeRegisterPlan,
  remoteNodeRegisterPlanSchema,
} from "@maiaos/protocol";
import { DateTime, Effect, Schema, type Semaphore } from "effect";

import { commandReceiptFromPersisted } from "../../command-receipt/storage/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  appendFollowUpEventWithMutation,
  commitCommandWithMutation,
  findPersistedCommand,
  type PersistedCommandResult,
  wrapStoreRead,
  wrapStoreWrite,
} from "../../storage/journal/index.js";

import {
  confirmCommandIdentity,
  hashOf,
  type InstallConfirmRequest,
  installInputDigest,
  type RegisterConfirmRequest,
  type RegisterInput,
  registerInputDigest,
  registerPlanDigest,
  type RemoveConfirmRequest,
  removeInputDigest,
  type RemovePreviewRequest,
} from "./contract.js";

/** A person reads the plan before confirming it; the proof lives two minutes. */
const PREVIEW_TTL_MS = 120_000;
const MAXIMUM_PREVIEWS = 64;
const MAXIMUM_NODES = 64;
const BUSY_STATES = new Set(["installing", "removing"]);

type ConfirmMethod =
  | "node.remote.install.confirm"
  | "node.remote.register.confirm"
  | "node.remote.remove.confirm";
type ConfirmRequest =
  InstallConfirmRequest | RegisterConfirmRequest | RemoveConfirmRequest;

const conflict = (message: string) =>
  makeNodeRuntimeError("storage_conflict", message);

const staleConfirmation = () =>
  conflict(
    "The confirmation does not match a current preview of this exact command; preview it again.",
  );

const decodeJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Unknown),
);
const recordFrom = (json: string): RemoteNodeRecord =>
  remoteNodeRecordSchema.parse(decodeJson(json));

const recordRow = Schema.decodeUnknownSync(
  Schema.Struct({ jobCommandId: Schema.String, recordJson: Schema.String }),
);

const RECORD_SELECT =
  "SELECT job_command_id AS jobCommandId, record_json AS recordJson FROM remote_nodes";

const readRow = (database: DatabaseSync, name: string) => {
  const row = database.prepare(`${RECORD_SELECT} WHERE name = ?`).get(name);
  return row === undefined ? undefined : recordRow(row);
};

const readRecord = (
  database: DatabaseSync,
  name: string,
): RemoteNodeRecord | undefined => {
  const row = readRow(database, name);
  return row === undefined ? undefined : recordFrom(row.recordJson);
};

const listRecords = (
  database: DatabaseSync,
  includeRemoved: boolean,
): readonly RemoteNodeRecord[] =>
  database
    .prepare(
      `${RECORD_SELECT} WHERE ? OR state != 'removed' ORDER BY name LIMIT ${String(MAXIMUM_NODES)}`,
    )
    .all(includeRemoved ? 1 : 0)
    .map((row) => recordFrom(recordRow(row).recordJson));

type Target = {
  readonly host: string;
  readonly profile: string;
  readonly root: string;
};

/** The live record holding this host, root and profile under another name. */
const targetOwner = (
  database: DatabaseSync,
  target: Target & { readonly name: string },
): string | undefined => {
  const row = database
    .prepare(
      `SELECT name FROM remote_nodes WHERE host = ? AND root = ? AND profile = ?
       AND state != 'removed' AND name != ?`,
    )
    .get(target.host, target.root, target.profile, target.name);
  return row === undefined
    ? undefined
    : Schema.decodeUnknownSync(Schema.Struct({ name: Schema.String }))(row)
        .name;
};

const UPSERT = `INSERT INTO remote_nodes(name, host, root, profile, state,
    revision, job_command_id, record_json, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(name) DO UPDATE SET host = excluded.host, root = excluded.root,
    profile = excluded.profile, state = excluded.state,
    revision = excluded.revision, job_command_id = excluded.job_command_id,
    record_json = excluded.record_json, updated_at = excluded.updated_at`;

const writeRecord = (
  database: DatabaseSync,
  record: RemoteNodeRecord,
  jobCommandId: string,
): void => {
  const value = remoteNodeRecordSchema.parse(record);
  database.prepare(UPSERT).run(
    value.name,
    value.host,
    // NOT NULL `root` holds a registered Node's launcher: it has no root,
    // and its launcher keys its live target as a root keys an installed one.
    value.root ?? value.launcherPath,
    value.profile,
    value.state,
    BigInt(value.revision),
    jobCommandId,
    JSON.stringify(value),
    value.createdAt,
    value.updatedAt,
  );
};

const requireIdle = (current: RemoteNodeRecord | undefined): void => {
  if (current !== undefined && BUSY_STATES.has(current.state))
    throw conflict(
      `${current.name} is ${current.state}; wait for it to finish.`,
    );
};

const requireSameTarget = (
  current: RemoteNodeRecord | undefined,
  target: Target,
): void => {
  if (
    current !== undefined &&
    current.state !== "removed" &&
    (current.host !== target.host ||
      current.root !== target.root ||
      current.profile !== target.profile)
  )
    throw conflict(
      `${current.name} already names ${current.host}:${current.root ?? current.launcherPath} (profile ${current.profile}); remove it first or choose another --name.`,
    );
};

type Launcher = {
  readonly host: string;
  readonly launcherPath: string;
  readonly name: string;
};

/** The live record that reaches this host's launcher under another name. */
const launcherOwner = (
  database: DatabaseSync,
  input: Launcher,
): string | undefined => {
  const row = database
    .prepare(
      `SELECT name FROM remote_nodes WHERE host = ? AND state != 'removed'
       AND json_extract(record_json, '$.launcherPath') = ? AND name != ?`,
    )
    .get(input.host, input.launcherPath, input.name);
  return row === undefined
    ? undefined
    : Schema.decodeUnknownSync(Schema.Struct({ name: Schema.String }))(row)
        .name;
};

const requireRoom = (
  database: DatabaseSync,
  current: RemoteNodeRecord | undefined,
): void => {
  if (
    current === undefined &&
    listRecords(database, true).length >= MAXIMUM_NODES
  )
    throw conflict(`The registry holds ${String(MAXIMUM_NODES)} Nodes.`);
};

const alreadyRegistered = (input: Launcher, owner: string) =>
  makeNodeRuntimeError(
    "node_already_registered",
    `${owner} already reaches the Node behind ${input.host}:${input.launcherPath}; use --node ${owner}, or remove it first.`,
  );

/**
 * Refuses a name in use, a full registry, or a Node that a live record of
 * either origin already reaches under another name: the same host and
 * launcher, which an install's plan names too. A preview without a launcher
 * checks it once the greeting resolves one, in the same transaction as its
 * write.
 */
const requireRegistrable = (
  database: DatabaseSync,
  input: Omit<Launcher, "launcherPath"> & { readonly launcherPath?: string },
): RemoteNodeRecord | undefined => {
  const current = readRecord(database, input.name);
  if (current !== undefined && current.state !== "removed")
    throw conflict(
      `${input.name} already names ${current.host} (${current.state}); remove it first or choose another --name.`,
    );
  const { launcherPath } = input;
  if (launcherPath !== undefined) {
    const owner = launcherOwner(database, { ...input, launcherPath });
    if (owner !== undefined)
      throw alreadyRegistered({ ...input, launcherPath }, owner);
  }
  requireRoom(database, current);
  return current;
};

/** The target an install plan resolved for this host and name. */
const planTarget = (
  host: string,
  name: string,
  plan: RemoteNodeInstallPlan,
): Target & Launcher => {
  const { launcherPath, profile, root } = plan;
  return { host, launcherPath, name, profile, root };
};

/** Whether a new install may target this name now; the registry's own rules. */
const requireInstallable = (
  database: DatabaseSync,
  input: Target & Launcher,
): RemoteNodeRecord | undefined => {
  const current = readRecord(database, input.name);
  requireIdle(current);
  requireSameTarget(current, input);
  const owner = targetOwner(database, input);
  if (owner !== undefined)
    throw conflict(
      `${input.host}:${input.root} (profile ${input.profile}) is registered as ${owner}.`,
    );
  const registered = launcherOwner(database, input);
  if (registered !== undefined) throw alreadyRegistered(input, registered);
  requireRoom(database, current);
  return current;
};

type Issued = {
  readonly actorId: string;
  readonly expiresAt: string;
  readonly inputDigest: string;
  readonly issuedAt: string;
  readonly proof: string;
};

type PreviewInsert = {
  readonly actorId: string;
  readonly commandId: string;
  readonly expectedRevision: bigint;
  readonly inputDigest: string;
  readonly method: ConfirmMethod;
  readonly name: string;
  readonly now: string;
  readonly plan?: RemoteNodeInstallPlan | RemoteNodeRegisterPlan;
};

const requirePreviewRoom = (database: DatabaseSync, input: PreviewInsert) => {
  database
    .prepare("DELETE FROM remote_node_previews WHERE expires_at <= ?")
    .run(input.now);
  const full =
    database
      .prepare("SELECT 1 FROM remote_node_previews LIMIT ?")
      .all(MAXIMUM_PREVIEWS).length >= MAXIMUM_PREVIEWS;
  const used =
    database
      .prepare("SELECT 1 FROM command_receipts WHERE command_id = ?")
      .get(input.commandId) !== undefined;
  if (full || used)
    throw conflict(
      "This command id already has a receipt, or too many previews are open.",
    );
};

const PREVIEW_COLUMNS = `proof_digest, actor_id, command_id, method, name,
    input_digest, expected_revision, issued_at, expires_at`;

/** Stores the digest of a fresh proof; the proof itself goes to the caller alone. */
const insertPreview = (
  database: DatabaseSync,
  input: PreviewInsert,
): Issued => {
  requirePreviewRoom(database, input);
  const { actorId, commandId, expectedRevision, inputDigest, method, name } =
    input;
  const { now, plan } = input;
  const expiresAt = new Date(Date.parse(now) + PREVIEW_TTL_MS).toISOString();
  const proof = randomBytes(32).toString("base64url");
  database
    .prepare(
      `INSERT INTO remote_node_previews(${PREVIEW_COLUMNS}, plan_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, json(?))`,
    )
    .run(
      hashOf(proof),
      actorId,
      commandId,
      method,
      name,
      inputDigest,
      expectedRevision,
      now,
      expiresAt,
      JSON.stringify(plan ?? {}),
    );
  return { actorId, expiresAt, inputDigest, issuedAt: now, proof };
};

const previewRowSchema = Schema.Struct({
  actorId: Schema.String,
  commandId: Schema.String,
  expectedRevision: Schema.BigInt,
  expiresAt: Schema.String,
  inputDigest: Schema.String,
  issuedAt: Schema.String,
  method: Schema.String,
  planJson: Schema.String,
});
type PreviewRow = typeof previewRowSchema.Type;

const PREVIEW_SELECT = `SELECT actor_id AS actorId, command_id AS commandId,
    method, expected_revision AS expectedRevision, input_digest AS inputDigest,
    plan_json AS planJson, issued_at AS issuedAt, expires_at AS expiresAt
  FROM remote_node_previews WHERE proof_digest = ?`;

type ProofCheck = {
  readonly actorId: string;
  readonly now: string;
  readonly request: ConfirmRequest;
};

/** The preview a proof names, when actor, command, method, digest and time all match. */
const requirePreview = (
  database: DatabaseSync,
  check: ProofCheck,
): PreviewRow => {
  const { method, parameters } = check.request;
  const statement = database.prepare(PREVIEW_SELECT);
  statement.setReadBigInts(true);
  const row = statement.get(hashOf(parameters.proof));
  if (row === undefined) throw staleConfirmation();
  const preview = Schema.decodeUnknownSync(previewRowSchema)(row);
  const matches =
    preview.actorId === check.actorId &&
    preview.commandId === parameters.commandId &&
    preview.method === method &&
    preview.inputDigest === parameters.inputDigest &&
    check.now >= preview.issuedAt &&
    check.now < preview.expiresAt;
  if (!matches) throw staleConfirmation();
  return preview;
};

const revisionOf = (record: RemoteNodeRecord | undefined): bigint =>
  record === undefined ? 0n : BigInt(record.revision);

const confirmedResult = (
  database: DatabaseSync,
  check: ProofCheck,
  persisted: PersistedCommandResult,
) => {
  const { parameters } = check.request;
  const node = readRecord(database, parameters.name);
  if (node === undefined)
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "A confirmed remote Node has no record.",
    );
  return {
    actorId: check.actorId,
    commandId: parameters.commandId,
    delivery: persisted.duplicate ? ("duplicate" as const) : ("new" as const),
    inputDigest: parameters.inputDigest,
    node,
    receipt: commandReceiptFromPersisted(parameters.commandId, persisted),
  };
};

/** Commits the receipt, the record's next state and the spent proof together. */
const commitConfirmed = (
  database: DatabaseSync,
  check: ProofCheck & { readonly expectedRevision: bigint },
  record: RemoteNodeRecord,
): PersistedCommandResult => {
  const { method, parameters } = check.request;
  return commitCommandWithMutation({
    database,
    input: {
      ...confirmCommandIdentity(check.actorId, check.request),
      aggregateId: parameters.name,
      aggregateType: REMOTE_NODE_AGGREGATE_TYPE,
      eventPayloadJson: JSON.stringify({ name: parameters.name }),
      eventType: `remote_node.${record.state}`,
      expectedRevision: check.expectedRevision,
      resultJson: JSON.stringify({ method, name: parameters.name }),
      targetId: parameters.name,
      targetType: REMOTE_NODE_AGGREGATE_TYPE,
    },
    mutate: () => {
      writeRecord(database, record, parameters.commandId);
      database
        .prepare("DELETE FROM remote_node_previews WHERE proof_digest = ?")
        .run(hashOf(parameters.proof));
    },
    recordedAt: check.now,
  });
};

type InstallCheck = ProofCheck & { readonly request: InstallConfirmRequest };

const installingRecord = (
  plan: RemoteNodeInstallPlan,
  check: InstallCheck & {
    readonly current?: RemoteNodeRecord;
    readonly revision: bigint;
  },
): RemoteNodeRecord => {
  const { current, now, request, revision } = check;
  const kept = current?.state === "removed" ? undefined : current;
  return {
    createdAt: kept?.createdAt ?? now,
    executors: plan.executors,
    host: request.parameters.host,
    ...(kept?.installedAt === undefined
      ? {}
      : { installedAt: kept.installedAt }),
    launcherPath: plan.launcherPath,
    maiaVersion: plan.maiaVersion,
    name: request.parameters.name,
    profile: plan.profile,
    releaseId: plan.releaseId,
    revision: revision.toString(),
    root: plan.root,
    schemaVersion: REMOTE_NODE_SCHEMA_VERSION,
    state: "installing",
    unitName: plan.unitName,
    updatedAt: now,
  };
};

/** The plan a preview stored, when the confirmation's digest still covers it. */
const confirmedPlan = (
  check: InstallCheck,
  preview: PreviewRow,
): RemoteNodeInstallPlan => {
  const { inputDigest, planDigest, ...parameters } = check.request.parameters;
  const digest = installInputDigest({
    actorId: check.actorId,
    expectedRevision: preview.expectedRevision,
    parameters,
    planDigest,
  });
  if (digest !== inputDigest) throw staleConfirmation();
  return remoteNodeInstallPlanSchema.parse(decodeJson(preview.planJson));
};

const confirmInstall = (database: DatabaseSync, check: InstallCheck) => {
  const replay = findPersistedCommand(
    database,
    confirmCommandIdentity(check.actorId, check.request),
  );
  if (replay !== undefined) return confirmedResult(database, check, replay);
  const preview = requirePreview(database, check);
  const plan = confirmedPlan(check, preview);
  const { host, name } = check.request.parameters;
  const current = requireInstallable(database, planTarget(host, name, plan));
  const { expectedRevision } = preview;
  if (revisionOf(current) !== expectedRevision)
    throw conflict(`${name} changed since its preview; preview it again.`);
  const record = installingRecord(plan, {
    ...check,
    ...(current === undefined ? {} : { current }),
    revision: expectedRevision + 1n,
  });
  const persisted = commitConfirmed(
    database,
    { ...check, expectedRevision },
    record,
  );
  return confirmedResult(database, check, persisted);
};

const requireRemovable = (
  database: DatabaseSync,
  parameters: RemovePreviewRequest["parameters"],
): RemoteNodeRecord => {
  const { expectedRevision, name } = parameters;
  const current = readRecord(database, name);
  if (current === undefined || current.state === "removed")
    throw makeNodeRuntimeError(
      "resource_not_found",
      `No remote Node is registered as ${name}.`,
    );
  requireIdle(current);
  if (current.revision !== expectedRevision)
    throw conflict(
      `${name} is at revision ${current.revision}, not ${expectedRevision}.`,
    );
  return current;
};

const confirmRemove = (
  database: DatabaseSync,
  check: ProofCheck & { readonly request: RemoveConfirmRequest },
) => {
  const replay = findPersistedCommand(
    database,
    confirmCommandIdentity(check.actorId, check.request),
  );
  if (replay !== undefined) return confirmedResult(database, check, replay);
  requirePreview(database, check);
  const { inputDigest, ...parameters } = check.request.parameters;
  if (removeInputDigest({ actorId: check.actorId, parameters }) !== inputDigest)
    throw staleConfirmation();
  const { error: _error, ...current } = requireRemovable(database, parameters);
  const expectedRevision = BigInt(current.revision);
  const persisted = commitConfirmed(
    database,
    { ...check, expectedRevision },
    {
      ...current,
      revision: (expectedRevision + 1n).toString(),
      // The registry forgets a registered Node; nothing runs on its host.
      state: current.origin === "registered" ? "removed" : "removing",
      updatedAt: check.now,
    },
  );
  return confirmedResult(database, check, persisted);
};

type RegisterConfirmCheck = ProofCheck & {
  readonly request: RegisterConfirmRequest;
};

const registeredRecord = (
  plan: RemoteNodeRegisterPlan,
  input: { readonly name: string; readonly now: string; revision: bigint },
): RemoteNodeRecord => ({
  createdAt: input.now,
  executors: [],
  host: plan.host,
  launcherPath: plan.launcherPath,
  maiaVersion: plan.maiaVersion,
  name: input.name,
  origin: "registered",
  profile: plan.profile,
  revision: input.revision.toString(),
  schemaVersion: REMOTE_NODE_SCHEMA_VERSION,
  state: "ready",
  updatedAt: input.now,
});

/** The plan a register preview stored, when the confirmation's digest still covers it. */
const previewedPlan = (database: DatabaseSync, check: RegisterConfirmCheck) => {
  const { expectedRevision, planJson } = requirePreview(database, check);
  const { inputDigest, planDigest, ...parameters } = check.request.parameters;
  const digest = registerInputDigest({
    actorId: check.actorId,
    expectedRevision,
    parameters,
    planDigest,
  });
  if (digest !== inputDigest) throw staleConfirmation();
  const plan = remoteNodeRegisterPlanSchema.parse(decodeJson(planJson));
  return { expectedRevision, plan };
};

/**
 * The plan digest covers the Node's instance, so a Node that restarted, or
 * another Node behind the launcher, refuses.
 */
const requireSameNode = (
  observed: RemoteNodeRegisterPlan,
  plan: RemoteNodeRegisterPlan,
  planDigest: string,
): void => {
  if (registerPlanDigest(observed) !== planDigest)
    throw makeNodeRuntimeError(
      "node_changed",
      `The Node behind ${plan.host}:${plan.launcherPath} changed since the preview (it restarted, or another Node answers there); preview it again.`,
    );
};

/** Records a running Node as `ready`, or a retry's prior result. */
const confirmRegister = (
  database: DatabaseSync,
  check: RegisterConfirmCheck & {
    /** What the Node greets with now, read again for the confirmation. */
    readonly observed: RemoteNodeRegisterPlan;
  },
) => {
  const { actorId, now, observed, request } = check;
  const replay = findPersistedCommand(
    database,
    confirmCommandIdentity(actorId, request),
  );
  if (replay !== undefined) return confirmedResult(database, check, replay);
  const { expectedRevision, plan } = previewedPlan(database, check);
  const { name, planDigest } = request.parameters;
  requireSameNode(observed, plan, planDigest);
  const current = requireRegistrable(database, { ...plan, name });
  if (revisionOf(current) !== expectedRevision)
    throw conflict(`${name} changed since its preview; preview it again.`);
  const revision = expectedRevision + 1n;
  const record = registeredRecord(plan, { name, now, revision });
  const persisted = commitConfirmed(
    database,
    { ...check, expectedRevision },
    record,
  );
  return confirmedResult(database, check, persisted);
};

type RegisterPreviewInput = {
  readonly actorId: string;
  readonly commandId: string;
  readonly inputDigestFor: (expectedRevision: bigint) => string;
  readonly name: string;
  readonly plan: RemoteNodeRegisterPlan;
};

const issueRegisterPreview = (
  database: DatabaseSync,
  input: RegisterPreviewInput & { readonly now: string },
): Issued => {
  const { inputDigestFor, name, plan } = input;
  const expectedRevision = revisionOf(
    requireRegistrable(database, { ...plan, name }),
  );
  return insertPreview(database, {
    ...input,
    expectedRevision,
    inputDigest: inputDigestFor(expectedRevision),
    method: "node.remote.register.confirm",
  });
};

/**
 * Before any ssh at confirmation: the prior result, so a retry reconciles
 * without reaching the host, or the plan whose launcher it greets again.
 */
const admitRegisterConfirm = (
  database: DatabaseSync,
  check: RegisterConfirmCheck,
): RegisterAdmission => {
  const replay = findPersistedCommand(
    database,
    confirmCommandIdentity(check.actorId, check.request),
  );
  return replay === undefined
    ? { plan: previewedPlan(database, check).plan }
    : { replay: confirmedResult(database, check, replay) };
};

/** How a job ends: the record's next state and what changed with it. */
export type JobOutcome = {
  readonly patch: Partial<
    Pick<
      RemoteNodeRecord,
      | "error"
      | "executors"
      | "installedAt"
      | "maiaVersion"
      | "releaseId"
      | "remaining"
    >
  >;
  readonly state: "install_failed" | "ready" | "remove_failed" | "removed";
};

type JobEnd = {
  readonly commandId: string;
  readonly name: string;
  readonly outcome: JobOutcome;
};

/** The record a job's end leaves, while the job's own command still owns it. */
const endedRecord = (
  database: DatabaseSync,
  end: JobEnd & { readonly now: string },
): RemoteNodeRecord | undefined => {
  const row = readRow(database, end.name);
  if (row?.jobCommandId !== end.commandId) return undefined;
  const { error: _error, ...current } = recordFrom(row.recordJson);
  if (!BUSY_STATES.has(current.state)) return undefined;
  return {
    ...current,
    ...end.outcome.patch,
    revision: (BigInt(current.revision) + 1n).toString(),
    state: end.outcome.state,
    updatedAt: end.now,
  };
};

/**
 * Records a job's end as a follow-up event of the command that started it;
 * a later command's record stays unchanged.
 */
const finishJob = (
  database: DatabaseSync,
  end: JobEnd & { readonly now: string },
): void => {
  const next = endedRecord(database, end);
  if (next === undefined) return;
  appendFollowUpEventWithMutation({
    database,
    event: {
      aggregateId: end.name,
      aggregateType: REMOTE_NODE_AGGREGATE_TYPE,
      commandId: end.commandId,
      eventPayloadJson: JSON.stringify({ state: next.state }),
      eventType: `remote_node.${next.state}`,
      expectedRevision: BigInt(next.revision) - 1n,
    },
    mutate: () => {
      writeRecord(database, next, end.commandId);
    },
    recordedAt: end.now,
  });
};

const busyRow = Schema.decodeUnknownSync(
  Schema.Struct({
    jobCommandId: Schema.String,
    name: Schema.String,
    state: Schema.String,
  }),
);

const interruptedOutcome = (installing: boolean): JobOutcome => ({
  patch: {
    error: {
      code: "interrupted",
      message: installing
        ? "This Node stopped during the install; run maia node install again (the remote install resumes safely)."
        : "This Node stopped during the removal; run maia node remove again.",
    },
  },
  state: installing ? "install_failed" : "remove_failed",
});

/** A job this process no longer runs (the Node restarted) ends as failed, never as done. */
const interruptJobs = (database: DatabaseSync, now: string): void => {
  database
    .prepare(
      "SELECT name, job_command_id AS jobCommandId, state FROM remote_nodes WHERE state IN ('installing', 'removing')",
    )
    .all()
    .map((row) => busyRow(row))
    .forEach((row) => {
      finishJob(database, {
        commandId: row.jobCommandId,
        name: row.name,
        now,
        outcome: interruptedOutcome(row.state === "installing"),
      });
    });
};

type ConfirmResult = ReturnType<typeof confirmedResult>;

/** What a register confirmation does before ssh: replay, or greet this plan. */
type RegisterAdmission =
  | { readonly plan: RemoteNodeRegisterPlan }
  | { readonly replay: ConfirmResult };

type InstallPreviewInput = {
  readonly actorId: string;
  readonly commandId: string;
  readonly host: string;
  readonly inputDigestFor: (expectedRevision: bigint) => string;
  readonly name: string;
  readonly plan: RemoteNodeInstallPlan;
};

/** The remote Node registry over the Node database, serialized with every write. */
export type RemoteNodeStore = {
  /** Before any ssh: refuses a name or launcher a register cannot take. */
  readonly admitRegister: (
    parameters: RegisterInput,
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly admitRegisterConfirm: (input: {
    readonly actorId: string;
    readonly request: RegisterConfirmRequest;
  }) => Effect.Effect<RegisterAdmission, NodeRuntimeError>;
  readonly confirmInstall: (input: {
    readonly actorId: string;
    readonly request: InstallConfirmRequest;
  }) => Effect.Effect<ConfirmResult, NodeRuntimeError>;
  readonly confirmRegister: (input: {
    readonly actorId: string;
    readonly observed: RemoteNodeRegisterPlan;
    readonly request: RegisterConfirmRequest;
  }) => Effect.Effect<ConfirmResult, NodeRuntimeError>;
  readonly confirmRemove: (input: {
    readonly actorId: string;
    readonly request: RemoveConfirmRequest;
  }) => Effect.Effect<ConfirmResult, NodeRuntimeError>;
  readonly finishJob: (end: JobEnd) => Effect.Effect<void, NodeRuntimeError>;
  readonly interruptJobs: Effect.Effect<void, NodeRuntimeError>;
  readonly issueInstallPreview: (
    input: InstallPreviewInput,
  ) => Effect.Effect<Issued, NodeRuntimeError>;
  readonly issueRegisterPreview: (
    input: RegisterPreviewInput,
  ) => Effect.Effect<Issued, NodeRuntimeError>;
  readonly issueRemovePreview: (input: {
    readonly actorId: string;
    readonly request: RemovePreviewRequest;
  }) => Effect.Effect<
    { readonly issued: Issued; readonly node: RemoteNodeRecord },
    NodeRuntimeError
  >;
  readonly list: (
    includeRemoved: boolean,
  ) => Effect.Effect<readonly RemoteNodeRecord[], NodeRuntimeError>;
  readonly read: (
    name: string,
  ) => Effect.Effect<RemoteNodeRecord | undefined, NodeRuntimeError>;
};

const issueInstallPreview = (
  database: DatabaseSync,
  input: InstallPreviewInput & { readonly now: string },
): Issued => {
  const { host, inputDigestFor, name, plan } = input;
  const expectedRevision = revisionOf(
    requireInstallable(database, planTarget(host, name, plan)),
  );
  return insertPreview(database, {
    ...input,
    expectedRevision,
    inputDigest: inputDigestFor(expectedRevision),
    method: "node.remote.install.confirm",
  });
};

const issueRemovePreview = (
  database: DatabaseSync,
  input: {
    readonly actorId: string;
    readonly now: string;
    readonly request: RemovePreviewRequest;
  },
) => {
  const { parameters } = input.request;
  const node = requireRemovable(database, parameters);
  if (node.origin === "registered" && parameters.purge)
    throw conflict(
      `${node.name} is registered, not installed: Maia holds no install state there to purge. Remove it without --purge.`,
    );
  const issued = insertPreview(database, {
    actorId: input.actorId,
    commandId: parameters.commandId,
    expectedRevision: BigInt(node.revision),
    inputDigest: removeInputDigest({ actorId: input.actorId, parameters }),
    method: "node.remote.remove.confirm",
    name: node.name,
    now: input.now,
  });
  return { issued, node };
};

type StoreWrite = <TValue>(
  operation: (now: string) => TValue,
) => Effect.Effect<TValue, NodeRuntimeError>;

/** Reads at the store clock's now, without the write lock. */
const readNow = <TValue>(operation: (now: string) => TValue) =>
  Effect.flatMap(DateTime.now, (now) =>
    wrapStoreRead(() => operation(DateTime.formatIso(now))),
  );

/** The store's operations for a running Node it registers. */
const registerOperations = (
  database: DatabaseSync,
  write: StoreWrite,
): Pick<
  RemoteNodeStore,
  | "admitRegister"
  | "admitRegisterConfirm"
  | "confirmRegister"
  | "issueRegisterPreview"
> => ({
  admitRegister: (parameters) =>
    wrapStoreRead(() => {
      requireRegistrable(database, parameters);
    }),
  admitRegisterConfirm: (admit) =>
    readNow((now) => admitRegisterConfirm(database, { ...admit, now })),
  confirmRegister: (confirm) =>
    write((now) => confirmRegister(database, { ...confirm, now })),
  issueRegisterPreview: (preview) =>
    write((now) => issueRegisterPreview(database, { ...preview, now })),
});

export const makeRemoteNodeStore = (input: {
  readonly database: DatabaseSync;
  readonly semaphore: Semaphore.Semaphore;
}): RemoteNodeStore => {
  const { database, semaphore } = input;
  const write: StoreWrite = (operation) =>
    wrapStoreWrite(semaphore, Effect.void, operation);
  return {
    ...registerOperations(database, write),
    confirmInstall: (confirm) =>
      write((now) => confirmInstall(database, { ...confirm, now })),
    confirmRemove: (confirm) =>
      write((now) => confirmRemove(database, { ...confirm, now })),
    finishJob: (end) =>
      write((now) => {
        finishJob(database, { ...end, now });
      }),
    interruptJobs: write((now) => {
      interruptJobs(database, now);
    }),
    issueInstallPreview: (preview) =>
      write((now) => issueInstallPreview(database, { ...preview, now })),
    issueRemovePreview: (preview) =>
      write((now) => issueRemovePreview(database, { ...preview, now })),
    list: (includeRemoved) =>
      wrapStoreRead(() => listRecords(database, includeRemoved)),
    read: (name) => wrapStoreRead(() => readRecord(database, name)),
  };
};
