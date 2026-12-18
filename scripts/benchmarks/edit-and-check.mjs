import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { answerOf, createSession, recordTime } from "./measure-node.mjs";
import { storyStep } from "./onboarding-drive.mjs";
import { noSandbox } from "./sandbox-story.mjs";
import { verifiedKpi } from "./verified-story.mjs";

/**
 * The edit-and-check story, on a default Node with the stand-in as the
 * signed-in agent. A coding Session (`--base HEAD`) asks the stand-in for
 * a scripted change: write one named file with named content in the
 * Session's folder, then run a named check there. The stand-in reads the
 * plan from the message (`Edit: <JSON plan>`, documented in
 * `apps/web/e2e/codex-driver.ts`), carries it out and reports the file
 * change and the check as Codex does. The verifier then reads what the
 * Node holds: the Session's diff and its history, not the stand-in's own
 * words. A host that cannot run the sandbox has no coding Session, so it
 * blocks the story with the reason.
 *
 * @typedef {import("./measure-node.mjs").Ready} Ready
 */

/** The file the stand-in writes, relative to the Session's folder. */
export const EDITED = "stand-in-edit.txt";

/** The content the stand-in writes there. */
export const CONTENT = "edited by the stand-in\n";

/** The check the stand-in runs once it wrote the file: the file is not empty. */
export const CHECK = ["test", "-s", EDITED];

/** The Session's message: the stand-in's scripted plan. */
export const PLAN = `Edit: ${JSON.stringify({ check: CHECK, content: CONTENT, path: EDITED })}`;

/**
 * The edit-and-check KPI: each run on its own fresh root. The clock
 * (`edit-and-check`) runs from the Session's create to the verifier's
 * pass; the verifier reads the run's record (`MAIA_BENCH_EXPECTED`).
 */
export const editAndCheck = verifiedKpi({
  act: async (/** @type {Ready} */ ready) => {
    if (ready.placement.includes("--host-authority"))
      throw await noSandbox(ready.fixture);
    const { session, turn } = await createSession(ready, PLAN);
    await storyStep(
      "the stand-in's answer",
      recordTime(ready.fixture, session, answerOf(turn)),
    );
    const path = join(ready.fixture.root, "edit-and-check-run.json");
    const record = { check: CHECK, content: CONTENT, path: EDITED, session };
    await writeFile(path, JSON.stringify({ ...record, turn }), {
      mode: 0o600,
    });
    return { ["MAIA_BENCH_EXPECTED"]: path };
  },
  note: "a coding Session asks the stand-in to write one named file and run a named check; the verifier checks the Session's diff holds the file with its content, and its history holds the file change, the check with its exit code 0 and the answer, in the same completed turn",
  series: "edit-and-check",
  story: "edit-and-check",
});
