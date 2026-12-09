import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import { MAIA_FEATURE_OPERATIONS } from "@maiaos/protocol/feature-registry";
import { Effect } from "effect";

import {
  createLocalNodeClient,
  LOCAL_NODE_CALL_METHODS,
  MaiaClientError,
} from "../index.js";

import { LOCAL_NODE_CALL_ENTRIES, type LocalNodeCallMethod } from "./call.js";

const at = "2026-10-03T12:00:00.000Z";
const session = {
  createdAt: at,
  id: "session_01",
  projectId: "project_01",
  revision: "2",
  schemaVersion: 4,
  state: "idle",
  title: "Fix the build",
  updatedAt: at,
  workspaceId: "workspace_01",
  workspaceRevision: "1",
} as const;
const rename = {
  commandId: "command_rename",
  expectedRevision: "1",
  sessionId: "session_01",
  title: "Fix the build",
} as const;
const renamed = {
  delivery: "new",
  method: "session.rename",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "2",
    commandId: rename.commandId,
    createdAt: at,
    eventCursor: "7",
    method: "session.rename",
    receiptId: "receipt_rename",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "session_01", type: "session" },
    updatedAt: at,
  },
  session,
} as const;
const resolved = {
  id: "session_01",
  kind: "session",
  label: "Fix the build",
  match: "name",
  method: "reference.resolve",
  outcome: "resolved",
  projectId: "project_01",
} as const;

const clientFor = (result: unknown, seen: unknown[] = []) =>
  createLocalNodeClient({
    request: (envelope) => {
      seen.push(envelope.payload);
      return Effect.runPromise(
        Effect.succeed({
          correlationId: envelope.messageId,
          kind: "response" as const,
          messageId: "response_01",
          payload: { ok: true as const, result },
          protocolVersion: MAIA_PROTOCOL_VERSION,
        }),
      );
    },
  });
const options = { messageId: "request_01" };
const hasCode =
  (code: string) =>
  (error: unknown): boolean =>
    error instanceof MaiaClientError && error.code === code;

void test("the typed call sends a descriptor-bound read and returns its typed result", async () => {
  const seen: unknown[] = [];
  const result = await clientFor(resolved, seen).call(
    "reference.resolve",
    { kind: "session", reference: "Fix the build" },
    options,
  );
  assert.equal(result.outcome === "resolved" ? result.id : "", "session_01");
  assert.deepEqual(seen, [
    {
      method: "reference.resolve",
      parameters: { kind: "session", reference: "Fix the build" },
    },
  ]);
});

const discovered = {
  elapsedMilliseconds: 42,
  limited: false,
  method: "project.discover",
  repositories: [
    {
      branch: "main",
      lastActivityAt: "2026-12-01T10:00:00.000Z",
      name: "web",
      path: "/srv/code/web",
      remote: { host: "example.com", repository: "team/web" },
    },
    { name: "notes", path: "/srv/code/notes" },
  ],
  roots: [
    { path: "/srv/code", state: "scanned" },
    { path: "/srv/src", state: "missing" },
  ],
} as const;

void test("the typed call sends project.discover with its roots and rejects an answer with a relative path or an extra key", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(discovered, seen).call(
      "project.discover",
      { roots: ["/srv/work"] },
      options,
    ),
    discovered,
  );
  assert.deepEqual(seen, [
    { method: "project.discover", parameters: { roots: ["/srv/work"] } },
  ]);
  await assert.rejects(
    clientFor({
      ...discovered,
      repositories: [{ name: "web", path: "code/web" }],
    }).call("project.discover", {}, options),
    hasCode("invalid_response"),
  );
  await assert.rejects(
    clientFor({ ...discovered, hostName: "machine" }).call(
      "project.discover",
      {},
      options,
    ),
    hasCode("invalid_response"),
  );
});

const searched = {
  items: [
    {
      at,
      field: "message",
      projectId: "project_01",
      role: "assistant",
      sessionId: "session_01",
      snippet: {
        ranges: [{ end: 6, start: 0 }],
        text: "deploy passed",
      },
      turnId: "turn_01",
    },
  ],
  method: "session.search",
  nextCursor: "page-2",
} as const;

void test("the typed call sends session.search and rejects an answer with markup or an out-of-range highlight", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(searched, seen).call(
      "session.search",
      { limit: 10, query: "deploy" },
      options,
    ),
    searched,
  );
  assert.deepEqual(seen, [
    { method: "session.search", parameters: { limit: 10, query: "deploy" } },
  ]);
  await assert.rejects(
    clientFor({
      ...searched,
      items: [
        {
          ...searched.items[0],
          snippet: { ranges: [{ end: 99, start: 0 }], text: "deploy passed" },
        },
      ],
    }).call("session.search", { query: "deploy" }, options),
    hasCode("invalid_response"),
  );
  await assert.rejects(
    clientFor(searched).call("session.search", { query: " deploy" }, options),
    hasCode("invalid_request"),
  );
});

void test("the typed call verifies a command's receipt echoes its command ID and target", async () => {
  assert.deepEqual(
    await clientFor(renamed).call("session.rename", rename, options),
    renamed,
  );
  await assert.rejects(
    clientFor(renamed).call(
      "session.rename",
      { ...rename, commandId: "command_other" },
      options,
    ),
    hasCode("outcome_unknown"),
  );
  await assert.rejects(
    clientFor(renamed).call(
      "session.rename",
      { ...rename, sessionId: "session_other" },
      options,
    ),
    hasCode("outcome_unknown"),
  );
});

void test("the typed call returns a fork preview and accepts the create receipt of the Session a fork made, and no other target", async () => {
  const previewed = {
    checkpoint: "a".repeat(40),
    commandId: "command_fork",
    expectedRevision: "3",
    inputDigest: "a".repeat(64),
    method: "session.fork.preview",
    path: "context-handoff",
    proof: "B".repeat(43),
    sessionId: "session_source",
    turnId: "turn_02",
    validUntil: at,
  } as const;
  const { method: _method, path: _path, ...confirmation } = previewed;
  assert.deepEqual(
    await clientFor(previewed).call(
      "session.fork.preview",
      { commandId: previewed.commandId, sessionId: previewed.sessionId },
      options,
    ),
    previewed,
  );
  const forked = {
    delivery: "new",
    handoff: "Earlier turns.",
    method: "session.fork.confirm",
    path: "context-handoff",
    receipt: {
      ...renamed.receipt,
      commandId: confirmation.commandId,
      method: "session.create",
    },
    session,
    sourceSessionId: confirmation.sessionId,
  } as const;
  assert.deepEqual(
    await clientFor(forked).call("session.fork.confirm", confirmation, options),
    forked,
  );
  await assert.rejects(
    clientFor({
      ...forked,
      receipt: {
        ...forked.receipt,
        target: { id: "session_other", type: "session" },
      },
    }).call("session.fork.confirm", confirmation, options),
    hasCode("outcome_unknown"),
  );
  await assert.rejects(
    clientFor(forked).call(
      "session.fork.confirm",
      { ...confirmation, commandId: "command_other" },
      options,
    ),
    hasCode("outcome_unknown"),
  );
});

void test("the typed call returns a switch preview, which names its command and carries no receipt", async () => {
  const previewed = {
    commandId: "command_switch",
    expectedRevision: "3",
    inputDigest: "a".repeat(64),
    method: "session.switch.preview",
    path: "context-handoff",
    proof: "B".repeat(43),
    sessionId: "session_source",
    target: { connectionId: "connection_02" },
    validUntil: at,
  } as const;
  const { method: _method, path: _path, ...confirmation } = previewed;
  assert.deepEqual(
    await clientFor(previewed).call(
      "session.switch.preview",
      {
        commandId: previewed.commandId,
        sessionId: previewed.sessionId,
        target: previewed.target,
      },
      options,
    ),
    previewed,
  );
  const switched = {
    delivery: "new",
    handoff: "Earlier turns.",
    method: "session.switch.confirm",
    path: "context-handoff",
    receipt: {
      ...renamed.receipt,
      commandId: confirmation.commandId,
      method: "session.create",
    },
    session,
    sourceSessionId: confirmation.sessionId,
  } as const;
  assert.deepEqual(
    await clientFor(switched).call(
      "session.switch.confirm",
      confirmation,
      options,
    ),
    switched,
  );
  await assert.rejects(
    clientFor(switched).call(
      "session.switch.confirm",
      { ...confirmation, commandId: "command_other" },
      options,
    ),
    hasCode("outcome_unknown"),
  );
});

void test("the typed call previews an executor spawn on a Node and accepts the create receipt of the child, and no other target", async () => {
  const previewed = {
    commandId: "command_spawn",
    executor: "codex-cli",
    expectedRevision: "0",
    inputDigest: "a".repeat(64),
    method: "session.spawn.preview",
    parent: {
      children: { live: 1, total: 2 },
      depth: 1,
      role: "worker",
      sessionId: "session_parent",
    },
    proof: "B".repeat(43),
    validUntil: at,
    workspaceId: "workspace_01",
  } as const;
  const { method: _method, ...confirmation } = previewed;
  assert.deepEqual(
    await clientFor(previewed).call(
      "session.spawn.preview",
      {
        commandId: previewed.commandId,
        executor: previewed.executor,
        parent: previewed.parent,
        workspaceId: previewed.workspaceId,
      },
      options,
    ),
    previewed,
  );
  const spawned = {
    delivery: "new",
    method: "session.spawn.confirm",
    parentSessionId: confirmation.parent.sessionId,
    receipt: {
      ...renamed.receipt,
      commandId: confirmation.commandId,
      method: "session.create",
    },
    session: {
      ...session,
      executor: { connectionId: "connection_02", kind: "codex-cli" },
      parentSessionId: confirmation.parent.sessionId,
    },
  } as const;
  assert.deepEqual(
    await clientFor(spawned).call(
      "session.spawn.confirm",
      confirmation,
      options,
    ),
    spawned,
  );
  await assert.rejects(
    clientFor({
      ...spawned,
      receipt: {
        ...spawned.receipt,
        target: { id: "session_other", type: "session" },
      },
    }).call("session.spawn.confirm", confirmation, options),
    hasCode("outcome_unknown"),
  );
  await assert.rejects(
    clientFor(spawned).call(
      "session.spawn.confirm",
      { ...confirmation, commandId: "command_other" },
      options,
    ),
    hasCode("outcome_unknown"),
  );
});

void test("the typed call shows, previews and confirms a Node's spawn caps, and refuses a receipt for another stream", async () => {
  const defaults = {
    caps: { concurrency: 4, depth: 3, fanOut: 8 },
    revision: "0",
    source: "default",
  } as const;
  const shown = {
    caps: defaults,
    method: "session.spawn-caps.show",
    standing: {
      children: { live: 1, total: 2 },
      depth: 1,
      role: "orchestrator",
      sessionId: "session_parent",
    },
  } as const;
  assert.deepEqual(
    await clientFor(shown).call(
      "session.spawn-caps.show",
      { sessionId: "session_parent" },
      options,
    ),
    shown,
  );
  const change = {
    caps: { concurrency: 4, depth: 3, fanOut: 12 },
    commandId: "command_caps",
    expectedRevision: "0",
  } as const;
  const previewed = {
    ...change,
    current: defaults,
    inputDigest: "a".repeat(64),
    method: "session.spawn-caps.preview",
    proof: "B".repeat(43),
    validUntil: at,
  } as const;
  assert.deepEqual(
    await clientFor(previewed).call(
      "session.spawn-caps.preview",
      change,
      options,
    ),
    previewed,
  );
  const { current: _current, method: _method, ...confirmation } = previewed;
  const confirmed = {
    caps: { caps: change.caps, revision: "1", source: "node", updatedAt: at },
    delivery: "new",
    method: "session.spawn-caps.confirm",
    receipt: {
      ...renamed.receipt,
      aggregateRevision: "1",
      commandId: change.commandId,
      method: "session.spawn-caps.confirm",
      target: { id: "node", type: "session-spawn-caps" },
    },
  } as const;
  assert.deepEqual(
    await clientFor(confirmed).call(
      "session.spawn-caps.confirm",
      confirmation,
      options,
    ),
    confirmed,
  );
  await assert.rejects(
    clientFor({
      ...confirmed,
      receipt: {
        ...confirmed.receipt,
        target: { id: "node", type: "session" },
      },
    }).call("session.spawn-caps.confirm", confirmation, options),
    hasCode("outcome_unknown"),
  );
});

void test("the typed call previews and confirms a pause, and refuses a receipt for another Session's goal", async () => {
  const change = {
    commandId: "command_pause",
    expectedRevision: "3",
    sessionId: "session_01",
  } as const;
  const goal = {
    budget: JSON.parse("null") as unknown,
    digest: `sha256:${"a".repeat(64)}`,
    dod: [],
    revision: "3",
    sessionId: "session_01",
    setAt: at,
    state: "active",
    text: "Ship the slice.",
    version: 1,
  } as const;
  const turns = [{ sessionId: "session_02", turnId: "turn_01" }] as const;
  const previewed = {
    ...change,
    goal,
    inputDigest: "a".repeat(64),
    method: "session.pause.preview",
    proof: "B".repeat(43),
    turns,
    validUntil: at,
  } as const;
  assert.deepEqual(
    await clientFor(previewed).call("session.pause.preview", change, options),
    previewed,
  );
  const {
    goal: _goal,
    method: _method,
    turns: _turns,
    ...confirmation
  } = previewed;
  const confirmed = {
    commandId: change.commandId,
    delivery: "new",
    expectedRevision: "3",
    goal: {
      ...goal,
      pausedBy: change.commandId,
      revision: "4",
      state: "paused",
    },
    interrupted: turns,
    method: "session.pause.confirm",
    receipt: {
      ...renamed.receipt,
      aggregateRevision: "4",
      commandId: change.commandId,
      method: "session.pause.confirm",
      target: { id: "session_01", type: "session-goal" },
    },
  } as const;
  assert.deepEqual(
    await clientFor(confirmed).call(
      "session.pause.confirm",
      confirmation,
      options,
    ),
    confirmed,
  );
  await assert.rejects(
    clientFor(confirmed).call(
      "session.pause.confirm",
      { ...confirmation, sessionId: "session_other" },
      options,
    ),
    hasCode("outcome_unknown"),
  );
});

void test("the typed call previews and confirms a ship and a merge, and refuses a receipt for another target", async () => {
  const head = "a".repeat(40);
  const sealed = {
    body: "",
    commandId: "command_ship",
    draft: false,
    headRevision: head,
    inputDigest: "d".repeat(64),
    proof: "B".repeat(43),
    sessionId: "session_01",
    title: "fix: the build",
    tree: "b".repeat(40),
    validUntil: at,
  } as const;
  const previewed = {
    ...sealed,
    branch: "maia/fix",
    deletions: 0,
    files: [],
    insertions: 0,
    method: "session.git.ship.preview",
    pullRequest: { action: "create", base: "main" },
    push: { branch: "maia/fix", commits: 1, repository: "o/r" },
    totalFiles: 0,
  } as const;
  assert.deepEqual(
    await clientFor(previewed).call(
      "session.git.ship.preview",
      { commandId: "command_ship", sessionId: "session_01" },
      options,
    ),
    previewed,
  );
  const shipped = {
    branch: "maia/fix",
    commandId: "command_ship",
    committed: false,
    delivery: "new",
    method: "session.git.ship.confirm",
    pullRequest: {
      action: "created",
      number: 7,
      url: "https://github.com/o/r/pull/7",
    },
    receipt: {
      ...renamed.receipt,
      commandId: "command_ship",
      method: "session.git.ship.confirm",
    },
    repository: "o/r",
    revision: head,
    sessionId: "session_01",
  } as const;
  assert.deepEqual(
    await clientFor(shipped).call("session.git.ship.confirm", sealed, options),
    shipped,
  );
  await assert.rejects(
    clientFor(shipped).call(
      "session.git.ship.confirm",
      { ...sealed, sessionId: "session_other" },
      options,
    ),
    hasCode("outcome_unknown"),
  );
  const merge = {
    commandId: "command_merge",
    headRevision: head,
    inputDigest: "d".repeat(64),
    mergeMethod: "squash",
    number: 7,
    proof: "B".repeat(43),
    repository: "o/r",
    validUntil: at,
  } as const;
  const merged = {
    commandId: "command_merge",
    delivery: "new",
    headRevision: head,
    mergeMethod: "squash",
    mergeRevision: "c".repeat(40),
    method: "pr.merge.confirm",
    number: 7,
    outcome: "merged",
    receipt: {
      ...renamed.receipt,
      commandId: "command_merge",
      method: "pr.merge.confirm",
      target: { id: "o:r:7", type: "pull-request" },
    },
    repository: "o/r",
    url: "https://github.com/o/r/pull/7",
  } as const;
  assert.deepEqual(
    await clientFor(merged).call("pr.merge.confirm", merge, options),
    merged,
  );
  await assert.rejects(
    clientFor(merged).call(
      "pr.merge.confirm",
      { ...merge, number: 8 },
      options,
    ),
    hasCode("outcome_unknown"),
  );
});

void test("the typed call verifies the receipt of a background stop and a mark for the Session it names", async () => {
  const command = {
    commandId: "command_bg",
    jobId: "task_01",
    sessionId: "session_01",
  };
  const confirmation = {
    inputDigest: "a".repeat(64),
    proof: "B".repeat(43),
    validUntil: at,
  };
  const receiptFor = (method: string) => ({
    ...renamed.receipt,
    commandId: command.commandId,
    method,
    target: { id: "session_01", type: "session-background" },
  });
  const confirmed = {
    ...command,
    delivery: "new",
    method: "session.background.cancel.confirm",
    receipt: receiptFor("session.background.cancel.confirm"),
  } as const;
  assert.deepEqual(
    await clientFor(confirmed).call(
      "session.background.cancel.confirm",
      { ...command, ...confirmation },
      options,
    ),
    confirmed,
  );
  await assert.rejects(
    clientFor(confirmed).call(
      "session.background.cancel.confirm",
      { ...command, ...confirmation, sessionId: "session_other" },
      options,
    ),
    hasCode("outcome_unknown"),
  );
  const marked = {
    ...command,
    delivery: "new",
    method: "session.background.mark",
    receipt: receiptFor("session.background.mark"),
  } as const;
  assert.deepEqual(
    await clientFor(marked).call("session.background.mark", command, options),
    marked,
  );
});

void test("the typed call returns a detach preview and verifies the receipt of the release", async () => {
  const change = { commandId: "command_detach", sessionId: "session_01" };
  const attachment = {
    executor: "claude-code",
    nativeId: "0e1c9f7a-1b2c-4d5e-8f90-1234567890ab",
    writer: "external",
  } as const;
  const previewed = {
    ...change,
    attachment,
    inputDigest: "a".repeat(64),
    method: "session.detach.preview",
    proof: "B".repeat(43),
    validUntil: at,
  } as const;
  assert.deepEqual(
    await clientFor(previewed).call("session.detach.preview", change, options),
    previewed,
  );
  const {
    attachment: _attachment,
    method: _method,
    ...confirmation
  } = previewed;
  const confirmed = {
    attachment,
    commandId: change.commandId,
    delivery: "new",
    method: "session.detach.confirm",
    receipt: {
      ...renamed.receipt,
      commandId: change.commandId,
      method: "session.detach.confirm",
      target: { id: "session_01", type: "session" },
    },
    sessionId: "session_01",
  } as const;
  assert.deepEqual(
    await clientFor(confirmed).call(
      "session.detach.confirm",
      confirmation,
      options,
    ),
    confirmed,
  );
  await assert.rejects(
    clientFor(confirmed).call(
      "session.detach.confirm",
      { ...confirmation, sessionId: "session_other" },
      options,
    ),
    hasCode("outcome_unknown"),
  );
});

/** An `editor.open` answer whose receipt targets `id`. */
const openedFor = (kind: "project" | "session", id: string) =>
  ({
    commandId: "command_editor",
    delivery: "new",
    editor: { id: "configured", label: "my-editor" },
    method: "editor.open",
    receipt: {
      ...renamed.receipt,
      commandId: "command_editor",
      method: "editor.open",
      target: { id, type: "editor" },
    },
    target: { id, kind },
  }) as const;

void test("the typed call opens an editor and verifies its receipt targets the Session or Project the request named", async () => {
  const bySession = openedFor("session", "session_01");
  const byProject = openedFor("project", "project_01");
  assert.deepEqual(
    await clientFor(bySession).call(
      "editor.open",
      { commandId: "command_editor", sessionId: "session_01" },
      options,
    ),
    bySession,
  );
  assert.deepEqual(
    await clientFor(byProject).call(
      "editor.open",
      { commandId: "command_editor", projectId: "project_01" },
      options,
    ),
    byProject,
  );
  await assert.rejects(
    clientFor(bySession).call(
      "editor.open",
      { commandId: "command_editor", sessionId: "session_other" },
      options,
    ),
    hasCode("outcome_unknown"),
  );
});

void test("the typed call returns a setup preview and verifies the receipt of the approval", async () => {
  const previewed = {
    approved: false,
    commandId: "command_setup",
    expectedRevision: "2",
    inputDigest: "a".repeat(64),
    method: "session.setup.preview",
    proof: "B".repeat(43),
    sessionId: "session_01",
    setup: {
      command: ["bash", "scripts/setup.sh"],
      files: [{ path: "scripts/setup.sh", sha256: "d".repeat(64) }],
    },
    setupDigest: "c".repeat(64),
    validUntil: at,
  } as const;
  const {
    approved: _approved,
    method: _method,
    setup: _setup,
    ...confirmation
  } = previewed;
  assert.deepEqual(
    await clientFor(previewed).call(
      "session.setup.preview",
      { commandId: previewed.commandId, sessionId: previewed.sessionId },
      options,
    ),
    previewed,
  );
  const approved = {
    delivery: "new",
    method: "session.setup.confirm",
    receipt: {
      ...renamed.receipt,
      commandId: confirmation.commandId,
      method: "session.setup.confirm",
    },
    sessionId: confirmation.sessionId,
    setupDigest: confirmation.setupDigest,
  } as const;
  assert.deepEqual(
    await clientFor(approved).call(
      "session.setup.confirm",
      confirmation,
      options,
    ),
    approved,
  );
  await assert.rejects(
    clientFor(approved).call(
      "session.setup.confirm",
      { ...confirmation, commandId: "command_other" },
      options,
    ),
    hasCode("outcome_unknown"),
  );
});

void test("the typed call reads a Node's placement for one executor, and refuses an answer with no reason for a refusal", async () => {
  const placement = {
    capacity: { activeSessions: 0, maximumActiveSessions: 8 },
    executor: { accounts: 0, id: "codex-cli", registered: true },
    login: "signed-out",
    method: "session.placement.show",
    ready: false,
    reason: "Every codex-cli account is disabled or signed out.",
    refusal: { code: "configuration_invalid" },
  } as const;
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(placement, seen).call(
      "session.placement.show",
      { executor: "codex-cli" },
      options,
    ),
    placement,
  );
  assert.deepEqual(seen, [
    {
      method: "session.placement.show",
      parameters: { executor: "codex-cli" },
    },
  ]);
  const { reason: _reason, ...silent } = placement;
  await assert.rejects(
    clientFor(silent).call(
      "session.placement.show",
      { executor: "codex-cli" },
      options,
    ),
    hasCode("invalid_response"),
  );
});

void test("the typed call returns a steer preview and verifies the receipt of the turn the confirmation sent", async () => {
  const steerTurn = {
    createdAt: at,
    id: "turn_02",
    input: { text: "Use the other API.", type: "text" },
    revision: "1",
    schemaVersion: 1,
    sessionId: "session_01",
    sessionRevision: "5",
    state: "queued",
    updatedAt: at,
  } as const;
  const previewed = {
    commandId: "command_steer",
    expectedRevision: "4",
    input: steerTurn.input,
    inputDigest: "a".repeat(64),
    method: "turn.steer.preview",
    path: "interrupt-restart",
    proof: "B".repeat(43),
    turnId: "turn_01",
    validUntil: at,
  } as const;
  const { method: _method, path: _path, ...confirmation } = previewed;
  const {
    inputDigest: _digest,
    proof: _proof,
    validUntil: _until,
    ...input
  } = confirmation;
  assert.deepEqual(
    await clientFor(previewed).call("turn.steer.preview", input, options),
    previewed,
  );
  const steered = {
    delivery: "new",
    method: "turn.steer.confirm",
    path: "interrupt-restart",
    receipt: {
      ...renamed.receipt,
      commandId: confirmation.commandId,
      method: "turn.send",
      target: { id: steerTurn.id, type: "turn" },
    },
    source: { ...steerTurn, id: "turn_01", state: "interrupted" },
    turn: steerTurn,
  } as const;
  assert.deepEqual(
    await clientFor(steered).call("turn.steer.confirm", confirmation, options),
    steered,
  );
  await assert.rejects(
    clientFor(steered).call(
      "turn.steer.confirm",
      { ...confirmation, commandId: "command_other" },
      options,
    ),
    hasCode("outcome_unknown"),
  );
  await assert.rejects(
    clientFor({
      ...steered,
      receipt: {
        ...steered.receipt,
        target: { id: "turn_other", type: "turn" },
      },
    }).call("turn.steer.confirm", confirmation, options),
    hasCode("outcome_unknown"),
  );
});

void test("the typed call refuses another method's answer and invalid input", async () => {
  await assert.rejects(
    clientFor(renamed).call(
      "reference.resolve",
      { kind: "session", reference: "x" },
      options,
    ),
    hasCode("invalid_response"),
  );
  const seen: unknown[] = [];
  await assert.rejects(
    clientFor(resolved, seen).call(
      "reference.resolve",
      { kind: "session" },
      options,
    ),
    hasCode("invalid_request"),
  );
  assert.deepEqual(seen, []);
});

void test("the typed call refuses an operation that is not call-bound before sending", async () => {
  const seen: unknown[] = [];
  const call = clientFor(resolved, seen).call as (
    method: string,
    parameters: unknown,
    requestOptions: typeof options,
  ) => Promise<unknown>;
  await assert.rejects(
    call("session.show", { sessionId: "session_01" }, options),
    hasCode("invalid_request"),
  );
  assert.deepEqual(seen, []);
});

void test("a Session command sends with its turn's receipt, or returns a preview that echoes the command ID", async () => {
  const command = {
    command: "compact",
    commandId: "command_compact",
    expectedRevision: "2",
    sessionId: "session_01",
  } as const;
  const turn = {
    createdAt: at,
    id: "turn_01",
    input: { text: "/compact", type: "text" },
    revision: "1",
    schemaVersion: 1,
    sessionId: "session_01",
    sessionRevision: "3",
    state: "queued",
    updatedAt: at,
  } as const;
  const sent = {
    class: "read-only",
    delivery: "new",
    method: "session.command.send",
    outcome: "sent",
    receipt: {
      ...renamed.receipt,
      commandId: command.commandId,
      method: "turn.send",
      target: { id: "turn_01", type: "turn" },
    },
    turn,
  } as const;
  const previewed = {
    ...command,
    class: "mutating",
    inputDigest: "a".repeat(64),
    method: "session.command.send",
    outcome: "preview",
    proof: "B".repeat(43),
    validUntil: at,
  } as const;
  const call = (result: unknown) =>
    clientFor(result).call("session.command.send", command, options);
  assert.deepEqual(await call(sent), sent);
  assert.deepEqual(await call(previewed), previewed);
  await assert.rejects(
    call({ ...previewed, commandId: "command_other" }),
    hasCode("outcome_unknown"),
  );
  await assert.rejects(
    call({ ...sent, receipt: { ...sent.receipt, commandId: "command_other" } }),
    hasCode("outcome_unknown"),
  );
});

void test("a browser action returns the receipt it is bound to, and a foreign one fails closed", async () => {
  const action = {
    action: "click",
    commandId: "command_click",
    ref: "e4",
    sessionId: "session_01",
  } as const;
  const acted = {
    action: "click",
    commandId: action.commandId,
    delivery: "new",
    method: "browser.act",
    page: { title: "Example", url: "https://example.com/" },
    receipt: {
      ...renamed.receipt,
      commandId: action.commandId,
      method: "browser.act",
      target: { id: "session_01", type: "browser" },
    },
    ref: "e4",
    sessionId: "session_01",
  } as const;
  const call = (result: unknown) =>
    clientFor(result).call("browser.act", action, options);
  assert.deepEqual(await call(acted), acted);
  await assert.rejects(
    call({
      ...acted,
      receipt: { ...acted.receipt, commandId: "command_other" },
    }),
    hasCode("outcome_unknown"),
  );
});

void test("the call-bound operations are the descriptors that bind the typed call", () => {
  const complete: [
    Exclude<LocalNodeCallMethod, (typeof LOCAL_NODE_CALL_ENTRIES)[number][0]>,
  ] extends [never]
    ? true
    : never = true;
  assert.equal(complete, true);
  assert.deepEqual(LOCAL_NODE_CALL_METHODS, [
    "session.fork.preview",
    "session.fork.confirm",
    "session.switch.preview",
    "session.switch.confirm",
    "session.placement.show",
    "session.defaults.show",
    "session.search",
    "session.setup.preview",
    "session.setup.confirm",
    "session.rename",
    "session.tools.set.preview",
    "session.tools.set.confirm",
    "session.settings.set",
    "session.pin",
    "session.unarchive",
    "session.read.mark",
    "session.snooze.set",
    "session.snooze.clear",
    "session.git.status",
    "session.git.ship.preview",
    "session.git.ship.confirm",
    "session.background.list",
    "session.background.mark",
    "session.background.cancel.preview",
    "session.background.cancel.confirm",
    "turn.steer.preview",
    "turn.steer.confirm",
    "session.spawn.preview",
    "session.spawn.confirm",
    "session.spawn.record",
    "session.spawn-caps.show",
    "session.spawn-caps.preview",
    "session.spawn-caps.confirm",
    "project.discover",
    "workspace.branches.list",
    "workspace.code-host.show",
    "workspace.code-host.access.show",
    "workspace.code-host.pull-requests.list",
    "workspace.code-host.issues.list",
    "connection.executors.list",
    "connection.executors.show",
    "session.detach.preview",
    "session.detach.confirm",
    "reference.resolve",
    "migration.plan.check",
    "events.read",
    "pr.merge.preview",
    "pr.merge.confirm",
    "session.pause.preview",
    "session.pause.confirm",
    "session.command.list",
    "session.command.send",
    "session.command.preview",
    "session.command.confirm",
    "session.tools.show",
    "browser.open",
    "browser.navigate",
    "browser.snapshot",
    "browser.act",
    "browser.screenshot",
    "browser.close",
    "source-control.status",
    "source-control.repositories.list",
    "editor.list",
    "editor.open",
  ]);
  assert.deepEqual(
    LOCAL_NODE_CALL_ENTRIES,
    MAIA_FEATURE_OPERATIONS.filter(
      ({ sdk }) => sdk !== false && sdk.operation === "call",
    ).map(({ method, policy }) => [method, policy.idempotency]),
  );
});

void test("settings set transports an explicit default effort with the model atomically", async () => {
  const parameters = {
    commandId: "command_default",
    effort: JSON.parse("null") as null,
    expectedRevision: "1",
    model: "plain",
    sessionId: "session_01",
  };
  const result = {
    ...renamed,
    method: "session.settings.set",
    receipt: {
      ...renamed.receipt,
      commandId: parameters.commandId,
      method: "session.settings.set",
    },
    session: {
      ...session,
      executor: {
        connectionId: "connection_01",
        kind: "codex-cli",
        model: "plain",
      },
    },
  };
  const seen: unknown[] = [];
  await clientFor(result, seen).call("session.settings.set", parameters, {
    messageId: "request_default",
  });
  assert.deepEqual(seen, [{ method: "session.settings.set", parameters }]);
});
