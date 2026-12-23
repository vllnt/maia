import { describe, expect, it } from "vitest";

import type { CommandReceipt } from "../command-receipt/index.js";
import { EXECUTOR_IDS } from "../executor/index.js";
import { MAIA_FEATURE_OPERATIONS } from "../feature/index.js";
import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
} from "../local-node/index.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  type Session,
  sessionArchiveParametersSchema,
  sessionCreateParametersSchema,
  sessionDeliverySchema,
  sessionEventSchema,
  sessionEventsListParametersSchema,
  sessionEventsListResultSchema,
  sessionForkConfirmParametersSchema,
  sessionForkConfirmResultSchema,
  sessionForkPreviewParametersSchema,
  sessionForkPreviewResultSchema,
  sessionInboxCheckResultSchema,
  sessionListParametersSchema,
  sessionListResultSchema,
  sessionMessageSendParametersSchema,
  sessionRenameParametersSchema,
  sessionRenameResultSchema,
  sessionSchema,
  sessionSetupConfirmParametersSchema,
  sessionSetupConfirmResultSchema,
  sessionSetupPreviewParametersSchema,
  sessionSetupPreviewResultSchema,
  sessionSpawnConfirmParametersSchema,
  sessionSpawnConfirmResultSchema,
  sessionSpawnPreviewParametersSchema,
  sessionSpawnPreviewResultSchema,
  sessionStartParametersSchema,
  type SessionStartResult,
  sessionStartResultSchema,
  sessionSwitchConfirmParametersSchema,
  sessionSwitchConfirmResultSchema,
  sessionSwitchPreviewParametersSchema,
  sessionSwitchPreviewResultSchema,
  sessionWaitParametersSchema,
  type SessionWaitResult,
  sessionWaitResultSchema,
} from "./contract.js";
import type {
  sessionStartResultEffectSchema,
  sessionWaitResultEffectSchema,
} from "./effect-schema.js";
import {
  HOST_AUTHORITY_DISABLED_ERROR_CODE,
  MANAGER_EXISTS_ERROR_CODE,
  MAX_SESSION_TITLE_LENGTH,
  MAX_SESSION_WAIT_MILLISECONDS,
  SESSION_EFFORT_LEVELS,
  SESSION_MODEL_PASSING,
  SESSION_PERMISSION_MODES,
  sessionEffortLevels,
  sessionPermissionModes,
} from "./policy/index.js";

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

const legacyCodexSession = {
  ...session,
  runtime: "codex",
  schemaVersion: 2,
} as const;

const previousCodexSession = {
  ...session,
  profile: "codex",
  runtime: "codex",
  schemaVersion: 3,
} as const;

const previousPiRpcSession = {
  ...session,
  profile: "pi-rpc",
  runtime: "pi",
  schemaVersion: 3,
} as const;

const accepted = (value: object) =>
  sessionWaitResultSchema.safeParse({
    method: "session.wait",
    satisfied: true,
    session: { ...session, ...value },
  }).success;

const recoveryUpdatedEvent = (payload: unknown) => ({
  commandId: "command_recovery",
  eventType: "session.runtime.recovery.updated",
  globalCursor: "9",
  payload,
  recordedAt: "2026-09-30T08:05:00.000Z",
  schemaVersion: 4,
  sessionCursor: "4",
  sessionId: "session_01",
});

describe("Session Agent definition pins", () => {
  const definitionRef = {
    contentDigest: `sha256:${"a".repeat(64)}`,
    key: "research",
    version: "1",
  };
  it("accepts only exact optional pins and exposes no caller snapshot authority", () => {
    const parameters = {
      commandId: "create_bound",
      expectedRevision: "0",
      workspaceId: "workspace_01",
    };
    expect(sessionCreateParametersSchema.parse(parameters)).toEqual(parameters);
    expect(
      sessionCreateParametersSchema.parse({ ...parameters, definitionRef }),
    ).toEqual({ ...parameters, definitionRef });
    expect(
      sessionSchema.parse({ ...session, agentDefinitionRef: definitionRef }),
    ).toEqual({ ...session, agentDefinitionRef: definitionRef });
    expect(
      [
        { key: "research", version: "1" },
        { ...definitionRef, prompt: "override" },
        { ...definitionRef, contentDigest: "latest" },
      ].map(
        (invalid) =>
          sessionCreateParametersSchema.safeParse({
            ...parameters,
            definitionRef: invalid,
          }).success,
      ),
    ).toEqual([false, false, false]);
    expect(
      sessionCreateParametersSchema.safeParse({
        ...parameters,
        definitionSnapshot: {},
      }).success,
    ).toBe(false);
  });

  it("accepts a start directory only for an executor Session", () => {
    const parameters = {
      commandId: "command_cwd",
      executor: "codex-cli",
      expectedRevision: "0",
      workspaceId: "workspace_01",
    } as const;
    const valid = ["packages/sdk", ".", "/work/repo/packages/sdk"];
    expect(
      valid.map((cwd) =>
        sessionCreateParametersSchema.parse({ ...parameters, cwd }),
      ),
    ).toEqual(valid.map((cwd) => ({ ...parameters, cwd })));
    const invalid = [
      "",
      "../outside",
      "a/../../b",
      "a\u0000b",
      "a\nb",
      "x".repeat(4097),
    ];
    expect(
      invalid.map(
        (cwd) =>
          sessionCreateParametersSchema.safeParse({ ...parameters, cwd })
            .success,
      ),
    ).toEqual(invalid.map(() => false));
    const worktree = { baseRef: "main" };
    expect(
      sessionCreateParametersSchema.safeParse({
        ...parameters,
        cwd: "packages/sdk",
        worktree,
      }).success,
    ).toBe(true);
    expect(
      sessionCreateParametersSchema.safeParse({
        ...parameters,
        cwd: "/work/repo/packages/sdk",
        worktree,
      }).success,
    ).toBe(false);
    const { executor: _executor, ...bare } = parameters;
    expect(
      sessionCreateParametersSchema.safeParse({ ...bare, cwd: "a" }).success,
    ).toBe(false);
    expect(
      sessionCreateParametersSchema.safeParse({
        ...bare,
        agentId: `agent_${"a".repeat(32)}`,
        cwd: "a",
      }).success,
    ).toBe(false);
  });

  it("lets the Node pick the account for an executor kind", () => {
    const parameters = {
      commandId: "command_auto",
      executor: "codex-cli",
      expectedRevision: "0",
      workspaceId: "workspace_01",
    } as const;
    expect(sessionCreateParametersSchema.parse(parameters)).toEqual(parameters);
    expect(
      sessionCreateParametersSchema.safeParse({
        ...parameters,
        connectionId: "connection_gateway",
      }).success,
    ).toBe(true);
    // The Node decides which executor ids exist; the schema checks the id format.
    expect(
      sessionCreateParametersSchema.safeParse({
        ...parameters,
        executor: "gemini-cli",
      }).success,
    ).toBe(true);
    expect(
      [
        { executor: "Gemini CLI" },
        { executor: "pi", model: "gpt-5" },
        {
          definitionRef: {
            contentDigest: "a".repeat(64),
            key: "research",
            version: "1",
          },
        },
      ].map(
        (extra) =>
          sessionCreateParametersSchema.safeParse({ ...parameters, ...extra })
            .success,
      ),
    ).toEqual([false, false, false]);
  });

  it("takes a model for an executor kind that declares how it passes one, checking only its shape", () => {
    const parameters = {
      commandId: "command_model",
      expectedRevision: "0",
      workspaceId: "workspace_01",
    } as const;
    const accepts = (extra: object) =>
      sessionCreateParametersSchema.safeParse({ ...parameters, ...extra })
        .success;
    const kinds = Object.keys(SESSION_MODEL_PASSING);
    expect(kinds).toEqual(
      expect.arrayContaining([EXECUTOR_IDS.claudeCode, EXECUTOR_IDS.codex]),
    );
    expect(
      kinds.filter(
        (executor) => !accepts({ executor, model: "vendor/model-1.5:fast" }),
      ),
    ).toEqual([]);
    expect(
      [EXECUTOR_IDS.claudeCode, EXECUTOR_IDS.codex].map((executor) =>
        accepts({ effort: "xhigh", executor, model: "m" }),
      ),
    ).toEqual([true, true]);
    expect(
      [
        { executor: "maia-agent", model: "m" },
        { model: "m" },
        { executor: "codex-cli", model: "bad model" },
        { executor: "codex-cli", model: `m${"x".repeat(256)}` },
        { executor: "codex-cli", model: "-m" },
      ].map(accepts),
    ).toEqual([false, false, false, false, false]);
    expect(accepts({ connectionId: "connection_01", model: "m" })).toBe(true);
  });
});

describe("Session mailbox protocol", () => {
  const message = {
    body: "hello",
    createdAt: "2026-08-21T00:00:00.000Z",
    digest: "a".repeat(64),
    id: "message_01",
    recipientSessionId: "session_recipient",
    schemaVersion: 1,
    senderSessionId: "session_sender",
    subject: "subject",
    workspaceId: "workspace_01",
  } as const;

  it("accepts bounded text and rejects hostile message input", () => {
    expect(
      sessionMessageSendParametersSchema.safeParse({
        body: "hello",
        commandId: "command_send",
        recipientSessionId: "session_recipient",
        subject: "subject",
      }).success,
    ).toBe(true);
    ["", "nul\0body", "x".repeat(4097)].forEach((body) => {
      expect(
        sessionMessageSendParametersSchema.safeParse({
          body,
          commandId: "command_send",
          recipientSessionId: "session_recipient",
          subject: "subject",
        }).success,
      ).toBe(false);
    });
  });

  const mailboxOf = (overrides: Record<string, string> = {}) => ({
    contentBytes: "0",
    createdAt: message.createdAt,
    deliveryCount: "0",
    id: "mailbox_01",
    revision: "1",
    schemaVersion: 1,
    sessionId: "session_recipient",
    updatedAt: message.createdAt,
    workspaceId: "workspace_01",
    ...overrides,
  });
  const deliveryOf = (overrides: Record<string, unknown> = {}) => ({
    attemptCount: 1,
    createdAt: message.createdAt,
    id: "delivery_01",
    mailboxId: "mailbox_01",
    message,
    sequence: "1",
    state: "pending",
    ...overrides,
  });

  it("requires exact pending/acknowledged delivery state", () => {
    const pending = deliveryOf({ attemptCount: 0 });
    expect(sessionDeliverySchema.safeParse(pending).success).toBe(true);
    expect(
      sessionDeliverySchema.safeParse({
        ...pending,
        message: { ...message, recipientSessionId: message.senderSessionId },
      }).success,
    ).toBe(false);
    expect(
      sessionDeliverySchema.safeParse({
        ...pending,
        acknowledgedAt: message.createdAt,
      }).success,
    ).toBe(false);
    expect(
      sessionDeliverySchema.safeParse({
        ...pending,
        acknowledgedAt: message.createdAt,
        acknowledgingSessionId: "session_recipient",
        state: "acknowledged",
      }).success,
    ).toBe(true);
  });

  it("labels every inbox check result as untrusted peer content", () => {
    const result = {
      content: "untrusted_peer",
      deliveries: [],
      mailbox: mailboxOf(),
      method: "session.inbox.check",
    } as const;
    expect(sessionInboxCheckResultSchema.safeParse(result).success).toBe(true);
    expect(
      sessionInboxCheckResultSchema.safeParse({ ...result, content: "trusted" })
        .success,
    ).toBe(false);
    expect(
      sessionInboxCheckResultSchema.safeParse({
        deliveries: result.deliveries,
        mailbox: result.mailbox,
        method: result.method,
      }).success,
    ).toBe(false);
  });

  it("rejects deliveries correlated to another mailbox", () => {
    expect(
      sessionInboxCheckResultSchema.safeParse({
        content: "untrusted_peer",
        deliveries: [deliveryOf()],
        mailbox: mailboxOf({
          contentBytes: "12",
          deliveryCount: "1",
          revision: "2",
          sessionId: "session_other",
        }),
        method: "session.inbox.check",
      }).success,
    ).toBe(false);
    expect(
      sessionInboxCheckResultSchema.safeParse({
        content: "untrusted_peer",
        deliveries: [
          deliveryOf({ id: "delivery_two", sequence: "2" }),
          deliveryOf({
            id: "delivery_one",
            message: { ...message, id: "message_02" },
            sequence: "1",
          }),
        ],
        mailbox: mailboxOf({
          contentBytes: "12",
          deliveryCount: "2",
          revision: "3",
        }),
        method: "session.inbox.check",
      }).success,
    ).toBe(false);
  });
});

describe("session protocol", () => {
  it("accepts strict durable session creation and activation contracts", () => {
    expect(sessionSchema.parse(session)).toEqual(session);
    expect(sessionSchema.safeParse(legacyCodexSession).success).toBe(false);
    expect(sessionSchema.safeParse(previousCodexSession).success).toBe(false);
    expect(sessionSchema.safeParse(previousPiRpcSession).success).toBe(false);
    expect(
      sessionCreateParametersSchema.parse({
        commandId: "command_01",
        expectedRevision: "0",
        workspaceId: "workspace_01",
      }),
    ).toEqual({
      commandId: "command_01",
      expectedRevision: "0",
      workspaceId: "workspace_01",
    });
    expect(
      sessionStartParametersSchema.parse({
        commandId: "command_start_01",
        expectedRevision: "1",
        sessionId: session.id,
      }),
    ).toEqual({
      commandId: "command_start_01",
      expectedRevision: "1",
      sessionId: session.id,
    });
    expect(
      [
        "starting",
        "running",
        "waiting-approval",
        "interrupted",
        "recovering",
        "stopping",
        "stopped",
        "failed",
      ].every(
        (state) => sessionSchema.safeParse({ ...session, state }).success,
      ),
    ).toBe(true);
  });

  it("reports a changed recovery reason as an event, with the reason absent once cleared", () => {
    const recovery = { code: "recovery_exhausted", message: "Run: resume." };
    expect(
      [{ recovery }, {}, { recovery: { code: "Bad Code", message: "x" } }].map(
        (payload) =>
          sessionEventSchema.safeParse(recoveryUpdatedEvent(payload)).success,
      ),
    ).toEqual([true, true, false]);
  });

  it("carries a recovery reason only while the Session is recovering", () => {
    const recovery = {
      code: "recovery_exhausted",
      message: "Resuming stopped after 4 tries. Run: maia session resume s_1",
    };
    expect(
      sessionSchema.safeParse({ ...session, recovery, state: "recovering" })
        .success,
    ).toBe(true);
    ["failed", "running", "stopped", "stopping"].forEach((state) => {
      expect(
        sessionSchema.safeParse({ ...session, recovery, state }).success,
        state,
      ).toBe(false);
    });
    expect(
      sessionSchema.safeParse({
        ...session,
        recovery: { code: "Bad Code", message: "x" },
        state: "recovering",
      }).success,
    ).toBe(false);
  });

  it("rejects fabricated runtime state and excess fields", () => {
    expect(sessionSchema.safeParse({ ...session, state: "busy" }).success).toBe(
      false,
    );
    expect(sessionSchema.safeParse({ ...session, processId: 42 }).success).toBe(
      false,
    );
    expect(
      sessionCreateParametersSchema.safeParse({
        commandId: "command_01",
        expectedRevision: "1",
        workspaceId: "workspace_01",
      }).success,
    ).toBe(false);
    expect(
      sessionCreateParametersSchema.safeParse({
        commandId: "command_pi_01",
        expectedRevision: "0",
        runtime: "pi",
        workspaceId: "workspace_01",
      }).success,
    ).toBe(false);
    expect(
      sessionCreateParametersSchema.safeParse({
        commandId: "command_codex_01",
        expectedRevision: "0",
        profile: "codex",
        runtime: "codex",
        workspaceId: "workspace_01",
      }).success,
    ).toBe(false);
    expect(
      sessionSchema.safeParse({
        ...session,
        profile: "pi-rpc",
        runtime: "pi",
      }).success,
    ).toBe(false);
  });

  it("keeps session and global cursor domains explicit and bounded", () => {
    const event = {
      commandId: "command_01",
      eventType: "session.created",
      globalCursor: "44",
      payload: {
        projectId: "project_01",
        workspaceId: "workspace_01",
        workspaceRevision: "2",
      },
      recordedAt: "2026-08-10T08:00:00.000Z",
      schemaVersion: 4,
      sessionCursor: "1",
      sessionId: "session_01",
    } as const;
    const startRequestedEvent = {
      ...event,
      commandId: "command_start_01",
      eventType: "session.start.requested",
      payload: {},
      schemaVersion: 4,
      sessionCursor: "2",
    } as const;
    expect(sessionEventSchema.parse(event)).toEqual(event);
    expect(sessionEventSchema.parse(startRequestedEvent)).toEqual(
      startRequestedEvent,
    );
    expect(
      sessionEventSchema.safeParse({
        ...startRequestedEvent,
        payload: { runtime: "codex" },
      }).success,
    ).toBe(false);
    expect(
      sessionEventSchema.safeParse({ ...startRequestedEvent, payload: [] })
        .success,
    ).toBe(false);
    expect(
      sessionEventsListParametersSchema.parse({
        afterSessionCursor: "0",
        limit: 32,
        sessionId: "session_01",
      }),
    ).toEqual({
      afterSessionCursor: "0",
      limit: 32,
      sessionId: "session_01",
    });
    expect(
      sessionEventsListParametersSchema.safeParse({
        afterCursor: "0",
        limit: 32,
        sessionId: "session_01",
      }).success,
    ).toBe(false);
    expect(
      sessionEventsListParametersSchema.safeParse({
        afterSessionCursor: "0",
        limit: 33,
        sessionId: "session_01",
      }).success,
    ).toBe(false);
  });
});

describe("vendor executor Session binding", () => {
  const executor = {
    connectionId: "connection_01",
    kind: "codex-cli",
  } as const;
  const definitionRef = {
    contentDigest: `sha256:${"a".repeat(64)}`,
    key: "maia",
    version: "1",
  } as const;

  it("projects an optional executor binding", () => {
    expect(sessionSchema.parse({ ...session, executor })).toEqual({
      ...session,
      executor,
    });
    expect(
      sessionSchema.safeParse({
        ...session,
        executor: { ...executor, kind: "cursor" },
      }).success,
    ).toBe(true);
    expect(
      sessionSchema.safeParse({
        ...session,
        executor: { ...executor, kind: "Cursor" },
      }).success,
    ).toBe(false);
    expect(
      sessionSchema.safeParse({
        ...session,
        executor: { ...executor, token: "secret" },
      }).success,
    ).toBe(false);
    expect(
      sessionSchema.safeParse({
        ...session,
        agentDefinitionRef: definitionRef,
        executor,
      }).success,
    ).toBe(false);
  });

  it("accepts either a connection or an Agent definition at creation", () => {
    const base = {
      commandId: "command_01",
      expectedRevision: "0",
      workspaceId: "workspace_01",
    } as const;
    expect(
      sessionCreateParametersSchema.parse({
        ...base,
        connectionId: "connection_01",
      }),
    ).toEqual({ ...base, connectionId: "connection_01" });
    expect(
      sessionCreateParametersSchema.safeParse({
        ...base,
        connectionId: "connection_01",
        definitionRef,
      }).success,
    ).toBe(false);
  });
});

const parseExecutor = (value: Record<string, unknown>) =>
  sessionSchema.safeParse({ ...session, executor: value }).success;

describe("Session effort", () => {
  const base = {
    commandId: "command_effort",
    expectedRevision: "0",
    workspaceId: "workspace_01",
  } as const;
  const create = (extra: Record<string, unknown>) =>
    sessionCreateParametersSchema.safeParse({ ...base, ...extra }).success;

  it("lists the levels each vendor CLI documents", () => {
    expect(SESSION_EFFORT_LEVELS).toEqual({
      ["claude-code"]: ["low", "medium", "high", "xhigh", "max"],
      ["codex-cli"]: ["low", "medium", "high", "xhigh", "max", "ultra"],
    });
  });

  it("defines no level and no permission mode for an id without a vendor CLI", () => {
    expect(sessionEffortLevels("codex-cli")).toBe(
      SESSION_EFFORT_LEVELS["codex-cli"],
    );
    expect(sessionPermissionModes("claude-code")).toBe(
      SESSION_PERMISSION_MODES["claude-code"],
    );
    ["test-echo", "toString", "__proto__"].forEach((kind) => {
      expect(sessionEffortLevels(kind)).toEqual([]);
      expect(sessionPermissionModes(kind)).toEqual([]);
    });
    expect(create({ effort: "low", executor: "test-echo" })).toBe(false);
  });

  it("accepts each level of the named executor kind", () => {
    const accepted = Object.entries(SESSION_EFFORT_LEVELS).flatMap(
      ([executor, levels]) =>
        levels.map((effort) => create({ effort, executor })),
    );
    expect(accepted).toHaveLength(11);
    expect(accepted.every(Boolean)).toBe(true);
  });

  it("rejects a level the executor kind lacks instead of mapping it", () => {
    expect(create({ effort: "max", executor: "claude-code" })).toBe(true);
    expect(
      [
        { effort: "ultra", executor: "claude-code" },
        { effort: "minimal", executor: "codex-cli" },
        { effort: "Medium", executor: "codex-cli" },
        { effort: "", executor: "codex-cli" },
      ].map(create),
    ).toEqual([false, false, false, false]);
  });

  it("needs an executor Session, and the Node resolves a connection's kind", () => {
    expect(create({ connectionId: "connection_01", effort: "high" })).toBe(
      true,
    );
    expect(create({ effort: "high" })).toBe(false);
    expect(
      create({
        definitionRef: {
          contentDigest: `sha256:${"a".repeat(64)}`,
          key: "maia",
          version: "1",
        },
        effort: "high",
      }),
    ).toBe(false);
  });

  it("projects the effort on the executor binding", () => {
    const executor = { connectionId: "connection_01", kind: "codex-cli" };
    expect(parseExecutor({ ...executor, effort: "ultra" })).toBe(true);
    expect(parseExecutor({ ...executor, effort: "turbo" })).toBe(false);
    expect(
      parseExecutor({ ...executor, effort: "ultra", kind: "claude-code" }),
    ).toBe(false);
  });
});

const listedSession = (id: string) => ({
  createdAt: "2026-10-02T10:00:00.000Z",
  id,
  projectId: "project_alpha",
  revision: "3",
  schemaVersion: 4,
  state: "failed",
  updatedAt: "2026-10-02T10:01:00.000Z",
  workspaceId: "workspace_alpha",
  workspaceRevision: "1",
});

describe("session.archive record", () => {
  const archive = {
    commandId: "command_archive",
    expectedRevision: "3",
    sessionId: "session_a",
  };

  it("keeps an optional summary of up to 2 KiB and a transcript path", () => {
    [
      archive,
      { ...archive, summary: "Shipped the fix." },
      { ...archive, summary: "é".repeat(1024) },
      { ...archive, transcriptPath: "/home/ana/.claude/projects/x/abc.jsonl" },
    ].forEach((parameters) => {
      expect(sessionArchiveParametersSchema.safeParse(parameters).success).toBe(
        true,
      );
    });
    [
      { ...archive, summary: "" },
      { ...archive, summary: "é".repeat(1025) },
      { ...archive, transcriptPath: "" },
      { ...archive, transcriptPath: "/tmp/a\nb" },
      { ...archive, transcriptPath: `/${"a".repeat(4096)}` },
    ].forEach((parameters) => {
      expect(sessionArchiveParametersSchema.safeParse(parameters).success).toBe(
        false,
      );
    });
  });
});

const listAccepts = (parameters: unknown) =>
  sessionListParametersSchema.safeParse(parameters).success;

describe("session.list protocol", () => {
  it("lists one Project or the whole Node, filtered by state and attention", () => {
    expect(
      [
        { afterCursor: "0", limit: 50, projectId: "project_alpha" },
        { afterCursor: "0", limit: 50 },
        {},
        {
          afterCursor: "12",
          attention: true,
          limit: 100,
          states: ["failed", "waiting-approval"],
        },
      ].map(listAccepts),
    ).toEqual([true, true, true, true]);
  });

  it("filters by labels, each with one value, up to the label limit", () => {
    expect(
      [
        { labels: { owner: "ana" } },
        { labels: { lane: "e4", owner: "ana" }, limit: 10, states: ["failed"] },
      ].map(listAccepts),
    ).toEqual([true, true]);
    expect(
      [
        { labels: Object.fromEntries([["Owner", "ana"]]) },
        { labels: { owner: 7 } },
        { labels: { owner: "" } },
        { labels: { owner: "two words" } },
        { labels: ["owner=ana"] },
        {
          labels: Object.fromEntries(
            Array.from({ length: 9 }, (_, index) => [
              `key${String(index)}`,
              "v",
            ]),
          ),
        },
      ].map(listAccepts),
    ).toEqual([false, false, false, false, false, false]);
  });

  it("filters by the direct children of one Session, alone or with the other filters", () => {
    expect(
      [
        { parentSessionId: "session_parent" },
        {
          parentSessionId: "session_parent",
          projectId: "project_alpha",
          states: ["failed"],
        },
      ].map(listAccepts),
    ).toEqual([true, true]);
    expect(
      sessionListParametersSchema.parse({ parentSessionId: "session_parent" }),
    ).toEqual({ parentSessionId: "session_parent" });
    expect(
      [
        { parentSessionId: "" },
        { parentSessionId: 7 },
        { parentSessionId: ["session_parent"] },
        { parentSessionId: "two words" },
        { parentSessionIds: ["session_parent"] },
      ].map(listAccepts),
    ).toEqual([false, false, false, false, false]);
  });

  it("lists a child with its parent and a top-level Session without one", () => {
    const child = {
      ...listedSession("session_child"),
      parentSessionId: "session_parent",
    };
    const top = listedSession("session_parent");
    const page = sessionListResultSchema.parse({
      items: [top, child],
      method: "session.list",
    });
    expect(page.items).toEqual([top, child]);
    expect(page.items[0]).not.toHaveProperty("parentSessionId");
  });

  it("rejects an empty or unknown state filter and a non-boolean attention filter", () => {
    expect(
      [
        { afterCursor: "0", limit: 50, states: [] },
        { afterCursor: "0", limit: 50, states: ["sleeping"] },
        { afterCursor: "0", attention: "yes", limit: 50 },
        { limit: 0 },
        { limit: 101 },
      ].map(listAccepts),
    ).toEqual([false, false, false, false, false]);
  });

  it("takes the settled filter, and an idle time only with it", () => {
    expect(
      [
        { settled: true },
        { idleForSeconds: 0, settled: true },
        { idleForSeconds: 2_592_000, settled: true },
      ].map(listAccepts),
    ).toEqual([true, true, true]);
    expect(
      [
        { idleForSeconds: 3600 },
        { idleForSeconds: -1, settled: true },
        { idleForSeconds: 2_592_001, settled: true },
        { idleForSeconds: 1.5, settled: true },
        { settled: false },
      ].map(listAccepts),
    ).toEqual([false, false, false, false, false]);
    expect(
      sessionListResultSchema.safeParse({
        items: [
          {
            ...listedSession("session_a"),
            settledReason: "idle",
            status: "done",
          },
        ],
        method: "session.list",
      }).success,
    ).toBe(true);
    expect(
      sessionListResultSchema.safeParse({
        items: [{ ...listedSession("session_a"), settledReason: "bored" }],
        method: "session.list",
      }).success,
    ).toBe(false);
  });

  it("names attention only for listed Sessions, once each", () => {
    const page = {
      items: [listedSession("session_a"), listedSession("session_b")],
      method: "session.list",
    };
    expect(sessionListResultSchema.safeParse(page).success).toBe(true);
    expect(
      sessionListResultSchema.safeParse({
        ...page,
        attention: [{ attention: "failed", sessionId: "session_a" }],
      }).success,
    ).toBe(true);
    [
      [{ attention: "failed", sessionId: "session_other" }],
      [
        { attention: "failed", sessionId: "session_a" },
        { attention: "failed", sessionId: "session_a" },
      ],
      [{ attention: "bored", sessionId: "session_a" }],
    ].forEach((attention) => {
      expect(
        sessionListResultSchema.safeParse({ ...page, attention }).success,
      ).toBe(false);
    });
  });
});

describe("Session labels", () => {
  const create = {
    commandId: "create_labeled",
    expectedRevision: "0",
    workspaceId: "workspace_01",
  } as const;
  const accepts = (labels: Record<string, string>) =>
    sessionCreateParametersSchema.safeParse({ ...create, labels }).success;

  it("accepts up to 8 short owner, lane and goal labels at creation and on a Session", () => {
    const labels = { goal: "fix-build", lane: "e1", owner: "ci-bot" };
    expect(accepts(labels)).toBe(true);
    expect(sessionSchema.parse({ ...session, labels })).toEqual({
      ...session,
      labels,
    });
    expect(
      accepts(
        Object.fromEntries(
          Array.from({ length: 8 }, (_, index) => [`k${String(index)}`, "v"]),
        ),
      ),
    ).toBe(true);
  });

  it("refuses too many labels and unsafe keys or values", () => {
    expect(
      accepts(
        Object.fromEntries(
          Array.from({ length: 9 }, (_, index) => [`k${String(index)}`, "v"]),
        ),
      ),
    ).toBe(false);
    [
      Object.fromEntries([["Owner", "ci-bot"]]),
      Object.fromEntries([["1lane", "x"]]),
      { ["k".repeat(33)]: "x" },
      { owner: "" },
      { owner: "a b" },
      { owner: "a,b" },
      { owner: "v".repeat(65) },
      { owner: "née" },
      { owner: "tab\there" },
    ].forEach((labels) => {
      expect(accepts(labels)).toBe(false);
    });
  });
});

describe("Session parent", () => {
  it("carries the parent's identifier on a child and nothing on a top-level Session", () => {
    expect(sessionSchema.parse(session)).not.toHaveProperty("parentSessionId");
    expect(
      sessionSchema.parse({ ...session, parentSessionId: "session_parent" }),
    ).toEqual({ ...session, parentSessionId: "session_parent" });
  });

  it("refuses a parent that is not an identifier", () => {
    ["", 7, ["session_parent"], "two words"].forEach((value) => {
      expect(
        sessionSchema.safeParse({ ...session, parentSessionId: value }).success,
      ).toBe(false);
    });
  });
});

describe("Session latest turn", () => {
  it("carries the newest turn's identifier when the Session has one", () => {
    expect(sessionSchema.parse(session).latestTurnId).toBeUndefined();
    expect(
      sessionSchema.parse({ ...session, latestTurnId: "turn_01" }),
    ).toEqual({ ...session, latestTurnId: "turn_01" });
    expect(
      sessionSchema.safeParse({ ...session, latestTurnId: "" }).success,
    ).toBe(false);
  });
});

const held = (index: number) => ({
  claimedAt: "2026-08-10T08:00:00.000Z",
  id: `task_${String(index)}`,
  leaseExpiresAt: "2026-08-10T08:05:00.000Z",
  state: "claimed",
  title: `Task ${String(index)}`,
});

const holding = (count: number, listed = Math.min(count, 10)) => ({
  ...session,
  heldTaskCount: count,
  heldTasks: Array.from({ length: listed }, (_, index) => held(index)),
});

describe("Session held board tasks", () => {
  it("lists 0, 1 and 3 held tasks in session list and show, and the newest 10 past it", () => {
    [0, 1, 3, 10, 25].forEach((count) => {
      expect(sessionSchema.parse(holding(count))).toEqual(holding(count));
    });
    expect(
      sessionListResultSchema.safeParse({
        items: [holding(0), { ...holding(3), id: "session_02" }],
        method: "session.list",
      }).success,
    ).toBe(true);
    expect(
      localNodeSuccessResultSchema.safeParse({
        method: "session.show",
        session: holding(1),
      }).success,
    ).toBe(true);
  });

  it("refuses held tasks without their count, past the bound or unclaimed", () => {
    const { heldTaskCount: _count, ...uncounted } = holding(1);
    const { heldTasks: _tasks, ...unlisted } = holding(1);
    [
      uncounted,
      unlisted,
      holding(3, 2),
      holding(25, 11),
      holding(-1, 0),
      { ...holding(1), heldTasks: [{ ...held(1), state: "completed" }] },
    ].forEach((value) => {
      expect(sessionSchema.safeParse(value).success).toBe(false);
    });
  });
});

const receiptAt = "2026-10-03T12:00:00.000Z";
const sessionReceipt = (
  overrides: Partial<CommandReceipt> &
    Pick<CommandReceipt, "commandId" | "method" | "receiptId">,
): CommandReceipt => ({
  actorId: "actor_local_user",
  aggregateRevision: "1",
  createdAt: receiptAt,
  eventCursor: "7",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: "session_01", type: "session" },
  updatedAt: receiptAt,
  ...overrides,
});

describe("Session titles", () => {
  const at = receiptAt;
  const receipt = sessionReceipt({
    aggregateRevision: "2",
    commandId: "command_rename",
    method: "session.rename",
    receiptId: "receipt_rename",
  });
  const renamed = {
    delivery: "new",
    method: "session.rename",
    receipt,
    session: { ...session, revision: "2", title: "Fix the build" },
  } as const;

  it("accepts a one-line title on a Session, at creation and in a rename", () => {
    expect(sessionSchema.parse({ ...session, title: "Fix the build" })).toEqual(
      { ...session, title: "Fix the build" },
    );
    expect(
      sessionCreateParametersSchema.safeParse({
        commandId: "create_titled",
        executor: "codex-cli",
        expectedRevision: "0",
        title: "Héllo wörld ✓ 👩\u200D💻 می\u200Cخواهم",
        workspaceId: "workspace_01",
      }).success,
    ).toBe(true);
    expect(sessionRenameResultSchema.safeParse(renamed).success).toBe(true);
    expect(
      sessionEventSchema.safeParse({
        commandId: "command_rename",
        eventType: "session.renamed",
        globalCursor: "7",
        payload: { title: "Fix the build" },
        recordedAt: at,
        schemaVersion: 4,
        sessionCursor: "2",
        sessionId: "session_01",
      }).success,
    ).toBe(true);
  });

  it("rejects empty, padded, multi-line, control and overlong titles", () => {
    const rename = {
      commandId: "command_rename",
      expectedRevision: "1",
      sessionId: "session_01",
    };
    expect(
      [
        "",
        " padded",
        "padded ",
        "two\nlines",
        "tab\there",
        "bell\u0007",
        "next\u0085line",
        "para\u2029graph",
        "bidi\u202Eoverride",
        "zero\u200Bwidth",
        "x".repeat(MAX_SESSION_TITLE_LENGTH + 1),
      ].map(
        (title) =>
          sessionRenameParametersSchema.safeParse({ ...rename, title }).success,
      ),
    ).toEqual(Array.from({ length: 11 }, () => false));
    expect(
      sessionRenameParametersSchema.safeParse({
        ...rename,
        title: "x".repeat(MAX_SESSION_TITLE_LENGTH),
      }).success,
    ).toBe(true);
    expect(
      sessionRenameParametersSchema.safeParse({
        ...rename,
        extra: true,
        title: "ok",
      }).success,
    ).toBe(false);
  });

  it("rejects a rename result that does not match its receipt or has no title", () => {
    expect(
      [
        { ...renamed, receipt: { ...receipt, method: "session.stop" } },
        {
          ...renamed,
          receipt: {
            ...receipt,
            target: { id: "session_02", type: "session" },
          },
        },
        { ...renamed, session: session },
      ].map((value) => sessionRenameResultSchema.safeParse(value).success),
    ).toEqual([false, false, false]);
  });
});

const sealOf = <T extends object>(value: T, validUntil = receiptAt) => ({
  ...value,
  expectedRevision: "3",
  inputDigest: "a".repeat(64),
  proof: "B".repeat(43),
  validUntil,
});

const boundsCommandId = (
  schema: { safeParse(input: unknown): { success: boolean } },
  preview: object,
) =>
  [122, 123].map(
    (length) =>
      schema.safeParse({ ...preview, commandId: "c".repeat(length) }).success,
  );

const policyOf = (method: string) =>
  MAIA_FEATURE_OPERATIONS.find((operation) => operation.method === method)
    ?.policy;
const previewPolicy = {
  confirmation: "none",
  receipt: "none",
  revisionGuard: true,
  risk: "reversible",
} as const;
const createConfirmPolicy = {
  confirmation: "trusted-client-required",
  ownReceipt: false,
  receipt: "required",
  receiptMethod: "session.create",
  revisionGuard: true,
  risk: "consequential",
} as const;

describe("session.fork contract", () => {
  const at = receiptAt;
  const preview = {
    commandId: "command_fork",
    sessionId: "session_source",
    turnId: "turn_02",
  } as const;
  const confirmation = {
    ...sealOf(preview, at),
    checkpoint: "a".repeat(40),
  } as const;
  const forked = {
    delivery: "new",
    handoff: "Earlier turns of session_source.",
    method: "session.fork.confirm",
    path: "context-handoff",
    receipt: sessionReceipt({
      commandId: preview.commandId,
      method: "session.create",
      receiptId: "receipt_fork",
    }),
    session,
    sourceSessionId: preview.sessionId,
  } as const;

  it("previews a fork at a named turn or at the newest one, and nothing else", () => {
    const { turnId: _turn, ...newest } = preview;
    expect(
      [preview, newest].map(
        (value) => sessionForkPreviewParametersSchema.safeParse(value).success,
      ),
    ).toEqual([true, true]);
    expect(
      [
        { ...preview, extra: true },
        { ...preview, turnId: "" },
        { ...preview, sessionId: undefined },
      ].map(
        (value) => sessionForkPreviewParametersSchema.safeParse(value).success,
      ),
    ).toEqual([false, false, false]);
  });

  it("makes the confirmation the preview plus its turn, digest, proof, expiry and revision, and the checkpoint a coding Session needs", () => {
    const { checkpoint: _checkpoint, ...plain } = confirmation;
    const { turnId: _turn, ...unbound } = confirmation;
    expect(
      [confirmation, plain].map(
        (value) => sessionForkConfirmParametersSchema.safeParse(value).success,
      ),
    ).toEqual([true, true]);
    expect(
      sessionForkPreviewResultSchema.safeParse({
        ...confirmation,
        method: "session.fork.preview",
        path: "context-handoff",
      }).success,
    ).toBe(true);
    [
      unbound,
      { ...confirmation, proof: "short" },
      { ...confirmation, inputDigest: "z".repeat(64) },
      { ...confirmation, checkpoint: "main" },
      { ...confirmation, extra: true },
    ].forEach((invalid) => {
      expect(
        sessionForkConfirmParametersSchema.safeParse(invalid).success,
      ).toBe(false);
    });
  });

  it("returns the new Session under a create receipt, with a handoff for a rerun alone, and no other path", () => {
    const { handoff: _handoff, ...idle } = forked;
    expect(
      [forked, idle].map(
        (value) => sessionForkConfirmResultSchema.safeParse(value).success,
      ),
    ).toEqual([true, true]);
    expect(localNodeSuccessResultSchema.safeParse(forked).success).toBe(true);
    expect(
      sessionForkConfirmResultSchema.safeParse({ ...forked, path: "native" })
        .success,
    ).toBe(false);
    expect(
      [
        { method: "session.fork.preview", parameters: preview },
        { method: "session.fork.confirm", parameters: confirmation },
      ].map(
        (request) => localNodeRequestPayloadSchema.safeParse(request).success,
      ),
    ).toEqual([true, true]);
  });

  it("keeps a command ID within the room its derived IDs need", () => {
    expect(
      boundsCommandId(sessionForkPreviewParametersSchema, preview),
    ).toEqual([true, false]);
  });

  it("describes the preview as reversible and the confirmation as consequential with a create receipt", () => {
    expect(policyOf("session.fork.preview")).toMatchObject(previewPolicy);
    expect(policyOf("session.fork.confirm")).toMatchObject(createConfirmPolicy);
  });
});

describe("session.setup contract", () => {
  const at = "2026-11-23T12:00:00.000Z";
  const preview = {
    commandId: "command_setup",
    sessionId: "session_coding",
  } as const;
  const confirmation = {
    ...sealOf(preview, at),
    expectedRevision: "2",
    setupDigest: "c".repeat(64),
  } as const;
  const previewed = {
    ...confirmation,
    approved: false,
    method: "session.setup.preview",
    setup: {
      command: ["bash", "scripts/setup.sh"],
      files: [{ path: "scripts/setup.sh", sha256: "d".repeat(64) }],
    },
  } as const;
  const approved = {
    delivery: "new",
    method: "session.setup.confirm",
    receipt: sessionReceipt({
      commandId: preview.commandId,
      createdAt: at,
      eventCursor: "9",
      method: "session.setup.confirm",
      receiptId: "receipt_setup",
      target: { id: preview.sessionId, type: "session" },
      updatedAt: at,
    }),
    sessionId: preview.sessionId,
    setupDigest: confirmation.setupDigest,
  } as const;

  const shown = (setup: unknown) =>
    sessionSetupPreviewResultSchema.safeParse({ ...previewed, setup }).success;

  it("previews the setup of one Session and nothing else", () => {
    expect(sessionSetupPreviewParametersSchema.safeParse(preview).success).toBe(
      true,
    );
    expect(
      [
        { ...preview, extra: true },
        { ...preview, sessionId: "" },
        { commandId: preview.commandId },
      ].map(
        (value) => sessionSetupPreviewParametersSchema.safeParse(value).success,
      ),
    ).toEqual([false, false, false]);
  });

  it("binds the confirmation to the script digest, the Session revision, the preview digest, its proof and its expiry", () => {
    const { setupDigest: _digest, ...unbound } = confirmation;
    expect(
      sessionSetupConfirmParametersSchema.safeParse(confirmation).success,
    ).toBe(true);
    expect(sessionSetupPreviewResultSchema.safeParse(previewed).success).toBe(
      true,
    );
    [
      unbound,
      { ...confirmation, setupDigest: "sha256:" + "c".repeat(64) },
      { ...confirmation, setupDigest: "C".repeat(64) },
      { ...confirmation, proof: "short" },
      { ...confirmation, inputDigest: "z".repeat(64) },
      { ...confirmation, extra: true },
    ].forEach((invalid) => {
      expect(
        sessionSetupConfirmParametersSchema.safeParse(invalid).success,
      ).toBe(false);
    });
  });

  it("bounds the script a preview shows", () => {
    expect(
      [
        { command: [], files: [] },
        { command: Array.from({ length: 33 }, () => "a"), files: [] },
        {
          command: ["bash"],
          files: Array.from({ length: 33 }, () => ({
            path: "a",
            sha256: "d".repeat(64),
          })),
        },
        { command: ["bash"], files: [{ path: "a", sha256: "short" }] },
      ].map(shown),
    ).toEqual([false, false, false, false]);
  });

  it("returns the approval under its own receipt, matched to its Session", () => {
    expect(sessionSetupConfirmResultSchema.safeParse(approved).success).toBe(
      true,
    );
    expect(localNodeSuccessResultSchema.safeParse(approved).success).toBe(true);
    [
      { ...approved, sessionId: "session_other" },
      {
        ...approved,
        receipt: { ...approved.receipt, method: "session.create" },
      },
      {
        ...approved,
        receipt: {
          ...approved.receipt,
          target: { id: "session_other", type: "session" },
        },
      },
      {
        ...approved,
        receipt: {
          ...approved.receipt,
          target: { id: preview.sessionId, type: "session-mailbox" },
        },
      },
    ].forEach((invalid) => {
      expect(sessionSetupConfirmResultSchema.safeParse(invalid).success).toBe(
        false,
      );
    });
    expect(
      [
        { method: "session.setup.preview", parameters: preview },
        { method: "session.setup.confirm", parameters: confirmation },
      ].map(
        (request) => localNodeRequestPayloadSchema.safeParse(request).success,
      ),
    ).toEqual([true, true]);
  });

  it("describes the preview as reversible and the confirmation as consequential under its own receipt", () => {
    expect(policyOf("session.setup.preview")).toMatchObject(previewPolicy);
    expect(policyOf("session.setup.confirm")).toMatchObject({
      confirmation: "trusted-client-required",
      idempotency: "command-id",
      ownReceipt: true,
      receipt: "required",
      revisionGuard: true,
      risk: "consequential",
    });
  });
});

describe("session.switch contract", () => {
  const at = receiptAt;
  const target = {
    connectionId: "connection_02",
    executor: EXECUTOR_IDS.codex,
  };
  const preview = {
    commandId: "command_switch",
    sessionId: "session_source",
    target,
  } as const;
  const confirmation = sealOf(preview, at);
  const switched = {
    delivery: "new",
    method: "session.switch.confirm",
    path: "context-handoff",
    receipt: sessionReceipt({
      commandId: preview.commandId,
      method: "session.create",
      receiptId: "receipt_switch",
    }),
    session,
    sourceSessionId: preview.sessionId,
  } as const;

  it("accepts an executor, a connection or a model as the target, and needs one", () => {
    [
      target,
      { executor: EXECUTOR_IDS.claudeCode },
      { connectionId: "connection_02" },
      { connectionId: "connection_02", model: "model-a" },
    ].forEach((valid) => {
      expect(
        sessionSwitchPreviewParametersSchema.safeParse({
          ...preview,
          target: valid,
        }).success,
      ).toBe(true);
    });
    [{}, { extra: true }].forEach((invalid) => {
      expect(
        sessionSwitchPreviewParametersSchema.safeParse({
          ...preview,
          target: invalid,
        }).success,
      ).toBe(false);
    });
  });

  it("makes the confirmation the preview plus its digest, proof, expiry and revision", () => {
    expect(
      sessionSwitchConfirmParametersSchema.safeParse(confirmation).success,
    ).toBe(true);
    expect(
      sessionSwitchPreviewResultSchema.safeParse({
        ...confirmation,
        method: "session.switch.preview",
        path: "context-handoff",
      }).success,
    ).toBe(true);
    const { inputDigest: _digest, ...unbound } = confirmation;
    [
      unbound,
      { ...confirmation, proof: "short" },
      { ...confirmation, inputDigest: "z".repeat(64) },
      { ...confirmation, extra: true },
    ].forEach((invalid) => {
      expect(
        sessionSwitchConfirmParametersSchema.safeParse(invalid).success,
      ).toBe(false);
    });
  });

  it("returns the successor Session under a create receipt, and no other path", () => {
    expect(sessionSwitchConfirmResultSchema.safeParse(switched).success).toBe(
      true,
    );
    expect(localNodeSuccessResultSchema.safeParse(switched).success).toBe(true);
    expect(
      sessionSwitchConfirmResultSchema.safeParse({
        ...switched,
        path: "native",
      }).success,
    ).toBe(false);
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "session.switch.confirm",
        parameters: confirmation,
      }).success,
    ).toBe(true);
  });

  it("keeps a command ID within the room its derived IDs need", () => {
    expect(
      boundsCommandId(sessionSwitchPreviewParametersSchema, preview),
    ).toEqual([true, false]);
  });

  it("describes preview as reversible and confirm with own receipt", () => {
    expect(policyOf("session.switch.preview")).toMatchObject(previewPolicy);
    expect(policyOf("session.switch.confirm")).toMatchObject({
      ownReceipt: true,
      receipt: "required",
      risk: "consequential",
    });
  });
});

describe("session.spawn executor preview and confirmation", () => {
  const at = "2026-11-24T12:00:00.000Z";

  const standing = {
    children: { live: 0, total: 0 },
    depth: 0,
    role: "worker",
  } as const;

  const preview = {
    commandId: "command_spawn",
    executor: EXECUTOR_IDS.codex,
    parent: { ...standing, sessionId: "session_parent" },
    workspaceId: "workspace_01",
  } as const;

  const hostPreview = {
    ...preview,
    hostAuthority: true,
    parent: {
      ...standing,
      hostAuthority: true,
      permission: "default",
      sessionId: "session_parent",
    },
    permission: "untrusted",
  } as const;

  const confirmationOf = <T extends object>(value: T) => ({
    ...sealOf(value, at),
    expectedRevision: "0",
  });

  const child = {
    ...session,
    createdAt: at,
    executor: { connectionId: "connection_02", kind: EXECUTOR_IDS.codex },
    id: "session_child",
    parentSessionId: "session_parent",
    updatedAt: at,
  } as const;

  const spawned = {
    delivery: "new",
    method: "session.spawn.confirm",
    parentSessionId: "session_parent",
    receipt: sessionReceipt({
      commandId: preview.commandId,
      createdAt: at,
      method: "session.create",
      receiptId: "receipt_spawn",
      target: { id: "session_child", type: "session" },
      updatedAt: at,
    }),
    session: child,
  } as const;

  it("previews a sandboxed child or a host-authority child under a parent grant, and nothing else", () => {
    expect(
      [preview, hostPreview].map(
        (value) => sessionSpawnPreviewParametersSchema.safeParse(value).success,
      ),
    ).toEqual([true, true]);
    const { parent, ...parentless } = preview;
    expect(
      [
        parentless,
        { ...preview, extra: true },
        { ...preview, executor: "Codex CLI" },
        { ...preview, workspaceId: "" },
        { ...preview, parent: { ...standing, sessionId: "" } },
        {
          ...preview,
          parent: { ...standing, extra: true, sessionId: "session_parent" },
        },
        { ...preview, parent: { sessionId: "session_parent" } },
        { ...preview, parent: { ...parent, depth: -1 } },
        { ...preview, parent: { ...parent, depth: 65 } },
        { ...preview, parent: { ...parent, role: undefined } },
        { ...preview, parent: { ...parent, role: "manager" } },
        {
          ...preview,
          parent: { ...parent, children: { live: 2, total: 1 } },
        },
      ].map(
        (value) => sessionSpawnPreviewParametersSchema.safeParse(value).success,
      ),
    ).toEqual([
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
    ]);
  });

  it("allows a permission mode only with host authority and only one the executor kind defines", () => {
    expect(
      [
        { ...preview, permission: "untrusted" },
        { ...hostPreview, permission: "plan" },
        { ...hostPreview, permission: "bogus" },
        {
          ...preview,
          parent: {
            ...standing,
            permission: "default",
            sessionId: "session_parent",
          },
        },
      ].map(
        (value) => sessionSpawnPreviewParametersSchema.safeParse(value).success,
      ),
    ).toEqual([false, false, false, false]);
  });

  it("makes the confirmation the preview plus its revision, digest, proof and expiry", () => {
    const confirmation = confirmationOf(hostPreview);
    expect(
      sessionSpawnConfirmParametersSchema.safeParse(confirmation).success,
    ).toBe(true);
    expect(
      sessionSpawnPreviewResultSchema.safeParse({
        ...confirmation,
        method: "session.spawn.preview",
      }).success,
    ).toBe(true);
    const { parent: _parent, ...unbound } = confirmation;
    [
      unbound,
      { ...confirmation, expectedRevision: "1" },
      { ...confirmation, proof: "short" },
      { ...confirmation, inputDigest: "z".repeat(64) },
      { ...confirmation, extra: true },
    ].forEach((invalid) => {
      expect(
        sessionSpawnConfirmParametersSchema.safeParse(invalid).success,
      ).toBe(false);
    });
  });

  it("keeps a command ID within the room its derived IDs need", () => {
    expect(
      boundsCommandId(sessionSpawnPreviewParametersSchema, preview),
    ).toEqual([true, false]);
  });

  it("returns the child under a create receipt that names its parent, and no other", () => {
    expect(sessionSpawnConfirmResultSchema.safeParse(spawned).success).toBe(
      true,
    );
    expect(localNodeSuccessResultSchema.safeParse(spawned).success).toBe(true);
    const { executor: _executor, ...sandboxed } = child;
    [
      { ...spawned, parentSessionId: "session_other" },
      { ...spawned, session: sandboxed },
      {
        ...spawned,
        receipt: { ...spawned.receipt, target: { id: "x", type: "session" } },
      },
      { ...spawned, receipt: { ...spawned.receipt, method: "session.spawn" } },
    ].forEach((invalid) => {
      expect(sessionSpawnConfirmResultSchema.safeParse(invalid).success).toBe(
        false,
      );
    });
  });

  it("is a request the Node API accepts", () => {
    expect(
      [
        { method: "session.spawn.preview", parameters: hostPreview },
        {
          method: "session.spawn.confirm",
          parameters: confirmationOf(hostPreview),
        },
      ].map(
        (request) => localNodeRequestPayloadSchema.safeParse(request).success,
      ),
    ).toEqual([true, true]);
  });

  it("describes the preview as reversible and the confirmation as consequential with a create receipt", () => {
    expect(policyOf("session.spawn.preview")).toMatchObject(previewPolicy);
    expect(policyOf("session.spawn.confirm")).toMatchObject({
      ...createConfirmPolicy,
      idempotency: "command-id",
    });
  });
});

const waitParameters = {
  sessionId: "session_01",
  states: ["idle", "failed"],
  waitMilliseconds: 1000,
} as const;

describe("session.wait contract", () => {
  it("accepts a known state and a bounded wait", () => {
    expect(
      [0, MAX_SESSION_WAIT_MILLISECONDS].map(
        (waitMilliseconds) =>
          sessionWaitParametersSchema.safeParse({
            ...waitParameters,
            waitMilliseconds,
          }).success,
      ),
    ).toEqual([true, true]);
  });

  it("waits on activities, states or both, and refuses neither", () => {
    const base = { sessionId: "session_01", waitMilliseconds: 1000 } as const;
    expect(
      [
        { ...base, activities: ["idle", "waiting_approval"] },
        { ...base, activities: ["stopped"], states: ["failed"] },
      ].map((value) => sessionWaitParametersSchema.safeParse(value).success),
    ).toEqual([true, true]);
    expect(
      [
        base,
        { ...base, activities: [] },
        { ...base, activities: ["sleeping"] },
        { ...base, activities: ["idle", "idle", "idle", "idle", "idle"] },
      ].map((value) => sessionWaitParametersSchema.safeParse(value).success),
    ).toEqual([false, false, false, false]);
  });

  it("carries the activity and the latest turn state on a Session", () => {
    expect([
      accepted({
        activity: "idle",
        latestTurnId: "turn_01",
        latestTurnState: "completed",
      }),
      accepted({ activity: "dozing" }),
      accepted({ latestTurnState: "lost" }),
    ]).toEqual([true, false, false]);
  });

  it("ties a Session's prompt to its status and its kind", () => {
    const prompt = {
      approvalId: "approval_01",
      expiresAt: "2026-11-03T08:10:00.000Z",
      summary: "Database\nWhich one?",
    };
    const question = {
      ...prompt,
      kind: "question",
      options: [
        { label: "Postgres", optionId: "option_1" },
        { label: "SQLite", optionId: "option_2" },
      ],
    };
    expect([
      accepted({ prompt: question, status: "question" }),
      accepted({ prompt: { ...prompt, kind: "command" }, status: "approval" }),
      accepted({ status: "working" }),
      accepted({}),
      accepted({ status: "question" }),
      accepted({ status: "approval" }),
    ]).toEqual([true, true, true, true, true, true]);
    expect([
      accepted({ prompt: question, status: "approval" }),
      accepted({ prompt: { ...prompt, kind: "command" }, status: "question" }),
      accepted({ prompt: question, status: "working" }),
      accepted({ prompt: question }),
      accepted({
        prompt: { ...prompt, kind: "command", options: question.options },
        status: "approval",
      }),
    ]).toEqual([false, false, false, false, false]);
  });

  it.each([
    ["unknown state", { ...waitParameters, states: ["idle", "sleeping"] }],
    ["no state", { ...waitParameters, states: [] }],
    [
      "too many states",
      { ...waitParameters, states: Array.from({ length: 10 }, () => "idle") },
    ],
    [
      "the old single state",
      { sessionId: "session_01", state: "idle", waitMilliseconds: 1000 },
    ],
    ["missing state", { sessionId: "session_01", waitMilliseconds: 1000 }],
    [
      "wait over the bound",
      {
        ...waitParameters,
        waitMilliseconds: MAX_SESSION_WAIT_MILLISECONDS + 1,
      },
    ],
    ["negative wait", { ...waitParameters, waitMilliseconds: -1 }],
    ["fractional wait", { ...waitParameters, waitMilliseconds: 1.5 }],
    ["extra field", { ...waitParameters, all: true }],
  ])("refuses %s", (_name, value) => {
    expect(sessionWaitParametersSchema.safeParse(value).success).toBe(false);
  });

  it("carries the Session and whether it reached the state", () => {
    expect(
      [true, false].map(
        (satisfied) =>
          sessionWaitResultSchema.safeParse({
            method: "session.wait",
            satisfied,
            session,
          }).success,
      ),
    ).toEqual([true, true]);
    expect(
      sessionWaitResultSchema.safeParse({ method: "session.wait", session })
        .success,
    ).toBe(false);
  });

  it("is a local Node request and result", () => {
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "session.wait",
        parameters: waitParameters,
      }).success,
    ).toBe(true);
    expect(
      localNodeSuccessResultSchema.safeParse({
        method: "session.wait",
        satisfied: true,
        session,
      }).success,
    ).toBe(true);
  });
});

describe("session events list pruned-history marker", () => {
  const page = {
    headSessionCursor: "5",
    items: [],
    method: "session.events.list",
    sessionId: "session_01",
  };

  it("keeps a page without the marker valid and adds it only as a cursor", () => {
    expect(sessionEventsListResultSchema.safeParse(page).success).toBe(true);
    expect(
      sessionEventsListResultSchema.parse({
        ...page,
        oldestRetainedCursor: "3",
      }),
    ).toMatchObject({ oldestRetainedCursor: "3" });
    expect(
      sessionEventsListResultSchema.safeParse({
        ...page,
        oldestRetainedCursor: "-1",
      }).success,
    ).toBe(false);
  });
});

const accepts = (value: Record<string, unknown>): boolean =>
  sessionCreateParametersSchema.safeParse(value).success;

describe("host-authority Session creation", () => {
  const parameters = {
    commandId: "command_host",
    connectionId: "connection_01",
    expectedRevision: "0",
    hostAuthority: true,
    workspaceId: "workspace_01",
  } as const;

  it("opts in with the literal true and carries a vendor permission mode", () => {
    expect(sessionCreateParametersSchema.parse(parameters)).toEqual(parameters);
    expect(
      [
        { ...parameters, cwd: "/work/repo", executor: "claude-code" },
        { ...parameters, executor: "claude-code", permission: "acceptEdits" },
        { ...parameters, executor: "codex-cli", permission: "on-request" },
        { ...parameters, permission: "never" },
      ].map(accepts),
    ).toEqual([true, true, true, true]);
    expect(
      [
        { ...parameters, hostAuthority: false },
        { ...parameters, hostAuthority: "true" },
        { ...parameters, executor: "claude-code", permission: "on-request" },
        { ...parameters, executor: "codex-cli", permission: "plan" },
        { ...parameters, permission: "" },
      ].map(accepts),
    ).toEqual([false, false, false, false, false]);
    expect(SESSION_PERMISSION_MODES["claude-code"]).toContain(
      "bypassPermissions",
    );
  });

  it("refuses a permission mode without the opt-in and refuses the sandbox-only options with it", () => {
    const { hostAuthority: _hostAuthority, ...sandboxed } = parameters;
    expect(accepts(sandboxed)).toBe(true);
    expect(accepts({ ...sandboxed, permission: "never" })).toBe(false);
    expect(
      [
        { worktree: { baseRef: "main" } },
        { agentId: `agent_${"a".repeat(32)}` },
        { role: "reviewer" },
        { definitionRef: { key: "reader", version: "1" } },
      ].map((extra) => accepts({ ...parameters, ...extra })),
    ).toEqual([false, false, false, false]);
  });

  it("takes the worker role, the Node's default for it, or the orchestrator role only with an owner label", () => {
    const manager = {
      ...parameters,
      labels: { owner: "ana" },
      role: "orchestrator",
    };
    expect(
      [
        manager,
        { ...parameters, role: "worker" },
        { ...manager, role: "worker" },
        {
          ...parameters,
          executor: "claude-code",
          permission: "default",
          role: "worker",
          wakeOnChildSettle: true,
        },
      ].map(accepts),
    ).toEqual([true, true, true, true]);
    expect(
      [
        { ...manager, labels: undefined },
        { ...manager, labels: { team: "core" } },
        { ...manager, role: "reviewer" },
      ].map(accepts),
    ).toEqual([false, false, false]);
  });

  it("names the host-authority rule when it refuses an orchestrator without an owner label", () => {
    expect(() =>
      sessionCreateParametersSchema.parse({
        ...parameters,
        role: "orchestrator",
      }),
    ).toThrow(
      /^Expected host authority only for an executor Session .* in the worker role or as an orchestrator with an owner label;/u,
    );
  });

  it("requires an executor or an account so a Session never guesses its launcher", () => {
    const { connectionId: _connectionId, ...bare } = parameters;
    expect(accepts(bare)).toBe(false);
    expect(accepts({ ...bare, executor: "claude-code" })).toBe(true);
  });

  it("projects containment none on a Session and names the refusal code", () => {
    expect(sessionSchema.parse({ ...session, containment: "none" })).toEqual({
      ...session,
      containment: "none",
    });
    expect(sessionSchema.safeParse(session).success).toBe(true);
    expect(
      sessionSchema.safeParse({ ...session, containment: "sandbox" }).success,
    ).toBe(false);
    expect(HOST_AUTHORITY_DISABLED_ERROR_CODE).toBe("host_authority_disabled");
    expect(MANAGER_EXISTS_ERROR_CODE).toBe("manager_exists");
  });
});

type Equal<TLeft, TRight> =
  (<T>(_: T) => T extends TLeft ? 1 : 2) extends <T>(
    _: T,
  ) => T extends TRight ? 1 : 2
    ? true
    : false;

const resultTypesEqual: readonly [
  Equal<SessionStartResult, typeof sessionStartResultEffectSchema.Type>,
  Equal<
    SessionStartResult,
    InferRuntimeSchema<typeof sessionStartResultSchema>
  >,
  Equal<SessionWaitResult, typeof sessionWaitResultEffectSchema.Type>,
  Equal<SessionWaitResult, InferRuntimeSchema<typeof sessionWaitResultSchema>>,
  Equal<
    SessionWaitResult,
    {
      readonly method: "session.wait";
      satisfied: boolean;
      readonly session: Session;
    }
  >,
  Equal<
    SessionWaitResult,
    {
      readonly extra?: string;
      readonly method: "session.wait";
      readonly satisfied: boolean;
      readonly session: Session;
    }
  >,
] = [true, true, true, true, false, false];

describe("named Session start and wait results", () => {
  it("matches inferred schemas and validates start and wait wire fixtures", () => {
    expect(resultTypesEqual).toEqual([true, true, true, true, false, false]);
    const started = {
      delivery: "new",
      method: "session.start",
      receipt: sessionReceipt({
        aggregateRevision: "2",
        commandId: "command_start_01",
        method: "session.start",
        receiptId: "receipt_start_01",
      }),
      session: { ...session, revision: "2", state: "starting" },
    } as const;
    const waited = {
      method: "session.wait",
      satisfied: false,
      session,
    } as const;
    expect(sessionStartResultSchema.parse(started)).toEqual(started);
    expect(
      sessionStartResultSchema.parse({ ...started, delivery: "duplicate" }),
    ).toEqual({ ...started, delivery: "duplicate" });
    expect(localNodeSuccessResultSchema.safeParse(started).success).toBe(true);
    expect(sessionWaitResultSchema.parse(waited)).toEqual(waited);
    expect(
      [
        { ...started, delivery: "replayed" },
        { ...started, method: "session.resume" },
        { ...started, extra: true },
        { ...started, session: { ...started.session, extra: true } },
        { delivery: "new", method: "session.start", session: started.session },
      ].map((invalid) => sessionStartResultSchema.safeParse(invalid).success),
    ).toEqual([false, false, false, false, false]);
    expect(
      [
        { ...waited, method: "session.show" },
        { ...waited, extra: true },
        { ...waited, session: { ...session, extra: true } },
      ].map((invalid) => sessionWaitResultSchema.safeParse(invalid).success),
    ).toEqual([false, false, false]);
  });
});
