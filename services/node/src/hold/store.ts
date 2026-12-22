import type { HoldListResult } from "@maiaos/protocol";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../command-receipt/storage/index.js";
import {
  findPersistedCommand,
  type PersistedCommandResult,
} from "../storage/journal/index.js";

import {
  commitPlace,
  commitRelease,
  placeIdentity,
  releaseIdentity,
} from "./confirm.js";
import {
  holdConflict,
  type HoldStoreContext,
  type PlaceConfirmRequest,
  previewHold,
  type ReleaseConfirmRequest,
} from "./preview.js";
import { HOLD_ROW_SELECT, holdFromRow, holdSequence } from "./record.js";
import {
  type HoldRequest,
  type HoldResult,
  parseHoldRequest,
  parseHoldResult,
} from "./request/index.js";

type ListRequest = Extract<HoldRequest, { method: "hold.list" }>;

const resultFromCommand = (
  commandId: string,
  persisted: PersistedCommandResult,
): HoldResult =>
  parseHoldResult({
    ...Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Unknown))(
      JSON.parse(persisted.resultJson),
    ),
    delivery: persisted.duplicate ? "duplicate" : "new",
    receipt: commandReceiptFromPersisted(commandId, persisted),
  });

const confirm = (
  context: HoldStoreContext,
  request: PlaceConfirmRequest | ReleaseConfirmRequest,
): HoldResult => {
  const identity =
    request.method === "hold.place.confirm"
      ? placeIdentity(context.actorId, request)
      : releaseIdentity(context.actorId, request);
  const existing = findPersistedCommand(context.database, identity);
  const persisted =
    existing ??
    (request.method === "hold.place.confirm"
      ? commitPlace(context, request)
      : commitRelease(context, request));
  return resultFromCommand(request.parameters.commandId, persisted);
};

/** Cursors name the last row's sequence; a malformed cursor fails closed. */
const afterSequence = (cursor: string | undefined): bigint => {
  if (cursor === undefined) return 0n;
  const match = /^cursor_([1-9][0-9]{0,18})$/u.exec(cursor);
  if (match?.[1] === undefined)
    throw holdConflict("The hold list cursor is invalid.");
  return BigInt(match[1]);
};

const listHolds = (
  context: HoldStoreContext,
  request: ListRequest,
): HoldListResult => {
  const { afterCursor, limit, state } = request.parameters;
  const statement = context.database.prepare(
    `${HOLD_ROW_SELECT} WHERE sequence > ? AND (? = '' OR state = ?)
     ORDER BY sequence LIMIT ?`,
  );
  statement.setReadBigInts(true);
  const rows = statement.all(
    afterSequence(afterCursor),
    state ?? "",
    state ?? "",
    limit + 1,
  );
  const visible = rows.slice(0, limit);
  const last = visible.at(-1);
  return {
    items: visible.map((row) => holdFromRow(context.database, row)),
    method: "hold.list",
    ...(rows.length > limit && last !== undefined
      ? { nextCursor: `cursor_${holdSequence(last).toString()}` }
      : {}),
  };
};

export const executeHoldStoreRequest = (
  context: HoldStoreContext,
  raw: HoldRequest,
): HoldResult => {
  const request = parseHoldRequest(raw);
  switch (request.method) {
    case "hold.list":
      return parseHoldResult(listHolds(context, request));
    case "hold.place.preview":
    case "hold.release.preview":
      return previewHold(context, request);
    case "hold.place.confirm":
    case "hold.release.confirm":
      return confirm(context, request);
  }
};
