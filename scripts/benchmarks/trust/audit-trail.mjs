import {
  answerOf,
  cli,
  createSession,
  recordTime,
  stopSession,
  textAt,
} from "../harness/measure-node.mjs";
import { createProject, verifiedKpi } from "../harness/verified-story.mjs";
import { storyStep } from "../onboarding/drive.mjs";

/**
 * The audit-trail story (id.audit): on a set-up Node, the changes of a
 * person's first hour through the public CLI, then the story's own verifier
 * reads them back from the Node's receipts and events. A change the Node
 * refuses, or a verifier that finds a missing receipt, a wrong target or a
 * gap, fails the story; a verifier that cannot judge blocks it.
 *
 * @typedef {import("../harness/measure-node.mjs").Guarded} Guarded
 * @typedef {import("../harness/measure-node.mjs").Ready} Ready
 */

/**
 * `maia project archive` or `restore` of one Project at the revision last
 * seen; resolves with the Project's new revision.
 * @param {Guarded} fixture @param {"archive" | "restore"} action @param {Readonly<{ id: string; revision: string }>} project
 */
const lifecycle = async (fixture, action, { id, revision }) =>
  textAt(
    await cli(
      fixture,
      ["project", action, "--input-stdin", "--yes"],
      JSON.stringify({
        commandId: `audit-project-${action}`,
        expectedRevision: revision,
        projectId: id,
      }),
    ),
    ["project", "revision"],
  );

/**
 * The first hour's changes: a new Project, a Session that answers and is
 * stopped, then the new Project archived and restored. Each is a step the
 * story judges.
 * @param {Ready} ready
 */
const makeChanges = async (ready) => {
  const { fixture } = ready;
  const project = await storyStep(
    "creating a project",
    createProject(fixture, {
      commandId: "audit-project-create",
      name: "Audit trail",
    }),
  );
  const { session } = await storyStep(
    "creating a session",
    createSession(ready, "Reply with the word kumquat."),
  );
  await storyStep(
    "the session's answer",
    recordTime(fixture, session, answerOf()),
  );
  await storyStep("stopping the session", stopSession(fixture, session));
  const revision = await storyStep(
    "archiving the project",
    lifecycle(fixture, "archive", project),
  );
  await storyStep(
    "restoring the project",
    lifecycle(fixture, "restore", { id: project.id, revision }),
  );
};

/**
 * The audit-trail KPI: each run on its own fresh root, so each change has
 * one receipt to find. The clock (`audit`) runs from the first change to
 * the verifier's pass.
 */
export const auditTrail = verifiedKpi({
  act: makeChanges,
  note: "each run is a fresh, set-up Node: a new project, a session that answers and is stopped, the project archived and restored, then the story's verifier reads the receipts and events back",
  series: "audit",
  story: "audit-trail",
});
