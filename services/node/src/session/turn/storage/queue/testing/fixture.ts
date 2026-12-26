import { listAggregateEvents } from "../../../../../events/index.js";
import { listSessionEvents } from "../../../../storage/index.js";
import { readSession } from "../../../../storage/record/index.js";
import { claimNextQueuedTurn, markTurnRunning } from "../../lifecycle/index.js";
import {
  checkTurnText,
  turnQueueEditRequestDigest,
  turnQueuePromoteRequestDigest,
  turnSendRequestDigest,
} from "../../record/index.js";
import {
  editQueuedTurn,
  promoteQueuedTurn,
  readTurnQueue,
  sendTurn,
} from "../index.js";

export const actorId = "actor_local_user";
export const sentAt = "2026-11-28T09:00:04.000Z";
export const changedAt = "2026-11-28T09:00:07.000Z";

type Named = { readonly id: string; readonly revision: string };

/** The database and Session one test works on; each test opens its own. */
type QueueWorld = {
  readonly database: Parameters<typeof readTurnQueue>[0];
  readonly sessionId: string;
};

/** Read on each call: every test opens a new database. */
type World = () => QueueWorld;

type SendOptions = {
  readonly commandId?: string;
  readonly delivery?: "now" | "queue";
  readonly expectedRevision?: string;
  readonly interruptRunning?: boolean;
};

const sendRequest = (
  { database, sessionId }: QueueWorld,
  text: string,
  options: SendOptions & { readonly commandId: string },
) => {
  const parameters = {
    commandId: options.commandId,
    ...(options.delivery === undefined ? {} : { delivery: options.delivery }),
    expectedRevision:
      options.expectedRevision ?? readSession(database, sessionId).revision,
    input: { text, type: "text" },
    sessionId,
  } as const;
  return {
    actorId,
    ...(options.interruptRunning === undefined
      ? {}
      : { interruptRunning: options.interruptRunning }),
    parameters,
    requestDigest: turnSendRequestDigest(parameters),
  };
};

const sendIn = (world: World) => {
  let commands = 0;
  return (text: string, options: SendOptions = {}) => {
    commands += 1;
    const current = world();
    const request = sendRequest(current, text, {
      ...options,
      commandId: options.commandId ?? `command_send_${String(commands)}`,
    });
    return sendTurn(current.database, request, sentAt);
  };
};

const runNextIn = (world: World) => (): string => {
  const { database, sessionId } = world();
  const claimed = claimNextQueuedTurn(
    database,
    sessionId,
    "2026-11-28T09:00:05.000Z",
  );
  if (claimed === undefined) throw new Error("no queued turn");
  markTurnRunning(
    database,
    { runtimeTurnId: `runtime_${claimed.id}`, turnId: claimed.id },
    "2026-11-28T09:00:06.000Z",
  );
  return claimed.id;
};

const promoteIn =
  (world: World) =>
  (
    turn: Named,
    commandId: string,
    place: { readonly interruptRunning?: boolean } = {},
  ) => {
    const parameters = {
      commandId,
      expectedRevision: turn.revision,
      turnId: turn.id,
    } as const;
    return promoteQueuedTurn(
      world().database,
      {
        actorId,
        ...place,
        parameters,
        requestDigest: turnQueuePromoteRequestDigest(parameters),
      },
      changedAt,
    );
  };

const editIn =
  (world: World) => (turn: Named, commandId: string, text: string) => {
    const checked = checkTurnText(undefined, undefined, text);
    if (typeof checked !== "string") throw checked;
    const parameters = {
      commandId,
      expectedRevision: turn.revision,
      input: { text: checked, type: "text" },
      turnId: turn.id,
    } as const;
    return editQueuedTurn(
      world().database,
      {
        actorId,
        parameters,
        requestDigest: turnQueueEditRequestDigest(parameters),
      },
      changedAt,
    );
  };

const queuedIn = (world: World) => (): readonly string[] => {
  const { database, sessionId } = world();
  return readTurnQueue(database, sessionId).queue.map(({ id }) => id);
};

const commandEventsIn =
  (world: World) =>
  (aggregateType: "turn-edit" | "turn-promote", commandId: string) =>
    listAggregateEvents(world().database, {
      afterAggregateSequence: "0",
      aggregateId: commandId,
      aggregateType,
      limit: 10,
    });

const sessionEventTypesIn = (world: World) => (): readonly string[] => {
  const { database, sessionId } = world();
  return listSessionEvents(database, {
    afterSessionCursor: "3",
    limit: 16,
    sessionId,
  }).items.map(({ eventType }) => eventType);
};

/** The sends, queue changes and reads the queue storage tests share. */
export const queueHelpers = (world: World) => ({
  commandEvents: commandEventsIn(world),
  edit: editIn(world),
  promote: promoteIn(world),
  queued: queuedIn(world),
  runNext: runNextIn(world),
  send: sendIn(world),
  sessionEventTypes: sessionEventTypesIn(world),
});
