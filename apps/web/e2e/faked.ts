import { MAIA_PROTOCOL_VERSION } from "@maiaos/sdk";
import type { Page, Route } from "@playwright/test";

import { type Fixture, FIXTURES } from "./fixture.ts";
import type { Seeded } from "./seed.ts";

type Json = Record<string, unknown>;

/** The start of the creation order: each Session starts a minute after the one before. */
const FIRST_CREATED = Date.parse("2026-11-01T00:00:00.000Z");
const MINUTE = 60_000;

const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null;

const fieldOf = (value: unknown, name: string): unknown =>
  isRecord(value) ? value[name] : undefined;

/** The operation a request calls and its parameters, or nothing for any other request. */
export const operationOf = (route: Route) => {
  const request = route.request();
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

/** The Node's answer envelope to a request, with `result` as its result. */
const answer = (route: Route, messageId: unknown, result: Json) =>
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
      messages: messagesOf(fixture),
      method: "session.history.read",
      nativeId: `native_${fixture.key}`,
      offset: 0,
    });
  return answer(route, operation.messageId, queueOf(fixture, sessionId));
};

/** The five harnesses the Node's inventory names; the fake host has Codex alone. */
const INVENTORY = [
  ["codex", "Codex"],
  ["cursor", "Cursor"],
  ["grok", "Grok"],
  ["mistral-vibe", "Mistral Vibe"],
  ["pi", "Pi"],
] as const;

/** `harness.installed.list` for a host that has Codex installed. */
const inventoryOf = (): Json => ({
  items: INVENTORY.map(([harnessId, displayName]) => ({
    authorized: false,
    displayName,
    harnessId,
    selected: false,
    ...(harnessId === "codex"
      ? { detected: true, status: "detected" }
      : {
          detected: false,
          reason: "executable_not_found",
          status: "not_detected",
        }),
  })),
  method: "harness.installed.list",
  schemaVersion: 2,
});

/** Answers one request: a read the fixtures change, or the request as it stands. */
const respond = (
  route: Route,
  fixtures: ReadonlyMap<string, Fixture>,
  inventory: boolean,
) => {
  const operation = operationOf(route);
  if (operation?.method === "session.list")
    return listed(route, operation.messageId, fixtures);
  if (
    operation?.method === "session.history.read" ||
    operation?.method === "turn.queue.list"
  )
    return read(route, operation, fixtures);
  if (inventory && operation?.method === "harness.installed.list")
    return answer(route, operation.messageId, inventoryOf());
  return route.continue();
};

/**
 * Lays the fixtures over what the page reads from the Node. `session.list`
 * goes to the Node, and its answer returns with each seeded Session's status,
 * age, harness and worktree set. This handler answers `session.history.read`
 * and `turn.queue.list` for a seeded Session itself, because the test Node runs
 * no process and has no history or running turn. It answers
 * `harness.installed.list` with an inventory too, unless `inventory` is false:
 * the Node refuses that operation to every role today, and one test reads that
 * refusal as it stands. Every other request and every command reaches the Node
 * unchanged.
 */
export const fakeReads = async (
  page: Page,
  seeded: Seeded,
  { inventory = true } = {},
) => {
  const byId = new Map<string, Fixture>(
    FIXTURES.flatMap((fixture) => {
      const id = seeded.sessions.get(fixture.key);
      return id === undefined ? [] : [[id, fixture] as const];
    }),
  );
  await page.route("**/*", async (route) => {
    await respond(route, byId, inventory);
  });
};

const OPERATIONS = "**/panel/api/operations";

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
    await route.fulfill({
      json: {
        correlationId: operation.messageId,
        kind: "response",
        messageId: "response_web_fake",
        payload: {
          error: {
            code: "role_denied",
            message: "The reader role may not do this.",
            retryable: false,
          },
          ok: false,
        },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      },
      status: 403,
    });
  });
