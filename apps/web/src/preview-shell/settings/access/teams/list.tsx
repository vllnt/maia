"use client";

import { useState } from "react";

import { cn } from "@vllnt/ui";

import { ActionButton, META_TEXT, Notice, SECONDARY } from "../..";

import { TeamBlock } from "./block";
import { CreateTeamDialog } from "./create";
import {
  applyTeamAction,
  summaryText,
  type TeamAction,
  teamNoticeText,
} from "./view";

import type { AccessRecords } from "..";

/** Teams of a Workspace: who is in each, and a team made from a name. */
export const TeamsSection = ({
  records,
}: {
  readonly records: AccessRecords;
}) => {
  const MEMBERS = records.members;
  const [teams, setTeams] = useState(records.teams);
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState<string>();
  const act = (action: TeamAction) => {
    setNotice(teamNoticeText(teams, MEMBERS, action));
    setTeams(applyTeamAction(teams, action));
  };
  return (
    <>
      <Notice>
        A team groups people and Agents; roles still come from the Roles page.
      </Notice>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className={cn(META_TEXT, SECONDARY)}>{summaryText(teams)}</p>
        <ActionButton
          onClick={() => {
            setCreating(true);
          }}
          primary
        >
          Create team
        </ActionButton>
      </div>
      {notice === undefined ? null : <Notice live>{notice}</Notice>}
      {teams.map((team) => (
        <TeamBlock key={team.id} members={MEMBERS} onAct={act} team={team} />
      ))}
      <CreateTeamDialog
        onCreate={(name) => {
          act({ kind: "create", name });
          setCreating(false);
        }}
        onOpenChange={setCreating}
        open={creating}
        teams={teams}
      />
    </>
  );
};
