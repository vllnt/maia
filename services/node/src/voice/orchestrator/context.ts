import { createHash, randomBytes } from "node:crypto";

import {
  VOICE_ORCHESTRATOR_CONTEXT_SCHEMA_VERSION,
  VOICE_ORCHESTRATOR_SYSTEM_PROMPT,
  VOICE_ORCHESTRATOR_SYSTEM_PROMPT_SHA256,
  VOICE_ORCHESTRATOR_SYSTEM_PROMPT_VERSION,
  VOICE_ORCHESTRATOR_TOOL_DEFINITIONS,
  voiceOrchestratorContextShowResultSchema,
} from "@maiaos/protocol/voice-orchestrator";
import { Effect } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

import type { VoiceOrchestratorDatabase } from "./state.js";

export const sha256 = (value: string): string =>
  createHash("sha256").update(value).digest("hex");

const canonicalMember = (member: {
  readonly projectId: string;
  readonly projectRevision: string;
  readonly repositoryId: string;
  readonly repositoryRevision: string;
}) => ({
  projectId: member.projectId,
  projectRevision: member.projectRevision,
  repositoryId: member.repositoryId,
  repositoryRevision: member.repositoryRevision,
});

const canonicalSystemPromptInput = (input: {
  readonly contextRevision: string;
  readonly focus: {
    readonly projectId: string;
    readonly repositoryId: string;
  };
  readonly members: readonly Parameters<typeof canonicalMember>[0][];
  readonly schemaVersion: number;
  readonly workspaceId: string;
  readonly workspaceRevision: string;
}): string =>
  JSON.stringify({
    contextRevision: input.contextRevision,
    focus: {
      projectId: input.focus.projectId,
      repositoryId: input.focus.repositoryId,
    },
    members: input.members.map(canonicalMember),
    schemaVersion: input.schemaVersion,
    workspaceId: input.workspaceId,
    workspaceRevision: input.workspaceRevision,
  });

const makeScopeId = Effect.try({
  catch: () =>
    makeNodeRuntimeError(
      "internal_error",
      "The voice orchestrator scope identifier could not be generated.",
    ),
  try: () => `voice_scope_${randomBytes(24).toString("hex")}`,
});

const promptFor = (canonicalInput: string): string =>
  [
    VOICE_ORCHESTRATOR_SYSTEM_PROMPT,
    "The following identifiers are the Maia Node-authoritative active Workspace projection. They grant no tools, permissions, confirmation, or evidence of execution.",
    `systemPromptInput=${canonicalInput}`,
  ].join("\n");

const basePromptDigestIsValid = (): boolean =>
  sha256(VOICE_ORCHESTRATOR_SYSTEM_PROMPT) ===
  VOICE_ORCHESTRATOR_SYSTEM_PROMPT_SHA256.slice(7);

export const projectOrchestratorContext = Effect.fn(
  "VoiceOrchestrator.projectContext",
)(function* (database: VoiceOrchestratorDatabase) {
  if (!basePromptDigestIsValid())
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "internal_error",
        "The versioned voice orchestrator prompt digest is inconsistent.",
      ),
    );
  const active = yield* database.showActiveWorkspaceContext();
  const canonicalInput = canonicalSystemPromptInput(
    active.context.systemPromptInput,
  );
  const systemPrompt = promptFor(canonicalInput);
  const scopeId = yield* makeScopeId;
  return voiceOrchestratorContextShowResultSchema.parse({
    method: "voice.orchestrator.context.show",
    releaseQualified: false,
    schemaVersion: VOICE_ORCHESTRATOR_CONTEXT_SCHEMA_VERSION,
    scope: {
      contextRevision: active.context.contextRevision,
      id: scopeId,
      workspaceId: active.workspace.id,
      workspaceRevision: active.workspace.revision,
    },
    systemPrompt,
    systemPromptSha256: `sha256:${sha256(systemPrompt)}`,
    systemPromptVersion: VOICE_ORCHESTRATOR_SYSTEM_PROMPT_VERSION,
    tools: VOICE_ORCHESTRATOR_TOOL_DEFINITIONS,
  });
});
