import type { Principal } from "../../people";
import type {
  AccessRecords,
  Member,
  MemberState,
  Team,
} from "../../settings/access";
import { rosterOf } from "../workspace";

import { SETTINGS_DATA } from "./settings";

/** The Workspace the preview signs in to; the people and Agents are the roster's. */
export const WORKSPACE_ID = "maia-labs";

const ROSTER = rosterOf(WORKSPACE_ID);

type Extra = {
  readonly lastActiveAt: string;
  readonly ownerId?: string;
  readonly state?: MemberState;
};

const EXTRA = new Map<string, Extra>([
  [
    "agent-assistant",
    { lastActiveAt: "2026-11-25T21:57:00Z", ownerId: "person-noor" },
  ],
  [
    "agent-budget",
    { lastActiveAt: "2026-11-25T20:12:00Z", ownerId: "person-noor" },
  ],
  [
    "agent-release",
    { lastActiveAt: "2026-11-25T21:41:00Z", ownerId: "person-sam" },
  ],
  [
    "agent-store-text",
    { lastActiveAt: "2026-11-25T18:03:00Z", ownerId: "person-lea" },
  ],
  [
    "agent-triage",
    { lastActiveAt: "2026-11-25T21:30:00Z", ownerId: "person-alex" },
  ],
  ["person-alex", { lastActiveAt: "2026-11-25T21:58:00Z" }],
  ["person-ines", { lastActiveAt: "2026-11-12T09:40:00Z", state: "suspended" }],
  ["person-jun", { lastActiveAt: "2026-11-22T14:02:00Z" }],
  ["person-lea", { lastActiveAt: "2026-11-25T19:20:00Z" }],
  ["person-noor", { lastActiveAt: "2026-11-25T21:57:00Z" }],
  ["person-sam", { lastActiveAt: "2026-11-25T21:55:00Z" }],
]);

const memberOf = (principal: Principal): Member => {
  const extra = EXTRA.get(principal.id);
  return {
    ...(extra === undefined ? {} : { lastActiveAt: extra.lastActiveAt }),
    ...(extra?.ownerId === undefined ? {} : { ownerId: extra.ownerId }),
    principal,
    state: extra?.state ?? "active",
  };
};

const INVITED: Member = {
  email: "dana.kim@example.test",
  invitedAt: "2026-11-24T10:00:00Z",
  principal: {
    id: "invite-dana",
    initials: "DK",
    kind: "person",
    name: "dana.kim@example.test",
    presence: "offline",
    role: "member",
  },
  state: "invited",
};

/** Everyone of the sample Workspace: people, then Agents, then the invited. */
export const MEMBERS: readonly Member[] = [
  ...ROSTER.principals
    .filter(({ kind }) => kind !== "team")
    .map((principal) => memberOf(principal)),
  INVITED,
];

/** A team with nobody in it yet, so the page shows its empty state. */
const SUPPORT: Team = {
  id: "team-support",
  memberIds: [],
  name: "Support",
  note: "Opens when the first customer writes in",
};

export const TEAMS: readonly Team[] = [
  ...ROSTER.principals
    .filter(({ kind }) => kind === "team")
    .map(({ id, memberIds, name, title }) => ({
      id,
      memberIds: memberIds ?? [],
      name,
      ...(title === undefined ? {} : { note: title }),
    })),
  SUPPORT,
];

/** The Projects of the sample Workspace, for the pages that group or filter by Project. */
export const PROJECTS: readonly {
  readonly id: string;
  readonly name: string;
}[] = [
  { id: "pantry", name: "Pantry" },
  { id: "harbor", name: "Harbor" },
  { id: "ledger", name: "Ledger" },
  { id: "sample-app", name: "Sample app" },
];

/** The person the preview signs in as. */
export const VIEWER_ID = ROSTER.viewerId;

/** The access pages' records: the sample Workspace's members, Teams and Projects. */
export const ACCESS_RECORDS: AccessRecords = {
  members: MEMBERS,
  now: SETTINGS_DATA.now,
  projects: PROJECTS,
  teams: TEAMS,
  viewerId: VIEWER_ID,
};
