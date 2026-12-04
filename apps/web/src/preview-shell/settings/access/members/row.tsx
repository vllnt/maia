import { cn } from "@vllnt/ui";

import { PrincipalAvatar } from "../../../people";
import { StatusChip } from "../..";
import {
  ActionButton,
  Item,
  MEDIUM,
  META_TEXT,
  MUTED,
  PRIMARY,
  ROW_TEXT,
  SECONDARY,
  SELECT,
} from "../..";

import {
  actionOf,
  detailText,
  type MemberAction,
  roleLockText,
  rowActionsOf,
  stateChip,
} from "./view";

import { type Member, ROLE_LABEL, roleOf, ROLES, type Team } from "..";

const Role = ({
  lock,
  member,
  onAct,
}: {
  readonly lock?: string;
  readonly member: Member;
  readonly onAct: (action: MemberAction) => void;
}) => {
  const { id, name, role } = member.principal;
  if (role === undefined) return null;
  if (lock !== undefined)
    return (
      <span className={cn(ROW_TEXT, SECONDARY)}>
        <span className="sr-only">Role of {name}: </span>
        {ROLE_LABEL[role]}
      </span>
    );
  return (
    <select
      aria-label={`Role of ${name}`}
      className={SELECT}
      onChange={(event) => {
        const next = roleOf(event.target.value);
        if (next !== undefined && next !== role)
          onAct({ id, kind: "role", role: next });
      }}
      value={role}
    >
      {ROLES.map((option) => (
        <option key={option} value={option}>
          {ROLE_LABEL[option]}
        </option>
      ))}
    </select>
  );
};

/**
 * One member: their face, name and quiet line, then their role and what a
 * person may do to them. Nobody leaves the list here: access stops, receipts stay.
 */
export const MemberRow = ({
  at,
  member,
  members,
  now,
  onAct,
  teams,
  viewerId,
}: {
  readonly at: string;
  readonly member: Member;
  readonly members: readonly Member[];
  readonly now: number;
  readonly onAct: (action: MemberAction) => void;
  readonly teams: readonly Team[];
  readonly viewerId: string;
}) => {
  const { id, name } = member.principal;
  const chip = stateChip(member);
  const lock = roleLockText(member, members);
  return (
    <Item>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <PrincipalAvatar principal={member.principal} size="md" />
        <div className="min-w-0 flex-1 basis-52">
          <p className="flex flex-wrap items-center gap-x-2">
            <span className={cn("break-words", ROW_TEXT, MEDIUM, PRIMARY)}>
              {name}
            </span>
            {id === viewerId ? (
              <span className={cn(META_TEXT, MUTED)}>You</span>
            ) : null}
            {chip === undefined ? null : (
              <StatusChip tone={chip.tone}>{chip.label}</StatusChip>
            )}
          </p>
          <p className={cn("break-words", META_TEXT, SECONDARY)}>
            {detailText(member, { members, now, teams })}
          </p>
          {lock === undefined ? null : (
            <p className={cn(META_TEXT, MUTED)}>{lock}</p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Role
            member={member}
            onAct={onAct}
            {...(lock === undefined ? {} : { lock })}
          />
          {rowActionsOf(member, members).map((action) => (
            <ActionButton
              key={action.kind}
              label={`${action.label} ${name}`}
              onClick={() => {
                onAct(actionOf(action, id, at));
              }}
            >
              {action.label}
            </ActionButton>
          ))}
        </div>
      </div>
    </Item>
  );
};
