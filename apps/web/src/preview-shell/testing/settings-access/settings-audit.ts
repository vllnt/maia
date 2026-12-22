import type { AuditEvent, AuditResult } from "../../settings/audit";

import { SETTINGS_DATA } from "./settings";

type Draft = {
  readonly action: string;
  readonly actorId: string;
  readonly confirmerId?: string;
  readonly id: string;
  readonly minutes: number;
  readonly onBehalfOfId?: string;
  readonly projectId?: string;
  readonly result?: AuditResult;
  readonly revision: number;
  readonly sentence: string;
  readonly target: string;
};

const OUTCOME: Readonly<Record<AuditResult, string>> = {
  done: "Applied.",
  failed: "Failed: the host did not answer.",
  refused: "Refused: an owner has to confirm first.",
};

const hexOf = (minutes: number, revision: number): string =>
  [Math.imul(minutes + 1, 2_654_435_761), Math.imul(revision, 40_503)]
    .map((word) => (word >>> 0).toString(16).padStart(8, "0"))
    .join("");

const eventOf = ({
  confirmerId,
  minutes,
  result = "done",
  revision,
  ...rest
}: Draft): AuditEvent => ({
  ...rest,
  at: new Date(SETTINGS_DATA.now - minutes * 60_000).toISOString(),
  receipt: {
    ...(confirmerId === undefined ? {} : { confirmerId }),
    digest: `sha256:${hexOf(minutes, revision)}`,
    idempotencyKey: `idem-${rest.id}`,
    operation: rest.action,
    outcome: OUTCOME[result],
    revision,
  },
  result,
});

/** The sample Workspace's recent operations, newest first, over about a month. */
export const AUDIT_EVENTS: readonly AuditEvent[] = (
  [
    {
      action: "session.stop",
      actorId: "person-sam",
      id: "ev-01",
      minutes: 4,
      projectId: "pantry",
      revision: 41,
      sentence: "Stopped a Session",
      target: "Checkout flow",
    },
    {
      action: "routine.update",
      actorId: "agent-release",
      id: "ev-02",
      minutes: 18,
      onBehalfOfId: "person-sam",
      projectId: "sample-app",
      revision: 12,
      sentence: "Changed the schedule of a Routine",
      target: "Nightly build check",
    },
    {
      action: "role.update",
      actorId: "person-noor",
      confirmerId: "person-noor",
      id: "ev-03",
      minutes: 42,
      revision: 7,
      sentence: "Updated the permissions of a role",
      target: "Viewer",
    },
    {
      action: "session.start",
      actorId: "agent-triage",
      id: "ev-04",
      minutes: 66,
      onBehalfOfId: "person-alex",
      projectId: "pantry",
      revision: 40,
      sentence: "Started a Session",
      target: "Triage new feedback",
    },
    {
      action: "goal.update",
      actorId: "person-lea",
      id: "ev-05",
      minutes: 125,
      projectId: "pantry",
      revision: 18,
      sentence: "Edited a goal",
      target: "Store text for the tablet",
    },
    {
      action: "member.invite",
      actorId: "person-noor",
      confirmerId: "person-noor",
      id: "ev-06",
      minutes: 190,
      revision: 6,
      sentence: "Invited a person",
      target: "dana.kim@example.test",
    },
    {
      action: "limit.raise",
      actorId: "agent-budget",
      id: "ev-07",
      minutes: 300,
      onBehalfOfId: "person-noor",
      projectId: "harbor",
      result: "refused",
      revision: 5,
      sentence: "Asked to raise the spending limit",
      target: "Monthly limit",
    },
    {
      action: "agent.role.update",
      actorId: "person-sam",
      confirmerId: "person-noor",
      id: "ev-08",
      minutes: 540,
      revision: 9,
      sentence: "Changed the role of an Agent",
      target: "Release manager",
    },
    {
      action: "member.suspend",
      actorId: "person-noor",
      confirmerId: "person-noor",
      id: "ev-09",
      minutes: 800,
      revision: 5,
      sentence: "Suspended a person",
      target: "Ines Duarte",
    },
    {
      action: "host.run",
      actorId: "agent-release",
      id: "ev-10",
      minutes: 1300,
      projectId: "harbor",
      result: "failed",
      revision: 22,
      sentence: "Started a Session on a machine",
      target: "build-01",
    },
    {
      action: "project.archive",
      actorId: "person-alex",
      confirmerId: "person-sam",
      id: "ev-11",
      minutes: 1700,
      projectId: "ledger",
      revision: 3,
      sentence: "Archived a Project",
      target: "Ledger",
    },
    {
      action: "setting.update",
      actorId: "person-sam",
      id: "ev-12",
      minutes: 2900,
      revision: 4,
      sentence: "Changed the session lifetime",
      target: "30 days",
    },
    {
      action: "session.start",
      actorId: "person-jun",
      id: "ev-13",
      minutes: 4300,
      projectId: "sample-app",
      revision: 31,
      sentence: "Started a Session",
      target: "Contract tests",
    },
    {
      action: "goal.update",
      actorId: "agent-store-text",
      id: "ev-14",
      minutes: 5800,
      onBehalfOfId: "person-lea",
      projectId: "pantry",
      revision: 17,
      sentence: "Edited a goal",
      target: "Store text for the phone",
    },
    {
      action: "audit.export",
      actorId: "person-noor",
      id: "ev-15",
      minutes: 9000,
      revision: 3,
      sentence: "Exported the audit log",
      target: "42 events",
    },
    {
      action: "member.invite",
      actorId: "person-sam",
      confirmerId: "person-noor",
      id: "ev-16",
      minutes: 12_000,
      revision: 3,
      sentence: "Invited a person",
      target: "jun.park@example.test",
    },
    {
      action: "workspace.update",
      actorId: "person-noor",
      id: "ev-17",
      minutes: 16_000,
      revision: 2,
      sentence: "Renamed the Workspace",
      target: "Maia Labs",
    },
    {
      action: "session.start",
      actorId: "agent-assistant",
      id: "ev-18",
      minutes: 24_000,
      onBehalfOfId: "person-noor",
      projectId: "harbor",
      revision: 19,
      sentence: "Started a Session",
      target: "Check the billing report",
    },
    {
      action: "team.update",
      actorId: "person-lea",
      id: "ev-19",
      minutes: 31_000,
      revision: 2,
      sentence: "Added a person to a team",
      target: "Mobile",
    },
    {
      action: "role.update",
      actorId: "person-noor",
      confirmerId: "person-noor",
      id: "ev-20",
      minutes: 41_000,
      revision: 1,
      sentence: "Updated the permissions of a role",
      target: "Guest",
    },
  ] satisfies readonly Draft[]
).map((draft) => eventOf(draft));
