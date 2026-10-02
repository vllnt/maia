import type { LocalNodeRequestPayload, TerminalResult } from "@maiaos/protocol";
import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors.js";
import type { NodeDatabaseResource } from "../../storage/database/node-database.js";
import {
  terminalCreateResultFromCommand,
  type TerminalPlatform,
} from "../storage/create.js";
import { terminalCreateRequestDigest } from "../storage/request-digest.js";

type TerminalRequest = Extract<
  LocalNodeRequestPayload,
  {
    readonly method:
      | "terminal.create"
      | "terminal.events.list"
      | "terminal.list"
      | "terminal.read"
      | "terminal.show";
  }
>;

const LOCAL_USER_ACTOR_ID = "actor_local_user";

const nodePlatform = (): TerminalPlatform => {
  if (
    process.platform === "darwin" ||
    process.platform === "linux" ||
    process.platform === "win32"
  ) {
    return process.platform;
  }
  return "other";
};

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

export const executeTerminalRequest = Effect.fn("Terminal.executeRequest")(
  function* (
    database: NodeDatabaseResource,
    request: TerminalRequest,
  ): Effect.fn.Return<TerminalResult, NodeRuntimeError> {
    switch (request.method) {
      case "terminal.create":
        return yield* createTerminalRequest(database, request);
      case "terminal.events.list":
        return yield* database.listTerminalEvents(request.parameters);
      case "terminal.list":
        return yield* database.listTerminals(request.parameters);
      case "terminal.read":
        return yield* database.readTerminal(request.parameters);
      case "terminal.show":
        return yield* database.showTerminal(request.parameters.terminalId);
    }
  },
);
