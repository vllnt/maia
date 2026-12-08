import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import type {
  ConnectionExecutor,
  HarnessInstallConfirmParameters,
} from "@maiaos/protocol";

import {
  commitCommandInCurrentTransaction,
  findPersistedCommand,
  type PersistedCommandResult,
} from "../../storage/journal/index.js";
import { inImmediateTransaction } from "../../storage/transaction/index.js";

import type { ChangeKind, ChangeMode, ChangePlan } from "./plan.js";

/** The confirm method of each kind, which names its receipt. */
export const CHANGE_METHOD = {
  install: "harness.install.confirm",
  update: "harness.update.confirm",
} as const satisfies Record<ChangeKind, string>;

const EVENT_TYPE = {
  install: "harness.installed",
  update: "harness.updated",
} as const satisfies Record<ChangeKind, string>;

const AGGREGATE_TYPE = "harness";

const sha256 = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

/**
 * What a confirmation must find again: the actor, command and CLI, and the
 * exact plan the person saw, its npm command included. A new release,
 * another folder, a CLI that changed since or another mode makes another
 * plan, and the confirmation fails.
 */
export const changeDigest = (
  actorId: string,
  change: {
    readonly kind: ChangeKind;
    readonly parameters: {
      readonly commandId: string;
      readonly executor: ConnectionExecutor;
    };
  },
  plan: ChangePlan,
): string =>
  `sha256:${sha256([
    CHANGE_METHOD[change.kind],
    actorId,
    change.parameters.commandId,
    change.parameters.executor,
    plan.package,
    plan.version,
    plan.prefix,
    plan.from ?? "",
    plan.command,
  ])}`;

/** One confirmation: install or update, with the parameters the person sent. */
export type ChangeRequest = {
  readonly kind: ChangeKind;
  /** Set when the Node confirms on its own: its install runs no install script. */
  readonly mode?: ChangeMode;
  readonly parameters: HarnessInstallConfirmParameters;
};

const identityOf = (actorId: string, { kind, parameters }: ChangeRequest) => ({
  actorId,
  commandId: parameters.commandId,
  method: CHANGE_METHOD[kind],
  requestDigest: sha256([
    "maia.harness/change/v1",
    actorId,
    parameters.commandId,
    parameters.executor,
    parameters.inputDigest,
  ]),
});

/** The receipt a command id already holds, so a retry installs nothing again. */
export const replayChange = (
  database: DatabaseSync,
  actorId: string,
  change: ChangeRequest,
): PersistedCommandResult | undefined =>
  findPersistedCommand(database, identityOf(actorId, change));

export type ChangeCommit = {
  readonly actorId: string;
  readonly kind: ChangeKind;
  readonly parameters: HarnessInstallConfirmParameters;
  readonly recordedAt: string;
  /** What the receipt records: the installed binary and its approval. */
  readonly resultJson: string;
};

/** Records the receipt of an install or update that already ran. */
export const commitChange = (
  database: DatabaseSync,
  commit: ChangeCommit,
): PersistedCommandResult => {
  const { actorId, kind, parameters, recordedAt, resultJson } = commit;
  return inImmediateTransaction(database, () =>
    commitCommandInCurrentTransaction(
      database,
      {
        ...identityOf(actorId, { kind, parameters }),
        aggregateId: parameters.executor,
        aggregateType: AGGREGATE_TYPE,
        eventPayloadJson: resultJson,
        eventType: EVENT_TYPE[kind],
        resultJson,
        targetId: parameters.executor,
        targetType: AGGREGATE_TYPE,
      },
      recordedAt,
    ),
  );
};
