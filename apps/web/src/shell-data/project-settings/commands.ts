import type {
  ProjectInstructionsChangeConfirmResult,
  ProjectInstructionsChangePreviewResult,
  ProjectKnowledgeRemoveConfirmResult,
  ProjectKnowledgeRemovePreviewResult,
} from "@maiaos/sdk";
import { Effect } from "effect";

import {
  type Connection,
  type Fault,
  FAULT_MESSAGES,
  readNode,
  type WriteFailure,
  writeNode,
} from "../../connection";
import type {
  ProjectRequest,
  ProjectSetup,
} from "../../preview-shell/project-settings";

const instructionsOf = (projectId: string) =>
  readNode((client, options) =>
    client.showProjectInstructions({ projectId }, options),
  );

const knowledgeOf = (projectId: string) =>
  readNode((client, options) =>
    client.listProjectKnowledge({ projectId }, options),
  );

/**
 * A Project's settings as the Node holds them: its instructions
 * (`project.instructions.show`), knowledge files (`project.knowledge.list`)
 * and guards (`project.guard.show`), read side by side.
 */
export const readProjectSetup = (projectId: string) =>
  Effect.all(
    [
      instructionsOf(projectId),
      knowledgeOf(projectId),
      readNode((client, options) =>
        client.showProjectGuard({ projectId }, options),
      ),
    ],
    { concurrency: "unbounded" },
  ).pipe(
    Effect.map(([{ instructions }, knowledge, { guard }]): ProjectSetup => ({
      guard: {
        coordinator: guard.approvalGrants.coordinator,
        limits: guard.limits,
      },
      instructions: instructions?.text ?? "",
      knowledge: knowledge.files.map(({ bytes, path }) => ({ bytes, path })),
    })),
  );

/** A read before a change, failing with the words a person reads. */
const asFailure = Effect.mapError((fault: Fault): WriteFailure => ({
  text: FAULT_MESSAGES[fault],
}));

export type ProjectPreview =
  ProjectInstructionsChangePreviewResult | ProjectKnowledgeRemovePreviewResult;

export type ProjectReceipt =
  ProjectInstructionsChangeConfirmResult | ProjectKnowledgeRemoveConfirmResult;

/** New instructions at the revision the Node holds now (0 before the first write). */
const previewInstructions = (projectId: string, text: string) =>
  instructionsOf(projectId).pipe(
    asFailure,
    Effect.flatMap(({ instructions }) =>
      writeNode<ProjectInstructionsChangePreviewResult>(
        (client, { commandId, options }) =>
          client.previewProjectInstructionsChange(
            {
              commandId,
              expectedRevision: instructions?.revision ?? "0",
              projectId,
              text,
            },
            options,
          ),
      ),
    ),
  );

/** One file out of the set, at the revision the Node lists now. */
const previewRemoval = (projectId: string, path: string) =>
  knowledgeOf(projectId).pipe(
    asFailure,
    Effect.flatMap(({ revision }) =>
      writeNode<ProjectKnowledgeRemovePreviewResult>(
        (client, { commandId, options }) =>
          client.previewProjectKnowledgeRemove(
            { commandId, expectedRevision: revision, paths: [path], projectId },
            options,
          ),
      ),
    ),
  );

/**
 * Asks the Node what a change would do (`project.instructions.change.preview`
 * or `project.knowledge.remove.preview`); nothing changes yet.
 */
export const previewProjectChange = (
  request: ProjectRequest,
): Effect.Effect<ProjectPreview, WriteFailure, Connection> =>
  request.kind === "instructions"
    ? previewInstructions(request.projectId, request.text)
    : previewRemoval(request.projectId, request.path);

/** What every confirmation repeats from its preview. */
const confirmationOf = ({
  commandId,
  expectedRevision,
  inputDigest,
  projectId,
  proof,
  validUntil,
}: ProjectPreview) => ({
  commandId,
  expectedRevision,
  inputDigest,
  projectId,
  proof,
  validUntil,
});

/** Confirms a previewed change under the preview's command ID, so a retry gets the same receipt. */
export const confirmProjectChange = (
  preview: ProjectPreview,
): Effect.Effect<ProjectReceipt, WriteFailure, Connection> =>
  preview.method === "project.instructions.change.preview"
    ? writeNode<ProjectInstructionsChangeConfirmResult>(
        (client, { options }) =>
          client.confirmProjectInstructionsChange(
            { ...confirmationOf(preview), text: preview.text },
            options,
          ),
        preview.commandId,
      )
    : writeNode<ProjectKnowledgeRemoveConfirmResult>(
        (client, { options }) =>
          client.confirmProjectKnowledgeRemove(
            { ...confirmationOf(preview), paths: preview.paths },
            options,
          ),
        preview.commandId,
      );
