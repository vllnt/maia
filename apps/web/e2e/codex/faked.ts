import { MAIA_PROTOCOL_VERSION } from "@maiaos/sdk";
import { expect, type Page, type Request, type Route } from "@playwright/test";

import { type Fixture, FIXTURES } from "../flows/fixture.ts";
import type { Seeded } from "../seed/seed.ts";

type Json = Record<string, unknown>;

/** The start of the creation order: each Session starts a minute after the one before. */
const FIRST_CREATED = Date.parse("2026-11-01T00:00:00.000Z");
const MINUTE = 60_000;

const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null;

const fieldOf = (value: unknown, name: string): unknown =>
  isRecord(value) ? value[name] : undefined;

/** The operation a request calls and its parameters, or nothing for any other request. */
export const requestedOperation = (request: Request) => {
  if (request.method() !== "POST") return;
  const text = request.postData();
  if (text === null) return;
  try {
    const envelope: unknown = JSON.parse(text);
    const payload = fieldOf(envelope, "payload");
    const method = fieldOf(payload, "method");
    return typeof method === "string"
      ? {
          messageId: fieldOf(envelope, "messageId"),
          method,
          parameters: fieldOf(payload, "parameters"),
        }
      : undefined;
  } catch {
    return;
  }
};

/** The operation a routed request calls and its parameters (`requestedOperation`). */
export const operationOf = (route: Route) =>
  requestedOperation(route.request());

/** The Node's answer envelope to a request, with `result` as its result. */
export const answer = (route: Route, messageId: unknown, result: Json) =>
  route.fulfill({
    json: {
      correlationId: messageId,
      kind: "response",
      messageId: "response_web_fake",
      payload: { ok: true, result },
      protocolVersion: MAIA_PROTOCOL_VERSION,
    },
  });

const slugOf = (title: string) =>
  title
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "");

/** The Session record as the page reads it: the Node's own record, with the fixture laid over it. */
const overlay = (item: Json, fixture: Fixture, now: number): Json => ({
  ...item,
  createdAt: new Date(
    FIRST_CREATED + FIXTURES.indexOf(fixture) * MINUTE,
  ).toISOString(),
  executor: {
    connectionId: "connection_fixture",
    effort: "high",
    kind: fixture.key === "question" ? "codex-cli" : "claude-code",
    model: "opus",
  },
  // Each fixture stands for a Session that ran a turn: the page reads the
  // history of a Session whose record names its latest turn, and of no other.
  latestTurnId: `turn_${fixture.key}`,
  status: fixture.status,
  updatedAt: new Date(now - fixture.age).toISOString(),
  worktree: {
    baseRef: "main",
    baseRevision: "0123456789abcdef0123456789abcdef01234567",
    branch: `maia/${slugOf(fixture.title)}`,
    setup: "none",
    state: "active",
  },
});

const WORKING = new Set(["compacting", "starting", "working"]);

/** The transcript of a major Session: a short exchange that names the Session. */
const threadOf = (title: string) =>
  [
    { role: "user", text: "Run `pnpm test` and tell me what fails." },
    { role: "tool", text: "2 failed, 118 passed", toolName: "Bash" },
    {
      role: "assistant",
      text: "Two tests fail in `parser.test.ts`. Both expect the old token order.",
    },
    { role: "user", text: "Fix them and run the suite again." },
    { role: "assistant", text: `Fixed in ${title}. All 120 tests pass.` },
  ] as const;

/** The transcript of a Session: a longer one for a major Session, a short one for the rest. */
const messagesOf = ({ key, title }: Fixture) =>
  (key === "main" || key === "docsMain"
    ? threadOf(title)
    : [
        { role: "user", text: `Work on: ${title}.` },
        { role: "assistant", text: "On it. I will report back here." },
      ]
  ).map((message, index) => ({ ...message, index, truncated: false }));

/**
 * The page of a transcript a `session.history.read` asks for, as the Node
 * pages it: from `offset`, at most `limit` messages, with `nextOffset` while
 * more follow. The page reads from the newest end and the SDK refuses an
 * answer whose `offset` is not the one asked for.
 */
const pageOf = (messages: readonly Json[], parameters: unknown): Json => {
  const offset = Number(fieldOf(parameters, "offset") ?? 0);
  const limit = Number(fieldOf(parameters, "limit") ?? messages.length);
  const end = offset + limit;
  return {
    messages: messages.slice(offset, end),
    offset,
    ...(end < messages.length ? { nextOffset: end } : {}),
  };
};

const sessionIdOf = (parameters: unknown): unknown =>
  fieldOf(fieldOf(parameters, "target"), "sessionId") ??
  fieldOf(parameters, "sessionId");

/** Answers `session.list` with the Node's own list and the fixtures laid over each Session. */
const listed = async (
  route: Route,
  messageId: unknown,
  fixtures: ReadonlyMap<string, Fixture>,
) => {
  const response = await route.fetch();
  const body: unknown = await response.json();
  const result = fieldOf(fieldOf(body, "payload"), "result");
  const items = fieldOf(result, "items");
  if (!isRecord(result) || !Array.isArray(items)) {
    await route.fulfill({ response });
    return;
  }
  const now = Date.now();
  const laid = items.map((item: unknown) => {
    const fixture = fixtures.get(String(fieldOf(item, "id")));
    return fixture === undefined || !isRecord(item)
      ? item
      : overlay(item, fixture, now);
  });
  const attention = items.flatMap((item: unknown) => {
    const fixture = fixtures.get(String(fieldOf(item, "id")));
    return fixture?.attention === undefined
      ? []
      : [{ attention: fixture.attention, sessionId: fieldOf(item, "id") }];
  });
  await answer(route, messageId, { ...result, attention, items: laid });
};

/** The turn queue of a Session: a running turn for a Session that works, and nothing waiting. */
const queueOf = (fixture: Fixture, sessionId: unknown): Json => ({
  ...(WORKING.has(fixture.status)
    ? {
        activeTurn: {
          id: `turn_${fixture.key}`,
          revision: "1",
          state: "running",
        },
      }
    : {}),
  method: "turn.queue.list",
  queue: [],
  sessionId,
});

/** Answers a read of one Session's transcript or turn queue from its fixture. */
const read = (
  route: Route,
  operation: NonNullable<ReturnType<typeof operationOf>>,
  fixtures: ReadonlyMap<string, Fixture>,
) => {
  const sessionId = sessionIdOf(operation.parameters);
  const fixture = fixtures.get(String(sessionId));
  if (fixture === undefined) return route.continue();
  if (operation.method === "session.history.read")
    return answer(route, operation.messageId, {
      executor: "claude-code",
      method: "session.history.read",
      nativeId: `native_${fixture.key}`,
      ...pageOf(messagesOf(fixture), operation.parameters),
    });
  return answer(route, operation.messageId, queueOf(fixture, sessionId));
};

/** Answers one request: a read the fixtures change, or the request as it stands. */
const respond = (route: Route, fixtures: ReadonlyMap<string, Fixture>) => {
  const operation = operationOf(route);
  if (operation?.method === "session.list")
    return listed(route, operation.messageId, fixtures);
  if (
    operation?.method === "session.history.read" ||
    operation?.method === "turn.queue.list"
  )
    return read(route, operation, fixtures);
  return route.continue();
};

/**
 * Lays the fixtures over what the page reads from the Node. `session.list`
 * goes to the Node, and its answer returns with each seeded Session's status,
 * age, harness and worktree set. This handler answers `session.history.read`
 * and `turn.queue.list` for a seeded Session itself, because the test Node runs
 * no process and has no history or running turn. Every other request and
 * every command reaches the Node unchanged.
 */
export const fakeReads = async (page: Page, seeded: Seeded) => {
  const byId = new Map<string, Fixture>(
    FIXTURES.flatMap((fixture) => {
      const id = seeded.sessions[fixture.key];
      return id === undefined ? [] : [[id, fixture] as const];
    }),
  );
  await page.route("**/*", async (route) => {
    await respond(route, byId);
  });
};

/**
 * Names an executor on the page's `session.create`. The New Session dialog
 * offers no harness and lets the Node choose (the paired surface may not list
 * the harnesses yet), so a spec that needs one executor names it on the
 * request. Register it after `fakeReads`: the newest route answers first.
 */
export const nameExecutor = async (page: Page, executor: string) => {
  await page.route("**/panel/api/operations", async (route) => {
    if (operationOf(route)?.method !== "session.create") {
      await route.fallback();
      return;
    }
    const envelope = route.request().postDataJSON() as {
      payload: { parameters: { executor?: string } };
    };
    expect(envelope.payload.parameters.executor).toBeUndefined();
    envelope.payload.parameters.executor = executor;
    await route.fallback({ postData: JSON.stringify(envelope) });
  });
};

const OPERATIONS = "**/panel/api/operations";

/** One message of a transcript a spec writes itself. */
export type SpokenMessage = {
  readonly role: "assistant" | "tool" | "user";
  readonly text: string;
  readonly toolName?: string;
  /** How a tool call ended, as the history reads it from the executor's log. */
  readonly toolOutcome?: "failed" | "succeeded";
  readonly turnId?: string;
};

/**
 * Answers every `session.history.read` with this transcript, so a spec
 * shows the page exact words an agent might write. Every other request
 * reaches the Node unchanged.
 */
export const speak = (page: Page, messages: readonly SpokenMessage[]) =>
  page.route(OPERATIONS, async (route) => {
    const operation = operationOf(route);
    if (operation?.method !== "session.history.read") {
      await route.fallback();
      return;
    }
    await answer(route, operation.messageId, {
      executor: "claude-code",
      method: "session.history.read",
      nativeId: "native_spoken",
      ...pageOf(
        messages.map((message, index) => ({
          ...message,
          index,
          truncated: false,
        })),
        operation.parameters,
      ),
    });
  });

/** What `fakeUsage` reports: the count of answers it laid windows over. */
export type UsageFake = { readonly answers: () => number };

/** The windows to lay over the usage of one account. */
type Laid = { readonly account: string; readonly windows: readonly Json[] };

/**
 * Answers `connection.usage.show` with the Node's own answer and the windows
 * laid over the usage of the account they name. Any other account's answer goes
 * on unchanged. Returns true when it laid the windows.
 */
const lay = async (
  route: Route,
  messageId: unknown,
  { account, windows }: Laid,
) => {
  const response = await route.fetch();
  const body: unknown = await response.json();
  const result = fieldOf(fieldOf(body, "payload"), "result");
  const connection = fieldOf(result, "connection");
  if (
    !isRecord(result) ||
    !isRecord(connection) ||
    connection.name !== account
  ) {
    await route.fulfill({ response });
    return false;
  }
  await answer(route, messageId, {
    ...result,
    connection: {
      ...connection,
      usage: { checkedAt: new Date().toISOString(), windows },
    },
  });
  return true;
};

/**
 * Lays windows over the answer to `connection.usage.show` for the account
 * named `account`. The test Node reads no vendor, so it has no window to give:
 * its own answer names the account and says its usage was not read. This keeps
 * the Node's record and replaces the usage alone. Every other account and each
 * other request reaches the Node unchanged. `windows` runs at each answer, so a
 * test can change what the next read returns.
 */
export const fakeUsage = async (
  page: Page,
  account: string,
  windows: () => readonly Json[],
): Promise<UsageFake> => {
  let answers = 0;
  await page.route(OPERATIONS, async (route) => {
    const operation = operationOf(route);
    if (operation?.method !== "connection.usage.show") {
      await route.fallback();
      return;
    }
    if (await lay(route, operation.messageId, { account, windows: windows() }))
      answers += 1;
  });
  return { answers: () => answers };
};

/**
 * Makes the Node refuse `method` with `role_denied`, the code it gives a role
 * that may not call it. The test Node's panel session may read every
 * `connection.*` operation, so a test lays this refusal over the request.
 */
export const refuseRead = (page: Page, method: string) =>
  page.route(OPERATIONS, async (route) => {
    const operation = operationOf(route);
    if (operation?.method !== method) {
      await route.fallback();
      return;
    }
    await refuse(route, operation.messageId, {
      code: "role_denied",
      message: "The reader role may not do this.",
      status: 403,
    });
  });

/** A refusal the Node gives: its code, its words and the HTTP status. */
export type Refusal = {
  readonly code: string;
  readonly message: string;
  readonly status: number;
};

/** The Node's refusal envelope to a request. */
export const refuse = (
  route: Route,
  messageId: unknown,
  { code, message, status }: Refusal,
) =>
  route.fulfill({
    json: {
      correlationId: messageId,
      kind: "response",
      messageId: "response_web_fake",
      payload: { error: { code, message, retryable: false }, ok: false },
      protocolVersion: MAIA_PROTOCOL_VERSION,
    },
    status,
  });

/** What `fakePullRequests` saw: every `pr.*` call the page sent, in order. */
export type PullRequestFake = {
  readonly calls: () => readonly CodeHostCall[];
};

/**
 * Answers every `pr.*` call with what `resultOf` returns for it, or refuses
 * it when that returns a `Refusal`: the test Node runs no `gh`, so it cannot
 * read a pull request through the host. Any other request reaches the Node
 * unchanged.
 */
export const fakePullRequests = async (
  page: Page,
  resultOf: (call: CodeHostCall) => Json | { readonly refusal: Refusal },
): Promise<PullRequestFake> => {
  const calls: CodeHostCall[] = [];
  await page.route(OPERATIONS, async (route) => {
    const operation = operationOf(route);
    if (!operation?.method.startsWith("pr.")) {
      await route.fallback();
      return;
    }
    const parameters = isRecord(operation.parameters)
      ? operation.parameters
      : {};
    const call = { method: operation.method, parameters };
    calls.push(call);
    const result = resultOf(call);
    await ("refusal" in result && isRefusal(result.refusal)
      ? refuse(route, operation.messageId, result.refusal)
      : answer(route, operation.messageId, {
          method: operation.method,
          ...result,
        }));
  });
  return { calls: () => calls };
};

const isRefusal = (value: unknown): value is Refusal =>
  typeof fieldOf(value, "code") === "string" &&
  typeof fieldOf(value, "message") === "string" &&
  typeof fieldOf(value, "status") === "number";

/** One code host read the page sent: the operation and its parameters. */
export type CodeHostCall = {
  readonly method: string;
  readonly parameters: Json;
};

/** What `fakeCodeHost` saw: every code host read the page sent, in order. */
export type CodeHostFake = { readonly calls: () => readonly CodeHostCall[] };

/**
 * Answers every `workspace.code-host.*` read with what `resultOf` returns for
 * it: the test Node runs no `gh`, so it has no repository to read. The result
 * names the operation and the Workspace asked, as the Node's does. Any other
 * request reaches the Node unchanged. `resultOf` runs at each read, so a test
 * can change what the next one returns, or hold a read until it answers.
 */
export const fakeCodeHost = async (
  page: Page,
  resultOf: (call: CodeHostCall) => Json | Promise<Json>,
): Promise<CodeHostFake> => {
  const calls: CodeHostCall[] = [];
  await page.route(OPERATIONS, async (route) => {
    const operation = operationOf(route);
    if (!operation?.method.startsWith("workspace.code-host.")) {
      await route.fallback();
      return;
    }
    const parameters = isRecord(operation.parameters)
      ? operation.parameters
      : {};
    const call = { method: operation.method, parameters };
    calls.push(call);
    await answer(route, operation.messageId, {
      method: operation.method,
      workspaceId: parameters.workspaceId,
      ...(await resultOf(call)),
    });
  });
  return { calls: () => calls };
};

/**
 * Answers every `source-control.status` read with what `resultOf` returns:
 * the test Node runs no `gh`, so a spec lays the provider's state. It counts
 * the reads; any other request reaches the Node unchanged.
 */
export const fakeSourceControl = async (
  page: Page,
  resultOf: () => Json,
): Promise<{ readonly reads: () => number }> => {
  let reads = 0;
  await page.route(OPERATIONS, async (route) => {
    const operation = operationOf(route);
    if (operation?.method !== "source-control.status") {
      await route.fallback();
      return;
    }
    reads += 1;
    await answer(route, operation.messageId, {
      method: operation.method,
      observedAt: new Date().toISOString(),
      ...resultOf(),
    });
  });
  return { reads: () => reads };
};

/**
 * Answers every `source-control.repositories.list` read with what
 * `resultOf` returns for its text: the test Node runs no `gh`. It records
 * the text of each read that reached it; any other request reaches the Node
 * unchanged.
 */
export const fakeGithubRepositories = async (
  page: Page,
  resultOf: (query: string | undefined) => Json,
): Promise<{ readonly queries: () => readonly (string | undefined)[] }> => {
  const queries: (string | undefined)[] = [];
  await page.route(OPERATIONS, async (route) => {
    const operation = operationOf(route);
    if (operation?.method !== "source-control.repositories.list") {
      await route.fallback();
      return;
    }
    const query = fieldOf(operation.parameters, "query");
    const text = typeof query === "string" ? query : undefined;
    queries.push(text);
    await answer(route, operation.messageId, {
      method: operation.method,
      provider: "github",
      ...resultOf(text),
    });
  });
  return { queries: () => queries };
};

/**
 * Lays `fields` over one Session in each `session.list` answer, for a state
 * the test Node does not hold on its own, such as a recovery. Every other
 * request reaches the Node unchanged.
 */
export const laySession = (page: Page, sessionId: string, fields: Json) =>
  page.route(OPERATIONS, async (route) => {
    const operation = operationOf(route);
    if (operation?.method !== "session.list") {
      await route.fallback();
      return;
    }
    const response = await route.fetch();
    const body: unknown = await response.json();
    const result = fieldOf(fieldOf(body, "payload"), "result");
    const items = fieldOf(result, "items");
    if (!isRecord(result) || !Array.isArray(items)) {
      await route.fulfill({ response });
      return;
    }
    await answer(route, operation.messageId, {
      ...result,
      items: items.map((item: unknown) =>
        isRecord(item) && item.id === sessionId ? { ...item, ...fields } : item,
      ),
    });
  });

/**
 * Lays `fields` over each `node.status` answer, for a Node the test Node is
 * not, such as a dev worktree's. Every other request reaches the Node
 * unchanged.
 */
export const layNodeStatus = (page: Page, fields: Json) =>
  page.route(OPERATIONS, async (route) => {
    const operation = operationOf(route);
    if (operation?.method !== "node.status") {
      await route.fallback();
      return;
    }
    const response = await route.fetch();
    const body: unknown = await response.json();
    const result = fieldOf(fieldOf(body, "payload"), "result");
    if (!isRecord(result)) {
      await route.fulfill({ response });
      return;
    }
    await answer(route, operation.messageId, { ...result, ...fields });
  });

/**
 * A machine with room to spare, which reports no incident: laid as the
 * test Node's `hostHealth`, it keeps the bell's machine rows out of a test,
 * whatever the host that runs the suite holds.
 */
export const calmHost = () => ({
  cpuCores: 8,
  diskFreeGib: 80,
  diskFreePercent: 80,
  diskTotalGib: 100,
  loadPerCpu: 0.25,
  memoryAvailableGib: 20,
  memoryAvailablePercent: 62.5,
  memoryTotalGib: 32,
  observedAt: new Date().toISOString(),
  pressure: { level: "ok", resources: [] },
});

/**
 * Keeps one Session's items alone in each `inbox.list` answer, so a test
 * counts that Session's items on the shared Node, whatever other tests left
 * open. Every other request reaches the Node unchanged.
 */
export const keepInboxOf = (page: Page, sessionId: string) =>
  page.route(OPERATIONS, async (route) => {
    const operation = operationOf(route);
    if (operation?.method !== "inbox.list") {
      await route.fallback();
      return;
    }
    const response = await route.fetch();
    const body: unknown = await response.json();
    const result = fieldOf(fieldOf(body, "payload"), "result");
    const items = fieldOf(result, "items");
    if (!isRecord(result) || !Array.isArray(items)) {
      await route.fulfill({ response });
      return;
    }
    await answer(route, operation.messageId, {
      ...result,
      items: items.filter(
        (item: unknown) => fieldOf(item, "sessionId") === sessionId,
      ),
    });
  });

/**
 * Fails one Session with `failure`, for a failure the test Node does not
 * reach on its own, such as `saturated`. The record takes the `failed` state
 * too: the Node gives a failure to a failed Session alone.
 */
export const layFailure = (page: Page, sessionId: string, failure: Json) =>
  laySession(page, sessionId, { failure, state: "failed" });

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
