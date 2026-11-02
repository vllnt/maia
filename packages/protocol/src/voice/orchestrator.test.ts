import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

import { test } from "vitest";

import { localNodeRequestPayloadSchema } from "../local-node/index.js";

import {
  MAX_VOICE_ORCHESTRATOR_TOOL_OUTPUT_BYTES,
  VOICE_ORCHESTRATOR_ASK_AUTHORITY,
  VOICE_ORCHESTRATOR_OPERATION_BINDINGS,
  VOICE_ORCHESTRATOR_REVIEWED_SKILL,
  VOICE_ORCHESTRATOR_REVIEWED_SKILL_PROJECTION,
  VOICE_ORCHESTRATOR_SYSTEM_PROMPT,
  VOICE_ORCHESTRATOR_SYSTEM_PROMPT_SHA256,
  VOICE_ORCHESTRATOR_TOOL_DEFINITION,
  VOICE_ORCHESTRATOR_TOOL_DEFINITIONS,
  VOICE_ORCHESTRATOR_TOOL_NAME,
  voiceOrchestratorContextShowParametersSchema,
  voiceOrchestratorContextShowResultSchema,
  voiceOrchestratorToolCallSchema,
  voiceOrchestratorToolParametersSchema,
  voiceOrchestratorToolResultSchema,
} from "./orchestrator.js";

test("managed preview result has distinct authority and rejects proof and confirmation claims", () => {
  const result = {
    action: "ask",
    authority: "managed-maia-agent",
    error: JSON.parse("null"),
    interaction: {
      applyMethod: "voice.managed-turn.confirm",
      commandId: "command_1",
      expectedSessionRevision: "7",
      expiresAt: "2026-08-10T00:00:00Z",
      requiresTrustedGesture: true,
      sessionId: "session_1",
    },
    receipt: JSON.parse("null"),
    releaseQualified: false,
    schemaVersion: "maia.voice-managed-preview-result/v1",
    status: "awaiting-confirmation",
  };
  assert.deepEqual(voiceOrchestratorToolResultSchema.parse(result), result);
  [
    { ...result, proof: "private" },
    { ...result, authority: "external-pi-relay" },
    { ...result, schemaVersion: "maia.voice-tool-result/v1" },
    { ...result, status: "queued" },
    { ...result, interaction: { ...result.interaction, proof: "private" } },
    {
      ...result,
      interaction: { ...result.interaction, requiresTrustedGesture: false },
    },
    {
      ...result,
      interaction: { ...result.interaction, expectedSessionRevision: "0" },
    },
  ].forEach((invalid) => {
    assert.equal(
      voiceOrchestratorToolResultSchema.safeParse(invalid).success,
      false,
    );
  });
});

test("managed status is bounded proof-free data, not relay or confirmation authority", () => {
  const result = {
    action: "status",
    authority: "managed-maia-agent",
    data: {
      result: {
        phase: "completed",
        text: "Agent output is data",
        truncated: false,
      },
      sessionId: "session_1",
      status: "ok",
      turnId: "turn_1",
    },
    error: nullValue,
    interaction: nullValue,
    receipt: nullValue,
    releaseQualified: false,
    schemaVersion: "maia.voice-managed-status-result/v1",
    status: "managed-status",
  };
  assert.deepEqual(voiceOrchestratorToolResultSchema.parse(result), result);
  ["no-managed-turn", "unknown"].forEach((status) => {
    assert.ok(
      voiceOrchestratorToolResultSchema.safeParse({
        ...result,
        data: { status },
      }).success,
    );
  });
  [
    { ...result, proof: "private" },
    { ...result, action: "ask" },
    { ...result, schemaVersion: "maia.voice-tool-result/v1" },
    { ...result, interaction: { applyMethod: "voice.managed-turn.confirm" } },
    {
      ...result,
      data: {
        ...result.data,
        result: { ...result.data.result, proof: "private" },
      },
    },
    {
      ...result,
      data: {
        ...result.data,
        result: { ...result.data.result, phase: "invented" },
      },
    },
    {
      ...result,
      data: {
        ...result.data,
        result: { ...result.data.result, text: "🙂".repeat(513) },
      },
    },
  ].forEach((invalid) => {
    assert.equal(
      voiceOrchestratorToolResultSchema.safeParse(invalid).success,
      false,
    );
  });
  assert.equal(
    voiceOrchestratorToolCallSchema.safeParse({
      args: { action: "status", turnId: "turn_1" },
      toolCallId: "call_1",
      toolName: "maia",
    }).success,
    false,
  );
});

const ask = {
  action: "ask",
  utterance: "Inspect the selected Workspace and report status.",
} as const;
const status = { action: "status" } as const;
const nullValue = JSON.parse("null") as null;

const normalizedMarkdown = (value: string): string =>
  value.replaceAll("**", "").replaceAll(/\s+/gu, " ").trim();

const sha256 = (value: string): string =>
  `sha256:${createHash("sha256").update(value).digest("hex")}`;

test("voice orchestrator exposes one protocol-generated action-routed tool", () => {
  assert.equal(VOICE_ORCHESTRATOR_TOOL_NAME, "maia");
  assert.deepEqual(VOICE_ORCHESTRATOR_TOOL_DEFINITIONS, [
    VOICE_ORCHESTRATOR_TOOL_DEFINITION,
  ]);
  assert.deepEqual(voiceOrchestratorContextShowParametersSchema.parse({}), {});
  assert.equal(
    voiceOrchestratorContextShowParametersSchema.safeParse({
      workspaceId: "workspace_injected",
    }).success,
    false,
  );
  assert.deepEqual(
    [ask, status].map((value) =>
      voiceOrchestratorToolParametersSchema.parse(value),
    ),
    [ask, status],
  );
  assert.deepEqual(
    voiceOrchestratorToolCallSchema.parse({
      args: ask,
      toolCallId: "call_voice_01",
      toolName: VOICE_ORCHESTRATOR_TOOL_NAME,
    }),
    {
      args: ask,
      toolCallId: "call_voice_01",
      toolName: VOICE_ORCHESTRATOR_TOOL_NAME,
    },
  );

  const parameters = VOICE_ORCHESTRATOR_TOOL_DEFINITION.parameters;
  assert.equal(parameters.type, "object");
  ["oneOf", "anyOf", "allOf", "enum", "const", "not"].forEach((keyword) => {
    assert.equal(Object.hasOwn(parameters, keyword), false);
  });
  assert.deepEqual(parameters.required, ["action"]);
  const definition = JSON.stringify(VOICE_ORCHESTRATOR_TOOL_DEFINITION);
  assert.match(definition, /"ask"/u);
  assert.match(definition, /"status"/u);
  assert.match(definition, /"additionalProperties":false/u);
  assert.doesNotMatch(definition, /voice\.pi\.relay/u);
  assert.doesNotMatch(definition, /shell|terminal|executable|method/u);
});

test("voice context accepts native JSON key ordering without relaxing the exact tool schema", () => {
  const context = {
    method: "voice.orchestrator.context.show",
    releaseQualified: false,
    schemaVersion: "maia.voice-orchestrator-context/v1",
    scope: {
      contextRevision: "1",
      id: "voice_scope_01",
      workspaceId: "workspace_01",
      workspaceRevision: "1",
    },
    systemPrompt: VOICE_ORCHESTRATOR_SYSTEM_PROMPT,
    systemPromptSha256: VOICE_ORCHESTRATOR_SYSTEM_PROMPT_SHA256,
    systemPromptVersion: 1,
    tools: [VOICE_ORCHESTRATOR_TOOL_DEFINITION],
  };
  const sortKeys = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(sortKeys);
    if (value === null || typeof value !== "object") return value;
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, sortKeys(Reflect.get(value, key))]),
    );
  };
  // serde_json's default map emits lexicographically sorted object keys.
  const reordered = sortKeys(context);
  assert.notEqual(JSON.stringify(reordered), JSON.stringify(context));
  assert.deepEqual(
    voiceOrchestratorContextShowResultSchema.parse(reordered),
    context,
  );
  const parameters = VOICE_ORCHESTRATOR_TOOL_DEFINITION.parameters;
  [
    { ...parameters, extra: true },
    { ...parameters, additionalProperties: true },
    { ...parameters, required: [] },
    { ...parameters, properties: {} },
    {
      ...parameters,
      properties: {
        ...(parameters.properties as Record<string, unknown>),
        action: { enum: ["status", "ask"], type: "string" },
      },
    },
    { ...parameters, type: "string" },
  ].forEach((changed) => {
    assert.equal(
      voiceOrchestratorContextShowResultSchema.safeParse({
        ...context,
        tools: [{ ...VOICE_ORCHESTRATOR_TOOL_DEFINITION, parameters: changed }],
      }).success,
      false,
    );
  });
});

test("voice orchestrator rejects unknown, generic, excess, and oversized model input", () => {
  const rejected = [
    { action: "confirm", previewId: "preview_01" },
    { action: "preview", operationId: "voice.pi.relay" },
    { action: "ask", method: "voice.pi.relay", utterance: ask.utterance },
    { action: "ask" },
    { action: "status", utterance: "unexpected" },
    { action: "ask", utterance: "" },
    { action: "ask", utterance: " \n" },
    { action: "ask", utterance: "hello\0world" },
    { action: "ask", utterance: `${"a".repeat(4096)}é` },
    { action: "status", scope: "all" },
  ];
  rejected.forEach((value) => {
    assert.equal(
      voiceOrchestratorToolParametersSchema.safeParse(value).success,
      false,
    );
  });
  assert.equal(
    voiceOrchestratorToolCallSchema.safeParse({
      args: ask,
      toolCallId: "call_voice_01",
      toolName: "shell",
    }).success,
    false,
  );
});

test("voice action bindings stay exact across protocol, SDK, and classified CLI", () => {
  assert.deepEqual(VOICE_ORCHESTRATOR_OPERATION_BINDINGS, [
    ["ask", "voice.orchestrator.tool.call", "callVoiceOrchestratorTool", false],
    [
      "status",
      "voice.orchestrator.tool.call",
      "callVoiceOrchestratorTool",
      false,
    ],
  ]);
  assert.deepEqual(
    localNodeRequestPayloadSchema.parse({
      method: "voice.orchestrator.tool.call",
      parameters: {
        call: {
          args: ask,
          toolCallId: "call_voice_01",
          toolName: "maia",
        },
        scopeId: "voice_scope_01",
      },
    }).method,
    "voice.orchestrator.tool.call",
  );
  assert.deepEqual(VOICE_ORCHESTRATOR_ASK_AUTHORITY, {
    applyMethod: "voice.pi.relay",
    confirmation: "trusted-client-required",
    effectClass: "external-uncertain",
    reconcileMethod: "voice.pi.relay.reconcile",
    releaseQualified: false,
  });
});

test("tool results are bounded, proof-free, and cannot claim an execution receipt", () => {
  const confirmationRequired = {
    action: "ask",
    error: nullValue,
    interaction: {
      applyMethod: "voice.pi.relay",
      kind: "confirmation-required",
      previewId: "command_voice_01",
      requiresTrustedGesture: true,
    },
    receipt: nullValue,
    releaseQualified: false,
    schemaVersion: "maia.voice-tool-result/v1",
    status: "confirmation-required",
  } as const;
  const statusResult = {
    action: "status",
    data: {
      lifecycle: "ready",
      method: "node.status",
      processResources: {
        activeTrees: 1,
        admissionState: "available",
        cleanupUnknownTrees: 0,
        nextStep: "none",
        pressure: "healthy",
      },
      storageIntegrity: "ok",
    },
    error: nullValue,
    interaction: nullValue,
    receipt: nullValue,
    releaseQualified: false,
    schemaVersion: "maia.voice-tool-result/v1",
    status: "ok",
  } as const;
  const undelegatedStatusResult = {
    ...statusResult,
    data: {
      ...statusResult.data,
      processResources: {
        activeTrees: 0,
        admissionState: "unavailable",
        cleanupUnknownTrees: 0,
        nextStep: "run_node_in_delegated_cgroup",
        pressure: "cgroup_delegation_unavailable",
      },
    },
  } as const;
  const oldKernelStatusResult = {
    ...undelegatedStatusResult,
    data: {
      ...undelegatedStatusResult.data,
      processResources: {
        ...undelegatedStatusResult.data.processResources,
        nextStep: "upgrade_kernel",
        pressure: "landlock_scoped_unavailable",
      },
    },
  } as const;
  [confirmationRequired, statusResult].forEach((value) => {
    const parsed = voiceOrchestratorToolResultSchema.parse(value);
    const encoded = JSON.stringify(parsed);
    assert.ok(
      new TextEncoder().encode(encoded).byteLength <=
        MAX_VOICE_ORCHESTRATOR_TOOL_OUTPUT_BYTES,
    );
    assert.doesNotMatch(encoded, /proof|credential|token/u);
  });
  assert.deepEqual(
    voiceOrchestratorToolResultSchema.parse(undelegatedStatusResult),
    undelegatedStatusResult,
  );
  assert.deepEqual(
    voiceOrchestratorToolResultSchema.parse(oldKernelStatusResult),
    oldKernelStatusResult,
  );
  assert.equal(
    voiceOrchestratorToolResultSchema.safeParse({
      ...confirmationRequired,
      receipt: { state: "succeeded" },
    }).success,
    false,
  );
});

test("versioned orchestrator prompt is digest-locked to a reviewed Skill projection", async () => {
  assert.equal(
    sha256(VOICE_ORCHESTRATOR_SYSTEM_PROMPT),
    VOICE_ORCHESTRATOR_SYSTEM_PROMPT_SHA256,
  );
  assert.ok(
    new TextEncoder().encode(VOICE_ORCHESTRATOR_SYSTEM_PROMPT).byteLength <=
      4 * 1024,
  );
  assert.match(VOICE_ORCHESTRATOR_SYSTEM_PROMPT, /two actions/u);
  assert.match(VOICE_ORCHESTRATOR_SYSTEM_PROMPT, /trusted user gesture/u);
  assert.match(VOICE_ORCHESTRATOR_SYSTEM_PROMPT, /never authorization/u);
  assert.match(VOICE_ORCHESTRATOR_SYSTEM_PROMPT, /do not retry, poll/u);

  const skill = await readFile(
    new URL(
      "../../../../apps/cli/guidance/maia-orchestration/SKILL.md",
      import.meta.url,
    ),
    "utf8",
  );
  assert.equal(sha256(skill), VOICE_ORCHESTRATOR_REVIEWED_SKILL.sha256);
  const normalizedSkill = normalizedMarkdown(skill);
  [
    "source-implemented candidate, release-disabled",
    "Supply explicit ids. Do not infer a Run from the terminal, cwd, Git, or environment.",
    "Do not wait, watch, or poll an inbox. Do not assign a worker.",
    "A compact CLI projection is not a protocol change. The SDK remains lossless.",
  ].forEach((claim) => {
    assert.match(normalizedSkill, new RegExp(claim, "u"));
  });
  assert.match(
    VOICE_ORCHESTRATOR_REVIEWED_SKILL_PROJECTION,
    /release-disabled candidate/u,
  );
  assert.match(
    VOICE_ORCHESTRATOR_REVIEWED_SKILL_PROJECTION,
    /never infer authority/u,
  );
});
