"use client";

import { useState } from "react";

import { cn } from "@vllnt/ui";

import type { WorkspaceRole } from "../../../people";
import {
  ActionButton,
  ConfirmDialog,
  META_TEXT,
  Notice,
  SECONDARY,
} from "../..";

import { InviteDialog } from "./invite";
import { MemberTabs } from "./tabs";
import {
  applyAction,
  type ConfirmedAction,
  confirmText,
  type MemberAction,
  type MemberTab,
  needsConfirm,
  noticeText,
  summaryText,
} from "./view";

import type { AccessRecords } from "..";

type Asked = { readonly action: ConfirmedAction; readonly open: boolean };

type MembersProps = { readonly records: AccessRecords };

/** Members of a Workspace: People and Agents, an invite, and access that stops, never a delete. */
export const MembersSection = ({ records }: MembersProps) => {
  const { now, teams, viewerId } = records;
  const at = new Date(now).toISOString();
  const [members, setMembers] = useState(records.members);
  const [tab, setTab] = useState<MemberTab>("people");
  const [asked, setAsked] = useState<Asked>();
  const [inviting, setInviting] = useState(false);
  const [notice, setNotice] = useState<string>();
  const commit = (action: MemberAction) => {
    setNotice(noticeText(members, action));
    setMembers(applyAction(members, action));
  };
  const act = (action: MemberAction) => {
    if (needsConfirm(action)) setAsked({ action, open: true });
    else commit(action);
  };
  const invite = (email: string, role: WorkspaceRole) => {
    commit({ at, email, kind: "invite", role });
    setInviting(false);
    setTab("people");
  };
  return (
    <>
      <Notice>
        The Node does not tell people apart yet, so changes stay on this page.
      </Notice>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className={cn(META_TEXT, SECONDARY)}>{summaryText(members)}</p>
        <ActionButton
          onClick={() => {
            setInviting(true);
          }}
          primary
        >
          Invite people
        </ActionButton>
      </div>
      {notice === undefined ? null : <Notice live>{notice}</Notice>}
      <MemberTabs
        at={at}
        members={members}
        now={now}
        onAct={act}
        onTab={setTab}
        tab={tab}
        teams={teams}
        viewerId={viewerId}
      />
      <InviteDialog
        members={members}
        onInvite={invite}
        onOpenChange={setInviting}
        open={inviting}
      />
      {asked === undefined ? null : (
        <ConfirmDialog
          {...confirmText(members, asked.action)}
          onConfirm={() => {
            commit(asked.action);
            setAsked({ ...asked, open: false });
          }}
          onOpenChange={(open) => {
            if (!open) setAsked({ ...asked, open: false });
          }}
          open={asked.open}
        />
      )}
    </>
  );
};
