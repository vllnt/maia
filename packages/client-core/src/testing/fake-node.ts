import {
  createLocalNodeClient,
  type LocalNodeClient,
  MAIA_PROTOCOL_VERSION,
  type NodeChange,
  type Session,
  type SessionObservation,
  type Turn,
} from "@maiaos/sdk";

export type FakeRuntime = NonNullable<SessionObservation["runtime"]>;

/**
 * An in-memory Maia Node behind the real SDK client: requests and answers
 * pass the SDK's protocol validation, mutations keep compare-and-set and
 * command-ID idempotency, and the fake records each committed Session
 * change in `changes` as the observation feed would report it.
 */
export type FakeNode = {
  readonly calls: string[];
  readonly changes: NodeChange[];
  readonly client: LocalNodeClient;
  /** Answers the next requests for `method` with this protocol error. */
  readonly failNext: (method: string, code: string, times?: number) => void;
  /** Commits the next request for `method`, then loses its answer. */
  readonly loseNext: (method: string) => void;
  readonly observe: Map<string, FakeRuntime>;
  /** Events a prune removed from every Session's history, oldest first. */
  readonly prunedEvents: { value: number };
  /** `session.show` reads a starting Session needs before it runs. */
  readonly readyAfterShows: { value: number };
  readonly sessions: Map<string, Session>;
  readonly turns: Map<string, Turn>;
};

export type FakeFixture = {
  readonly connections?: number;
  readonly projectsPerWorkspace: number;
  readonly sessionsPerProject: number;
  readonly workspaces: number;
};

type State = Omit<FakeNode, "client" | "failNext" | "loseNext"> & {
  readonly commands: Map<string, object>;
  readonly fixture: FakeFixture;
};

type Parameters = Readonly<Record<string, unknown>>;

const at = "2026-10-02T10:00:00.000Z";

class Refusal extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

const text = (parameters: Parameters, name: string): string => {
  const value = parameters[name];
  return typeof value === "string" ? value : "";
};

const receiptFor = (
  parameters: Parameters,
  method: string,
  target: {
    readonly id: string;
    readonly revision: string;
    readonly type: string;
  },
) => ({
  actorId: "operator_local",
  aggregateRevision: target.revision,
  commandId: text(parameters, "commandId"),
  createdAt: at,
  eventCursor: "1",
  method,
  receiptId: `receipt_${text(parameters, "commandId")}`,
  schemaVersion: 1,
  state: "succeeded",
  target: { id: target.id, type: target.type },
  updatedAt: at,
});

const seedSession = (project: number, index: number): Session => ({
  createdAt: at,
  id: `session_${String(project)}_${String(index)}`,
  projectId: `project_${String(project)}`,
  revision: "3",
  schemaVersion: 4,
  state: index === 0 && project % 5 === 0 ? "failed" : "idle",
  updatedAt: `2026-10-02T09:${String(index % 60).padStart(2, "0")}:00.000Z`,
  workspaceId: `workspace_${String(project)}`,
  workspaceRevision: "1",
});

const seedSessions = (fixture: FakeFixture): readonly Session[] =>
  Array.from(
    { length: fixture.workspaces * fixture.projectsPerWorkspace },
    (_, project) =>
      Array.from({ length: fixture.sessionsPerProject }, (__, index) =>
        seedSession(project, index),
      ),
  ).flat();

const page = <T>(items: readonly T[], parameters: Parameters) => {
  const start = Number(text(parameters, "afterCursor") || "0");
  const limit = Number(parameters.limit);
  return {
    items: items.slice(start, start + limit),
    ...(start + limit < items.length
      ? { nextCursor: String(start + limit) }
      : {}),
  };
};

const containers = (fixture: FakeFixture) =>
  Array.from({ length: fixture.workspaces }, (_, index) => ({
    createdAt: at,
    id: `container_${String(index)}`,
    name: `Workspace ${String(index)}`,
    revision: "1",
    schemaVersion: "maia.container/v1",
    updatedAt: at,
  }));

/** The protocol's "no limit window" is JSON null. */
const NO_LIMIT = JSON.parse("null") as unknown;

const connections = (fixture: FakeFixture) =>
  Array.from({ length: fixture.connections ?? 1 }, (_, index) => ({
    configRoot: { kind: "system-default" },
    connectionId: `connection_${String(index)}`,
    createdAt: at,
    executor: index % 2 === 0 ? "codex-cli" : "claude-code",
    limitedUntil: NO_LIMIT,
    maxConcurrentSessions: 2,
    name: `account-${String(index)}`,
    revision: "1",
    schemaVersion: "maia.connection/v1",
    state: "enabled",
    updatedAt: at,
  }));

const commit = (state: State, session: Session): Session => {
  state.sessions.set(session.id, session);
  state.changes.push({
    aggregateTypes: ["session"],
    changed: [{ id: session.id, revision: session.revision, type: "session" }],
    kind: "records",
  });
  return session;
};

const bump = (session: Session, next: Session["state"]): Session => ({
  ...session,
  revision: String(Number(session.revision) + 1),
  state: next,
});

/** Same command ID, same stored result: the Node's idempotency. */
const once = (state: State, parameters: Parameters, run: () => object) => {
  const commandId = text(parameters, "commandId");
  const stored = state.commands.get(commandId);
  if (stored !== undefined) return { ...stored, delivery: "duplicate" };
  const result = run();
  state.commands.set(commandId, result);
  return { ...result, delivery: "new" };
};

/** A sent turn's receipt, with the turn's bare record as its result, as the Node keeps it. */
const receiptOf = (state: State, parameters: Parameters) => {
  const sent = state.commands.get(text(parameters, "commandId"));
  if (sent === undefined || Reflect.get(sent, "method") !== "turn.send")
    throw new Refusal("resource_not_found");
  return {
    method: "receipt.get",
    receipt: Reflect.get(sent, "receipt"),
    result: Reflect.get(sent, "turn"),
  };
};

const sessionAt = (state: State, parameters: Parameters): Session => {
  const session = state.sessions.get(text(parameters, "sessionId"));
  if (session === undefined) throw new Refusal("not_found");
  return session;
};

const atRevision = (state: State, parameters: Parameters): Session => {
  const session = sessionAt(state, parameters);
  if (session.revision !== parameters.expectedRevision)
    throw new Refusal("storage_conflict");
  return session;
};

const show = (state: State, parameters: Parameters) => {
  const session = sessionAt(state, parameters);
  if (session.state !== "starting") return session;
  state.readyAfterShows.value -= 1;
  return state.readyAfterShows.value <= 0
    ? commit(state, bump(session, "running"))
    : session;
};

const liveOn = (state: State, connectionId: string): number =>
  [...state.sessions.values()].filter(
    (session) =>
      session.executor?.connectionId === connectionId &&
      (session.state === "running" || session.state === "starting"),
  ).length;

const pickConnection = (state: State, parameters: Parameters) => {
  const all = connections(state.fixture);
  const named = text(parameters, "connectionId");
  return (
    all.find((item) => item.connectionId === named) ??
    all.find((item) => item.executor === parameters.executor) ??
    all[0]
  );
};

const newSession = (state: State, parameters: Parameters): Session => {
  const connection = pickConnection(state, parameters);
  const workspaceId = text(parameters, "workspaceId");
  return {
    createdAt: at,
    executor: {
      connectionId: connection?.connectionId ?? "connection_0",
      kind:
        connection?.executor === "claude-code" ? "claude-code" : "codex-cli",
    },
    id: `session_new_${String(state.sessions.size)}`,
    projectId: `project_${workspaceId.split("_")[1] ?? "0"}`,
    revision: "1",
    schemaVersion: 4,
    state: "idle",
    updatedAt: at,
    workspaceId,
    workspaceRevision: "1",
  };
};

const sessionResult = (
  method: string,
  parameters: Parameters,
  session: Session,
) => ({
  method,
  receipt: receiptFor(parameters, method, { ...session, type: "session" }),
  session,
});

const create = (state: State, parameters: Parameters) =>
  once(state, parameters, () =>
    sessionResult(
      "session.create",
      parameters,
      commit(state, newSession(state, parameters)),
    ),
  );

const start = (state: State, parameters: Parameters) =>
  once(state, parameters, () => {
    const session = atRevision(state, parameters);
    if (liveOn(state, session.executor?.connectionId ?? "") >= 2)
      throw new Refusal("saturated");
    const started = commit(state, bump(session, "starting"));
    return sessionResult("session.start", parameters, started);
  });

const stop = (state: State, parameters: Parameters) =>
  once(state, parameters, () =>
    sessionResult(
      "session.stop",
      parameters,
      commit(state, bump(atRevision(state, parameters), "stopped")),
    ),
  );

const resume = (state: State, parameters: Parameters) =>
  once(state, parameters, () =>
    sessionResult(
      "session.resume",
      parameters,
      commit(state, bump(atRevision(state, parameters), "running")),
    ),
  );

const BASE_REVISION = "a".repeat(40);

/** Every fake Session codes on `maia/<id>` from `main`. */
const worktreeOf = (session: Session, worktree: "active" | "archived") => ({
  baseRef: "main",
  baseRevision: BASE_REVISION,
  branch: `maia/${session.id}`,
  setup: "none" as const,
  state: worktree,
});

const archive = (state: State, parameters: Parameters) =>
  once(state, parameters, () => {
    const current = atRevision(state, parameters);
    const session = commit(state, {
      ...bump(current, "stopped"),
      executor: current.executor ?? {
        connectionId: "connection_0",
        kind: "codex-cli",
      },
      worktree: worktreeOf(current, "archived"),
    });
    return {
      ...sessionResult("session.archive", parameters, session),
      archive: {
        branch: `maia/${session.id}`,
        branchRevision: "b".repeat(40),
        pruneAfter: at,
        snapshot: "committed",
      },
    };
  });

/** Two changed files against `main`; a fixed stat for every Session. */
const diff = (state: State, parameters: Parameters) => {
  const session = sessionAt(state, parameters);
  return {
    baseRevision: BASE_REVISION,
    branch: `maia/${session.id}`,
    deletions: 3,
    files: [
      { deletions: 2, insertions: 10, path: "src/app.ts", status: "modified" },
      { deletions: 1, insertions: 0, path: "README.md", status: "modified" },
    ],
    insertions: 10,
    method: "session.diff",
    sessionId: session.id,
    totalFiles: 2,
  };
};

const inputText = (parameters: Parameters): string => {
  const input = parameters.input;
  return typeof input === "object" && input !== null
    ? String(Reflect.get(input, "text"))
    : "";
};

const send = (state: State, parameters: Parameters) =>
  once(state, parameters, () => {
    const session = sessionAt(state, parameters);
    if (session.state !== "running") throw new Refusal("storage_conflict");
    const turn: Turn = {
      createdAt: at,
      id: `turn_${String(state.turns.size)}`,
      input: { text: inputText(parameters), type: "text" },
      revision: "1",
      schemaVersion: 1,
      sessionId: session.id,
      sessionRevision: session.revision,
      state: "queued",
      updatedAt: at,
    };
    state.turns.set(turn.id, turn);
    const target = { id: turn.id, revision: "1", type: "turn" };
    return {
      method: "turn.send",
      receipt: receiptFor(parameters, "turn.send", target),
      turn,
    };
  });

const turnsOf = (state: State, sessionId: string): readonly Turn[] =>
  [...state.turns.values()].filter((turn) => turn.sessionId === sessionId);

const turnEvent = (turn: Turn, index: number) => ({
  commandId: `command_${turn.id}`,
  eventType: "turn.queued",
  globalCursor: String(index + 1),
  payload: { inputDigest: "a".repeat(64), turnId: turn.id },
  recordedAt: at,
  schemaVersion: 4,
  sessionCursor: String(index + 1),
  sessionId: turn.sessionId,
});

/** One `turn.queued` event per turn, at session cursors 1, 2, 3 and on. */
const listEvents = (state: State, parameters: Parameters) => {
  const sessionId = text(parameters, "sessionId");
  const events = turnsOf(state, sessionId).map(turnEvent);
  const asked = Number(text(parameters, "afterSessionCursor"));
  const pruned = Math.min(state.prunedEvents.value, events.length);
  const after = Math.max(asked, pruned);
  const items = events.slice(after, after + Number(parameters.limit));
  const last = after + items.length;
  return {
    headSessionCursor: String(events.length),
    items,
    method: "session.events.list",
    ...(last < events.length ? { nextSessionCursor: String(last) } : {}),
    ...(asked < pruned ? { oldestRetainedCursor: String(pruned + 1) } : {}),
    sessionId,
  };
};

const turnAt = (state: State, parameters: Parameters): Turn => {
  const turn = state.turns.get(text(parameters, "turnId"));
  if (turn === undefined) throw new Refusal("not_found");
  return turn;
};

const interruptTurn = (state: State, parameters: Parameters) =>
  once(state, parameters, () => {
    const turn = turnAt(state, parameters);
    if (
      state.sessions.get(turn.sessionId)?.revision !==
      parameters.expectedRevision
    )
      throw new Refusal("storage_conflict");
    const interrupted: Turn = {
      ...turn,
      revision: String(Number(turn.revision) + 1),
      state: "interrupted",
    };
    state.turns.set(turn.id, interrupted);
    const target = {
      id: turn.id,
      revision: interrupted.revision,
      type: "turn",
    };
    return {
      method: "turn.interrupt",
      receipt: receiptFor(parameters, "turn.interrupt", target),
      turn: interrupted,
    };
  });

const waitTurns = (state: State, parameters: Parameters) => {
  const ids = parameters.turnIds;
  const turns = (Array.isArray(ids) ? ids : []).flatMap((id) => {
    const turn = state.turns.get(String(id));
    return turn === undefined ? [] : [turn];
  });
  return {
    method: "turn.wait",
    satisfied: turns.some((turn) => turn.state === "completed"),
    turns: turns.map((turn) => ({
      id: turn.id,
      revision: turn.revision,
      sessionId: turn.sessionId,
      state: turn.state,
      updatedAt: turn.updatedAt,
    })),
  };
};

/** Each Project has a ready main checkout and a provisioning worktree. */
const listWorkspaces = (_state: State, parameters: Parameters) => {
  const projectId = text(parameters, "projectId");
  const number = projectId.split("_")[1] ?? "0";
  const workspace = (kind: string, suffix: string, ready: string) => ({
    createdAt: at,
    id: `workspace_${number}${suffix}`,
    kind,
    name: `${kind} ${number}`,
    projectId,
    revision: "1",
    schemaVersion: 1,
    state: ready,
    updatedAt: at,
  });
  return {
    items: [
      workspace("git-worktree", "_tree", "provisioning"),
      workspace("local-main", "", "ready"),
    ],
    method: "workspace.list",
  };
};

type IndexRow = {
  readonly container: ReturnType<typeof containers>[number];
  readonly project?: { id: string; name: string; revision: string };
};

/** The Node's index rows: one per Project, one per Workspace without any. */
const indexRows = (fixture: FakeFixture): IndexRow[] =>
  containers(fixture).flatMap((container, index) =>
    fixture.projectsPerWorkspace === 0
      ? [{ container }]
      : Array.from({ length: fixture.projectsPerWorkspace }, (_, offset) => {
          const id = String(index * fixture.projectsPerWorkspace + offset);
          return {
            container,
            project: {
              id: `project_${id}`,
              name: `Project ${id}`,
              revision: "1",
            },
          };
        }),
  );

const listIndex = (state: State, parameters: Parameters) => {
  const paged = page(indexRows(state.fixture), parameters);
  const items = paged.items.reduce<
    {
      container: IndexRow["container"];
      projectCount: number;
      projects: NonNullable<IndexRow["project"]>[];
    }[]
  >((entries, row) => {
    const last = entries.at(-1);
    const entry =
      last?.container.id === row.container.id
        ? last
        : {
            container: row.container,
            projectCount: state.fixture.projectsPerWorkspace,
            projects: [],
          };
    if (entry !== last) entries.push(entry);
    if (row.project !== undefined) entry.projects.push(row.project);
    return entries;
  }, []);
  return {
    items,
    method: "container.index.list",
    ...(paged.nextCursor === undefined ? {} : { nextCursor: paged.nextCursor }),
  };
};

/** The Node's attention rule, as the fake Node reports it. */
const attentionOf = (state: State, sessionId: string) => {
  const session = state.sessions.get(sessionId);
  if (session?.state === "failed") return "failed";
  if (session?.state === "waiting-approval") return "approval_pending";
  return state.observe.get(sessionId)?.health === "stalled"
    ? "stalled"
    : undefined;
};

/** `session.list`: one Project's Sessions, or the whole Node's. */
const listSessions = (state: State, parameters: Parameters) => {
  const listed = page(
    [...state.sessions.values()].filter(
      (session) =>
        parameters.projectId === undefined ||
        session.projectId === parameters.projectId,
    ),
    parameters,
  );
  return {
    ...listed,
    attention: listed.items.flatMap((session) => {
      const attention = attentionOf(state, session.id);
      return attention === undefined
        ? []
        : [{ attention, sessionId: session.id }];
    }),
    method: "session.list",
  };
};

/** `session.observe`: the live runtimes, or the Sessions it names. */
const observeSessions = (state: State, parameters: Parameters) => {
  const named = parameters.sessionIds;
  const ids = Array.isArray(named)
    ? named.filter((id): id is string => typeof id === "string")
    : [...state.observe.keys()];
  return {
    items: ids.map((sessionId) => {
      const runtime = state.observe.get(sessionId);
      const attention = attentionOf(state, sessionId);
      return {
        ...(attention === undefined ? {} : { attention }),
        ...(runtime === undefined ? {} : { runtime }),
        sessionId,
      };
    }),
    method: "session.observe",
    observedAt: at,
    stallAfterSeconds: 180,
  };
};

type Handler = (state: State, parameters: Parameters) => unknown;

const DIGEST = `sha256:${"c".repeat(64)}`;

/** One pending command approval per Session, `approval_<session id>`. */
const approvalOf = (sessionId: string, answer?: Parameters) => ({
  approvalId: `approval_${sessionId}`,
  createdAt: at,
  executor: "codex-cli",
  expiresAt: "2026-10-02T10:10:00.000Z",
  forSessionOffered: false,
  kind: "command",
  requestDigest: DIGEST,
  ...(answer === undefined
    ? { revision: "1", status: "pending" }
    : {
        resolution: { actorId: "operator_local", resolvedAt: at },
        revision: "2",
        status: answer.decision === "deny" ? "denied" : "approved",
      }),
  schemaVersion: "maia.approval/v1",
  sessionId,
  summary: "Run pnpm test",
  turnId: "turn_0",
  workspaceId: "workspace_0",
});

const approvalSession = (parameters: Parameters) =>
  text(parameters, "approvalId").replace(/^approval_/u, "");

const showApproval = (state: State, parameters: Parameters) => {
  const sessionId = approvalSession(parameters);
  const answered = state.commands.get(`approval:${sessionId}`);
  return {
    approval:
      answered === undefined
        ? approvalOf(sessionId)
        : Reflect.get(answered, "approval"),
    method: "approval.show",
  };
};

const respondApproval = (state: State, parameters: Parameters) =>
  once(state, parameters, () => {
    if (parameters.requestDigest !== DIGEST)
      throw new Refusal("approval_digest_mismatch");
    const approval = approvalOf(approvalSession(parameters), parameters);
    const result = {
      approval,
      commandId: text(parameters, "commandId"),
      method: "approval.respond",
      receipt: receiptFor(parameters, "approval.respond", {
        id: approval.approvalId,
        revision: "2",
        type: "approval",
      }),
    };
    state.commands.set(`approval:${approval.sessionId}`, result);
    return result;
  });

/** The Node finds Codex signed in and approved, and no Claude Code. */
const detect = () => ({
  executors: [
    {
      auth: "unknown",
      binary: { found: false },
      executableApproved: false,
      executor: "claude-code",
    },
    {
      auth: "vendor-login",
      binary: {
        found: true,
        onNodePath: true,
        path: "/usr/local/bin/codex",
        version: "0.160.0",
      },
      executableApproved: true,
      executor: "codex-cli",
    },
  ],
  method: "connection.detect",
});

const handlers = new Map<string, Handler>([
  ["approval.respond", respondApproval],
  ["approval.show", showApproval],
  ["connection.detect", detect],
  [
    "connection.list",
    (state, parameters) => ({
      ...page(connections(state.fixture), parameters),
      method: "connection.list",
    }),
  ],
  ["container.index.list", listIndex],
  ["receipt.get", receiptOf],
  ["session.archive", archive],
  ["session.create", create],
  ["session.diff", diff],
  ["session.events.list", listEvents],
  ["session.list", listSessions],
  ["session.observe", observeSessions],
  ["session.resume", resume],
  [
    "session.show",
    (state, parameters) => ({
      method: "session.show",
      session: show(state, parameters),
    }),
  ],
  ["session.start", start],
  ["session.stop", stop],
  ["turn.interrupt", interruptTurn],
  ["turn.send", send],
  [
    "turn.show",
    (state, parameters) => ({
      method: "turn.show",
      turn: turnAt(state, parameters),
    }),
  ],
  ["turn.wait", waitTurns],
  ["workspace.list", listWorkspaces],
]);

const respond = (messageId: string, payload: unknown) => ({
  correlationId: messageId,
  kind: "response",
  messageId: `response_${messageId}`,
  payload,
  protocolVersion: MAIA_PROTOCOL_VERSION,
});

const refusal = (code: string) => ({
  error: { code, message: "refused", retryable: true },
  ok: false,
});

type Failures = Map<string, { code: string; times: number }>;

const field = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, name)
    : undefined;

const run = (state: State, method: string, parameters: Parameters) => {
  const handler = handlers.get(method);
  if (handler === undefined) throw new Error(`Unscripted ${method}.`);
  try {
    return { ok: true, result: handler(state, parameters) };
  } catch (error) {
    if (error instanceof Refusal) return refusal(error.code);
    throw error;
  }
};

const answer = (state: State, failures: Failures, payload: unknown) => {
  const method = String(field(payload, "method"));
  const parameters = field(payload, "parameters");
  state.calls.push(method);
  const failure = failures.get(method);
  if (failure !== undefined && failure.times > 0) {
    failure.times -= 1;
    if (failure.code !== "lost") return refusal(failure.code);
    run(
      state,
      method,
      typeof parameters === "object" && parameters !== null
        ? { ...parameters }
        : {},
    );
    return refusal("outcome_unknown");
  }
  return run(
    state,
    method,
    typeof parameters === "object" && parameters !== null
      ? { ...parameters }
      : {},
  );
};

const faults = (failures: Failures) => ({
  failNext: (method: string, code: string, times = 1) => {
    failures.set(method, { code, times });
  },
  loseNext: (method: string) => {
    failures.set(method, { code: "lost", times: 1 });
  },
});

/** Seeds the fixture; Session 0 of every fifth Project has failed. */
export const makeFakeNode = (fixture: FakeFixture): FakeNode => {
  const failures: Failures = new Map();
  const state: State = {
    calls: [],
    changes: [],
    commands: new Map(),
    fixture,
    observe: new Map(),
    prunedEvents: { value: 0 },
    readyAfterShows: { value: 1 },
    sessions: new Map(
      seedSessions(fixture).map((session) => [session.id, session]),
    ),
    turns: new Map(),
  };
  return {
    ...state,
    client: createLocalNodeClient({
      request: (envelope) =>
        Promise.resolve(
          respond(
            envelope.messageId,
            answer(state, failures, envelope.payload),
          ),
        ),
    }),
    ...faults(failures),
  };
};
