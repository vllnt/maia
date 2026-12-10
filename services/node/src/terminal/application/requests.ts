import { Buffer } from "node:buffer";

import * as P from "@maiaos/protocol";
import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { NodeDatabaseResource } from "../../storage/database/index.js";
import type { LiveTerminalMetadataReader } from "../live/index.js";
import {
  terminalCreateRequestDigest,
  terminalCreateResultFromCommand,
  type TerminalPlatform,
} from "../storage/index.js";

type TerminalRequest = Extract<
  P.LocalNodeRequestPayload,
  {
    readonly method:
      | "terminal.create"
      | "terminal.events.list"
      | "terminal.list"
      | "terminal.show";
  }
>;

const LOCAL_USER_ACTOR_ID = "actor_local_user";

const nodePlatform = (): TerminalPlatform =>
  process.platform === "darwin" ||
  process.platform === "linux" ||
  process.platform === "win32"
    ? process.platform
    : "other";

const decodePersistedTerminalCreation = Effect.fn(
  "Terminal.decodePersistedCreation",
)(
  (
    commandId: string,
    persisted: Parameters<typeof terminalCreateResultFromCommand>[1],
  ) =>
    Effect.try({
      catch: () =>
        makeNodeRuntimeError(
          "storage_corrupt",
          "The persisted terminal request result is invalid.",
        ),
      try: () => terminalCreateResultFromCommand(commandId, persisted),
    }),
);

const createTerminalRequest = Effect.fn("Terminal.create")(function* (
  database: NodeDatabaseResource,
  request: Extract<TerminalRequest, { readonly method: "terminal.create" }>,
) {
  const requestDigest = terminalCreateRequestDigest(request.parameters);
  const existing = yield* database.findCommand({
    actorId: LOCAL_USER_ACTOR_ID,
    commandId: request.parameters.commandId,
    method: request.method,
    requestDigest,
  });
  if (existing !== undefined) {
    return yield* decodePersistedTerminalCreation(
      request.parameters.commandId,
      existing,
    );
  }
  return yield* database.createTerminal({
    actorId: LOCAL_USER_ACTOR_ID,
    parameters: request.parameters,
    platform: nodePlatform(),
    requestDigest,
  });
});

const fitsCap = (v: unknown) =>
  Buffer.byteLength(JSON.stringify(v), "utf8") <= P.MAX_TERMINAL_RESPONSE_BYTES;
const fitTail = <T, TResult>(
  items: readonly T[],
  build: (tail: readonly T[], clipped: boolean) => TResult,
): TResult | undefined => {
  const at = (k: number, c: boolean) => build(items.slice(items.length - k), c);
  const full = at(items.length, false);
  if (fitsCap(full)) return full;
  if (!fitsCap(at(0, true))) return undefined;
  const search = (low: number, high: number): number => {
    if (low >= high) return low;
    const mid = Math.ceil((low + high) / 2);
    return fitsCap(at(mid, true)) ? search(mid, high) : search(low, mid - 1);
  };
  return at(search(0, items.length - 1), true);
};
export const decorateTerminalEvents = (
  r: P.TerminalEventsListResult,
  generation: number,
  reader: LiveTerminalMetadataReader,
): P.TerminalEventsListResult => {
  const events = reader.liveEvents(r.terminalId, generation)?.events ?? [];
  const next =
    events.length > 0
      ? fitTail(events, (tail, c) => ({
          ...r,
          live: { events: tail, generation, ...(c ? { truncated: true } : {}) },
        }))
      : undefined;
  return next ? P.terminalEventsListResultSchema.parse(next) : r;
};
const summary = (t: P.Terminal, live?: LiveTerminalMetadataReader) =>
  live && "generation" in t ? live.liveSummary(t.id, t.generation) : undefined;
const decorateList = (
  r: P.TerminalListResult,
  live: LiveTerminalMetadataReader,
) => {
  const items = r.items.flatMap((t) =>
    [summary(t, live)].filter((s) => s !== undefined),
  );
  const next =
    items.length > 0 ? fitTail(items, (s) => ({ ...r, live: s })) : undefined;
  return next && next.live.length > 0
    ? P.terminalListResultSchema.parse(next)
    : r;
};

export const executeTerminalRequest = Effect.fn("Terminal.executeRequest")(
  function* (
    database: NodeDatabaseResource,
    request: TerminalRequest,
    live?: LiveTerminalMetadataReader,
  ): Effect.fn.Return<P.TerminalResult, NodeRuntimeError> {
    if (request.method === "terminal.create")
      return yield* createTerminalRequest(database, request);
    if (request.method === "terminal.show") {
      const r = yield* database.showTerminal(request.parameters.terminalId);
      const s = summary(r.terminal, live);
      return s && fitsCap({ ...r, live: s })
        ? P.terminalShowResultSchema.parse({ ...r, live: s })
        : r;
    }
    if (request.method === "terminal.list") {
      const r = yield* database.listTerminals(request.parameters);
      return live ? decorateList(r, live) : r;
    }
    const r = yield* database.listTerminalEvents(request.parameters);
    if (!live) return r;
    const row = yield* database.showTerminal(request.parameters.terminalId);
    return "generation" in row.terminal
      ? decorateTerminalEvents(r, row.terminal.generation, live)
      : r;
  },
);
