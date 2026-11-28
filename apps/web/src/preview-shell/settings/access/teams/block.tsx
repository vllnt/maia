"use client";

import { useId, useState } from "react";

import { cn } from "@vllnt/ui";

import { PrincipalAvatar } from "../../../people";
import {
  ActionButton,
  Block,
  Item,
  ItemList,
  MEDIUM,
  META_TEXT,
  MUTED,
  PRIMARY,
  ROW_TEXT,
  SECONDARY,
  SELECT,
} from "../..";

import { candidatesOf, membersOf, type TeamAction } from "./view";

import { type Member, ROLE_LABEL, type Team } from "..";

const MemberItem = ({
  member,
  onAct,
  team,
}: {
  readonly member: Member;
  readonly onAct: (action: TeamAction) => void;
  readonly team: Team;
}) => {
  const { id, kind, name, role } = member.principal;
  return (
    <Item>
      <div className="flex items-center gap-x-3">
        <PrincipalAvatar principal={member.principal} size="md" />
        <p className="min-w-0 flex-1">
          <span className={cn("break-words", ROW_TEXT, MEDIUM, PRIMARY)}>
            {name}
          </span>
          <span className={cn("ml-2", META_TEXT, MUTED)}>
            {kind === "agent" ? "Agent" : "Person"}
            {role === undefined ? "" : ` · ${ROLE_LABEL[role]}`}
          </span>
        </p>
        <ActionButton
          label={`Remove ${name} from ${team.name}`}
          onClick={() => {
            onAct({ kind: "remove", memberId: id, teamId: team.id });
          }}
        >
          Remove
        </ActionButton>
      </div>
    </Item>
  );
};

const AddMember = ({
  candidates,
  onAct,
  team,
}: {
  readonly candidates: readonly Member[];
  readonly onAct: (action: TeamAction) => void;
  readonly team: Team;
}) => {
  const [choice, setChoice] = useState("");
  const id = useId();
  if (candidates.length === 0)
    return (
      <p className={cn(META_TEXT, MUTED)}>Everyone active is in this team.</p>
    );
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label className="sr-only" htmlFor={id}>
        Add to {team.name}
      </label>
      <select
        className={SELECT}
        id={id}
        onChange={(event) => {
          setChoice(event.target.value);
        }}
        value={choice}
      >
        <option value="">Choose a person or an Agent</option>
        {candidates.map(({ principal }) => (
          <option key={principal.id} value={principal.id}>
            {principal.name}
          </option>
        ))}
      </select>
      <ActionButton
        disabled={choice === ""}
        label={`Add to ${team.name}`}
        onClick={() => {
          onAct({ kind: "add", memberId: choice, teamId: team.id });
          setChoice("");
        }}
      >
        Add
      </ActionButton>
    </div>
  );
};

/** One team: what it works on, who is in it, and a way to add someone. */
export const TeamBlock = ({
  members,
  onAct,
  team,
}: {
  readonly members: readonly Member[];
  readonly onAct: (action: TeamAction) => void;
  readonly team: Team;
}) => {
  const inTeam = membersOf(team, members);
  return (
    <Block count={inTeam.length} title={team.name}>
      <ItemList>
        {team.note === undefined ? null : (
          <Item>
            <p className={cn(META_TEXT, SECONDARY)}>{team.note}</p>
          </Item>
        )}
        {inTeam.length === 0 ? (
          <Item>
            <p className={cn(ROW_TEXT, MUTED)}>No members.</p>
          </Item>
        ) : (
          inTeam.map((member) => (
            <MemberItem
              key={member.principal.id}
              member={member}
              onAct={onAct}
              team={team}
            />
          ))
        )}
        <Item>
          <AddMember
            candidates={candidatesOf(team, members)}
            onAct={onAct}
            team={team}
          />
        </Item>
      </ItemList>
    </Block>
  );
};
