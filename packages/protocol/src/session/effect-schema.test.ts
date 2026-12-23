import { describe, expect, it } from "vitest";

import { EXECUTOR_IDS } from "../executor/index.js";
import { MAIA_FEATURE_OPERATIONS } from "../feature/index.js";
import { SESSION_LIST_GOAL_PREVIEW_LENGTH } from "../goal/index.js";
import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
} from "../local-node/index.js";

import {
  sessionCreateParametersSchema,
  sessionEventSchema,
  sessionForkConfirmParametersSchema,
  sessionForkPreviewParametersSchema,
  sessionListResultSchema,
  sessionSchema,
  sessionSettingsSetParametersSchema,
  sessionSettingsSetResultSchema,
  sessionSetupPreviewResultSchema,
  sessionShowParametersSchema,
  sessionShowResultSchema,
  sessionSpawnCapsConfirmParametersSchema,
  sessionSpawnCapsPreviewParametersSchema,
  sessionSpawnCapsRecordSchema,
  sessionSpawnConfirmParametersSchema,
  sessionSpawnPreviewParametersSchema,
  sessionSwitchConfirmParametersSchema,
  sessionSwitchConfirmResultSchema,
  sessionSwitchPreviewParametersSchema,
} from "./contract.js";
import {
  DEFAULT_MAX_SESSION_TREE_DESCENDANTS,
  DEFAULT_MAX_SESSION_TREE_LIVE_DESCENDANTS,
  DEFAULT_SESSION_SPAWN_CAPS,
  SESSION_SPAWN_CAP_BOUNDS,
  SESSION_SPAWN_CAP_ERROR_CODES,
  SESSION_SPAWN_CAPS_TARGET,
} from "./policy/index.js";

/** The wire value that restores the model default. */
const defaultEffort: null = JSON.parse("null");

const capsAt = "2026-11-25T08:00:00.000Z";
const spawnCaps = { concurrency: 2, depth: 4, fanOut: 16 } as const;
const capsChange = {
  caps: spawnCaps,
  commandId: "command_caps",
  expectedRevision: "0",
} as const;
const sealed = {
  inputDigest: "a".repeat(64),
  proof: "B".repeat(43),
  validUntil: capsAt,
} as const;
const defaults = {
  caps: DEFAULT_SESSION_SPAWN_CAPS,
  revision: "0",
  source: "default",
} as const;
const changed = {
  caps: spawnCaps,
  revision: "1",
  source: "node",
  updatedAt: capsAt,
} as const;

describe("session spawn caps (CAP)", () => {
  it("defaults to depth 3, fan-out 8 and concurrency 4, each refused under its own code", () => {
    expect(DEFAULT_SESSION_SPAWN_CAPS).toEqual({
      concurrency: 4,
      depth: 3,
      fanOut: 8,
    });
    expect(SESSION_SPAWN_CAP_ERROR_CODES).toEqual({
      concurrency: "spawn_concurrency_exceeded",
      depth: "spawn_depth_exceeded",
      fanOut: "spawn_fan_out_exceeded",
    });
    expect(Object.keys(SESSION_SPAWN_CAP_BOUNDS).sort()).toEqual(
      Object.keys(DEFAULT_SESSION_SPAWN_CAPS).sort(),
    );
    expect(DEFAULT_MAX_SESSION_TREE_DESCENDANTS).toBe(64);
    expect(DEFAULT_MAX_SESSION_TREE_LIVE_DESCENDANTS).toBe(32);
    expect(DEFAULT_MAX_SESSION_TREE_LIVE_DESCENDANTS).toBeLessThanOrEqual(
      DEFAULT_MAX_SESSION_TREE_DESCENDANTS,
    );
  });

  it("reads the defaults only at revision 0, and changed caps only with a revision and a time", () => {
    expect(
      [
        defaults,
        changed,
        { ...defaults, revision: "1" },
        { ...defaults, caps: spawnCaps },
        { ...changed, revision: "0" },
        { ...changed, updatedAt: undefined },
        { ...changed, extra: true },
      ].map((value) => sessionSpawnCapsRecordSchema.safeParse(value).success),
    ).toEqual([true, true, false, false, false, false, false]);
  });

  it("previews caps within their bounds, and nothing else", () => {
    const { maximum, minimum } = SESSION_SPAWN_CAP_BOUNDS.depth;
    expect(
      [
        capsChange,
        { ...capsChange, caps: { ...spawnCaps, depth: maximum } },
        { ...capsChange, caps: { ...spawnCaps, depth: minimum - 1 } },
        { ...capsChange, caps: { ...spawnCaps, depth: maximum + 1 } },
        { ...capsChange, caps: { ...spawnCaps, fanOut: 1.5 } },
        { ...capsChange, caps: { concurrency: 2, depth: 4 } },
        { ...capsChange, caps: { ...spawnCaps, extra: 1 } },
        { ...capsChange, expectedRevision: "-1" },
        { caps: spawnCaps, expectedRevision: "0" },
      ].map(
        (value) =>
          sessionSpawnCapsPreviewParametersSchema.safeParse(value).success,
      ),
    ).toEqual([true, true, false, false, false, false, false, false, false]);
  });

  it("confirms only the preview plus its digest, proof and expiry", () => {
    expect(
      [
        { ...capsChange, ...sealed },
        capsChange,
        { ...capsChange, ...sealed, proof: "short" },
        { ...capsChange, ...sealed, inputDigest: "sha256:" },
      ].map(
        (value) =>
          sessionSpawnCapsConfirmParametersSchema.safeParse(value).success,
      ),
    ).toEqual([true, false, false, false]);
  });

  it("is a request and a result the Node API accepts", () => {
    expect(
      [
        { method: "session.spawn-caps.show", parameters: {} },
        {
          method: "session.spawn-caps.show",
          parameters: { sessionId: "session_parent" },
        },
        { method: "session.spawn-caps.preview", parameters: capsChange },
        {
          method: "session.spawn-caps.confirm",
          parameters: { ...capsChange, ...sealed },
        },
      ].map(
        (request) => localNodeRequestPayloadSchema.safeParse(request).success,
      ),
    ).toEqual([true, true, true, true]);
    const receipt = {
      actorId: "actor_local_user",
      aggregateRevision: "1",
      commandId: capsChange.commandId,
      createdAt: capsAt,
      eventCursor: "9",
      method: "session.spawn-caps.confirm",
      receiptId: "receipt_caps",
      schemaVersion: 1,
      state: "succeeded",
      target: SESSION_SPAWN_CAPS_TARGET,
      updatedAt: capsAt,
    } as const;
    expect(
      [
        {
          caps: defaults,
          method: "session.spawn-caps.show",
          standing: {
            children: { live: 1, total: 3 },
            depth: 2,
            sessionId: "session_parent",
          },
        },
        {
          ...capsChange,
          ...sealed,
          current: defaults,
          method: "session.spawn-caps.preview",
        },
        {
          caps: changed,
          delivery: "new",
          method: "session.spawn-caps.confirm",
          receipt,
        },
        {
          caps: changed,
          delivery: "new",
          method: "session.spawn-caps.confirm",
          receipt: { ...receipt, aggregateRevision: "2" },
        },
        {
          caps: { ...changed, revision: "0" },
          delivery: "new",
          method: "session.spawn-caps.confirm",
          receipt,
        },
      ].map((result) => localNodeSuccessResultSchema.safeParse(result).success),
    ).toEqual([true, true, true, false, false]);
  });

  it("raises a cap only through a person's confirmation, under its own receipt", () => {
    const policies = Object.fromEntries(
      MAIA_FEATURE_OPERATIONS.filter(({ method }) =>
        method.startsWith("session.spawn-caps."),
      ).map(({ method, policy, projections }) => [
        method,
        {
          agent: projections.agent,
          confirmation: policy.confirmation,
          coordinator: projections.coordinator,
          ownReceipt: policy.ownReceipt,
          risk: policy.risk,
        },
      ]),
    );
    expect(Object.keys(policies).sort()).toEqual([
      "session.spawn-caps.confirm",
      "session.spawn-caps.preview",
      "session.spawn-caps.show",
    ]);
    expect(policies["session.spawn-caps.confirm"]).toMatchObject({
      agent: { access: "human-only" },
      confirmation: "trusted-client-required",
      coordinator: false,
      ownReceipt: true,
      risk: "consequential",
    });
    expect(policies["session.spawn-caps.preview"]).toMatchObject({
      agent: { access: "human-only" },
      coordinator: false,
      risk: "reversible",
    });
  });
});

const accepts = (value: Record<string, unknown>): boolean =>
  sessionCreateParametersSchema.safeParse(value).success;

describe("the account a spawned child runs on", () => {
  const named = {
    commandId: "command_spawn",
    connectionId: "connection_gateway",
    executor: EXECUTOR_IDS.codex,
    parent: {
      children: { live: 0, total: 0 },
      depth: 0,
      role: "worker",
      sessionId: "session_parent",
    },
    workspaceId: "workspace_01",
  } as const;

  it("names it with an optional Connection ID, a gateway's alongside the executor it serves", () => {
    expect(
      [
        named,
        { ...named, connectionId: "" },
        { ...named, executor: undefined },
      ].map(
        (value) => sessionSpawnPreviewParametersSchema.safeParse(value).success,
      ),
    ).toEqual([true, false, false]);
    expect(
      sessionSpawnConfirmParametersSchema.safeParse({
        ...named,
        expectedRevision: "0",
        ...sealed,
      }).success,
    ).toBe(true);
  });
});

describe("parent wake opt-in (SELF-3)", () => {
  const session = {
    createdAt: "2026-08-10T08:00:00.000Z",
    id: "session_01",
    projectId: "project_01",
    revision: "1",
    schemaVersion: 4,
    state: "idle",
    updatedAt: "2026-08-10T08:00:00.000Z",
    workspaceId: "workspace_01",
    workspaceRevision: "2",
  } as const;
  const parameters = {
    commandId: "command_parent",
    executor: "claude-code",
    expectedRevision: "0",
    workspaceId: "workspace_01",
  } as const;

  it("takes a boolean at creation, so a person can turn the default off (D-480)", () => {
    expect(accepts({ ...parameters, wakeOnChildSettle: true })).toBe(true);
    expect(accepts({ ...parameters, wakeOnChildSettle: false })).toBe(true);
    expect(
      accepts({
        ...parameters,
        hostAuthority: true,
        labels: { owner: "ana" },
        role: "orchestrator",
        wakeOnChildSettle: true,
      }),
    ).toBe(true);
    expect(
      ["true", 1, "yes"].map((wakeOnChildSettle) =>
        accepts({ ...parameters, wakeOnChildSettle }),
      ),
    ).toEqual([false, false, false]);
  });

  it("projects the opt-in on a Session and nothing else", () => {
    expect(
      sessionSchema.parse({ ...session, wakeOnChildSettle: true }),
    ).toEqual({ ...session, wakeOnChildSettle: true });
    expect(
      sessionSchema.safeParse({ ...session, wakeOnChildSettle: false }).success,
    ).toBe(false);
  });
});

describe("a goal at Session create", () => {
  const parameters = {
    commandId: "command_child",
    executor: "codex-cli",
    expectedRevision: "0",
    workspaceId: "workspace_01",
  } as const;

  it("takes a goal's text and its definition of done, as goal.set does", () => {
    expect(accepts({ ...parameters, goal: { text: "Fix the build." } })).toBe(
      true,
    );
    expect(
      accepts({
        ...parameters,
        goal: {
          dod: [{ run: "pnpm test", text: "Tests pass." }, { text: "Docs." }],
          text: "Fix the build.",
        },
      }),
    ).toBe(true);
  });

  it("refuses a goal without text, with a budget or with a bare line", () => {
    [
      {},
      { text: " " },
      { budget: { limit: 3, unit: "turns" }, text: "Fix the build." },
      { dod: ["Tests pass."], text: "Fix the build." },
      { dod: [], text: "Fix the build." },
    ].forEach((goal) => {
      expect(accepts({ ...parameters, goal })).toBe(false);
    });
  });
});

const previews = (values: readonly unknown[]) =>
  values.map(
    (value) => sessionForkPreviewParametersSchema.safeParse(value).success,
  );

describe("session.fork rerun contract", () => {
  const preview = {
    commandId: "command_fork",
    sessionId: "session_source",
    turnId: "turn_02",
  } as const;
  const confirmation = {
    ...preview,
    expectedRevision: "3",
    inputDigest: "a".repeat(64),
    proof: "B".repeat(43),
    validUntil: "2026-10-03T12:00:00.000Z",
  } as const;
  it("previews a rerun of a named turn, its prompt again or an edited one", () => {
    expect(
      previews([
        { ...preview, rerun: {} },
        { ...preview, rerun: { text: "Ask it shorter" } },
      ]),
    ).toEqual([true, true]);
  });

  it("refuses a rerun without its turn, with empty text or with another field", () => {
    const { turnId: _turn, ...unnamed } = preview;
    expect(
      previews([
        { ...unnamed, rerun: {} },
        { ...preview, rerun: { text: "" } },
        { ...preview, rerun: { extra: true } },
      ]),
    ).toEqual([false, false, false]);
  });

  it("binds the rerun into the confirmation", () => {
    expect(
      sessionForkConfirmParametersSchema.safeParse({
        ...confirmation,
        rerun: { text: "Ask it shorter" },
      }).success,
    ).toBe(true);
  });
});

const settingsSession = {
  createdAt: "2026-08-10T08:00:00.000Z",
  id: "session_01",
  projectId: "project_01",
  revision: "1",
  schemaVersion: 4,
  state: "idle",
  updatedAt: "2026-08-10T08:00:00.000Z",
  workspaceId: "workspace_01",
  workspaceRevision: "2",
} as const;

describe("session.show worktree path", () => {
  const executor = {
    connectionId: "connection_01",
    kind: EXECUTOR_IDS.codex,
  } as const;
  const tree = {
    baseRef: "main",
    baseRevision: "a".repeat(40),
    branch: "maia/workspace_01",
    setup: "none",
    state: "active",
  } as const;
  const shown = (worktree: unknown) =>
    sessionShowResultSchema.safeParse({
      method: "session.show",
      session: { ...settingsSession, executor, worktree },
    });

  it("takes the path opt-in and preserves existing reads", () => {
    expect(
      sessionShowParametersSchema.safeParse({ sessionId: settingsSession.id })
        .success,
    ).toBe(true);
    expect(
      sessionShowParametersSchema.safeParse({
        includeWorktreePath: true,
        sessionId: settingsSession.id,
      }).success,
    ).toBe(true);
    expect(shown(tree).success).toBe(true);
    expect(shown({ ...tree, path: "/checkout/feature one" }).success).toBe(
      true,
    );
  });

  it("refuses paths on removed worktrees and paths that are not safe absolute names", () => {
    expect(
      shown({ ...tree, path: "/checkout", state: "removed" }).success,
    ).toBe(false);
    expect(
      ["checkout", "/outside/../checkout", "/line\nbreak"].map(
        (path) => shown({ ...tree, path }).success,
      ),
    ).toEqual([false, false, false]);
  });
});

describe("Session settings set in place", () => {
  const at = "2026-12-05T12:00:00.000Z";
  const set = {
    commandId: "command_settings",
    expectedRevision: "1",
    sessionId: "session_01",
  } as const;
  const executor = {
    connectionId: "connection_01",
    effort: "high",
    kind: EXECUTOR_IDS.claudeCode,
    model: "sonnet",
  } as const;
  const changed = {
    delivery: "new",
    method: "session.settings.set",
    receipt: {
      actorId: "actor_local_user",
      aggregateRevision: "2",
      commandId: "command_settings",
      createdAt: at,
      eventCursor: "7",
      method: "session.settings.set",
      receiptId: "receipt_settings",
      schemaVersion: 1,
      state: "succeeded",
      target: { id: "session_01", type: "session" },
      updatedAt: at,
    },
    session: { ...settingsSession, executor, revision: "2" },
  } as const;

  it("takes a model, an effort or both at the Session's revision", () => {
    expect(
      [
        { ...set, model: "sonnet" },
        { ...set, effort: "low" },
        { ...set, effort: defaultEffort },
        { ...set, effort: "ultra", model: "gpt-5.5" },
      ].map(
        (value) => sessionSettingsSetParametersSchema.safeParse(value).success,
      ),
    ).toEqual([true, true, true, true]);
  });

  it("refuses an empty change, an unknown effort and extra fields", () => {
    expect(
      [
        set,
        { ...set, effort: "huge" },
        { ...set, model: "" },
        { ...set, model: "sonnet", title: "x" },
        { commandId: "c", model: "sonnet", sessionId: "session_01" },
      ].map(
        (value) => sessionSettingsSetParametersSchema.safeParse(value).success,
      ),
    ).toEqual([false, false, false, false, false]);
  });

  it("returns the executor Session its receipt names, and records the change as an event", () => {
    expect(sessionSettingsSetResultSchema.safeParse(changed).success).toBe(
      true,
    );
    expect(
      sessionSettingsSetResultSchema.safeParse({
        ...changed,
        session: { ...settingsSession, revision: "2" },
      }).success,
    ).toBe(false);
    const event = {
      commandId: "command_settings",
      eventType: "session.settings.changed",
      globalCursor: "7",
      recordedAt: at,
      schemaVersion: 4,
      sessionCursor: "2",
      sessionId: "session_01",
    };
    expect(
      [
        { effort: "high", model: "sonnet" },
        { effort: defaultEffort },
        { effort: "huge" },
      ].map(
        (payload) =>
          sessionEventSchema.safeParse({ ...event, payload }).success,
      ),
    ).toEqual([true, true, false]);
  });
});

const listedSession = (id: string) => ({
  createdAt: "2026-10-02T10:00:00.000Z",
  id,
  projectId: "project_alpha",
  revision: "3",
  schemaVersion: 4,
  state: "idle",
  updatedAt: "2026-10-02T10:01:00.000Z",
  workspaceId: "workspace_alpha",
  workspaceRevision: "1",
});

describe("session.list goals", () => {
  const page = {
    items: [listedSession("session_a"), listedSession("session_b")],
    method: "session.list",
  };
  const goal = { sessionId: "session_a", state: "active", text: "Ship it." };

  it("carries the open goal of listed Sessions, once each", () => {
    expect(
      sessionListResultSchema.safeParse({
        ...page,
        goals: [goal, { ...goal, sessionId: "session_b", state: "paused" }],
      }).success,
    ).toBe(true);
  });

  it("refuses a goal of an unlisted Session, a repeat, an ended goal and a text past the preview", () => {
    [
      [{ ...goal, sessionId: "session_other" }],
      [goal, goal],
      [{ ...goal, state: "done" }],
      [{ ...goal, text: "" }],
      [{ ...goal, text: "x".repeat(SESSION_LIST_GOAL_PREVIEW_LENGTH + 1) }],
    ].forEach((goals) => {
      expect(
        sessionListResultSchema.safeParse({ ...page, goals }).success,
      ).toBe(false);
    });
  });
});

describe("the tool set a Session record names", () => {
  const record = {
    createdAt: "2026-12-06T08:00:00.000Z",
    id: "session_01",
    projectId: "project_01",
    revision: "1",
    schemaVersion: 4,
    state: "idle",
    updatedAt: "2026-12-06T08:00:00.000Z",
    workspaceId: "workspace_01",
    workspaceRevision: "2",
  } as const;

  it("names the tool groups and MCP servers the Session started with, and nothing else", () => {
    expect(
      sessionSchema.safeParse({
        ...record,
        mcpServers: ["echo"],
        tools: ["board"],
      }).success,
    ).toBe(true);
    expect(sessionSchema.safeParse(record).success).toBe(true);
    expect(
      sessionSchema.safeParse({ ...record, tools: ["teleport"] }).success,
    ).toBe(false);
    expect(
      sessionSchema.safeParse({ ...record, mcpServers: ["Echo!"] }).success,
    ).toBe(false);
  });
});

describe("session.switch in-place mode schema", () => {
  const at = "2026-12-06T08:00:00.000Z";
  const base = {
    commandId: "command_switch",
    sessionId: "session_01",
    target: { executor: EXECUTOR_IDS.codex },
  } as const;
  const confirmBase = {
    ...base,
    expectedRevision: "1",
    inputDigest: "a".repeat(64),
    proof: "p".repeat(43),
    validUntil: at,
  } as const;

  it("accepts opt-in in-place/new-session mode and goalCarried, and rejects unknown modes", () => {
    expect(
      (["in-place", "new-session"] as const).map(
        (mode) =>
          sessionSwitchPreviewParametersSchema.safeParse({ ...base, mode })
            .success &&
          sessionSwitchConfirmParametersSchema.safeParse({
            ...confirmBase,
            mode,
          }).success,
      ),
    ).toEqual([true, true]);
    expect(
      sessionSwitchPreviewParametersSchema.safeParse({
        ...base,
        mode: "replace",
      }).success,
    ).toBe(false);
    expect(
      sessionSwitchConfirmResultSchema.safeParse({
        delivery: "new",
        goalCarried: true,
        method: "session.switch.confirm",
        mode: "in-place",
        path: "context-handoff",
        receipt: {
          actorId: "actor_local_user",
          aggregateRevision: "2",
          commandId: "command_switch",
          createdAt: at,
          eventCursor: "8",
          method: "session.switch.confirm",
          receiptId: "receipt_switch_in_place",
          schemaVersion: 1,
          state: "succeeded",
          target: { id: "session_01", type: "session" },
          updatedAt: at,
        },
        session: {
          createdAt: at,
          id: "session_01",
          projectId: "project_01",
          revision: "2",
          schemaVersion: 4,
          state: "starting",
          updatedAt: at,
          workspaceId: "workspace_01",
          workspaceRevision: "2",
        },
        sourceSessionId: "session_01",
      }).success,
    ).toBe(true);
  });
});

/** A Project script as a preview shows it: its command and the file it names. */
const script = (name: string, digest: string) => ({
  command: ["bash", `scripts/${name}.sh`],
  files: [{ path: `scripts/${name}.sh`, sha256: digest.repeat(64) }],
});

describe("the Project scripts a setup preview shows", () => {
  const previewed = {
    approved: false,
    commandId: "command_setup",
    expectedRevision: "2",
    inputDigest: "a".repeat(64),
    method: "session.setup.preview",
    proof: "p".repeat(43),
    sessionId: "session_coding",
    setup: script("setup", "d"),
    setupDigest: "c".repeat(64),
    validUntil: "2026-12-16T10:00:30.000Z",
  } as const;
  const withTeardown = (teardown: unknown) =>
    sessionSetupPreviewResultSchema.safeParse({ ...previewed, teardown })
      .success;

  it("shows a teardown beside the setup, or none, as the Node API answers it", () => {
    const teardown = script("teardown", "e");
    expect(sessionSetupPreviewResultSchema.safeParse(previewed).success).toBe(
      true,
    );
    expect(withTeardown(teardown)).toBe(true);
    expect(
      localNodeSuccessResultSchema.safeParse({ ...previewed, teardown })
        .success,
    ).toBe(true);
  });

  it("bounds the teardown as it bounds the setup, and nothing else", () => {
    expect(
      [
        { command: [], files: [] },
        { ...script("teardown", "e"), extra: true },
        { command: ["bash"], files: [{ path: "a", sha256: "short" }] },
        "bash scripts/teardown.sh",
      ].map(withTeardown),
    ).toEqual([false, false, false, false]);
  });
});
