// Inert synthetic Node for the Work cockpit journeys. It answers the real
// SDK envelopes the exported client sends through the Desktop bridge
// commands, keeps compare-and-set and command-ID idempotency and records
// every request in `globalThis.__COCKPIT__.calls`. Each run of this script
// adds one Node: the local one first, then each reachable remote Node of
// `remotes` (records in `__COCKPIT_REMOTE_<name>__`); the last run installs
// the bridge, which routes `remote:<name>` targets. Never part of the product.
/** @typedef {Record<string, unknown>} CockpitParameters */
/** @typedef {{ messageId: string, payload: { method: string, parameters: CockpitParameters } }} CockpitEnvelope */
/** @typedef {{ fixture?: Partial<CockpitConfig>, host: string, name: string, state: string, unreachable?: string }} CockpitRemote */
/** @typedef {{ connections: number, exposed: string[], failEvery: number, idBase?: number, maxConcurrent: number, projectsPerWorkspace: number, prompted: string[], remotes?: CockpitRemote[], restedSessions?: string[], sessionsPerProject: number, turnsPerSession: number, workspaces: number }} CockpitConfig */
/** @typedef {{ attach: (parameters: never) => void, callbacks: Map<number, (message: unknown) => void>, answer: (envelope: CockpitEnvelope) => unknown, record: { declineNextSheet: boolean, sheets: string[] }, status: (envelope: CockpitEnvelope) => unknown }} CockpitNode */
/** @typedef {{ baseRef: string, baseRevision: string, branch: string, setup: string, state: string }} CockpitWorktree */
/** @typedef {{ createdAt: string, executor: { connectionId: string, kind: string }, id: string, projectId: string, revision: string, schemaVersion: number, state: string, updatedAt: string, workspaceId: string, workspaceRevision: string, worktree?: CockpitWorktree }} CockpitSession */
/** @typedef {{ createdAt: string, id: string, input: { text: string, type: string }, responseText?: string, revision: string, schemaVersion: number, sessionId: string, sessionRevision: string, state: string, updatedAt: string }} CockpitTurn */
(() => {
  const fixtureConfig = /** @type {CockpitConfig} */ (
    Reflect.get(globalThis, "__COCKPIT_FIXTURE__")
  );
  const registered = fixtureConfig.remotes ?? [];
  const reachable = registered.filter(
    (remote) => remote.state === "ready" && remote.unreachable === undefined,
  );
  const built = /** @type {Map<string, CockpitNode>} */ (
    Reflect.get(globalThis, "__COCKPIT_NODES__") ?? new Map()
  );
  Reflect.set(globalThis, "__COCKPIT_NODES__", built);
  const remote = built.size === 0 ? undefined : reachable[built.size - 1];
  /** @type {CockpitConfig} */
  const config =
    remote === undefined
      ? fixtureConfig
      : { ...fixtureConfig, ...remote.fixture, remotes: [] };
  // Each Node numbers its Workspaces, Projects and Sessions from its own base.
  const base = config.idBase ?? built.size * 1000;
  const at = "2026-10-02T10:00:00.000Z";
  const nil = /** @type {null} */ (JSON.parse("null"));
  const node = {
    /** @type {{ method: string, parameters: CockpitParameters }[]} */
    calls: [],
    /** @type {Map<string, CockpitParameters>} */
    commands: new Map(),
    /** Answers the next emulated native confirmation with a decline. */
    declineNextSheet: false,
    /** The count of oldest events the Node pruned from each Session. */
    prunedEvents: 0,
    /** @type {Map<string, CockpitSession>} */
    sessions: new Map(),
    /** Methods that met the emulated native confirmation, in order. */
    /** @type {string[]} */
    sheets: [],
    /** @type {Map<string, CockpitTurn>} */
    turns: new Map(),
  };
  Reflect.set(
    globalThis,
    remote === undefined ? "__COCKPIT__" : `__COCKPIT_REMOTE_${remote.name}__`,
    node,
  );

  /** @param {unknown} value */
  const text = (value) => (typeof value === "string" ? value : "");
  /** @param {CockpitParameters} parameters @param {string} name */
  const field = (parameters, name) => text(parameters[name]);
  /** @param {string} id */
  const suffix = (id) => id.split("_")[1] ?? "0";

  /** @param {number} project @param {number} index */
  const stateOf = (project, index) => {
    if (index === 0 && project % config.failEvery === 0) return "failed";
    if (index === 1 && project % config.failEvery === 1)
      return "waiting-approval";
    return index === 0 ? "running" : "idle";
  };
  const projectCount = config.workspaces * config.projectsPerWorkspace;
  Array.from({ length: projectCount }, (_, project) =>
    Array.from({ length: config.sessionsPerProject }, (__, index) => {
      const id = `session_${String(base + project)}_${String(index)}`;
      node.sessions.set(id, {
        createdAt: at,
        executor: {
          connectionId: `connection_${String(index % config.connections)}`,
          kind: index % 2 === 0 ? "codex-cli" : "claude-code",
        },
        id,
        projectId: `project_${String(base + project)}`,
        revision: "3",
        schemaVersion: 4,
        state: stateOf(project, index),
        updatedAt: `2026-10-02T09:${String(index % 60).padStart(2, "0")}:${String(project % 60).padStart(2, "0")}.000Z`,
        workspaceId: `workspace_${String(base + project)}`,
        workspaceRevision: "1",
      });
      return id;
    }),
  );
  // A running Session (the first of Project 1) carries a short history.
  Array.from({ length: config.turnsPerSession }, (_, index) => {
    const id = `turn_seed_${String(index)}`;
    node.turns.set(id, {
      createdAt: at,
      id,
      input: { text: `Seed task ${String(index)}`, type: "text" },
      responseText: `Seed reply ${String(index)}`,
      revision: "2",
      schemaVersion: 1,
      sessionId: `session_${String(base + 1)}_0`,
      sessionRevision: "3",
      state: "completed",
      updatedAt: at,
    });
    return id;
  });

  // The streaming Session (the first of Project 4) codes in a worktree and
  // runs one turn whose items the attach relay below streams.
  const STREAMING = "session_4_0";
  const streaming = node.sessions.get(STREAMING);
  if (streaming !== undefined)
    node.sessions.set(STREAMING, {
      ...streaming,
      worktree: {
        baseRef: "main",
        baseRevision: "a".repeat(40),
        branch: `maia/${STREAMING}`,
        setup: "none",
        state: "active",
      },
    });
  node.turns.set("turn_live", {
    createdAt: at,
    id: "turn_live",
    input: { text: "Fix the failing test", type: "text" },
    revision: "1",
    schemaVersion: 1,
    sessionId: STREAMING,
    sessionRevision: "3",
    state: "running",
    updatedAt: at,
  });

  class CockpitRefusal extends Error {
    /** @param {string} code @param {string} [detail] */
    constructor(code, detail = "Synthetic refusal.") {
      super(detail);
      this.code = code;
    }
  }

  /** @typedef {{ createdAt: string, id: string, name: string, revision: string, schemaVersion: string, updatedAt: string }} CockpitContainer */
  /** @type {CockpitContainer[]} */
  const containers = Array.from({ length: config.workspaces }, (_, index) => ({
    createdAt: at,
    id: `container_${String(base + index)}`,
    name: `Workspace ${String(base + index)}`,
    revision: "1",
    schemaVersion: "maia.container/v1",
    updatedAt: at,
  }));
  /** @type {{ configRoot: { kind: string, path?: string }, connectionId: string, createdAt: string, executor: string, gateway?: { baseUrl: string }, limitedUntil: null, maxConcurrentSessions: number, name: string, revision: string, schemaVersion: string, state: string, updatedAt: string }[]} */
  const connections = Array.from(
    { length: config.connections },
    (_, index) => ({
      configRoot: { kind: "system-default" },
      connectionId: `connection_${String(index)}`,
      createdAt: at,
      executor: index % 2 === 0 ? "codex-cli" : "claude-code",
      limitedUntil: nil,
      maxConcurrentSessions: config.maxConcurrent,
      name: `account-${String(index)}`,
      revision: "1",
      schemaVersion: "maia.connection/v1",
      state: "enabled",
      updatedAt: at,
    }),
  );

  connections.push({
    configRoot: { kind: "maia-managed", path: "/tmp/maia-gateway" },
    connectionId: "connection_gateway",
    createdAt: at,
    executor: "gateway",
    gateway: { baseUrl: "https://gateway.example" },
    limitedUntil: nil,
    maxConcurrentSessions: config.maxConcurrent,
    name: "team-gateway",
    revision: "1",
    schemaVersion: "maia.connection/v1",
    state: "enabled",
    updatedAt: at,
  });

  /** @template T @param {readonly T[]} items @param {CockpitParameters} parameters */
  const page = (items, parameters) => {
    const start = Number(field(parameters, "afterCursor") || "0");
    const limit = Number(parameters.limit);
    return {
      items: items.slice(start, start + limit),
      ...(start + limit < items.length
        ? { nextCursor: String(start + limit) }
        : {}),
    };
  };
  /** @param {CockpitParameters} parameters @param {string} method @param {{ id: string, revision: string, type: string }} target */
  const receipt = (parameters, method, target) => ({
    actorId: "operator_local",
    aggregateRevision: target.revision,
    commandId: field(parameters, "commandId"),
    createdAt: at,
    eventCursor: "1",
    method,
    receiptId: `receipt_${field(parameters, "commandId")}`,
    schemaVersion: 1,
    state: "succeeded",
    target: { id: target.id, type: target.type },
    updatedAt: at,
  });
  /** Same command, same answer: the Node's idempotency. @param {CockpitParameters} parameters @param {() => CockpitParameters} run */
  const once = (parameters, run) => {
    const commandId = field(parameters, "commandId");
    const stored = node.commands.get(commandId);
    if (stored !== undefined) return { ...stored, delivery: "duplicate" };
    const result = run();
    node.commands.set(commandId, result);
    return { ...result, delivery: "new" };
  };
  /** @param {CockpitSession} session @param {string} state */
  const bump = (session, state) => {
    const next = {
      ...session,
      revision: String(Number(session.revision) + 1),
      state,
    };
    node.sessions.set(next.id, next);
    return next;
  };
  /** @param {CockpitParameters} parameters */
  const sessionAt = (parameters) => {
    const session = node.sessions.get(field(parameters, "sessionId"));
    if (session === undefined) throw new CockpitRefusal("not_found");
    return session;
  };
  /** @param {CockpitParameters} parameters */
  const atRevision = (parameters) => {
    const session = sessionAt(parameters);
    if (session.revision !== parameters.expectedRevision)
      throw new CockpitRefusal("storage_conflict");
    return session;
  };
  /** @param {string} connectionId */
  const liveOn = (connectionId) =>
    [...node.sessions.values()].filter(
      (session) =>
        session.id.startsWith("session_new_") &&
        session.executor.connectionId === connectionId &&
        (session.state === "starting" || session.state === "running"),
    ).length;
  /** @param {string} method @param {CockpitParameters} parameters @param {CockpitSession} session */
  const sessionResult = (method, parameters, session) => ({
    method,
    receipt: receipt(parameters, method, { ...session, type: "session" }),
    session,
  });
  /** @param {string} sessionId */
  const turnsOf = (sessionId) =>
    [...node.turns.values()].filter((turn) => turn.sessionId === sessionId);
  /** @param {string} turnId */
  const turnAt = (turnId) => {
    const turn = node.turns.get(turnId);
    if (turn === undefined) throw new CockpitRefusal("not_found");
    return turn;
  };

  // The live item stream (`session.attach`) the native relay would carry:
  // records per Session with owner sequences, one open attachment per
  // Session and the Tauri channel callbacks frames go to.
  /** @typedef {{ kind: string, [key: string]: unknown }} StreamItem */
  /** @typedef {Record<string, unknown> & { sequence: number, type: string }} StreamRecord */
  /** @typedef {{ attachId: string, channel: number, index: number }} Attachment */
  const EPOCH = "instance_cockpit";
  const streams = {
    /** @type {Map<string, Attachment>} */
    attachments: new Map(),
    /** @type {Map<number, (message: unknown) => void>} */
    callbacks: new Map(),
    /** @type {Map<string, Map<string, { item: StreamItem, text: string }>>} */
    open: new Map(),
    /** @type {Map<string, StreamRecord[]>} */
    records: new Map(),
    /** @type {{ attachId: string, parameters: CockpitParameters }[]} */
    subscribes: [],
  };
  /** @param {string} sessionId @param {Record<string, unknown>} frame */
  const emit = (sessionId, frame) => {
    const attachment = streams.attachments.get(sessionId);
    if (attachment === undefined) return;
    const callback = streams.callbacks.get(attachment.channel);
    const text = JSON.stringify({
      correlationId: attachment.attachId,
      operationId: "session.attach",
      protocolVersion: "maia.protocol/v1alpha1",
      schemaVersion: "maia.node-api/v1",
      streamId: `stream_${attachment.attachId}`,
      terminal: false,
      ...frame,
    });
    callback?.({ index: attachment.index, message: { kind: "frame", text } });
    attachment.index += 1;
  };
  /** @param {string} sessionId */
  const openItems = (sessionId) => {
    const open =
      streams.open.get(sessionId) ??
      /** @type {Map<string, { item: StreamItem, text: string }>} */ (
        new Map()
      );
    streams.open.set(sessionId, open);
    return open;
  };
  /** Assigns the next owner sequence and keeps open item text. @param {string} sessionId @param {string} turnId @param {Record<string, unknown>} body */
  const record = (sessionId, turnId, body) => {
    const list = streams.records.get(sessionId) ?? [];
    streams.records.set(sessionId, list);
    const next = /** @type {StreamRecord} */ ({
      epoch: EPOCH,
      recordedAt: at,
      schemaVersion: "maia.session-stream/v1",
      sequence: list.length + 1,
      sessionId,
      turnId,
      type: "",
      ...body,
    });
    list.push(next);
    const open = openItems(sessionId);
    const itemId = text(next.itemId);
    if (next.type === "item.started")
      open.set(itemId, {
        item: /** @type {StreamItem} */ (next.item),
        text: text(Reflect.get(new Object(next.item), "text")),
      });
    const current = open.get(itemId);
    if (next.type === "item.delta" && current !== undefined)
      current.text += text(next.delta);
    if (next.type === "item.completed") open.delete(itemId);
    return next;
  };
  /** Appends records and sends them to an open attachment. @param {string} sessionId @param {string} turnId @param {Record<string, unknown>[]} bodies */
  const push = (sessionId, turnId, bodies) => {
    const records = bodies.map((body) => record(sessionId, turnId, body));
    emit(sessionId, { data: { records }, kind: "records" });
  };
  /** The Node asks the viewer to reattach after its cursor. @param {string} sessionId */
  const resync = (sessionId) => {
    emit(sessionId, {
      data: { reason: "backpressure", recovery: "reattach-after-cursor" },
      kind: "resync",
      terminal: true,
    });
    streams.attachments.delete(sessionId);
  };
  /** The Node ends the attachment with an error frame. @param {string} sessionId */
  const fail = (sessionId) => {
    emit(sessionId, {
      data: {
        error: {
          code: "unavailable",
          message: "The Node is restarting.",
          retryable: false,
        },
      },
      kind: "error",
      terminal: true,
    });
    streams.attachments.delete(sessionId);
  };
  /** @param {string} itemId @param {StreamItem} item */
  const finished = (itemId, item) => [
    { item, itemId, type: "item.started" },
    { item, itemId, status: "completed", type: "item.completed" },
  ];
  // The running turn of the streaming Session, every item kind included.
  [
    { type: "turn.started" },
    ...finished("item_2", {
      kind: "message",
      role: "user",
      text: "Fix the failing test",
    }),
    ...finished("item_4", {
      kind: "reasoning",
      text: "Reading the failing test first.",
    }),
    ...finished("item_6", {
      arguments: '{"path":"src/app.ts"}',
      kind: "tool_call",
      name: "read_file",
      output: "export const app = 1;",
    }),
    ...finished("item_8", {
      command: "pnpm test",
      exitCode: 1,
      kind: "command",
      output: "1 failing: expected 2, got 1",
    }),
    ...finished("item_10", {
      changes: [{ change: "update", path: "src/app.ts" }],
      kind: "file_change",
    }),
    ...finished("item_12", {
      kind: "error",
      message: "Rate limited; retrying.",
      retrying: true,
    }),
    ...finished("item_14", {
      cachedInputTokens: 0,
      inputTokens: 3800,
      kind: "usage",
      outputTokens: 400,
      reasoningOutputTokens: 0,
      totalTokens: 4200,
    }),
    {
      item: {
        approvalId: "approval_live",
        kind: "approval_request",
        summary: "Run `rm -rf build`?",
      },
      itemId: "item_16",
      type: "item.started",
    },
    {
      item: { kind: "message", role: "assistant", text: "" },
      itemId: "item_17",
      type: "item.started",
    },
    {
      delta: "The test **fails** because `app` is 1. ",
      itemId: "item_17",
      type: "item.delta",
    },
  ].forEach((body) => record(STREAMING, "turn_live", body));

  /** Attaches after the cursor: replay, `synchronized`, then live records. @param {{ attachId: string, frames: { id: number }, subscribe: { parameters: CockpitParameters } }} parameters */
  const attach = ({ attachId, frames, subscribe }) => {
    const sessionId = field(subscribe.parameters, "sessionId");
    streams.subscribes.push({ attachId, parameters: subscribe.parameters });
    streams.attachments.set(sessionId, {
      attachId,
      channel: frames.id,
      index: 0,
    });
    const after = Number(
      Reflect.get(new Object(subscribe.parameters.after), "sequence") ?? 0,
    );
    const replay = (streams.records.get(sessionId) ?? []).filter(
      (item) => item.sequence > after,
    );
    emit(sessionId, {
      data: { epoch: EPOCH, mode: "replay", sessionId },
      kind: "attached",
    });
    if (replay.length > 0)
      emit(sessionId, { data: { records: replay }, kind: "records" });
    emit(sessionId, {
      data: {
        openItems: [],
        sequence: streams.records.get(sessionId)?.length ?? 0,
      },
      kind: "synchronized",
    });
  };

  /** Settles the open items and the turn as interrupted on the stream. @param {CockpitTurn} turn */
  const streamInterrupt = (turn) => {
    push(turn.sessionId, turn.id, [
      ...[...openItems(turn.sessionId)].map(([itemId, open]) => ({
        item: {
          ...open.item,
          ...("text" in open.item ? { text: open.text } : {}),
        },
        itemId,
        status: "interrupted",
        type: "item.completed",
      })),
      { status: "interrupted", type: "turn.completed" },
    ]);
  };

  /** @param {CockpitParameters} parameters */
  const interruptTurn = (parameters) =>
    once(parameters, () => {
      const turn = turnAt(field(parameters, "turnId"));
      if (turn.revision !== parameters.expectedRevision)
        throw new CockpitRefusal("storage_conflict");
      const interrupted = {
        ...turn,
        revision: String(Number(turn.revision) + 1),
        state: "interrupted",
      };
      node.turns.set(turn.id, interrupted);
      streamInterrupt(interrupted);
      const target = {
        id: turn.id,
        revision: interrupted.revision,
        type: "turn",
      };
      return {
        method: "turn.interrupt",
        receipt: receipt(parameters, "turn.interrupt", target),
        turn: interrupted,
      };
    });

  const APPROVAL_DIGEST = `sha256:${"c".repeat(64)}`;
  /** The streaming Session's one command approval. @param {string} [decision] */
  const approval = (decision) => ({
    approvalId: "approval_live",
    createdAt: at,
    executor: "codex-cli",
    expiresAt: "2026-10-02T10:10:00.000Z",
    forSessionOffered: false,
    kind: "command",
    requestDigest: APPROVAL_DIGEST,
    ...(decision === undefined
      ? { revision: "1", status: "pending" }
      : {
          resolution: { actorId: "operator_local", resolvedAt: at },
          revision: "2",
          status: decision === "deny" ? "denied" : "approved",
        }),
    schemaVersion: "maia.approval/v1",
    sessionId: STREAMING,
    summary: "Run `rm -rf build`?",
    turnId: "turn_live",
    workspaceId: "workspace_4",
  });
  /** @type {{ decision: string | undefined }} */
  const approvals = { decision: undefined };
  const showApproval = () => ({
    approval: approval(approvals.decision),
    method: "approval.show",
  });
  /** Settles the approval item on the stream too. @param {CockpitParameters} parameters */
  const respondApproval = (parameters) =>
    once(parameters, () => {
      if (parameters.requestDigest !== APPROVAL_DIGEST)
        throw new CockpitRefusal("approval_digest_mismatch");
      approvals.decision = field(parameters, "decision");
      const decided = approval(approvals.decision);
      push(STREAMING, "turn_live", [
        {
          item: {
            approvalId: "approval_live",
            decision: approvals.decision === "deny" ? "declined" : "approved",
            kind: "approval_request",
            summary: "Run `rm -rf build`?",
          },
          itemId: "item_16",
          status: approvals.decision === "deny" ? "declined" : "completed",
          type: "item.completed",
        },
      ]);
      return {
        approval: decided,
        commandId: field(parameters, "commandId"),
        method: "approval.respond",
        receipt: receipt(parameters, "approval.respond", {
          id: "approval_live",
          revision: "2",
          type: "approval",
        }),
      };
    });

  /** A fixed stat of two files against the base. @param {CockpitParameters} parameters */
  const diffSession = (parameters) => {
    const session = sessionAt(parameters);
    if (session.worktree === undefined)
      throw new CockpitRefusal("invalid_state");
    return {
      baseRevision: session.worktree.baseRevision,
      branch: session.worktree.branch,
      deletions: 42,
      files: [
        {
          deletions: 40,
          insertions: 120,
          path: "apps/client/review.ts",
          status: "modified",
        },
        {
          deletions: 2,
          insertions: 8,
          path: "packages/protocol/review.ts",
          status: "added",
        },
      ].map((file) =>
        file.status === "added" ? { ...file, deletions: 0 } : file,
      ),
      insertions: 128,
      method: "session.diff",
      sessionId: session.id,
      totalFiles: 2,
    };
  };

  /** Stops the Session and keeps its branch; the worktree goes later. @param {CockpitParameters} parameters */
  const archiveSession = (parameters) =>
    once(parameters, () => {
      const current = atRevision(parameters);
      if (current.worktree?.state !== "active")
        throw new CockpitRefusal("invalid_state");
      const session = {
        ...bump(current, "stopped"),
        worktree: { ...current.worktree, state: "archived" },
      };
      node.sessions.set(session.id, session);
      return {
        ...sessionResult("session.archive", parameters, session),
        archive: {
          branch: current.worktree.branch,
          branchRevision: "b".repeat(40),
          pruneAfter: at,
          snapshot: "committed",
        },
      };
    });

  /** A gateway runs the executor the request names, on its model. @param {CockpitParameters} parameters @param {{ connectionId: string, executor: string } | undefined} connection */
  const executorOf = (parameters, connection) => ({
    connectionId: connection?.connectionId ?? "connection_0",
    kind:
      connection?.executor === "gateway"
        ? field(parameters, "executor")
        : (connection?.executor ?? "codex-cli"),
    ...(parameters.model === undefined
      ? {}
      : { model: field(parameters, "model") }),
  });

  /** @param {CockpitParameters} parameters */
  const createSession = (parameters) =>
    once(parameters, () => {
      const connection =
        connections.find(
          (item) => item.connectionId === parameters.connectionId,
        ) ??
        connections.find((item) => item.executor === parameters.executor) ??
        connections[0];
      const workspaceId = field(parameters, "workspaceId");
      const session = {
        createdAt: at,
        executor: executorOf(parameters, connection),
        id: `session_new_${String(base + node.sessions.size)}`,
        projectId: `project_${suffix(workspaceId)}`,
        revision: "1",
        schemaVersion: 4,
        state: "idle",
        updatedAt: at,
        workspaceId,
        workspaceRevision: "1",
      };
      node.sessions.set(session.id, session);
      return sessionResult("session.create", parameters, session);
    });

  /** @param {CockpitParameters} parameters */
  const listEvents = (parameters) => {
    const sessionId = field(parameters, "sessionId");
    const events = turnsOf(sessionId).map((turn, index) => ({
      commandId: `command_${turn.id}`,
      eventType: "turn.queued",
      globalCursor: String(index + 1),
      payload: { inputDigest: "a".repeat(64), turnId: turn.id },
      recordedAt: at,
      schemaVersion: 4,
      sessionCursor: String(index + 1),
      sessionId,
    }));
    const asked = Number(field(parameters, "afterSessionCursor"));
    const pruned = Math.min(node.prunedEvents, events.length);
    const after = Math.max(asked, pruned);
    const items = events.slice(after, after + Number(parameters.limit));
    return {
      headSessionCursor: String(events.length),
      items,
      method: "session.events.list",
      ...(asked < pruned ? { oldestRetainedCursor: String(pruned + 1) } : {}),
      ...(after + items.length < events.length
        ? { nextSessionCursor: String(after + items.length) }
        : {}),
      sessionId,
    };
  };

  /** The first running Session's runtime stalls; the others work. */
  const stalledId = () =>
    [...node.sessions.values()].find((session) => session.state === "running")
      ?.id;
  /** The Node's attention rule, as this fixture reports it. */
  /** @param {CockpitSession} session */
  const attentionOf = (session) => {
    if (session.state === "failed") return "failed";
    if (session.state === "waiting-approval") return "approval_pending";
    return session.id === stalledId() ? "stalled" : undefined;
  };
  /** @param {CockpitSession} session */
  const withAttention = (session) => {
    const attention = attentionOf(session);
    return attention === undefined ? {} : { attention };
  };
  /** @param {CockpitSession} session */
  const healthOf = (session) => {
    if (session.id === stalledId()) return "stalled";
    return (config.restedSessions ?? []).includes(session.id)
      ? "idle"
      : "working";
  };
  /** @param {CockpitSession} session */
  const runtimeOf = (session) => ({
    activity: {
      declinedRequests: 0,
      eventCount: 3,
      idleMilliseconds: session.id === stalledId() ? 400_000 : 1000,
    },
    health: healthOf(session),
    runtime: session.executor.kind,
    runtimeThreadId: `thread_${session.id}`,
    startedAt: at,
  });
  /** Live runtimes, or the Sessions a request names. @param {CockpitParameters} parameters */
  const observe = (parameters) => {
    const named = parameters.sessionIds;
    const sessions = Array.isArray(named)
      ? named.flatMap((id) => {
          const session = node.sessions.get(text(id));
          return session === undefined ? [] : [session];
        })
      : [...node.sessions.values()]
          .filter((session) => session.state === "running")
          .slice(0, 64);
    return {
      items: sessions.map((session) => ({
        ...withAttention(session),
        ...(session.state === "running" ? { runtime: runtimeOf(session) } : {}),
        sessionId: session.id,
      })),
      method: "session.observe",
      observedAt: at,
      stallAfterSeconds: 180,
    };
  };

  /** @param {CockpitParameters} parameters */
  const inputText = (parameters) => {
    const input = parameters.input;
    return typeof input === "object" && input !== null
      ? text(Reflect.get(input, "text"))
      : "";
  };
  /** @param {CockpitParameters} parameters */
  const sendTurn = (parameters) =>
    once(parameters, () => {
      const session = sessionAt(parameters);
      if (session.state !== "running")
        throw new CockpitRefusal("storage_conflict");
      const turn = {
        createdAt: at,
        id: `turn_new_${String(base + node.turns.size)}`,
        input: { text: inputText(parameters), type: "text" },
        revision: "1",
        schemaVersion: 1,
        sessionId: session.id,
        sessionRevision: session.revision,
        state: "running",
        updatedAt: at,
      };
      node.turns.set(turn.id, turn);
      const target = { id: turn.id, revision: "1", type: "turn" };
      return {
        method: "turn.send",
        receipt: receipt(parameters, "turn.send", target),
        turn,
      };
    });

  /** A wait settles every listed turn with a fixed reply. @param {CockpitParameters} parameters */
  const waitTurns = (parameters) => {
    const ids = parameters.turnIds;
    const turns = (Array.isArray(ids) ? ids : []).map((id) => {
      const turn = turnAt(text(id));
      const settled = {
        ...turn,
        responseText: `Reply to: ${turn.input.text}`,
        revision: "2",
        state: "completed",
      };
      node.turns.set(settled.id, settled);
      return settled;
    });
    return {
      method: "turn.wait",
      satisfied: true,
      turns: turns.map((turn) => ({
        id: turn.id,
        revision: turn.revision,
        sessionId: turn.sessionId,
        state: turn.state,
        updatedAt: at,
      })),
    };
  };

  /** @typedef {{ container: CockpitContainer, project?: { id: string, name: string, revision: string } }} CockpitIndexRow */
  /** One row per Project, one per Workspace without any, in Workspace order. */
  const indexRows = /** @type {CockpitIndexRow[]} */ (
    containers.flatMap((container, index) =>
      config.projectsPerWorkspace === 0
        ? [{ container }]
        : Array.from({ length: config.projectsPerWorkspace }, (_, offset) => {
            const id = String(
              base + index * config.projectsPerWorkspace + offset,
            );
            return {
              container,
              project: {
                id: `project_${id}`,
                name: `Project ${id}`,
                revision: "1",
              },
            };
          }),
    )
  );
  /** @param {CockpitParameters} parameters */
  const listIndex = (parameters) => {
    const paged = page(indexRows, parameters);
    /** @type {{ container: CockpitIndexRow["container"], projectCount: number, projects: NonNullable<CockpitIndexRow["project"]>[] }[]} */
    const items = [];
    paged.items.forEach((row) => {
      const last = items.at(-1);
      const entry =
        last?.container.id === row.container.id
          ? last
          : {
              container: row.container,
              projectCount: config.projectsPerWorkspace,
              projects: [],
            };
      if (entry !== last) items.push(entry);
      if (row.project !== undefined) entry.projects.push(row.project);
    });
    return {
      items,
      method: "container.index.list",
      ...(paged.nextCursor === undefined
        ? {}
        : { nextCursor: paged.nextCursor }),
    };
  };

  /** @typedef {(parameters: CockpitParameters) => unknown} CockpitHandler */
  /** @type {Map<string, CockpitHandler>} */
  const handlers = new Map(
    /** @type {[string, CockpitHandler][]} */ ([
      ["approval.respond", respondApproval],
      ["approval.show", showApproval],
      [
        "connection.detect",
        () => ({
          executors: [
            {
              auth: "none",
              binary: {
                found: true,
                onNodePath: true,
                path: "/usr/local/bin/claude",
              },
              executableApproved: true,
              executor: "claude-code",
            },
            {
              auth: "vendor-login",
              binary: {
                found: true,
                onNodePath: true,
                path: "/usr/local/bin/codex",
              },
              executableApproved: true,
              executor: "codex-cli",
            },
          ],
          method: "connection.detect",
        }),
      ],
      [
        "connection.list",
        (parameters) => ({
          ...page(connections, parameters),
          method: "connection.list",
        }),
      ],
      ["container.index.list", listIndex],
      [
        "node.remote.list",
        () => ({
          method: "node.remote.list",
          nodes: (config.remotes ?? []).map((entry) => ({
            createdAt: at,
            executors: [],
            host: entry.host,
            launcherPath: "/home/deploy/.maia/profiles/default/bridge",
            name: entry.name,
            profile: "default",
            revision: "1",
            root: "/home/deploy/.maia",
            schemaVersion: "maia.remote-node/v1",
            state: entry.state,
            unitName: "maia-node-default.service",
            updatedAt: at,
          })),
        }),
      ],
      ["session.archive", archiveSession],
      ["session.create", createSession],
      ["session.diff", diffSession],
      ["session.events.list", listEvents],
      [
        "session.list",
        (parameters) => {
          const listed = page(
            [...node.sessions.values()].filter(
              (session) =>
                parameters.projectId === undefined ||
                session.projectId === parameters.projectId,
            ),
            parameters,
          );
          return {
            ...listed,
            attention: listed.items.flatMap((session) => {
              const attention = attentionOf(session);
              return attention === undefined
                ? []
                : [{ attention, sessionId: session.id }];
            }),
            method: "session.list",
          };
        },
      ],
      ["session.observe", observe],
      [
        "session.resume",
        (parameters) =>
          once(parameters, () =>
            sessionResult(
              "session.resume",
              parameters,
              bump(atRevision(parameters), "running"),
            ),
          ),
      ],
      [
        "session.show",
        (parameters) => {
          const session = sessionAt(parameters);
          return {
            method: "session.show",
            session:
              session.state === "starting" ? bump(session, "running") : session,
          };
        },
      ],
      [
        "session.start",
        (parameters) =>
          once(parameters, () => {
            const session = atRevision(parameters);
            if (liveOn(session.executor.connectionId) >= config.maxConcurrent)
              throw new CockpitRefusal("saturated");
            return sessionResult(
              "session.start",
              parameters,
              bump(session, "starting"),
            );
          }),
      ],
      [
        "session.stop",
        (parameters) =>
          once(parameters, () =>
            sessionResult(
              "session.stop",
              parameters,
              bump(atRevision(parameters), "stopped"),
            ),
          ),
      ],
      ["turn.interrupt", interruptTurn],
      ["turn.send", sendTurn],
      [
        "turn.show",
        (parameters) => ({
          method: "turn.show",
          turn: turnAt(field(parameters, "turnId")),
        }),
      ],
      ["turn.wait", waitTurns],
      [
        "workspace.list",
        (parameters) => ({
          items: [
            {
              createdAt: at,
              id: `workspace_${suffix(field(parameters, "projectId"))}`,
              kind: "local-main",
              name: "main",
              projectId: field(parameters, "projectId"),
              revision: "1",
              schemaVersion: 1,
              state: "ready",
              updatedAt: at,
            },
          ],
          method: "workspace.list",
        }),
      ],
    ]),
  );

  /** @param {CockpitEnvelope} envelope @param {unknown} payload */
  const respond = (envelope, payload) => ({
    correlationId: envelope.messageId,
    kind: "response",
    messageId: `response_${envelope.messageId}`,
    payload,
    protocolVersion: "maia.protocol/v1alpha1",
  });
  /** @param {string} code @param {boolean} retryable @param {string} [message] */
  const refusal = (code, retryable, message = "Synthetic refusal.") => ({
    error: { code, message, retryable },
    ok: false,
  });
  // Another journey's fixture may add inert handlers, for example onboarding.
  const extra =
    /** @type {undefined | ((helpers: { at: string, refuse: (code: string, detail?: string) => Error }) => [string, CockpitHandler][])} */ (
      Reflect.get(globalThis, "__COCKPIT_EXTRA_HANDLERS__")
    );
  extra?.({
    at,
    refuse: (code, detail) => new CockpitRefusal(code, detail),
  }).forEach(([method, handler]) => {
    handlers.set(method, handler);
  });

  /** @param {CockpitEnvelope} envelope */
  const answer = (envelope) => {
    const { method, parameters } = envelope.payload;
    node.calls.push({ method, parameters });
    const handler = handlers.get(method);
    if (handler === undefined)
      return respond(envelope, refusal("command_not_implemented", false));
    try {
      return respond(envelope, { ok: true, result: handler(parameters) });
    } catch (error) {
      if (!(error instanceof CockpitRefusal)) throw error;
      return respond(envelope, refusal(error.code, true, error.message));
    }
  };
  const unavailableMetric = {
    availableTrees: 0,
    budget: "declared_per_tree_limit",
    state: "unavailable",
    unavailableTrees: 0,
    warningTrees: 0,
  };
  const undeclared = {
    ...unavailableMetric,
    budget: "unavailable_not_declared",
  };
  const processResources = {
    activeTrees: 0,
    admission: {
      availableTrees: 8,
      capacity: 8,
      queuedSpawns: 0,
      state: "available",
      usedTrees: 0,
    },
    capability: {
      hardLimitEnforcement: "unavailable",
      metricSampling: "host_sampled",
      mode: "macos_cooperative",
      observedPressureTermination: "disabled",
      releaseQualified: false,
      sourceCandidate: true,
    },
    cleanupUnknownTrees: 0,
    fencedTrees: 0,
    nextStep: "none",
    observations: {
      cpuTimeMilliseconds: unavailableMetric,
      fileDescriptorCount: undeclared,
      ioReadBytes: undeclared,
      ioWriteBytes: undeclared,
      observedPeakRssBytes: unavailableMetric,
      processCount: unavailableMetric,
      rssBytes: unavailableMetric,
      treeCount: 0,
    },
    pressure: "healthy",
    supervision: { trackedTrees: 0, watcherFibers: 0 },
  };
  /** @param {CockpitEnvelope} envelope */
  const status = (envelope) =>
    respond(envelope, {
      ok: true,
      result: {
        instanceId: "instance_cockpit",
        lifecycle: "ready",
        method: "node.status",
        pid: 42,
        processResources,
        profile: "default",
        startedAt: at,
        storage: {
          integrity: "ok",
          journalMode: "wal",
          schemaTag: "maia.node-storage/v28",
          schemaVersion: 28,
        },
      },
    });
  Reflect.set(node, "stream", {
    fail,
    push,
    resync,
    subscribes: streams.subscribes,
  });
  built.set(remote?.name ?? "local", {
    answer,
    attach,
    callbacks: streams.callbacks,
    record: node,
    status,
  });
  if (built.size <= reachable.length) return;
  /** The native bridge's rejection: a reason, a message and bounded detail. @param {string} reason @param {string} message @param {string} [detail] */
  const bridgeError = (reason, message, detail) =>
    Object.assign(new Error(message), {
      reason,
      ...(detail === undefined ? {} : { detail }),
    });
  /** Like the bridge: no target is the local Node, `remote:<name>` a registered one. @param {CockpitEnvelope} envelope @param {unknown} target */
  const route = (envelope, target) => {
    const name =
      typeof target === "string" && target.startsWith("remote:")
        ? target.slice("remote:".length)
        : undefined;
    const entry = registered.find((candidate) => candidate.name === name);
    const reached = built.get(target === undefined ? "local" : (name ?? ""));
    if (reached !== undefined) return Promise.resolve(reached.answer(envelope));
    return Promise.reject(
      entry === undefined
        ? bridgeError("request_denied", "The target is not a registered Node.")
        : bridgeError(
            "node_unreachable",
            "The remote Maia Node is unreachable.",
            entry.unreachable ?? `It is ${entry.state}, not ready.`,
          ),
    );
  };
  /** @param {{ envelope: CockpitEnvelope, target?: unknown }} parameters */
  const request = (parameters) => {
    const { method } = parameters.envelope.payload;
    if (!config.exposed.includes(method))
      return Promise.reject(
        new Error(`request_denied: ${method} is not exposed.`),
      );
    // Like the bridge, a reviewed consequential method meets the native
    // sheet first; a decline sends nothing to the Node. The local
    // Node's record keeps every sheet.
    const local = built.get("local")?.record ?? {
      declineNextSheet: false,
      sheets: [],
    };
    if (fixtureConfig.prompted.includes(method)) {
      local.sheets.push(method);
      if (local.declineNextSheet) {
        local.declineNextSheet = false;
        return Promise.reject(
          Object.assign(new Error("Declined in the native confirmation."), {
            reason: "confirmation_declined",
          }),
        );
      }
    }
    return route(parameters.envelope, parameters.target);
  };
  const callbacks = { next: 0 };
  const accepted = new Set([
    "node_cancel",
    "observation_cancel",
    "observation_subscribe",
    "session_detach",
  ]);
  Reflect.set(globalThis, "__TAURI_INTERNALS__", {
    /** @param {string} command @param {{ envelope: CockpitEnvelope, target?: unknown }} parameters */
    invoke: (command, parameters) => {
      if (accepted.has(command)) return Promise.resolve(true);
      if (command === "session_attach") {
        built.get("local")?.attach(/** @type {never} */ (parameters));
        return Promise.resolve();
      }
      if (command === "node_status")
        return Promise.resolve(built.get("local")?.status(parameters.envelope));
      if (command === "node_request") {
        return request(parameters);
      }
      return Promise.reject(new Error("Synthetic unavailable"));
    },
    /** @param {(message: unknown) => void} callback */
    transformCallback: (callback) => {
      callbacks.next += 1;
      built.get("local")?.callbacks.set(callbacks.next, callback);
      return callbacks.next;
    },
    /** @param {number} id */
    unregisterCallback: (id) => {
      built.get("local")?.callbacks.delete(id);
    },
  });
})();
