import type { StatusTone } from "@maiaos/client-core/status-tone";

import type { WorkspaceRole } from "../../../people";
import { countText, relativeText } from "../..";

import { type Member, ROLE_LABEL, type Team } from "..";

export type MemberTab = "agents" | "people";

/** The tab a tab value names; an unknown value opens People. */
export const tabOf = (value: string): MemberTab =>
  value === "agents" ? "agents" : "people";

/** The rows of a tab: Agents on one, everyone else on the other. */
export const rowsOf = (
  members: readonly Member[],
  tab: MemberTab,
): readonly Member[] =>
  members.filter(
    ({ principal }) => (principal.kind === "agent") === (tab === "agents"),
  );

/** `6 people, 1 invited, 1 suspended, 5 Agents`: the head of the page. */
export const summaryText = (members: readonly Member[]): string => {
  const people = members.filter(
    ({ principal, state }) =>
      principal.kind === "person" &&
      (state === "active" || state === "suspended"),
  ).length;
  const count = (state: Member["state"]): number =>
    members.filter((member) => member.state === state).length;
  const agents = members.filter(
    ({ principal }) => principal.kind === "agent",
  ).length;
  return [
    countText(people, "person", "people"),
    count("invited") === 0 ? undefined : `${String(count("invited"))} invited`,
    count("suspended") === 0
      ? undefined
      : `${String(count("suspended"))} suspended`,
    countText(agents, "Agent", "Agents"),
  ]
    .filter((part) => part !== undefined)
    .join(", ");
};

/** The one active owner of the Workspace, when the Workspace has one. */
export const soleOwnerId = (members: readonly Member[]): string | undefined => {
  const owners = members.filter(
    ({ principal, state }) => principal.role === "owner" && state === "active",
  );
  return owners.length === 1 ? owners[0]?.principal.id : undefined;
};

/** Why a member's role cannot change here; none when it can. */
export const roleLockText = (
  member: Member,
  members: readonly Member[],
): string | undefined => {
  if (member.principal.id === soleOwnerId(members))
    return "A Workspace needs one owner.";
  if (member.state === "suspended") return "Reinstate them to change the role.";
  if (member.state === "revoked")
    return "Invite them again to change the role.";
  return undefined;
};

/** The chip of a member whose state needs saying: none for an active one. */
export const stateChip = ({
  state,
}: Pick<Member, "state">):
  undefined | { readonly label: string; readonly tone: StatusTone } => {
  if (state === "active") return undefined;
  const label = {
    invited: "Invited",
    revoked: "Invite revoked",
    suspended: "Suspended",
  }[state];
  return { label, tone: "off" };
};

/** When the member was last around, or how long ago the invite went out. */
export const lastActiveText = (member: Member, now: number): string => {
  const { invitedAt, lastActiveAt, state } = member;
  if (state === "invited" || state === "revoked") {
    const sent =
      invitedAt === undefined ? undefined : relativeText(invitedAt, now);
    return sent === undefined ? "Never joined" : `Invited ${sent}`;
  }
  const ago =
    lastActiveAt === undefined ? undefined : relativeText(lastActiveAt, now);
  return ago === undefined ? "Not active yet" : `Active ${ago}`;
};

/** The names of the teams a member belongs to, in the list's order. */
export const teamNamesOf = (
  { principal }: Member,
  teams: readonly Team[],
): string =>
  teams
    .filter(({ memberIds }) => memberIds.includes(principal.id))
    .map(({ name }) => name)
    .join(", ");

const nameOf = (members: readonly Member[], id: string): string =>
  members.find(({ principal }) => principal.id === id)?.principal.name ?? id;

export type DetailContext = {
  readonly members: readonly Member[];
  readonly now: number;
  readonly teams: readonly Team[];
};

/** The quiet line under a name: who or what they are, who answers for an Agent, their teams, when they were last around. */
export const detailText = (
  member: Member,
  { members, now, teams }: DetailContext,
): string => {
  const { email, ownerId, principal } = member;
  return [
    principal.kind === "agent" ? principal.title : (email ?? principal.title),
    ownerId === undefined
      ? undefined
      : `Answers to ${nameOf(members, ownerId)}`,
    teamNamesOf(member, teams),
    lastActiveText(member, now),
  ]
    .filter((part) => part !== undefined && part !== "")
    .join(" · ");
};

export type RowAction = {
  readonly kind: "reinstate" | "reinvite" | "remind" | "revoke" | "suspend";
  readonly label: string;
};

const SUSPEND: RowAction = { kind: "suspend", label: "Suspend" };
const REINSTATE: RowAction = { kind: "reinstate", label: "Reinstate" };
const REMIND: RowAction = { kind: "remind", label: "Remind" };
const REVOKE: RowAction = { kind: "revoke", label: "Revoke" };
const REINVITE: RowAction = { kind: "reinvite", label: "Invite again" };

/** What a person may do to a member's row now. Nobody leaves the list: access stops, receipts stay. */
export const rowActionsOf = (
  member: Member,
  members: readonly Member[],
): readonly RowAction[] => {
  if (member.state === "invited") return [REMIND, REVOKE];
  if (member.state === "revoked") return [REINVITE];
  if (member.state === "suspended") return [REINSTATE];
  return member.principal.id === soleOwnerId(members) ? [] : [SUSPEND];
};

export type MemberAction =
  | {
      readonly at: string;
      readonly email: string;
      readonly kind: "invite";
      readonly role: WorkspaceRole;
    }
  | {
      readonly at: string;
      readonly id: string;
      readonly kind: "reinvite" | "remind";
    }
  | {
      readonly id: string;
      readonly kind: "reinstate" | "revoke" | "suspend";
    }
  | {
      readonly id: string;
      readonly kind: "role";
      readonly role: WorkspaceRole;
    };

/** The first two letters of an address, for the face of a person who has no name yet. */
const initialsOfEmail = (email: string): string =>
  email.slice(0, 2).toUpperCase();

const inviteOf = (
  action: Extract<MemberAction, { kind: "invite" }>,
): Member => ({
  email: action.email,
  invitedAt: action.at,
  principal: {
    id: `invite-${action.email}`,
    initials: initialsOfEmail(action.email),
    kind: "person",
    name: action.email,
    presence: "offline",
    role: action.role,
  },
  state: "invited",
});

const NEXT_STATE: Readonly<
  Record<
    "reinstate" | "reinvite" | "remind" | "revoke" | "suspend",
    Member["state"]
  >
> = {
  reinstate: "active",
  reinvite: "invited",
  remind: "invited",
  revoke: "revoked",
  suspend: "suspended",
};

const change = (
  members: readonly Member[],
  id: string,
  edit: (member: Member) => Member,
): readonly Member[] =>
  members.map((member) => (member.principal.id === id ? edit(member) : member));

/** The members after an action. A role change on the sole owner leaves them as they were. */
export const applyAction = (
  members: readonly Member[],
  action: MemberAction,
): readonly Member[] => {
  if (action.kind === "invite") return [...members, inviteOf(action)];
  if (action.kind === "role")
    return action.id === soleOwnerId(members)
      ? members
      : change(members, action.id, (member) => ({
          ...member,
          principal: { ...member.principal, role: action.role },
        }));
  const state = NEXT_STATE[action.kind];
  return change(members, action.id, (member) => ({
    ...member,
    ...("at" in action ? { invitedAt: action.at } : {}),
    state,
  }));
};

/** The action a row's button stands for, on the member with that id. */
export const actionOf = (
  { kind }: RowAction,
  id: string,
  at: string,
): MemberAction =>
  kind === "remind" || kind === "reinvite" ? { at, id, kind } : { id, kind };

/** An action that asks first, since access stops or changes. */
export type ConfirmedAction =
  | Extract<MemberAction, { kind: "role" }>
  | { readonly id: string; readonly kind: "revoke" | "suspend" };

export const needsConfirm = (action: MemberAction): action is ConfirmedAction =>
  action.kind === "role" ||
  action.kind === "revoke" ||
  action.kind === "suspend";

/** The question before an action that changes who has access, in the dialog's words. */
export const confirmText = (
  members: readonly Member[],
  action: ConfirmedAction,
): {
  readonly confirm: string;
  readonly description: string;
  readonly title: string;
} => {
  if (action.kind === "role")
    return {
      confirm: "Change role",
      description: `${nameOf(members, action.id)} becomes ${ROLE_LABEL[action.role]}. What they may do and confirm changes now; their Sessions and receipts stay.`,
      title: `Make ${nameOf(members, action.id)} ${ROLE_LABEL[action.role]}?`,
    };
  if (action.kind === "revoke")
    return {
      confirm: "Revoke invite",
      description:
        "The link in the invite stops working. You can invite them again.",
      title: `Revoke the invite of ${nameOf(members, action.id)}?`,
    };
  return {
    confirm: "Suspend",
    description:
      "Their access stops now. Their Sessions and receipts stay, and you can reinstate them.",
    title: `Suspend ${nameOf(members, action.id)}?`,
  };
};

/** What the page says after an action, for the live region. */
export const noticeText = (
  members: readonly Member[],
  action: MemberAction,
): string => {
  const who =
    action.kind === "invite" ? action.email : nameOf(members, action.id);
  const done = {
    invite: "Invited",
    reinstate: "Reinstated",
    reinvite: "Invited again",
    remind: "Sent the invite again to",
    revoke: "Revoked the invite of",
    role: "Changed the role of",
    suspend: "Suspended",
  }[action.kind];
  return `${done} ${who} on this page only.`;
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

/** Why an invite cannot go to this address; none when it can. */
export const emailError = (
  email: string,
  members: readonly Member[],
): string | undefined => {
  const text = email.trim().toLowerCase();
  if (text === "") return "Enter an email address.";
  if (!EMAIL.test(text)) return "Enter an address like name@example.test.";
  const taken = members.some(
    ({ email: sent, state }) =>
      sent?.toLowerCase() === text && state === "invited",
  );
  return taken ? "That address already has an invite." : undefined;
};
