import { countText } from "../..";

import type { Member, Team } from "..";

export type TeamAction =
  | {
      readonly kind: "add" | "remove";
      readonly memberId: string;
      readonly teamId: string;
    }
  | { readonly kind: "create"; readonly name: string };

const slugOf = (name: string): string =>
  name
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z\d]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "");

/** The id a new team gets from its name. */
export const teamIdOf = (name: string): string => `team-${slugOf(name)}`;

/** The members a team lists, in the team's order; an id nobody holds drops out. */
export const membersOf = (
  team: Team,
  members: readonly Member[],
): readonly Member[] =>
  team.memberIds.flatMap((id) =>
    members.filter(({ principal }) => principal.id === id),
  );

/** Who can still join a team: active people and Agents that are not in it. */
export const candidatesOf = (
  team: Team,
  members: readonly Member[],
): readonly Member[] =>
  members.filter(
    ({ principal, state }) =>
      state === "active" && !team.memberIds.includes(principal.id),
  );

/** `3 teams, 7 members`: the head of the page; a person in two teams counts once. */
export const summaryText = (teams: readonly Team[]): string =>
  [
    countText(teams.length, "team", "teams"),
    countText(
      new Set(teams.flatMap(({ memberIds }) => memberIds)).size,
      "member",
      "members",
    ),
  ].join(", ");

const NAME_LIMIT = 40;

/** Why a team cannot take this name; none when it can. */
export const teamNameError = (
  name: string,
  teams: readonly Team[],
): string | undefined => {
  const text = name.trim();
  if (text === "") return "Enter a team name.";
  if (text.length > NAME_LIMIT)
    return `Use ${String(NAME_LIMIT)} characters or fewer.`;
  const taken = teams.some(
    (team) => team.name.toLowerCase() === text.toLowerCase(),
  );
  return taken ? "A team with that name exists." : undefined;
};

const withMember = (ids: readonly string[], id: string): readonly string[] =>
  ids.includes(id) ? ids : [...ids, id];

const withoutMember = (ids: readonly string[], id: string): readonly string[] =>
  ids.filter((held) => held !== id);

/** The teams after an action; the input does not change. */
export const applyTeamAction = (
  teams: readonly Team[],
  action: TeamAction,
): readonly Team[] => {
  if (action.kind === "create")
    return [
      ...teams,
      { id: teamIdOf(action.name), memberIds: [], name: action.name.trim() },
    ];
  const change = action.kind === "add" ? withMember : withoutMember;
  return teams.map((team) =>
    team.id === action.teamId
      ? { ...team, memberIds: change(team.memberIds, action.memberId) }
      : team,
  );
};

/** What the page says after an action, for the live region. */
export const teamNoticeText = (
  teams: readonly Team[],
  members: readonly Member[],
  action: TeamAction,
): string => {
  if (action.kind === "create")
    return `Created the team ${action.name.trim()} on this page only.`;
  const who =
    members.find(({ principal }) => principal.id === action.memberId)?.principal
      .name ?? action.memberId;
  const team =
    teams.find(({ id }) => id === action.teamId)?.name ?? action.teamId;
  return action.kind === "add"
    ? `Added ${who} to ${team} on this page only.`
    : `Removed ${who} from ${team} on this page only.`;
};
