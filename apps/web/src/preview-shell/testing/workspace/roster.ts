/**
 * Sample rosters for the preview (owner, 25 Nov: multiplayer on sample
 * data, marked as such). People have neutral names; the Agents come from the
 * shell mock, so a mention or an assignee links to a real Agent row.
 */

import type { AgentRow } from "../..";
import type { Principal, Roster } from "../../people";

import { PREVIEW_DATA } from "./workspace";

/** The person the preview signs in as in "Maia Labs": a member, not an owner. */
export const SAMPLE_VIEWER_ID = "person-alex";

const LABS_PEOPLE: readonly Principal[] = [
  {
    doing: "Viewing the Pantry chat",
    id: "person-alex",
    initials: "AR",
    kind: "person",
    name: "Alex Rivera",
    presence: "here",
    role: "member",
    title: "Mobile lead",
  },
  {
    doing: "Reviewing the Harbor budget",
    id: "person-noor",
    initials: "NH",
    kind: "person",
    name: "Noor Haddad",
    presence: "here",
    role: "owner",
    title: "Founder",
  },
  {
    doing: "Viewing the Pantry chat",
    id: "person-sam",
    initials: "SO",
    kind: "person",
    name: "Sam Okafor",
    presence: "here",
    role: "admin",
    title: "Engineering",
  },
  {
    id: "person-lea",
    initials: "LM",
    kind: "person",
    name: "Lea Martin",
    presence: "away",
    role: "member",
    title: "Design",
  },
  {
    id: "person-jun",
    initials: "JP",
    kind: "person",
    name: "Jun Park",
    presence: "offline",
    role: "guest",
    title: "Contract tester",
  },
  {
    id: "person-ines",
    initials: "ID",
    kind: "person",
    name: "Ines Duarte",
    presence: "offline",
    role: "viewer",
    title: "Finance",
  },
];

const initialsOf = (name: string) =>
  name
    .split(/\s+/u)
    .slice(0, 2)
    .map((word) => word.charAt(0).toUpperCase())
    .join("");

/** An Agent of the shell mock as a principal: here while it works or waits on someone. */
export const agentPrincipalOf = (agent: AgentRow): Principal => {
  const state = agent.state ?? "idle";
  return {
    agentState: state,
    ...(state === "working" ? { doing: "Working in its home Session" } : {}),
    ...(state === "needs-you" ? { doing: "Waiting for an answer" } : {}),
    id: agent.id,
    initials: agent.avatar?.initial ?? initialsOf(agent.name),
    kind: "agent",
    name: agent.name,
    presence: state === "idle" ? "away" : "here",
    role: "member",
    ...(agent.about === undefined ? {} : { title: agent.about }),
  };
};

const LABS_AGENTS: readonly Principal[] = [
  ...(PREVIEW_DATA.assistant === undefined ? [] : [PREVIEW_DATA.assistant]),
  ...(PREVIEW_DATA.agents ?? []),
].map(agentPrincipalOf);

const LABS_TEAMS: readonly Principal[] = [
  {
    id: "team-mobile",
    initials: "MO",
    kind: "team",
    memberIds: ["person-alex", "person-sam", "person-lea", "agent-release"],
    name: "Mobile",
    presence: "here",
    title: "Pantry and Sample app",
  },
  {
    id: "team-finance",
    initials: "FI",
    kind: "team",
    memberIds: ["person-noor", "person-ines", "agent-budget"],
    name: "Finance",
    presence: "here",
    title: "Harbor and billing",
  },
];

const ROSTERS: readonly Roster[] = [
  {
    principals: [...LABS_PEOPLE, ...LABS_AGENTS, ...LABS_TEAMS],
    viewerId: SAMPLE_VIEWER_ID,
    workspaceId: "maia-labs",
  },
  {
    principals: [
      {
        doing: "Viewing the Personal home",
        id: "person-alex",
        initials: "AR",
        kind: "person",
        name: "Alex Rivera",
        presence: "here",
        role: "owner",
      },
      ...(PREVIEW_DATA.assistant === undefined
        ? []
        : [agentPrincipalOf(PREVIEW_DATA.assistant)]),
    ],
    viewerId: SAMPLE_VIEWER_ID,
    workspaceId: "personal",
  },
];

/** A Workspace's roster; a Workspace without sample people gets the viewer alone. */
export const rosterOf = (workspaceId: string): Roster =>
  ROSTERS.find((roster) => roster.workspaceId === workspaceId) ?? {
    principals: LABS_PEOPLE.filter(({ id }) => id === SAMPLE_VIEWER_ID).map(
      (person) => ({ ...person, role: "owner" as const }),
    ),
    viewerId: SAMPLE_VIEWER_ID,
    workspaceId,
  };

/** One principal of a roster by id. */
export const principalOf = (roster: Roster, id: string) =>
  roster.principals.find((principal) => principal.id === id);
