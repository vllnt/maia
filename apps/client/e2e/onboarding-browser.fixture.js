// Inert synthetic first-run Node for the onboarding journeys, layered on the
// cockpit fixture: no Workspace context, one signed-in Claude Code account,
// and native sessions in one repository. It keeps the same
// request log and native-sheet emulation. Never part of the product.
/** @typedef {Record<string, unknown>} Parameters */
/** @typedef {{ catalogDigest: string, catalogVersion: string }} OnboardingConfig */
/** @typedef {{ at: string, refuse: (code: string, detail?: string) => Error }} Helpers */
(() => {
  const config = /** @type {OnboardingConfig} */ (
    Reflect.get(globalThis, "__ONBOARDING_FIXTURE__")
  );
  const nil = /** @type {null} */ (JSON.parse("null"));
  const digest = `sha256:${"a".repeat(64)}`;
  const later = "2099-01-01T00:00:00.000Z";
  const repository = {
    branch: "main",
    gitCommonDirectory: "/work/app/.git",
    rootPath: "/work/app",
  };
  const ended = "0e1c9f7a-1b2c-4d5e-8f90-1234567890ab";
  const codex = "1e1c9f7a-1b2c-4d5e-8f90-1234567890ab";
  const live = "2e1c9f7a-1b2c-4d5e-8f90-1234567890ab";
  const state = { registered: false };
  const SESSIONS = [
    {
      executor: "claude-code",
      liveness: "ended",
      nativeId: ended,
      title: "Fix the build",
    },
    {
      executor: "codex-cli",
      liveness: "unknown",
      nativeId: codex,
      title: "Refactor parser",
    },
    {
      executor: "claude-code",
      liveness: "live",
      nativeId: live,
      title: "Running review",
    },
  ];
  const SUMMARY = {
    bySource: { claude: 2, codex: 1, t3: 0 },
    excluded: { maiaOwned: 1, outsideRoots: 0, subagent: 0, t3Unverified: 0 },
    inSeveralSources: 0,
    orphaned: 0,
    total: 3,
  };

  /** @param {unknown} value */
  const text = (value) => (typeof value === "string" ? value : "");
  /** @param {Parameters} parameters @param {string} name */
  const field = (parameters, name) => text(parameters[name]);

  /** @param {{ at: string, method: string, parameters: Parameters, target: { id: string, type: string } }} input */
  const receipt = ({ at, method, parameters, target }) => ({
    actorId: "actor_local_user",
    aggregateRevision: "1",
    commandId: field(parameters, "commandId") || `command_${target.id}`,
    createdAt: at,
    eventCursor: "1",
    method,
    receiptId: `receipt_${target.id}`,
    schemaVersion: 1,
    state: "succeeded",
    target,
    updatedAt: at,
  });

  /** @param {{ at: string, content: boolean, executor: string, liveness: string, nativeId: string, title: string }} input */
  const item = ({ at, content, executor, liveness, nativeId, title }) => ({
    ...(content ? { content: { title } } : {}),
    cwd: "/work/app",
    executor,
    lastActivityAt: at,
    liveness,
    livenessEvidence:
      liveness === "unknown" ? "no-process-evidence" : "no-pid-record",
    nativeId,
    orphaned: false,
    repository,
    sources: [executor === "claude-code" ? "claude" : "codex"],
  });

  /** @param {string} at @param {Parameters} parameters */
  const scan = (at, parameters) => {
    const content = parameters.includeContentFields === true;
    return {
      groups: [
        {
          kind: "repository",
          lastActivityAt: at,
          ...(state.registered ? { registeredProjectId: "project_app" } : {}),
          repository,
          sessionCount: 3,
        },
      ],
      groupsTruncated: false,
      includesContentFields: content,
      items: SESSIONS.map((session) => item({ ...session, at, content })),
      method: "discovery.sessions.list",
      since: at,
      sourceErrors: [],
      sources: ["claude", "codex"],
      summary: SUMMARY,
    };
  };

  /** @param {{ createdAt: string, revision: string, updatedAt: string }} object */
  const checkout = (object) => ({
    ...object,
    baseRevision: "a".repeat(40),
    branch: "main",
    dirty: false,
    headRevision: "a".repeat(40),
    id: "checkout_app",
    locationId: "location_app",
    mode: "canonical",
    ownership: { cleanup: "never", kind: "canonical" },
    repositoryId: "repository_app",
    role: "primary",
    schemaVersion: 1,
    state: "ready",
    workspaceId: "workspace_app",
  });

  /** @param {{ createdAt: string, revision: string, updatedAt: string }} object */
  const workspace = (object) => ({
    ...object,
    id: "workspace_app",
    kind: "local-main",
    name: "main",
    projectId: "project_app",
    schemaVersion: 1,
    state: "ready",
  });

  /** @param {string} at @param {Parameters} parameters */
  const register = (at, parameters) => {
    state.registered = true;
    const name = field(parameters, "name");
    const object = { createdAt: at, revision: "1", updatedAt: at };
    return {
      checkout: checkout(object),
      delivery: "new",
      method: "project.register",
      project: { ...object, id: "project_app", name, schemaVersion: 1 },
      receipt: receipt({
        at,
        method: "project.register",
        parameters,
        target: { id: "project_app", type: "project" },
      }),
      repository: {
        ...object,
        id: "repository_app",
        locationId: "location_app",
        name,
        projectId: "project_app",
        schemaVersion: 1,
        vcs: "git",
      },
      workspace: workspace(object),
    };
  };

  /** @param {string} nativeId */
  const previewId = (nativeId) =>
    `adopt_${nativeId.replaceAll("-", "").padEnd(43, "p")}`;

  /** @param {string} at @param {Parameters} parameters */
  const adoptPreview = (at, parameters) => ({
    actorId: "actor_local_user",
    attestEnded: parameters.attestEnded === true,
    commandId: field(parameters, "commandId"),
    connectionId: "connection_claude",
    executor: field(parameters, "executor"),
    expiresAt: later,
    inputDigest: digest,
    issuedAt: at,
    lastActivityAt: at,
    liveness: "ended",
    livenessEvidence: "no-pid-record",
    method: "session.adopt.preview",
    nativeId: field(parameters, "nativeId"),
    previewId: previewId(field(parameters, "nativeId")),
    projectId: "project_app",
    workingDirectory: "/work/app",
    workingDirectoryOrigin: "original",
    workspaceId: field(parameters, "workspaceId"),
  });

  const ADOPTION = {
    connectionId: "connection_claude",
    executor: "claude-code",
    nativeId: ended,
    workingDirectory: "/work/app",
    workingDirectoryOrigin: "original",
  };

  /** @param {string} at */
  const adoptedSession = (at) => ({
    createdAt: at,
    executor: { connectionId: "connection_claude", kind: "claude-code" },
    id: "session_adopted",
    projectId: "project_app",
    revision: "1",
    schemaVersion: 4,
    state: "stopped",
    updatedAt: at,
    workspaceId: "workspace_app",
    workspaceRevision: "1",
  });

  /** @param {Helpers} helpers @param {Parameters} parameters */
  const adopt = ({ at, refuse }, parameters) => {
    if (field(parameters, "previewId") !== previewId(ended))
      throw refuse(
        "adoption_refused",
        "Adoption needs a system-default codex-cli Connection, the account the session already uses.",
      );
    return {
      actorId: "actor_local_user",
      adoption: ADOPTION,
      commandId: "command_adopt",
      delivery: "new",
      inputDigest: digest,
      method: "session.adopt.confirm",
      receipt: {
        ...receipt({
          at,
          method: "session.adopt.confirm",
          parameters,
          target: { id: "session_adopted", type: "session" },
        }),
        commandId: "command_adopt",
      },
      session: adoptedSession(at),
    };
  };

  /** @param {string} at */
  const claude = (at) => ({
    configRoot: { kind: "system-default" },
    connectionId: "connection_claude",
    createdAt: at,
    executor: "claude-code",
    limitedUntil: nil,
    maxConcurrentSessions: 2,
    name: "claude",
    revision: "1",
    schemaVersion: "maia.connection/v1",
    state: "enabled",
    updatedAt: at,
    usage: { checkedAt: at, windows: [] },
  });

  /** @param {Parameters} parameters */
  const directory = (parameters) => ({
    authority: "operator-local",
    catalogDigest: config.catalogDigest,
    catalogVersion: config.catalogVersion,
    generation: parameters.generation,
    method: "presentation.workspace-directory.show",
    nodeInstanceId: "instance_cockpit",
    releaseQualified: false,
    resources: { items: [], method: "container.list" },
    spec: {
      elements: {
        directory: { children: [], props: {}, type: "WorkspaceDirectory" },
      },
      root: "directory",
    },
    viewId: parameters.viewId,
  });

  const catalog = () => ({
    actions: [],
    authority: "operator-local",
    catalogDigest: config.catalogDigest,
    catalogVersion: config.catalogVersion,
    components: [
      "WorkspaceDirectory",
      "WorkspaceReference",
      "ProjectList",
      "ProjectReference",
      "SessionList",
      "SessionReference",
    ],
    method: "presentation.catalog.show",
    releaseQualified: false,
  });

  /** @param {Helpers} helpers @returns {[string, (parameters: Parameters) => unknown][]} */
  const importHandlers = ({ at }) => [
    ["discovery.sessions.list", (parameters) => scan(at, parameters)],
    ["project.register", (parameters) => register(at, parameters)],
    ["session.adopt.preview", (parameters) => adoptPreview(at, parameters)],
  ];

  /** @param {Helpers} helpers @returns {[string, (parameters: Parameters) => unknown][]} */
  const handlers = (helpers) => [
    ...importHandlers(helpers),
    [
      "connection.list",
      () => ({ items: [claude(helpers.at)], method: "connection.list" }),
    ],
    ["presentation.catalog.show", catalog],
    ["presentation.workspace-directory.show", directory],
    ["session.adopt.confirm", (parameters) => adopt(helpers, parameters)],
    [
      "workspace.context.show",
      () => {
        throw helpers.refuse(
          "resource_not_found",
          "No active Workspace context exists.",
        );
      },
    ],
  ];
  Reflect.set(globalThis, "__COCKPIT_EXTRA_HANDLERS__", handlers);
})();
