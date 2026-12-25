import { MAIA_PROTOCOL_VERSION } from "@maiaos/sdk";
import type { Page, Route } from "@playwright/test";

import {
  answer,
  isRecord,
  type Json,
  operationOf,
  OPERATIONS,
} from "../faked.ts";

/** One `session.command.*` request the page sent: the operation and its parameters. */
export type SessionCommandCall = {
  readonly method: string;
  readonly parameters: Json;
};

/** How the fake answers one call: a result, or the Node's refusal with its code. */
export type SessionCommandAnswer =
  | { readonly error: { readonly code: string; readonly message: string } }
  | { readonly result: Json };

/** What `fakeSessionCommands` saw: every `session.command.*` request, in order. */
export type SessionCommandFake = {
  readonly calls: () => readonly SessionCommandCall[];
};

const refusal = (
  route: Route,
  messageId: unknown,
  error: { readonly code: string; readonly message: string },
) =>
  route.fulfill({
    json: {
      correlationId: messageId,
      kind: "response",
      messageId: "response_web_fake",
      payload: { error: { ...error, retryable: false }, ok: false },
      protocolVersion: MAIA_PROTOCOL_VERSION,
    },
    status: 409,
  });

/**
 * Answers every `session.command.list`, `.preview` and `.confirm` with what
 * `answerOf` returns for it: the test Node's stand-in executor reports no
 * harness version, so it declares no command to list. The result names the
 * operation, as the Node's does. Any other request reaches the Node
 * unchanged. `answerOf` runs
 * at each call, so a test can change what the next one returns.
 */
export const fakeSessionCommands = async (
  page: Page,
  answerOf: (
    call: SessionCommandCall,
  ) => Promise<SessionCommandAnswer> | SessionCommandAnswer,
): Promise<SessionCommandFake> => {
  const calls: SessionCommandCall[] = [];
  await page.route(OPERATIONS, async (route) => {
    const operation = operationOf(route);
    if (!operation?.method.startsWith("session.command.")) {
      await route.fallback();
      return;
    }
    const parameters = isRecord(operation.parameters)
      ? operation.parameters
      : {};
    const call = { method: operation.method, parameters };
    calls.push(call);
    const answered = await answerOf(call);
    await ("error" in answered
      ? refusal(route, operation.messageId, answered.error)
      : answer(route, operation.messageId, {
          method: operation.method,
          ...answered.result,
        }));
  });
  return { calls: () => calls };
};

const EDITORS = {
  defaultEditorId: "configured",
  editors: [
    {
      available: true,
      id: "configured",
      label: "my-editor",
      source: "configured",
    },
    {
      available: true,
      id: "com.example.editor",
      label: "Example Editor",
      source: "detected",
    },
  ],
  method: "editor.list",
};

/** The Node's answer to an open, its receipt on the Session the request named. */
const openedFor = (parameters: Json, count: number): Json => {
  const commandId = String(parameters.commandId);
  const sessionId = String(parameters.sessionId);
  const at = new Date().toISOString();
  return {
    commandId,
    delivery: "new",
    editor: {
      id: String(parameters.editorId ?? "configured"),
      label: "my-editor",
    },
    method: "editor.open",
    receipt: {
      actorId: "actor_local_user",
      aggregateRevision: String(count),
      commandId,
      createdAt: at,
      eventCursor: String(count),
      method: "editor.open",
      receiptId: `receipt_editor_${String(count)}`,
      schemaVersion: 1,
      state: "succeeded",
      target: { id: sessionId, type: "editor" },
      updatedAt: at,
    },
    target: { id: sessionId, kind: "session" },
  };
};

/**
 * Answers `editor.list` with two editors and records each `editor.open`,
 * answering it with its receipt: the test Node opens no window on the
 * machine that runs the suite. Any other request reaches the Node unchanged.
 */
export const fakeEditor = async (
  page: Page,
): Promise<{ readonly opens: () => readonly Json[] }> => {
  const opens: Json[] = [];
  await page.route(OPERATIONS, async (route) => {
    const operation = operationOf(route);
    if (operation?.method === "editor.list") {
      await answer(route, operation.messageId, EDITORS);
      return;
    }
    if (operation?.method !== "editor.open") {
      await route.fallback();
      return;
    }
    const parameters = isRecord(operation.parameters)
      ? operation.parameters
      : {};
    opens.push(parameters);
    await answer(
      route,
      operation.messageId,
      openedFor(parameters, opens.length),
    );
  });
  return { opens: () => opens };
};
