import { createProject, verifiedKpi } from "../harness/verified-story.mjs";
import { storyStep } from "../onboarding/drive.mjs";

/**
 * The confirm-before-change story (id.confirm): on a set-up Node, a new
 * Project with no Session, which the story's verifier
 * (`stories/verifiers/confirm-before-change.mjs`) previews, tries to
 * confirm wrongly, confirms, retries and reuses through the public CLI,
 * reading the Node's state and receipts at each step.
 *
 * @typedef {import("../harness/measure-node.mjs").Ready} Ready
 */

/** The Project the verifier archives; it finds it by this name. */
export const PROJECT_NAME = "Confirm before change";

/**
 * The confirm-before-change KPI: each run on its own fresh root. The clock
 * (`confirm`) runs from creating the Project to the verifier's pass.
 */
export const confirmBeforeChange = verifiedKpi({
  act: async (/** @type {Ready} */ { fixture }) => {
    await storyStep(
      "creating a project",
      createProject(fixture, {
        commandId: "confirm-project-create",
        name: PROJECT_NAME,
      }),
    );
  },
  note: "each run is a fresh, set-up Node with a new project; the story's verifier previews its archive, tries a confirmation aimed at another project and one under another command ID, confirms, retries the confirmation and reuses it for a restore, reading the project and its receipts after each step",
  series: "confirm",
  story: "confirm-before-change",
});
