import { type AgentRecord, EXECUTOR_IDS, type Routine } from "@maiaos/sdk";

/**
 * TEST DATA. Records as the Node answers `agents.list` and `routine.list`,
 * with the fields a test sets on top, for the shell-data tests.
 */

export const FIXTURE_AT = "2026-11-23T08:00:00.000Z";

/** An Agent record as `agents.list` answers it. */
export const agentRecordOf = (
  spec: Partial<AgentRecord["spec"]> = {},
): AgentRecord => ({
  contentDigest: `sha256:${"a".repeat(64)}`,
  createdAt: FIXTURE_AT,
  id: "agent_triage",
  projectId: "project_one",
  revision: "1",
  schemaVersion: "maia.agent/v1",
  spec: {
    accountableActorId: "actor_operator",
    harness: EXECUTOR_IDS.codex,
    instruction: "\nTriage new issues.\nThen label them.",
    name: "Triage",
    placement: "local",
    ...spec,
  },
  state: "active",
  updatedAt: FIXTURE_AT,
});

/** A Routine as `routine.list` answers it. */
export const routineOf = (
  schedule: Routine["schedule"],
  fields: Partial<Routine> = {},
): Routine => ({
  confirmedBy: "actor_operator",
  createdAt: FIXTURE_AT,
  id: "routine_nightly",
  name: "Nightly check",
  revision: "1",
  schedule,
  schemaVersion: "maia.routine/v1",
  state: "paused",
  template: {
    executor: EXECUTOR_IDS.codex,
    projectId: "project_one",
    prompt: "Check",
  },
  updatedAt: FIXTURE_AT,
  ...fields,
});
