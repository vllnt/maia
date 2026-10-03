// Inert synthetic Node for the Work cockpit journeys. It answers the real
// SDK envelopes the exported client sends through the Desktop bridge
// commands, keeps compare-and-set and command-ID idempotency and records
// every request in `globalThis.__COCKPIT__.calls`. Never part of the product.
/** @typedef {Record<string, unknown>} CockpitParameters */
/** @typedef {{ messageId: string, payload: { method: string, parameters: CockpitParameters } }} CockpitEnvelope */
/** @typedef {{ connections: number, exposed: string[], failEvery: number, maxConcurrent: number, projectsPerWorkspace: number, prompted: string[], sessionsPerProject: number, turnsPerSession: number, workspaces: number }} CockpitConfig */
/** @typedef {{ createdAt: string, executor: { connectionId: string, kind: string }, id: string, projectId: string, revision: string, schemaVersion: number, state: string, updatedAt: string, workspaceId: string, workspaceRevision: string }} CockpitSession */
/** @typedef {{ createdAt: string, id: string, input: { text: string, type: string }, responseText?: string, revision: string, schemaVersion: number, sessionId: string, sessionRevision: string, state: string, updatedAt: string }} CockpitTurn */
(() => {
  const config = /** @type {CockpitConfig} */ (
    Reflect.get(globalThis, "__COCKPIT_FIXTURE__")
  );
  const at = "2026-10-02T10:00:00.000Z";
  const nil = /** @type {null} */ (JSON.parse("null"));
  const node = {
    /** @type {{ method: string, parameters: CockpitParameters }[]} */
    calls: [],
    /** @type {Map<string, CockpitParameters>} */
    commands: new Map(),
    /** Answers the next emulated native confirmation with a decline. */
    declineNextSheet: false,
    /** @type {Map<string, CockpitSession>} */
    sessions: new Map(),
    /** Methods that met the emulated native confirmation, in order. */
    /** @type {string[]} */
    sheets: [],
    /** @type {Map<string, CockpitTurn>} */
    turns: new Map(),
  };
  Reflect.set(globalThis, "__COCKPIT__", node);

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
      const id = `session_${String(project)}_${String(index)}`;
      node.sessions.set(id, {
        createdAt: at,
        executor: {
          connectionId: `connection_${String(index % config.connections)}`,
          kind: index % 2 === 0 ? "codex-cli" : "claude-code",
        },
        id,
        projectId: `project_${String(project)}`,
        revision: "3",
        schemaVersion: 4,
        state: stateOf(project, index),
        updatedAt: `2026-10-02T09:${String(index % 60).padStart(2, "0")}:${String(project % 60).padStart(2, "0")}.000Z`,
        workspaceId: `workspace_${String(project)}`,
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
      sessionId: "session_1_0",
      sessionRevision: "3",
      state: "completed",
      updatedAt: at,
    });
    return id;
  });

  class CockpitRefusal extends Error {
    /** @param {string} code @param {string} [detail] */
    constructor(code, detail = "Synthetic refusal.") {
      super(detail);
      this.code = code;
    }
  }

  const containers = Array.from({ length: config.workspaces }, (_, index) => ({
    createdAt: at,
    id: `container_${String(index)}`,
    name: `Workspace ${String(index)}`,
    revision: "1",
    schemaVersion: "maia.container/v1",
    updatedAt: at,
  }));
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
        executor: {
          connectionId: connection?.connectionId ?? "connection_0",
          kind: connection?.executor ?? "codex-cli",
        },
        id: `session_new_${String(node.sessions.size)}`,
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
    const after = Number(field(parameters, "afterSessionCursor"));
    const items = events.slice(after, after + Number(parameters.limit));
    return {
      headSessionCursor: String(events.length),
      items,
      method: "session.events.list",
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
  const runtimeOf = (session) => ({
    activity: {
      declinedRequests: 0,
      eventCount: 3,
      idleMilliseconds: session.id === stalledId() ? 400_000 : 1000,
    },
    health: session.id === stalledId() ? "stalled" : "working",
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
        id: `turn_new_${String(node.turns.size)}`,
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

  /** @param {CockpitParameters} parameters */
  const showContainer = (parameters) => {
    const index = Number(suffix(field(parameters, "containerId")));
    const projects = Array.from(
      { length: config.projectsPerWorkspace },
      (_, offset) => {
        const id = String(index * config.projectsPerWorkspace + offset);
        return { id: `project_${id}`, name: `Project ${id}`, revision: "1" };
      },
    );
    const paged = page(projects, parameters);
    return {
      container: containers[index],
      method: "container.show",
      projects: paged.items,
      ...(paged.nextCursor === undefined
        ? {}
        : { nextCursor: paged.nextCursor }),
    };
  };

  /** @typedef {(parameters: CockpitParameters) => unknown} CockpitHandler */
  /** @type {Map<string, CockpitHandler>} */
  const handlers = new Map(
    /** @type {[string, CockpitHandler][]} */ ([
      [
        "connection.list",
        (parameters) => ({
          ...page(connections, parameters),
          method: "connection.list",
        }),
      ],
      [
        "container.list",
        (parameters) => ({
          ...page(containers, parameters),
          method: "container.list",
        }),
      ],
      ["container.show", showContainer],
      ["session.create", createSession],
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
  const callbacks = { next: 0 };
  const accepted = new Set([
    "node_cancel",
    "observation_cancel",
    "observation_subscribe",
  ]);
  Reflect.set(globalThis, "__TAURI_INTERNALS__", {
    /** @param {string} command @param {{ envelope: CockpitEnvelope }} parameters */
    invoke: (command, parameters) => {
      if (accepted.has(command)) return Promise.resolve(true);
      if (command === "node_status")
        return Promise.resolve(status(parameters.envelope));
      if (command === "node_request") {
        const { method } = parameters.envelope.payload;
        if (!config.exposed.includes(method))
          return Promise.reject(
            new Error(`request_denied: ${method} is not exposed.`),
          );
        // Like the bridge, a reviewed consequential method meets the native
        // sheet first; a decline sends nothing to the Node.
        if (config.prompted.includes(method)) {
          node.sheets.push(method);
          if (node.declineNextSheet) {
            node.declineNextSheet = false;
            return Promise.reject(
              Object.assign(new Error("Declined in the native confirmation."), {
                reason: "confirmation_declined",
              }),
            );
          }
        }
        return Promise.resolve(answer(parameters.envelope));
      }
      return Promise.reject(new Error("Synthetic unavailable"));
    },
    transformCallback: () => {
      callbacks.next += 1;
      return callbacks.next;
    },
  });
})();
