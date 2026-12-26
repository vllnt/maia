import { CAPACITY } from "../harness/measure-node.mjs";
import { verifiedKpi } from "../harness/verified-story.mjs";

/**
 * The parallel-sessions story (sess.parallel): on a set-up Node, the
 * story's verifier (`stories/verifiers/parallel-sessions.mjs`) runs three
 * Sessions at once on the set-up Project through the public CLI, raising
 * the account's default cap of 2 the way the refusal names, then queues,
 * interrupts, archives and resumes, reading every turn back.
 *
 * @typedef {import("../harness/measure-node.mjs").Ready} Ready
 */

/**
 * The parallel-sessions KPI: each run on its own fresh root. The verifier
 * learns the account's cap: the default 2, or 64 where the runner raised
 * it in test mode. The clock (`parallel`) runs from the first Session's
 * create to the verifier's pass.
 */
export const parallelSessions = verifiedKpi({
  act: (/** @type {Ready} */ { placement, project, settings }) =>
    Promise.resolve({
      ["MAIA_BENCH_ACCOUNT_CAP"]: settings.includes(CAPACITY) ? "64" : "2",
      ["MAIA_BENCH_PLACEMENT"]: placement.join(" "),
      ["MAIA_BENCH_PROJECT"]: project,
    }),
  note: "each run is a fresh, set-up Node; the story's verifier starts three Sessions with held turns on the set-up Project, raising the account's default cap of 2 to 3 with `maia connection capacity set` after the third is refused, reads the three working at once, queues a message behind a held turn, interrupts the held turns, archives, unarchives and resumes a Session, and waits on every turn",
  series: "parallel",
  story: "parallel-sessions",
});
