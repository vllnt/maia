import { verifiedKpi } from "./verified-story.mjs";

/**
 * The parallel-sessions story (sess.parallel): on a set-up Node, the
 * story's verifier (`stories/verifiers/parallel-sessions.mjs`) runs three
 * Sessions at once on the set-up Project through the public CLI, raising
 * the account's default cap of 2 the way the refusal names, then queues,
 * interrupts, archives and resumes, reading every turn back.
 *
 * @typedef {import("./measure-node.mjs").Ready} Ready
 */

/**
 * The parallel-sessions KPI: each run on its own fresh root. The clock
 * (`parallel`) runs from the first Session's create to the verifier's pass.
 */
export const parallelSessions = verifiedKpi({
  act: (/** @type {Ready} */ { placement, project }) =>
    Promise.resolve({
      ["MAIA_BENCH_PLACEMENT"]: placement.join(" "),
      ["MAIA_BENCH_PROJECT"]: project,
    }),
  note: "each run is a fresh, set-up Node; the story's verifier starts three Sessions on the set-up Project, raising the account's default cap of 2 to 3 with `maia connection capacity set` after the third is refused, then queues a message behind a held turn and interrupts it, archives, unarchives and resumes a Session, and waits on every turn",
  series: "parallel",
  story: "parallel-sessions",
});
