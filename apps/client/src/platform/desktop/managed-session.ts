import { createLocalNodeClient, MaiaClientError } from "@maiaos/sdk";
import { invoke } from "@tauri-apps/api/core";
import { Effect } from "effect";

import { nextUuid } from "../runtime/index.ts";

import {
  type DesktopTerminalInvoke,
  makeDesktopTerminalTransport,
} from "./terminal.ts";

type Client = ReturnType<typeof createLocalNodeClient>;
type Context = Pick<
  Awaited<ReturnType<Client["showWorkspaceContext"]>>,
  "context"
>;
type ReadOptions = {
  readonly messageId: string;
  readonly signal: AbortSignal;
};
const read = <T>(run: (options: ReadOptions) => Promise<T>) =>
  Effect.flatMap(nextUuid, (uuid) =>
    Effect.tryPromise({
      catch: () =>
        new MaiaClientError(
          "transport_failure",
          "Managed Session read unavailable.",
        ),
      try: (signal) => run({ messageId: `managed_${uuid}`, signal }),
    }),
  );
const context = (client: Client) =>
  read((options) => client.showWorkspaceContext({}, options));
const scopeKey = (value: Context) =>
  JSON.stringify([
    value.context.workspaceId,
    value.context.workspaceRevision,
    value.context.contextRevision,
    value.context.systemPromptInput.focus.projectId,
    value.context.systemPromptInput.focus.repositoryId,
  ]);
const denied = () =>
  Effect.fail(
    new MaiaClientError(
      "invalid_response",
      "Managed Session scope changed or did not match.",
    ),
  );
const verifyScope = (client: Client, before: Context) =>
  Effect.gen(function* () {
    const after = yield* context(client);
    if (scopeKey(before) !== scopeKey(after)) yield* denied();
  });
const list = (client: Client, afterCursor: string, expected?: Context) =>
  Effect.gen(function* () {
    const before = yield* context(client);
    if (expected !== undefined && scopeKey(before) !== scopeKey(expected))
      return yield* denied();
    const projectId = before.context.systemPromptInput.focus.projectId;
    const page = yield* read((options) =>
      client.listSessions({ afterCursor, limit: 100, projectId }, options),
    );
    // Node owns project filtering; reject an inconsistent response, never retarget it.
    if (page.items.some((session) => session.projectId !== projectId))
      return yield* denied();
    yield* verifyScope(client, before);
    return {
      ...page,
      items: page.items.filter(
        (session) => session.workspaceId === before.context.workspaceId,
      ),
    };
  });
const show = (client: Client, sessionId: string, expected?: Context) =>
  Effect.gen(function* () {
    const before = yield* context(client);
    if (expected !== undefined && scopeKey(before) !== scopeKey(expected))
      return yield* denied();
    const result = yield* read((options) =>
      client.showSession({ sessionId }, options),
    );
    if (
      result.session.id !== sessionId ||
      result.session.projectId !==
        before.context.systemPromptInput.focus.projectId ||
      result.session.workspaceId !== before.context.workspaceId
    )
      return yield* denied();
    yield* verifyScope(client, before);
    return result;
  });

export const createDesktopManagedSessionReads = (expected: Context) =>
  "__TAURI_INTERNALS__" in globalThis
    ? makeDesktopManagedSessionReads(invoke, expected)
    : undefined;

/** Managed history reads, not external Pi relay eligibility or turn authority. */
export const makeDesktopManagedSessionReads = (
  invokeNative: DesktopTerminalInvoke,
  expected?: Context,
) => {
  const client = createLocalNodeClient(
    makeDesktopTerminalTransport(invokeNative),
  );
  return {
    list: (afterCursor = "0") => list(client, afterCursor, expected),
    show: (sessionId: string) => show(client, sessionId, expected),
  };
};
