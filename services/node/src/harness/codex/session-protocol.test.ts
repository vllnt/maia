import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  CODEX_APP_SERVER_0_147_ORACLE,
  officialMinimalAgentMessage,
  officialMinimalTurn,
} from "./codex-app-server-0.147-oracle.test-support.js";
import {
  CODEX_ADAPTER_BOUNDS,
  CODEX_TURN_INTERRUPT_REQUEST_ID,
  codexPermissionDeclineRecord,
  codexSessionInitializeRecord,
  CodexSessionProtocolFailure,
  codexThreadResumeRecord,
  codexThreadSetNameRecord,
  codexThreadStartRecord,
  codexTurnInterruptRecord,
  codexTurnStartRecord,
  parseCodexTurnRecord,
  parseCodexTurnStartResponse,
  parseSessionInitializeResponse,
  parseThreadStartResponse,
  requireSessionAccountReadResponse,
  requireThreadSetNameResponse,
  requireTurnInterruptResponse,
} from "./session-protocol.js";

// Codex 0.147 emits JSON null for these optional App Server fields.
const nullValue = JSON.parse("null") as null;
const textElementsKey = "text_elements";

const response = {
  id: 2,
  result: {
    activePermissionProfile: nullValue,
    approvalPolicy: "never",
    approvalsReviewer: "user",
    cwd: "/workspace/project",
    instructionSources: ["/workspace/project/AGENTS.md"],
    model: "gpt-5.6",
    modelProvider: "openai",
    multiAgentMode: "explicitRequestOnly",
    reasoningEffort: "xhigh",
    runtimeWorkspaceRoots: ["/workspace/project"],
    sandbox: { type: "readOnly" },
    serviceTier: nullValue,
    thread: {
      agentNickname: nullValue,
      agentRole: nullValue,
      canAcceptDirectInput: true,
      cliVersion: "0.147.0",
      createdAt: 1,
      cwd: "/workspace/project",
      ephemeral: false,
      extra: nullValue,
      forkedFromId: nullValue,
      gitInfo: nullValue,
      historyMode: "legacy",
      id: "runtime_thread_01",
      modelProvider: "openai",
      name: nullValue,
      parentThreadId: nullValue,
      path: "/private/codex/session.jsonl",
      preview: "",
      recencyAt: 1,
      section: nullValue,
      sectionEnteredAt: nullValue,
      sessionId: "runtime_session_01",
      source: "appServer",
      status: { type: "idle" },
      threadSource: nullValue,
      turns: [],
      updatedAt: 1,
    },
  },
} as const;

describe("Codex session protocol", () => {
  it("decodes the exact durable native thread binding", () => {
    expect(parseThreadStartResponse(response)).toEqual({
      runtimeSessionId: "runtime_session_01",
      runtimeThreadId: "runtime_thread_01",
    });
    expect(
      parseThreadStartResponse({
        ...response,
        result: {
          ...response.result,
          initialTurnsPage: nullValue,
          itemsBackwardsCursor: nullValue,
          turnsBackwardsCursor: nullValue,
        },
      }),
    ).toEqual({
      runtimeSessionId: "runtime_session_01",
      runtimeThreadId: "runtime_thread_01",
    });
    expect(() =>
      parseThreadStartResponse({
        ...response,
        result: {
          ...response.result,
          thread: { ...response.result.thread, ephemeral: true },
        },
      }),
    ).toThrow(/durable/u);
    expect(parseThreadStartResponse({ ...response, unexpected: true })).toEqual(
      {
        runtimeSessionId: "runtime_session_01",
        runtimeThreadId: "runtime_thread_01",
      },
    );
  });

  it("emits bounded start and exact-thread resume requests", () => {
    expect(JSON.parse(codexSessionInitializeRecord("0.0.0-test"))).toEqual({
      id: 0,
      method: "initialize",
      params: {
        capabilities: {
          experimentalApi: true,
        },
        clientInfo: {
          name: "maia_node",
          title: "Maia Node",
          version: "0.0.0-test",
        },
      },
    });
    expect(JSON.parse(codexThreadStartRecord("/workspace/project"))).toEqual({
      id: 2,
      method: "thread/start",
      params: {
        approvalPolicy: "never",
        cwd: "/workspace/project",
        sandbox: "read-only",
        serviceName: "maia_node",
      },
    });
    expect(
      JSON.parse(
        codexThreadStartRecord("/workspace/project", "workspace-write"),
      ),
    ).toMatchObject({
      params: { sandbox: "workspace-write" },
    });
    expect(JSON.parse(codexThreadResumeRecord("runtime_thread_01"))).toEqual({
      id: 2,
      method: "thread/resume",
      params: { excludeTurns: true, threadId: "runtime_thread_01" },
    });
    expect(
      JSON.parse(
        codexThreadResumeRecord("runtime_thread_01", "workspace-write"),
      ),
    ).toMatchObject({
      params: { sandbox: "workspace-write" },
    });
    expect(
      JSON.parse(codexThreadSetNameRecord("runtime_thread_01", "session_01")),
    ).toEqual({
      id: 3,
      method: "thread/name/set",
      params: {
        name: "Maia session session_01",
        threadId: "runtime_thread_01",
      },
    });
    expect(() => {
      requireThreadSetNameResponse({ id: 3, result: {} });
    }).not.toThrow();
    expect(() => {
      requireThreadSetNameResponse({ id: 3, result: {}, unexpected: true });
    }).not.toThrow();
  });

  it("emits official 0.147 turn/interrupt and decodes a correlated object result", () => {
    expect(CODEX_TURN_INTERRUPT_REQUEST_ID).toBe(5);
    expect(
      JSON.parse(
        codexTurnInterruptRecord({
          threadId: "runtime_thread_01",
          turnId: "0198-turn",
        }),
      ),
    ).toEqual({
      id: 5,
      method: "turn/interrupt",
      params: {
        threadId: "runtime_thread_01",
        turnId: "0198-turn",
      },
    });
    expect(() => {
      requireTurnInterruptResponse({ id: 5, result: {} });
    }).not.toThrow();
    expect(() => {
      requireTurnInterruptResponse({
        id: 5,
        result: { unexpected: true },
        unexpected: true,
      });
    }).not.toThrow();
    expect(() => {
      requireTurnInterruptResponse({ id: 5 });
    }).toThrow(
      expect.objectContaining({
        discriminator: {
          issueCode: "missing_key",
          method: "turn.interrupt",
          stage: "decode_turn",
        },
        name: "CodexSessionProtocolFailure",
      }),
    );
    expect(() => {
      requireTurnInterruptResponse({ id: 5, result: "not-an-object" });
    }).toThrow(
      expect.objectContaining({
        discriminator: {
          issueCode: "type",
          method: "turn.interrupt",
          stage: "decode_turn",
        },
        name: "CodexSessionProtocolFailure",
      }),
    );
    expect(() => {
      requireTurnInterruptResponse({ id: 5, result: [] });
    }).toThrow(
      expect.objectContaining({
        discriminator: {
          issueCode: "type",
          method: "turn.interrupt",
          stage: "decode_turn",
        },
        name: "CodexSessionProtocolFailure",
      }),
    );
    expect(() => {
      requireTurnInterruptResponse({ id: 4, result: {} });
    }).toThrow(
      expect.objectContaining({
        discriminator: {
          issueCode: "type",
          method: "turn.interrupt",
          stage: "decode_turn",
        },
        name: "CodexSessionProtocolFailure",
      }),
    );
    const hostile = {
      actual: "/Users/secret/home",
      pad: "PAD_SECRET",
      prompt: "PROMPT_SECRET",
    };
    try {
      requireTurnInterruptResponse({
        id: 5,
        result: hostile.prompt,
        unexpected: hostile,
      });
      throw new Error("expected a non-object interrupt result to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(CodexSessionProtocolFailure);
      expect(error).toMatchObject({
        discriminator: {
          issueCode: "type",
          method: "turn.interrupt",
          stage: "decode_turn",
        },
      });
      const serialized = JSON.stringify(error);
      expect(serialized).not.toContain("PAD_SECRET");
      expect(serialized).not.toContain("PROMPT_SECRET");
      expect(serialized).not.toContain("/Users");
      expect(serialized).not.toContain("actual");
    }
  });

  it("emits and strictly decodes the exact Codex 0.147 turn protocol", () => {
    expect(
      JSON.parse(
        codexTurnStartRecord("runtime_thread_01", {
          text: "Inspect the repository.",
          type: "text",
        }),
      ),
    ).toEqual({
      id: 4,
      method: "turn/start",
      params: {
        approvalPolicy: "never",
        input: [
          {
            text: "Inspect the repository.",
            [textElementsKey]: [],
            type: "text",
          },
        ],
        threadId: "runtime_thread_01",
      },
    });
    const turn = {
      completedAt: nullValue,
      durationMs: nullValue,
      error: nullValue,
      id: "0198-turn",
      items: [],
      itemsView: "full",
      startedAt: 1,
      status: "inProgress",
    } as const;
    expect(parseCodexTurnStartResponse({ id: 4, result: { turn } })).toBe(
      "0198-turn",
    );
    expect(
      parseCodexTurnRecord(
        {
          method: "item/completed",
          params: {
            completedAtMs: 2000,
            item: {
              id: "item_01",
              memoryCitation: nullValue,
              phase: "final_answer",
              text: "Repository inspected.",
              type: "agentMessage",
            },
            threadId: "runtime_thread_01",
            turnId: "0198-turn",
          },
        },
        {
          runtimeThreadId: "runtime_thread_01",
          runtimeTurnId: "0198-turn",
        },
      ),
    ).toEqual({
      kind: "agentMessage",
      phase: "final_answer",
      text: "Repository inspected.",
    });
    expect(
      parseCodexTurnRecord(
        {
          method: "turn/completed",
          params: {
            threadId: "runtime_thread_01",
            turn: {
              ...turn,
              completedAt: 2,
              durationMs: 1000,
              items: [
                {
                  id: "item_01",
                  memoryCitation: nullValue,
                  phase: "final_answer",
                  text: "Repository inspected.",
                  type: "agentMessage",
                },
              ],
              status: "completed",
            },
          },
        },
        {
          runtimeThreadId: "runtime_thread_01",
          runtimeTurnId: "0198-turn",
        },
      ),
    ).toMatchObject({
      kind: "completed",
      messages: [{ phase: "final_answer", text: "Repository inspected." }],
    });
    expect(
      parseCodexTurnStartResponse({
        id: 4,
        result: { turn },
        unexpected: true,
      }),
    ).toBe("0198-turn");
    expect(() =>
      parseCodexTurnRecord(
        {
          method: "turn/started",
          params: { threadId: "runtime_thread_other", turn },
        },
        {
          runtimeThreadId: "runtime_thread_01",
          runtimeTurnId: "0198-turn",
        },
      ),
    ).toThrow(/identity/u);
    expect(() =>
      parseCodexTurnRecord(
        {
          method: "turn/started",
          params: {
            threadId: "runtime_thread_01",
            turn: { ...turn, status: "completed" },
          },
        },
        {
          runtimeThreadId: "runtime_thread_01",
          runtimeTurnId: "0198-turn",
        },
      ),
    ).toThrow(/not running/u);
    expect(() =>
      parseCodexTurnRecord(
        {
          method: "turn/completed",
          params: { threadId: "runtime_thread_01", turn },
        },
        {
          runtimeThreadId: "runtime_thread_01",
          runtimeTurnId: "0198-turn",
        },
      ),
    ).toThrow(/still running/u);
  });

  it("binds approval denial to the active native turn identity", () => {
    const expected = {
      runtimeThreadId: "runtime_thread_01",
      runtimeTurnId: "0198-turn",
    };
    const approval = {
      id: "approval_01",
      method: "item/permissions/requestApproval",
      params: {
        permissions: { network: { enabled: true } },
        threadId: expected.runtimeThreadId,
        turnId: expected.runtimeTurnId,
      },
    };
    expect(parseCodexTurnRecord(approval, expected)).toEqual({
      kind: "approval",
      method: "item/permissions/requestApproval",
      requestId: "approval_01",
    });
    expect(() =>
      parseCodexTurnRecord(
        {
          ...approval,
          params: { ...approval.params, turnId: "runtime_turn_other" },
        },
        expected,
      ),
    ).toThrow(/identity/u);
    expect(() =>
      parseCodexTurnRecord({ ...approval, params: {} }, expected),
    ).toThrow(/identity/u);

    expect(JSON.parse(codexPermissionDeclineRecord("approval_01"))).toEqual({
      id: "approval_01",
      result: { permissions: {}, scope: "turn" },
    });
  });

  it("decodes official-minimal 0.147.0 turn and agent message frames", () => {
    expect(CODEX_APP_SERVER_0_147_ORACLE.version).toBe("0.147.0");
    expect(CODEX_APP_SERVER_0_147_ORACLE.schemaDigest).toHaveLength(64);
    expect(
      parseCodexTurnStartResponse({
        emittedAtMs: 1234,
        id: 4,
        result: { turn: officialMinimalTurn("inProgress") },
      }),
    ).toBe("0198-turn");
    expect(
      parseCodexTurnRecord(
        {
          emittedAtMs: 1234,
          method: "item/completed",
          params: {
            completedAtMs: 2000,
            extra: { ignored: true },
            item: officialMinimalAgentMessage,
            threadId: "runtime_thread_01",
            turnId: "0198-turn",
          },
        },
        {
          runtimeThreadId: "runtime_thread_01",
          runtimeTurnId: "0198-turn",
        },
      ),
    ).toEqual({
      kind: "agentMessage",
      phase: nullValue,
      text: "Repository inspected.",
    });
    const completed = parseCodexTurnRecord(
      {
        emittedAtMs: 1234,
        method: "turn/completed",
        params: {
          threadId: "runtime_thread_01",
          turn: {
            ...officialMinimalTurn("completed"),
            items: [officialMinimalAgentMessage],
          },
        },
      },
      {
        runtimeThreadId: "runtime_thread_01",
        runtimeTurnId: "0198-turn",
      },
    );
    expect(completed).toMatchObject({
      kind: "completed",
      messages: [{ phase: nullValue, text: "Repository inspected." }],
      turn: {
        id: "0198-turn",
        itemsView: "full",
        status: "completed",
      },
    });
    if (completed?.kind !== "completed") {
      throw new Error("expected a completed turn projection");
    }
    expect(Object.keys(completed.turn).toSorted()).toEqual([
      "id",
      "itemsView",
      "status",
    ]);
    expect(completed.turn).not.toHaveProperty("items");
    expect(completed.turn).not.toHaveProperty("error");
  });

  it("decodes token usage when cacheWriteInputTokens is omitted", () => {
    expect(
      parseCodexTurnRecord(
        {
          emittedAtMs: 1,
          method: "thread/tokenUsage/updated",
          params: {
            threadId: "runtime_thread_01",
            tokenUsage: {
              last: {
                cachedInputTokens: 2,
                inputTokens: 8,
                outputTokens: 4,
                reasoningOutputTokens: 1,
                totalTokens: 12,
              },
              modelContextWindow: nullValue,
              total: {
                cachedInputTokens: 2,
                inputTokens: 8,
                outputTokens: 4,
                reasoningOutputTokens: 1,
                totalTokens: 12,
              },
            },
            turnId: "0198-turn",
          },
        },
        {
          runtimeThreadId: "runtime_thread_01",
          runtimeTurnId: "0198-turn",
        },
      ),
    ).toEqual({
      kind: "tokenUsage",
      tokenUsage: {
        cachedInputTokens: 2,
        inputTokens: 8,
        outputTokens: 4,
        reasoningOutputTokens: 1,
        totalTokens: 12,
      },
    });
  });

  it("still rejects missing required turn identity fields", () => {
    expect(() =>
      parseCodexTurnStartResponse({
        id: 4,
        result: { turn: { items: [], status: "inProgress" } },
      }),
    ).toThrow();
    expect(() =>
      parseCodexTurnRecord(
        {
          method: "item/completed",
          params: {
            completedAtMs: 2000,
            item: { id: "item_01", type: "agentMessage" },
            threadId: "runtime_thread_01",
            turnId: "0198-turn",
          },
        },
        {
          runtimeThreadId: "runtime_thread_01",
          runtimeTurnId: "0198-turn",
        },
      ),
    ).toThrow(CodexSessionProtocolFailure);
  });

  it("accepts the exact item-count bound and rejects one more", () => {
    const expected = {
      runtimeThreadId: "runtime_thread_01",
      runtimeTurnId: "0198-turn",
    };
    const completedAtBound = {
      method: "turn/completed",
      params: {
        threadId: expected.runtimeThreadId,
        turn: {
          ...officialMinimalTurn("completed"),
          items: Array.from(
            { length: CODEX_ADAPTER_BOUNDS.turnItems },
            (_, index) => ({ id: `item_${String(index)}`, type: "fileChange" }),
          ),
        },
      },
    };
    const accepted = parseCodexTurnRecord(completedAtBound, expected);
    expect(accepted).toMatchObject({
      kind: "completed",
      messages: [],
      turn: {
        id: "0198-turn",
        itemsView: "full",
        status: "completed",
      },
    });
    expect(() =>
      parseCodexTurnRecord(
        {
          ...completedAtBound,
          params: {
            ...completedAtBound.params,
            turn: {
              ...completedAtBound.params.turn,
              items: [
                ...completedAtBound.params.turn.items,
                { id: "item_overflow", type: "fileChange" },
              ],
            },
          },
        },
        expected,
      ),
    ).toThrow(
      expect.objectContaining({
        discriminator: {
          issueCode: "bound",
          method: "turn.completed",
          stage: "decode_notification",
        },
        name: "CodexSessionProtocolFailure",
      }),
    );
  });

  it("accepts exact UTF-8 text bounds and rejects one extra byte", () => {
    const expected = {
      runtimeThreadId: "runtime_thread_01",
      runtimeTurnId: "0198-turn",
    };
    const asciiAtBound = "x".repeat(CODEX_ADAPTER_BOUNDS.agentMessageBytes);
    const brainAtBound = "🧠".repeat(
      CODEX_ADAPTER_BOUNDS.agentMessageBytes / 4,
    );
    expect(
      parseCodexTurnRecord(
        {
          method: "item/completed",
          params: {
            completedAtMs: 2000,
            item: {
              id: "item_ascii",
              text: asciiAtBound,
              type: "agentMessage",
            },
            threadId: expected.runtimeThreadId,
            turnId: expected.runtimeTurnId,
          },
        },
        expected,
      ),
    ).toMatchObject({
      kind: "agentMessage",
      text: asciiAtBound,
    });
    expect(
      parseCodexTurnRecord(
        {
          method: "item/completed",
          params: {
            completedAtMs: 2000,
            item: {
              id: "item_brain",
              text: brainAtBound,
              type: "agentMessage",
            },
            threadId: expected.runtimeThreadId,
            turnId: expected.runtimeTurnId,
          },
        },
        expected,
      ),
    ).toMatchObject({
      kind: "agentMessage",
      text: brainAtBound,
    });
    const oversize = `${brainAtBound}x`;
    expect(() =>
      parseCodexTurnRecord(
        {
          method: "item/completed",
          params: {
            completedAtMs: 2000,
            item: {
              id: "item_oversize",
              text: oversize,
              type: "agentMessage",
            },
            threadId: expected.runtimeThreadId,
            turnId: expected.runtimeTurnId,
          },
        },
        expected,
      ),
    ).toThrow(
      expect.objectContaining({
        discriminator: {
          issueCode: "bound",
          method: "item.completed",
          stage: "decode_notification",
        },
        name: "CodexSessionProtocolFailure",
      }),
    );
  });

  it("rejects completed-turn commentary that exceeds the cumulative byte bound", () => {
    const expected = {
      runtimeThreadId: "runtime_thread_01",
      runtimeTurnId: "0198-turn",
    };
    const half = "y".repeat(CODEX_ADAPTER_BOUNDS.accumulatedMessageBytes / 2);
    const atBound = parseCodexTurnRecord(
      {
        method: "turn/completed",
        params: {
          threadId: expected.runtimeThreadId,
          turn: {
            ...officialMinimalTurn("completed"),
            items: [
              { id: "item_a", text: half, type: "agentMessage" },
              { id: "item_b", text: half, type: "agentMessage" },
            ],
          },
        },
      },
      expected,
    );
    expect(atBound).toMatchObject({
      kind: "completed",
      messages: [{ text: half }, { text: half }],
    });
    expect(() =>
      parseCodexTurnRecord(
        {
          method: "turn/completed",
          params: {
            threadId: expected.runtimeThreadId,
            turn: {
              ...officialMinimalTurn("completed"),
              items: [
                {
                  id: "item_a",
                  text: half,
                  type: "agentMessage",
                },
                {
                  id: "item_b",
                  text: `${half}z`,
                  type: "agentMessage",
                },
              ],
            },
          },
        },
        expected,
      ),
    ).toThrow(
      expect.objectContaining({
        discriminator: {
          issueCode: "bound",
          method: "turn.completed",
          stage: "message_bound",
        },
        name: "CodexSessionProtocolFailure",
      }),
    );
  });

  it("accepts official-empty turns and rejects handshake collection overflow", () => {
    expect(
      parseThreadStartResponse({
        ...response,
        result: {
          ...response.result,
          thread: { ...response.result.thread, turns: [] },
        },
      }),
    ).toEqual({
      runtimeSessionId: "runtime_session_01",
      runtimeThreadId: "runtime_thread_01",
    });
    const atTurnBound = parseThreadStartResponse({
      ...response,
      result: {
        ...response.result,
        thread: {
          ...response.result.thread,
          turns: Array.from(
            { length: CODEX_ADAPTER_BOUNDS.threadTurns },
            (_, index) => ({ id: `turn_${String(index)}` }),
          ),
        },
      },
    });
    expect(atTurnBound).toEqual({
      runtimeSessionId: "runtime_session_01",
      runtimeThreadId: "runtime_thread_01",
    });
    expect(() =>
      parseThreadStartResponse({
        ...response,
        result: {
          ...response.result,
          thread: {
            ...response.result.thread,
            turns: Array.from(
              { length: CODEX_ADAPTER_BOUNDS.threadTurns + 1 },
              (_, index) => ({ id: `turn_${String(index)}` }),
            ),
          },
        },
      }),
    ).toThrow(
      expect.objectContaining({
        discriminator: {
          issueCode: "bound",
          method: "thread.start",
          stage: "decode_thread",
        },
        name: "CodexSessionProtocolFailure",
      }),
    );
    const atInstructionBound = parseThreadStartResponse({
      ...response,
      result: {
        ...response.result,
        instructionSources: Array.from(
          { length: CODEX_ADAPTER_BOUNDS.instructionSources },
          (_, index) => `/workspace/source_${String(index)}.md`,
        ),
      },
    });
    expect(atInstructionBound).toEqual({
      runtimeSessionId: "runtime_session_01",
      runtimeThreadId: "runtime_thread_01",
    });
    expect(() =>
      parseThreadStartResponse({
        ...response,
        result: {
          ...response.result,
          instructionSources: Array.from(
            { length: CODEX_ADAPTER_BOUNDS.instructionSources + 1 },
            (_, index) => `/workspace/source_${String(index)}.md`,
          ),
        },
      }),
    ).toThrow(
      expect.objectContaining({
        discriminator: {
          issueCode: "bound",
          method: "thread.start",
          stage: "decode_thread",
        },
        name: "CodexSessionProtocolFailure",
      }),
    );
    const atRootBound = parseThreadStartResponse({
      ...response,
      result: {
        ...response.result,
        runtimeWorkspaceRoots: Array.from(
          { length: CODEX_ADAPTER_BOUNDS.runtimeWorkspaceRoots },
          (_, index) => `/workspace/root_${String(index)}`,
        ),
      },
    });
    expect(atRootBound).toEqual({
      runtimeSessionId: "runtime_session_01",
      runtimeThreadId: "runtime_thread_01",
    });
    expect(() =>
      parseThreadStartResponse({
        ...response,
        result: {
          ...response.result,
          runtimeWorkspaceRoots: Array.from(
            { length: CODEX_ADAPTER_BOUNDS.runtimeWorkspaceRoots + 1 },
            (_, index) => `/workspace/root_${String(index)}`,
          ),
        },
      }),
    ).toThrow(
      expect.objectContaining({
        discriminator: {
          issueCode: "bound",
          method: "thread.start",
          stage: "decode_thread",
        },
        name: "CodexSessionProtocolFailure",
      }),
    );
  });

  it("wraps handshake initialize and account failures with closed discriminators", () => {
    const officialUserAgent =
      "maia_node/0.147.0 (Mac OS 15.6.0; arm64) unknown (maia_node; 0.0.0)";
    const initializeResult = {
      codexHome: "/private/codex",
      platformFamily: "unix",
      platformOs: "macos",
      userAgent: officialUserAgent,
    };
    expect(
      parseSessionInitializeResponse({
        id: 0,
        result: initializeResult,
      }),
    ).toMatchObject({ executableVersion: "0.147.0" });
    (["0.146.0", "0.148.0", "0.147.1"] as const).forEach((version) => {
      expect(
        parseSessionInitializeResponse({
          id: 0,
          result: {
            ...initializeResult,
            userAgent: officialUserAgent.replace("0.147.0", version),
          },
        }).executableVersion,
      ).toBe(version);
    });
    expect(() =>
      parseSessionInitializeResponse({
        id: 0,
        result: {
          ...initializeResult,
          unexpected: true,
        },
      }),
    ).toThrow(
      expect.objectContaining({
        discriminator: {
          issueCode: "excess_property",
          method: "initialize",
          stage: "identity",
        },
        name: "CodexSessionProtocolFailure",
      }),
    );
    expect(() => {
      requireSessionAccountReadResponse({
        id: 1,
        result: { requiresOpenaiAuth: true },
      });
    }).not.toThrow();
    expect(() => {
      requireSessionAccountReadResponse({
        id: 1,
        result: { account: nullValue, requiresOpenaiAuth: true },
      });
    }).not.toThrow();
    const hostile = {
      actual: "/Users/secret/home",
      pad: "PAD_SECRET",
      prompt: "PROMPT_SECRET",
    };
    try {
      parseSessionInitializeResponse({
        id: 0,
        result: {
          ...initializeResult,
          codexHome: "/Users/secret/codex",
          unexpected: hostile,
        },
      });
      throw new Error("expected initialize extras to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(CodexSessionProtocolFailure);
      expect(error).toMatchObject({
        discriminator: {
          issueCode: "excess_property",
          method: "initialize",
          stage: "identity",
        },
      });
      const serialized = JSON.stringify(error);
      expect(serialized).not.toContain("PAD_SECRET");
      expect(serialized).not.toContain("PROMPT_SECRET");
      expect(serialized).not.toContain("/Users");
      expect(serialized).not.toContain("codexHome");
      expect(serialized).not.toContain("actual");
    }
  });

  it("keeps the 0.147 oracle out of the production compile set", () => {
    const tsconfig = JSON.parse(
      readFileSync(
        join(
          dirname(fileURLToPath(import.meta.url)),
          "../../../tsconfig.build.json",
        ),
        "utf8",
      ),
    ) as { readonly exclude: readonly string[] };
    expect(tsconfig.exclude).toEqual(
      expect.arrayContaining([
        "src/**/*.test.ts",
        "src/**/*.test-support.ts",
        "src/harness/codex/codex-app-server-0.147-oracle.ts",
      ]),
    );
    expect(import.meta.url).toContain("session-protocol.test.ts");
    expect(CODEX_APP_SERVER_0_147_ORACLE.version).toBe("0.147.0");
  });
});
