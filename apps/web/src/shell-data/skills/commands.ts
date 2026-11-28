import type {
  AgentRecord,
  AgentsChangePreviewResult,
  SkillsSyncConfirmResult,
  SkillsSyncPreviewResult,
} from "@maiaos/sdk";

import { writeNode } from "../../connection";

const ROLLBACK = { kind: "rollback" } as const;

/**
 * Asks the Node what restoring the set it pinned before would do:
 * `skills.sync.preview {change: rollback}`. A rollback carries no set, so a
 * browser can ask for one. Nothing changes yet.
 */
export const previewRollback = (key: string) =>
  writeNode<SkillsSyncPreviewResult>((client, { commandId, options }) =>
    client.previewSkillsSync(
      { change: ROLLBACK, commandId, workspace: key },
      options,
    ),
  );

/**
 * Confirms a previewed rollback: `skills.sync.confirm` repeats what the
 * preview bound (key, revision, digest, proof, expiry) under the preview's
 * own command ID, so a retry gets the same receipt.
 */
export const confirmRollback = (preview: SkillsSyncPreviewResult) =>
  writeNode<SkillsSyncConfirmResult>(
    (client, { commandId, options }) =>
      client.confirmSkillsSync(
        {
          change: ROLLBACK,
          commandId,
          inputDigest: preview.inputDigest,
          proof: preview.proof,
          revision: preview.revision,
          validUntil: preview.validUntil,
          workspace: preview.workspace,
        },
        options,
      ),
    preview.commandId,
  );

/**
 * Asks the Node what giving an Agent a new instruction would do:
 * `agents.change.preview {kind: revise}`, bound to the Agent's revision. The
 * rest of its spec stays as the Node holds it.
 */
export const previewInstruction = (agent: AgentRecord, instruction: string) =>
  writeNode<AgentsChangePreviewResult>((client, { commandId, options }) =>
    client.previewAgentChange(
      {
        change: {
          agentId: agent.id,
          expectedRevision: agent.revision,
          kind: "revise",
          spec: { ...agent.spec, instruction },
        },
        commandId,
      },
      options,
    ),
  );
