import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  PR_CHECK_RERUN_AGGREGATE_TYPE,
  type PrChecksRerunConfirmParameters,
  type PrChecksRerunConfirmResult,
  prChecksRerunConfirmResultSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../../command-receipt/storage/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  commitCommand,
  findPersistedCommand,
  getAggregateRevision,
  type PersistedCommandResult,
} from "../../storage/journal/index.js";

const METHOD = "pr.checks.rerun.confirm";

/** What a confirmed rerun did: the head it read and the runs the code host accepted. */
export type RerunDone = {
  readonly headSha: string;
  readonly linkId: string;
  readonly rerun: readonly number[];
};

/** One stream per link and head commit; its revision counts that head's reruns. */
export const rerunStreamId = (linkId: string, headSha: string): string =>
  `prrerun_${createHash("sha256").update(`${linkId}\n${headSha}`).digest("hex").slice(0, 40)}`;

/** The reruns a head of a link has taken. */
export const rerunCount = (
  database: DatabaseSync,
  head: { readonly headSha: string; readonly linkId: string },
): number =>
  Number(
    getAggregateRevision(database, {
      aggregateId: rerunStreamId(head.linkId, head.headSha),
      aggregateType: PR_CHECK_RERUN_AGGREGATE_TYPE,
    }) ?? "0",
  );

/** A retry is the same confirmation: the same actor, command, link and preview digest. */
const identityOf = (
  actorId: string,
  parameters: PrChecksRerunConfirmParameters,
) => ({
  actorId,
  commandId: parameters.commandId,
  method: METHOD,
  requestDigest: createHash("sha256")
    .update(
      JSON.stringify([
        "maia.github/checks-rerun/v1",
        actorId,
        METHOD,
        [parameters.commandId, parameters.linkId, parameters.inputDigest],
      ]),
    )
    .digest("hex"),
});

const doneSchema = Schema.Struct({
  headSha: Schema.String,
  linkId: Schema.String,
  rerun: Schema.Array(Schema.Number),
});
const decodeDone = Schema.decodeUnknownSync(Schema.fromJsonString(doneSchema));

const resultOf = (
  parameters: PrChecksRerunConfirmParameters,
  persisted: PersistedCommandResult,
): PrChecksRerunConfirmResult => {
  if (persisted.method !== METHOD)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The command identifier was already used for another request.",
    );
  return prChecksRerunConfirmResultSchema.parse({
    ...decodeDone(persisted.resultJson),
    actorId: persisted.actorId,
    commandId: parameters.commandId,
    delivery: persisted.duplicate ? "duplicate" : "new",
    inputDigest: parameters.inputDigest,
    method: METHOD,
    receipt: commandReceiptFromPersisted(parameters.commandId, persisted),
  });
};

/** The first result of a confirmation whose command id ran already; none for a new one. */
export const replayRerun = (
  database: DatabaseSync,
  actorId: string,
  parameters: PrChecksRerunConfirmParameters,
): PrChecksRerunConfirmResult | undefined => {
  const existing = findPersistedCommand(
    database,
    identityOf(actorId, parameters),
  );
  return existing === undefined ? undefined : resultOf(parameters, existing);
};

type RerunRecord = {
  readonly actorId: string;
  readonly done: RerunDone;
  readonly now: string;
  readonly parameters: PrChecksRerunConfirmParameters;
};

/**
 * Journals a rerun the code host accepted, with its receipt and a
 * `pr.checks.rerun` event on the head's stream: ids alone, never a log.
 */
export const recordRerun = (
  database: DatabaseSync,
  { actorId, done, now, parameters }: RerunRecord,
): PrChecksRerunConfirmResult => {
  const aggregateId = rerunStreamId(done.linkId, done.headSha);
  const json = JSON.stringify(done);
  return resultOf(
    parameters,
    commitCommand(
      database,
      {
        ...identityOf(actorId, parameters),
        aggregateId,
        aggregateType: PR_CHECK_RERUN_AGGREGATE_TYPE,
        eventPayloadJson: json,
        eventType: "pr.checks.rerun",
        expectedRevision: BigInt(rerunCount(database, done)),
        resultJson: json,
        targetId: aggregateId,
        targetType: PR_CHECK_RERUN_AGGREGATE_TYPE,
      },
      now,
    ),
  );
};
