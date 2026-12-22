/**
 * The sample directory: the sample rosters, who may open each Project, and
 * one private Project in "Maia Labs" ("Payroll") the sample viewer may not
 * open. The rail never lists it (a Node would never send it to this
 * viewer); the mention index holds it to prove that `canSee` filters it out.
 */

import type { Project } from "../..";
import type { Directory, ProjectAccess } from "../../mentions";

import { rosterOf } from "./roster";

const LABS = "maia-labs";

/** The private Project and its Sessions: Noor and the Finance Team, no one else. */
const PRIVATE_PROJECTS: readonly (Project & {
  readonly workspaceId: string;
})[] = [
  {
    avatar: { initial: "Y", tone: 2 },
    id: "payroll",
    name: "Payroll",
    sessions: [
      {
        age: "2h",
        executor: "alpha",
        id: "payroll-november",
        result: "",
        status: "running",
        statusLine: "Working",
        title: "Run the November payroll check",
        when: "2h ago",
      },
      {
        age: "1d",
        executor: "alpha",
        id: "payroll-bonus",
        result: "",
        status: "idle",
        statusLine: "Ready for your next message",
        title: "Draft the bonus letters",
        when: "1d ago",
      },
    ],
    unread: 0,
    workspaceId: LABS,
  },
];

/** The private Projects of a Workspace, before any access check. */
const privateProjectsOf = (workspaceId: string): readonly Project[] =>
  PRIVATE_PROJECTS.filter((project) => project.workspaceId === workspaceId);

const ACCESS: readonly (ProjectAccess & { readonly workspaceId: string })[] = [
  {
    id: "pantry",
    memberIds: ["person-jun"],
    visibility: "workspace",
    workspaceId: LABS,
  },
  {
    id: "payroll",
    memberIds: ["person-noor", "team-finance"],
    visibility: "private",
    workspaceId: LABS,
  },
];

/** Who may open a Project; a Project with no entry is open to the Workspace's members. */
const projectAccessOf = (
  workspaceId: string,
  projectId: string,
): ProjectAccess => {
  const entry = ACCESS.find(
    (each) => each.workspaceId === workspaceId && each.id === projectId,
  );
  return entry === undefined
    ? { id: projectId, memberIds: [], visibility: "workspace" }
    : {
        id: entry.id,
        memberIds: entry.memberIds,
        visibility: entry.visibility,
      };
};

/** The sample directory, as a mention source takes it. */
export const SAMPLE_DIRECTORY: Directory = {
  accessOf: projectAccessOf,
  hiddenProjectsOf: privateProjectsOf,
  rosterOf: (workspaceId) => rosterOf(workspaceId),
};
