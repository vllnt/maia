import type { SessionStreamRecord } from "@maiaos/protocol";
import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import type { SessionStreamDatabaseOperations } from "../database-operations.js";
import { makeSessionStreamHub, type SessionStreamIngest } from "../hub.js";
import { listSessionStreamRecords } from "../storage.js";

import { makeStreamTestStore } from "./fixture.js";

export const SESSION = "session_stream";
export const message = (text: string) =>
  ({ kind: "message", role: "assistant", text }) as const;

type CountingStore = SessionStreamDatabaseOperations & {
  readonly commits: number[];
  failNext: number;
};

/** The real store; it counts commits and can refuse the next ones. */
const countingStore = (
  store: SessionStreamDatabaseOperations,
): CountingStore => {
  const counting: CountingStore = {
    ...store,
    appendSessionStreamRecords: (records) => {
      if (counting.failNext > 0) {
        counting.failNext -= 1;
        return Effect.fail<NodeRuntimeError>(
          makeNodeRuntimeError("storage_failed", "Injected store failure."),
        );
      }
      counting.commits.push(records.length);
      return store.appendSessionStreamRecords(records);
    },
    commits: [],
    failNext: 0,
  };
  return counting;
};

export const setup = (epoch = "instance_live") =>
  Effect.gen(function* () {
    const { database, store } = makeStreamTestStore([SESSION]);
    const counted = countingStore(store);
    const hub = yield* makeSessionStreamHub({ epoch, store: counted });
    return { counted, database, hub };
  });

export const stored = (
  database: Parameters<typeof listSessionStreamRecords>[0],
) =>
  listSessionStreamRecords(database, {
    afterSequence: 0,
    limit: 10_000,
    sessionId: SESSION,
    throughSequence: Number.MAX_SAFE_INTEGER,
  });

export const streamTurn = (
  ingest: SessionStreamIngest,
  deltas: readonly string[],
) => {
  ingest.turnStarted("turn_01");
  ingest.items.itemStarted({ item: message(""), key: "msg" });
  deltas.forEach((text) => {
    ingest.items.itemDelta({ key: "msg", text });
  });
};

export const types = (records: readonly SessionStreamRecord[]) =>
  records.map((record) => `${String(record.sequence)}:${record.type}`);
