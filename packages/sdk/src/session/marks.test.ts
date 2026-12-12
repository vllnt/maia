import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";

import {
  createLocalNodeClient,
  type LocalNodeClient,
  MaiaClientError,
} from "../index.js";

const at = "2026-10-03T12:00:00.000Z";
const session = {
  createdAt: at,
  executor: {
    connectionId: "connection_01",
    kind: "codex-cli",
    model: "plain",
  },
  id: "session_01",
  pinnedAt: at,
  projectId: "project_01",
  revision: "2",
  schemaVersion: 4,
  state: "stopped",
  title: "Fix the build",
  updatedAt: at,
  workspaceId: "workspace_01",
  workspaceRevision: "1",
} as const;

const receiptOf = (method: string, commandId: string) => ({
  actorId: "actor_local_user",
  aggregateRevision: "2",
  commandId,
  createdAt: at,
  eventCursor: "7",
  method,
  receiptId: `receipt_${commandId}`,
  schemaVersion: 1,
  state: "succeeded",
  target: { id: "session_01", type: "session" },
  updatedAt: at,
});

type Command = { readonly commandId: string; readonly sessionId: string };

/** One mark: the protocol method its typed method sends, its parameters, the Node's answer, and the call with a changed command or Session. */
type Mark = {
  readonly invoke: (
    client: LocalNodeClient,
    change?: Partial<Command>,
  ) => Promise<unknown>;
  readonly method: string;
  readonly parameters: Command;
  readonly result: (commandId: string) => object;
};

const options = { messageId: "request_01" };

const markOf =
  <TParameters extends Command>(
    method: string,
    parameters: TParameters,
    result: (commandId: string) => object,
  ) =>
  (
    send: (
      client: LocalNodeClient,
      parameters: TParameters,
      requestOptions: typeof options,
    ) => Promise<unknown>,
  ): Mark => ({
    invoke: (client, change) =>
      send(client, { ...parameters, ...change }, options),
    method,
    parameters,
    result,
  });

const onSession = (method: string) => (commandId: string) => ({
  delivery: "new",
  method,
  receipt: receiptOf(method, commandId),
  session,
});

const onTriage = (method: string, triage: object) => (commandId: string) => ({
  delivery: "new",
  method,
  receipt: receiptOf(method, commandId),
  triage: { sessionId: "session_01", ...triage },
});

const command = { commandId: "command_01", sessionId: "session_01" } as const;
const revised = { ...command, expectedRevision: "1" } as const;
const until = "2026-10-03T13:00:00.000Z";

const MARKS: readonly Mark[] = [
  markOf(
    "session.pin",
    { ...revised, pinned: true },
    onSession("session.pin"),
  )((client, parameters, requestOptions) =>
    client.pinSession(parameters, requestOptions),
  ),
  markOf(
    "session.rename",
    { ...revised, title: "Fix the build" },
    onSession("session.rename"),
  )((client, parameters, requestOptions) =>
    client.renameSession(parameters, requestOptions),
  ),
  markOf(
    "session.settings.set",
    { ...revised, model: "plain" },
    onSession("session.settings.set"),
  )((client, parameters, requestOptions) =>
    client.setSessionSettings(parameters, requestOptions),
  ),
  markOf(
    "session.unarchive",
    revised,
    onSession("session.unarchive"),
  )((client, parameters, requestOptions) =>
    client.unarchiveSession(parameters, requestOptions),
  ),
  markOf(
    "session.read.mark",
    command,
    onTriage("session.read.mark", { unread: false }),
  )((client, parameters, requestOptions) =>
    client.markSessionRead(parameters, requestOptions),
  ),
  markOf(
    "session.snooze.set",
    { ...command, until },
    onTriage("session.snooze.set", { snoozedUntil: until, unread: false }),
  )((client, parameters, requestOptions) =>
    client.setSessionSnooze(parameters, requestOptions),
  ),
  markOf(
    "session.snooze.clear",
    command,
    onTriage("session.snooze.clear", { unread: true }),
  )((client, parameters, requestOptions) =>
    client.clearSessionSnooze(parameters, requestOptions),
  ),
];

const clientFor = (result: unknown, seen: unknown[] = []) =>
  createLocalNodeClient({
    request: (envelope) => {
      seen.push(envelope.payload);
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response" as const,
        messageId: "response_01",
        payload: { ok: true as const, result },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });

const hasCode =
  (code: string) =>
  (error: unknown): boolean =>
    error instanceof MaiaClientError && error.code === code;

MARKS.forEach((mark) => {
  void test(`${mark.method} sends its parameters and returns a receipt for the command and Session it named`, async () => {
    const seen: unknown[] = [];
    const answer = mark.result(mark.parameters.commandId);
    assert.deepEqual(await mark.invoke(clientFor(answer, seen)), answer);
    assert.deepEqual(seen, [
      { method: mark.method, parameters: mark.parameters },
    ]);
  });
});

MARKS.forEach((mark) => {
  void test(`${mark.method} reports an unknown outcome for a receipt of another command or Session`, async () => {
    const answer = mark.result(mark.parameters.commandId);
    await assert.rejects(
      mark.invoke(clientFor(answer), { commandId: "command_other" }),
      hasCode("outcome_unknown"),
    );
    await assert.rejects(
      mark.invoke(clientFor(answer), { sessionId: "session_other" }),
      hasCode("outcome_unknown"),
    );
  });
});

void test("a mark refuses invalid parameters before it sends anything", async () => {
  const seen: unknown[] = [];
  await assert.rejects(
    clientFor({}, seen).renameSession(
      { ...revised, sessionId: "", title: "Fix the build" },
      options,
    ),
    hasCode("invalid_request"),
  );
  assert.deepEqual(seen, []);
});

void test("settings set transports an explicit default effort with the model atomically", async () => {
  const parameters = {
    commandId: "command_default",
    effort: JSON.parse("null") as null,
    expectedRevision: "1",
    model: "plain",
    sessionId: "session_01",
  };
  const seen: unknown[] = [];
  await clientFor(
    onSession("session.settings.set")(parameters.commandId),
    seen,
  ).setSessionSettings(parameters, { messageId: "request_default" });
  assert.deepEqual(seen, [{ method: "session.settings.set", parameters }]);
});
