import { Effect } from "effect";

import type { NodeDatabaseResource } from "../../storage/database/index.js";

/** One change to a Project's instructions: the Project, the revision it replaces and the text. */
export type ProjectInstructionsChange = {
  readonly commandId: string;
  readonly expectedRevision: string;
  readonly projectId: string;
  readonly text: string;
};

/**
 * Makes one change the way a person does: previews it, then confirms what the
 * preview returned. An empty text clears the instructions.
 */
export const setProjectInstructions = (
  database: Pick<NodeDatabaseResource, "executeProjectInstructionsRequest">,
  actorId: string,
  change: ProjectInstructionsChange,
) =>
  Effect.gen(function* () {
    const previewed = yield* database.executeProjectInstructionsRequest(
      actorId,
      { method: "project.instructions.change.preview", parameters: change },
    );
    if (previewed.method !== "project.instructions.change.preview")
      return yield* Effect.die("The result is not a preview.");
    return yield* database.executeProjectInstructionsRequest(actorId, {
      method: "project.instructions.change.confirm",
      parameters: {
        ...change,
        inputDigest: previewed.inputDigest,
        proof: previewed.proof,
        validUntil: previewed.validUntil,
      },
    });
  });
