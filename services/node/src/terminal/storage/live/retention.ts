import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  MAX_TERMINAL_DURABLE_SCROLLBACK_BYTES_GLOBAL,
  MAX_TERMINAL_OUTPUT_CHUNK_BYTES,
  MAX_TERMINAL_SCROLLBACK_BYTES,
  MAX_TERMINAL_SCROLLBACK_LINES,
  TERMINAL_HISTORY_RETENTION_MS,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import { advanceLiveTerminalSqliteInteger } from "../record/index.js";

const MAX_TERMINAL_DURABLE_EVENTS = 50_000;
const MAX_PRUNED_CHUNKS_PER_APPEND = MAX_TERMINAL_OUTPUT_CHUNK_BYTES;

type LiveRetentionPolicy = {
  readonly globalBytes: number;
  readonly historyRetentionMs: number;
  readonly maximumChunks: number;
  readonly maximumEvents: number;
  readonly terminalBytes: number;
  readonly terminalLines: number;
};

const productionPolicy: LiveRetentionPolicy = {
  globalBytes: MAX_TERMINAL_DURABLE_SCROLLBACK_BYTES_GLOBAL,
  historyRetentionMs: TERMINAL_HISTORY_RETENTION_MS,
  maximumChunks: MAX_TERMINAL_DURABLE_EVENTS,
  maximumEvents: MAX_TERMINAL_DURABLE_EVENTS,
  terminalBytes: MAX_TERMINAL_SCROLLBACK_BYTES,
  terminalLines: MAX_TERMINAL_SCROLLBACK_LINES,
};

type ChunkRow = {
  readonly byteLength: number;
  readonly chunkCursor: string;
  readonly lineCount: number;
  readonly terminalId: string;
};

const chunkRowSchema = Schema.Struct({
  byteLength: Schema.Number,
  chunkCursor: Schema.String,
  lineCount: Schema.Number,
  terminalId: Schema.String,
});
const decodeChunkRow = Schema.decodeUnknownSync(chunkRowSchema);

type SessionRetentionRow = {
  readonly chunkHead: string;
  readonly eventHead: string;
  readonly generation: number;
  readonly retainedBytes: number;
  readonly retainedLines: number;
};

export type AppendLiveTerminalOutputInput = {
  readonly content: Uint8Array;
  readonly contentDigest: string;
  readonly generation: number;
  readonly lineCount: number;
  readonly recordedAt: string;
  readonly terminalId: string;
};

export type AppendLiveTerminalOutputResult = {
  readonly chunkCursor: bigint;
  readonly eventCursor: bigint;
  readonly gapTerminalIds: readonly string[];
  readonly prunedBytes: number;
  readonly prunedChunks: number;
};

const validatePolicy = (policy: LiveRetentionPolicy): LiveRetentionPolicy => {
  const values = Object.values(policy);
  if (
    values.some((value) => !Number.isSafeInteger(value) || value < 1) ||
    policy.maximumEvents < 2 ||
    policy.globalBytes > productionPolicy.globalBytes ||
    policy.historyRetentionMs > productionPolicy.historyRetentionMs ||
    policy.maximumChunks > productionPolicy.maximumChunks ||
    policy.maximumEvents > productionPolicy.maximumEvents ||
    policy.terminalBytes > productionPolicy.terminalBytes ||
    policy.terminalLines > productionPolicy.terminalLines
  ) {
    throw makeNodeRuntimeError(
      "frame_invalid",
      "The live Terminal retention policy is invalid.",
    );
  }
  return policy;
};

const readSessionRetention = (
  database: DatabaseSync,
  terminalId: string,
): SessionRetentionRow => {
  const row = database
    .prepare(
      `SELECT generation, CAST(event_head AS TEXT) AS eventHead,
        CAST(chunk_head AS TEXT) AS chunkHead,
        retained_bytes AS retainedBytes, retained_lines AS retainedLines
       FROM terminal_live_sessions WHERE terminal_id = ?`,
    )
    .get(terminalId) as SessionRetentionRow | undefined;
  if (row === undefined) {
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The live Terminal was not found.",
    );
  }
  return row;
};

const readGlobalBytes = (database: DatabaseSync): number =>
  (
    database
      .prepare(
        `SELECT COALESCE(SUM(retained_bytes), 0) AS retainedBytes
         FROM terminal_live_sessions`,
      )
      .get() as { readonly retainedBytes: number }
  ).retainedBytes;

const readChunkRows = (
  database: DatabaseSync,
  input: { readonly terminalId?: string },
): readonly ChunkRow[] =>
  database
    .prepare(
      `SELECT terminal_id AS terminalId,
        CAST(chunk_cursor AS TEXT) AS chunkCursor,
        byte_length AS byteLength, line_count AS lineCount
       FROM terminal_live_chunks
       ${input.terminalId === undefined ? "" : "WHERE terminal_id = ?"}
       ORDER BY recorded_at, terminal_id, chunk_cursor
       LIMIT ${String(MAX_PRUNED_CHUNKS_PER_APPEND)}`,
    )
    .all(...(input.terminalId === undefined ? [] : [input.terminalId]))
    .map((row) => decodeChunkRow(row));

type TerminalPruningDeficit = {
  readonly byteDeficit: number;
  readonly chunkDeficit: number;
  readonly lineDeficit: number;
};

type TerminalPruningSelection = {
  bytes: number;
  lines: number;
  rows: ChunkRow[];
};

const terminalPruningComplete = (
  selection: TerminalPruningSelection,
  deficit: TerminalPruningDeficit,
): boolean =>
  selection.bytes >= deficit.byteDeficit &&
  selection.lines >= deficit.lineDeficit &&
  selection.rows.length >= deficit.chunkDeficit;

const chooseTerminalPruning = (
  rows: readonly ChunkRow[],
  input: TerminalPruningDeficit,
): readonly ChunkRow[] => {
  const selected = rows.reduce(
    (selection, row) => {
      if (terminalPruningComplete(selection, input)) return selection;
      selection.rows.push(row);
      selection.bytes += row.byteLength;
      selection.lines += row.lineCount;
      return selection;
    },
    { bytes: 0, lines: 0, rows: [] as ChunkRow[] },
  );
  if (!terminalPruningComplete(selected, input)) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The live Terminal retention counters do not match stored chunks.",
    );
  }
  return selected.rows;
};

const chooseGlobalPruning = (
  rows: readonly ChunkRow[],
  byteDeficit: number,
): readonly ChunkRow[] => {
  const selected = rows.reduce(
    (selection, row) => {
      if (selection.bytes >= byteDeficit) return selection;
      selection.rows.push(row);
      selection.bytes += row.byteLength;
      return selection;
    },
    { bytes: 0, rows: [] as ChunkRow[] },
  );
  if (selected.bytes < byteDeficit) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The global live Terminal retention counter is invalid.",
    );
  }
  return selected.rows;
};

const chunkKey = (row: ChunkRow): string =>
  `${row.terminalId}\u0000${row.chunkCursor}`;

const deleteChunks = (
  database: DatabaseSync,
  rows: readonly ChunkRow[],
): { readonly bytes: number; readonly terminalIds: ReadonlySet<string> } => {
  const remove = database.prepare(
    `DELETE FROM terminal_live_chunks
     WHERE terminal_id = ? AND chunk_cursor = ?`,
  );
  const deleted = rows.reduce(
    (result, row) => {
      remove.run(row.terminalId, BigInt(row.chunkCursor));
      result.terminalIds.add(row.terminalId);
      result.bytes += row.byteLength;
      return result;
    },
    { bytes: 0, terminalIds: new Set<string>() },
  );
  return deleted;
};

const pruneTerminalChunks = (
  database: DatabaseSync,
  input: AppendLiveTerminalOutputInput,
  policy: LiveRetentionPolicy,
): readonly ChunkRow[] => {
  const session = readSessionRetention(database, input.terminalId);
  const byteDeficit = Math.max(
    0,
    session.retainedBytes + input.content.byteLength - policy.terminalBytes,
  );
  const lineDeficit = Math.max(
    0,
    session.retainedLines + input.lineCount - policy.terminalLines,
  );
  const count = (
    database
      .prepare(
        `SELECT COUNT(*) AS count FROM terminal_live_chunks
         WHERE terminal_id = ?`,
      )
      .get(input.terminalId) as { readonly count: number }
  ).count;
  const chunkDeficit = Math.max(0, count + 1 - policy.maximumChunks);
  if (byteDeficit === 0 && lineDeficit === 0 && chunkDeficit === 0) return [];
  return chooseTerminalPruning(
    readChunkRows(database, { terminalId: input.terminalId }),
    { byteDeficit, chunkDeficit, lineDeficit },
  );
};

const pruneGlobalChunks = (
  database: DatabaseSync,
  input: {
    readonly alreadySelected: readonly ChunkRow[];
    readonly incomingBytes: number;
    readonly policy: LiveRetentionPolicy;
  },
): readonly ChunkRow[] => {
  const { alreadySelected, incomingBytes, policy } = input;
  const selectedKeys = new Set(alreadySelected.map(chunkKey));
  const selectedBytes = alreadySelected.reduce(
    (total, row) => total + row.byteLength,
    0,
  );
  const deficit = Math.max(
    0,
    readGlobalBytes(database) -
      selectedBytes +
      incomingBytes -
      policy.globalBytes,
  );
  if (deficit === 0) return [];
  return chooseGlobalPruning(
    readChunkRows(database, {}).filter(
      (row) => !selectedKeys.has(chunkKey(row)),
    ),
    deficit,
  );
};

type EventSlotInput = {
  readonly maximumEvents: number;
  readonly requiredSlots: number;
  readonly terminalId: string;
};

const pruneEventsForInsert = (
  database: DatabaseSync,
  input: EventSlotInput,
): boolean => {
  const count = (
    database
      .prepare(
        `SELECT COUNT(*) AS count FROM terminal_live_events
         WHERE terminal_id = ?`,
      )
      .get(input.terminalId) as { readonly count: number }
  ).count;
  const removeCount = Math.max(
    0,
    count + input.requiredSlots - input.maximumEvents,
  );
  if (removeCount === 0) return false;
  database
    .prepare(
      `DELETE FROM terminal_live_events
       WHERE terminal_id = ? AND event_cursor IN (
         SELECT event_cursor FROM terminal_live_events
         WHERE terminal_id = ? ORDER BY event_cursor LIMIT ?
       )`,
    )
    .run(input.terminalId, input.terminalId, removeCount);
  return true;
};

const reserveEventSlots = (
  database: DatabaseSync,
  input: EventSlotInput & { readonly gapAlreadyRequired: boolean },
): boolean => {
  const count = (
    database
      .prepare(
        `SELECT COUNT(*) AS count FROM terminal_live_events
         WHERE terminal_id = ?`,
      )
      .get(input.terminalId) as { readonly count: number }
  ).count;
  const retentionGapRequired =
    count + input.requiredSlots > input.maximumEvents;
  pruneEventsForInsert(database, {
    maximumEvents: input.maximumEvents,
    requiredSlots:
      input.requiredSlots +
      (retentionGapRequired && !input.gapAlreadyRequired ? 1 : 0),
    terminalId: input.terminalId,
  });
  return retentionGapRequired;
};

const pruneSourceEventsForOutput = (
  database: DatabaseSync,
  terminalId: string,
  maximumEvents: number,
): boolean => {
  const count = (
    database
      .prepare(
        `SELECT COUNT(*) AS count FROM terminal_live_events
         WHERE terminal_id = ?`,
      )
      .get(terminalId) as { readonly count: number }
  ).count;
  if (count + 1 <= maximumEvents) return false;
  pruneEventsForInsert(database, {
    maximumEvents,
    requiredSlots: 2,
    terminalId,
  });
  return true;
};

const readOldestEventCursor = (
  database: DatabaseSync,
  terminalId: string,
  fallback: bigint,
): bigint => {
  const oldest = database
    .prepare(
      `SELECT CAST(MIN(event_cursor) AS TEXT) AS oldest FROM terminal_live_events
       WHERE terminal_id = ?`,
    )
    .get(terminalId) as { readonly oldest: null | string };
  return oldest.oldest === null ? fallback : BigInt(oldest.oldest);
};

const insertGap = (
  database: DatabaseSync,
  terminalId: string,
  recordedAt: string,
): bigint => {
  const session = readSessionRetention(database, terminalId);
  const cursor = advanceLiveTerminalSqliteInteger(session.eventHead);
  const oldestAvailableCursor = readOldestEventCursor(
    database,
    terminalId,
    cursor,
  );
  const metadata = JSON.stringify({
    headCursor: String(cursor),
    oldestAvailableCursor: String(oldestAvailableCursor),
    reason: "cursor_expired",
    recovery: "resync-required",
  });
  database
    .prepare(
      `INSERT INTO terminal_live_events(
        terminal_id, event_cursor, generation, event_type, metadata_json,
        recorded_at
      ) VALUES (?, ?, ?, 'gap', ?, ?)`,
    )
    .run(terminalId, cursor, session.generation, metadata, recordedAt);
  return cursor;
};

type PrunedOutput = {
  readonly bytes: number;
  readonly chunks: number;
  readonly terminalIds: Set<string>;
};

const pruneOutputChunks = (
  database: DatabaseSync,
  input: AppendLiveTerminalOutputInput,
  policy: LiveRetentionPolicy,
): PrunedOutput => {
  const terminalRows = pruneTerminalChunks(database, input, policy);
  const selectedKeys = new Set(terminalRows.map(chunkKey));
  const globalRows = pruneGlobalChunks(database, {
    alreadySelected: terminalRows,
    incomingBytes: input.content.byteLength,
    policy,
  });
  const uniqueRows = [
    ...terminalRows,
    ...globalRows.filter((row) => !selectedKeys.has(chunkKey(row))),
  ];
  const pruned = deleteChunks(database, uniqueRows);
  return {
    bytes: pruned.bytes,
    chunks: uniqueRows.length,
    terminalIds: new Set(pruned.terminalIds),
  };
};

const insertPruningGaps = (
  database: DatabaseSync,
  input: {
    readonly output: AppendLiveTerminalOutputInput;
    readonly policy: LiveRetentionPolicy;
    readonly terminalIds: Set<string>;
  },
): Set<string> => {
  const { output, policy, terminalIds } = input;
  terminalIds.forEach((terminalId) => {
    pruneEventsForInsert(database, {
      maximumEvents: policy.maximumEvents,
      requiredSlots: terminalId === output.terminalId ? 2 : 1,
      terminalId,
    });
    insertGap(database, terminalId, output.recordedAt);
  });
  const sourceNeedsGap =
    terminalIds.has(output.terminalId) ||
    pruneSourceEventsForOutput(
      database,
      output.terminalId,
      policy.maximumEvents,
    );
  if (sourceNeedsGap && !terminalIds.has(output.terminalId)) {
    insertGap(database, output.terminalId, output.recordedAt);
    terminalIds.add(output.terminalId);
  }
  return terminalIds;
};

const insertOutputChunk = (
  database: DatabaseSync,
  input: AppendLiveTerminalOutputInput,
): bigint => {
  const current = readSessionRetention(database, input.terminalId);
  const chunkCursor = advanceLiveTerminalSqliteInteger(current.chunkHead);
  database
    .prepare(
      `INSERT INTO terminal_live_chunks(
        terminal_id, chunk_cursor, generation, content, byte_length,
        line_count, content_digest, recorded_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.terminalId,
      chunkCursor,
      input.generation,
      Buffer.from(input.content),
      input.content.byteLength,
      input.lineCount,
      input.contentDigest,
      input.recordedAt,
    );
  return chunkCursor;
};

const insertOutputEvent = (
  database: DatabaseSync,
  input: AppendLiveTerminalOutputInput & { readonly chunkCursor: bigint },
): bigint => {
  const beforeOutput = readSessionRetention(database, input.terminalId);
  const eventCursor = advanceLiveTerminalSqliteInteger(beforeOutput.eventHead);
  database
    .prepare(
      `INSERT INTO terminal_live_events(
        terminal_id, event_cursor, generation, event_type, chunk_cursor,
        metadata_json, recorded_at
      ) VALUES (?, ?, ?, 'output', ?, ?, ?)`,
    )
    .run(
      input.terminalId,
      eventCursor,
      input.generation,
      input.chunkCursor,
      JSON.stringify({
        byteLength: input.content.byteLength,
        chunkCursor: String(input.chunkCursor),
        lineCount: input.lineCount,
        sha256: input.contentDigest,
      }),
      input.recordedAt,
    );
  return eventCursor;
};

const appendInTransaction = (
  database: DatabaseSync,
  input: AppendLiveTerminalOutputInput,
  policy: LiveRetentionPolicy,
): AppendLiveTerminalOutputResult => {
  const initial = readSessionRetention(database, input.terminalId);
  if (initial.generation !== input.generation) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The live Terminal output generation is stale.",
    );
  }
  const pruned = pruneOutputChunks(database, input, policy);
  const gapTerminalIds = insertPruningGaps(database, {
    output: input,
    policy,
    terminalIds: pruned.terminalIds,
  });
  const chunkCursor = insertOutputChunk(database, input);
  const eventCursor = insertOutputEvent(database, { ...input, chunkCursor });
  return {
    chunkCursor,
    eventCursor,
    gapTerminalIds: [...gapTerminalIds].toSorted(),
    prunedBytes: pruned.bytes,
    prunedChunks: pruned.chunks,
  };
};

const validateOutputInput = (input: AppendLiveTerminalOutputInput): void => {
  const content = Buffer.from(input.content);
  const measuredLineCount = content.reduce(
    (count, byte) => count + (byte === 10 ? 1 : 0),
    0,
  );
  const measuredDigest = createHash("sha256").update(content).digest("hex");
  if (
    input.content.byteLength < 1 ||
    input.content.byteLength > MAX_TERMINAL_OUTPUT_CHUNK_BYTES ||
    !Number.isSafeInteger(input.lineCount) ||
    input.lineCount < 0 ||
    input.lineCount > input.content.byteLength ||
    input.lineCount !== measuredLineCount ||
    input.contentDigest !== measuredDigest
  ) {
    throw makeNodeRuntimeError(
      "frame_invalid",
      "The live Terminal output chunk exceeds its bounds.",
    );
  }
};

export const appendLiveTerminalOutput = (
  database: DatabaseSync,
  input: AppendLiveTerminalOutputInput,
  policy: LiveRetentionPolicy = productionPolicy,
): AppendLiveTerminalOutputResult => {
  const admittedPolicy = validatePolicy(policy);
  validateOutputInput(input);
  database.exec("BEGIN IMMEDIATE");
  try {
    const result = appendInTransaction(database, input, admittedPolicy);
    database.exec("COMMIT");
    return result;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
};

export type CleanupLiveTerminalHistoryResult = {
  readonly chunksDeleted: number;
  readonly eventsDeleted: number;
  readonly terminalsCleaned: number;
};

const readExpiredTerminalIds = (
  database: DatabaseSync,
  cutoff: string,
): readonly string[] =>
  database
    .prepare(
      `SELECT terminal_id AS terminalId FROM terminal_live_sessions
       WHERE state IN ('exited', 'disconnected') AND updated_at <= ?
       ORDER BY updated_at, terminal_id`,
    )
    .all(cutoff)
    .map((row) => (row as { readonly terminalId: string }).terminalId);

const deleteTerminalHistory = (
  database: DatabaseSync,
  terminalId: string,
): { readonly chunksDeleted: number; readonly eventsDeleted: number } => {
  const eventsDeleted = (
    database
      .prepare(
        `SELECT COUNT(*) AS count FROM terminal_live_events
         WHERE terminal_id = ?`,
      )
      .get(terminalId) as { readonly count: number }
  ).count;
  const chunksDeleted = Number(
    database
      .prepare(`DELETE FROM terminal_live_chunks WHERE terminal_id = ?`)
      .run(terminalId).changes,
  );
  database
    .prepare(`DELETE FROM terminal_live_events WHERE terminal_id = ?`)
    .run(terminalId);
  return { chunksDeleted, eventsDeleted };
};

const cleanupHistoryInTransaction = (
  database: DatabaseSync,
  terminalIds: readonly string[],
): CleanupLiveTerminalHistoryResult => {
  const deleted = terminalIds.reduce(
    (total, terminalId) => {
      const current = deleteTerminalHistory(database, terminalId);
      total.chunksDeleted += current.chunksDeleted;
      total.eventsDeleted += current.eventsDeleted;
      return total;
    },
    { chunksDeleted: 0, eventsDeleted: 0 },
  );
  return { ...deleted, terminalsCleaned: terminalIds.length };
};

export const cleanupExpiredLiveTerminalHistory = (
  database: DatabaseSync,
  nowEpochMilliseconds: number,
  policy: LiveRetentionPolicy = productionPolicy,
): CleanupLiveTerminalHistoryResult => {
  const admittedPolicy = validatePolicy(policy);
  const cutoff = new Date(
    nowEpochMilliseconds - admittedPolicy.historyRetentionMs,
  ).toISOString();
  database.exec("BEGIN IMMEDIATE");
  try {
    const result = cleanupHistoryInTransaction(
      database,
      readExpiredTerminalIds(database, cutoff),
    );
    database.exec("COMMIT");
    return result;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
};

export const liveTerminalRetentionInternals = {
  insertGap,
  productionPolicy,
  pruneEventsForInsert,
  reserveEventSlots,
} as const;
