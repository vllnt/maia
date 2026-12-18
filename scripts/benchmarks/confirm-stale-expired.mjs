import { storyStep } from "./onboarding-drive.mjs";
import { createProject, verifiedKpi } from "./verified-story.mjs";

/**
 * The confirm-stale-expired story: on a set-up Node, two new
 * Projects with no Session, which the story's verifier
 * (`stories/verifiers/confirm-stale-expired.mjs`) previews, renames,
 * confirms too late and confirms again through the public CLI, reading
 * the Node's state and receipts at each step.
 *
 * @typedef {import("./measure-node.mjs").Ready} Ready
 */

/** The Project whose preview a rename makes stale; the verifier finds it by this name. */
export const STALE_PROJECT = "Confirm stale revision";

/** The Project whose preview expires; the verifier finds it by this name. */
export const EXPIRED_PROJECT = "Confirm expired preview";

/**
 * The confirm-stale-expired KPI: each run on its own fresh root. The clock
 * (`confirm-stale-expired`) runs from creating the first Project to the
 * verifier's pass, which waits out one preview's 30 s life.
 */
export const confirmStaleExpired = verifiedKpi({
  act: async (/** @type {Ready} */ { fixture }) => {
    await storyStep(
      "creating the stale case's project",
      createProject(fixture, {
        commandId: "confirm-stale-create",
        name: STALE_PROJECT,
      }),
    );
    await storyStep(
      "creating the expired case's project",
      createProject(fixture, {
        commandId: "confirm-expired-create",
        name: EXPIRED_PROJECT,
      }),
    );
  },
  note: "each run is a fresh, set-up Node with two new projects; the story's verifier previews the first one's archive, renames it so the preview names a stale revision, and checks the Node refuses the piped confirmation with storage_conflict and changes nothing, then archives it from a fresh preview; it previews the second one's archive, waits past the preview's own expiry with no other project preview in between, checks the Node refuses that confirmation the same way and changes nothing, then archives it from a fresh preview confirmed at once",
  series: "confirm-stale-expired",
  story: "confirm-stale-expired",
});
