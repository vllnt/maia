"use client";

import { useState } from "react";

import type { WorkspaceRole } from "../../../people";
import {
  ActionButton,
  ActionRow,
  Block,
  ConfirmDialog,
  countText,
  Notice,
} from "../..";

import { changesOf, impactText, initialGrants, toggleGrant } from "./grants";
import { PermissionList } from "./permission-list";
import { SaveBar } from "./save-bar";
import { RoleList } from "./summary";

import type { AccessRecords } from "..";

type Asked = { readonly open: boolean; readonly text: string };

/** Roles of a Workspace: who is what, the permissions of one role to edit, and the count a save reaches. */
export const RolesSection = ({
  records,
}: {
  readonly records: AccessRecords;
}) => {
  const MEMBERS = records.members;
  const [saved, setSaved] = useState(initialGrants);
  const [draft, setDraft] = useState(initialGrants);
  const [role, setRole] = useState<WorkspaceRole>("member");
  const [asked, setAsked] = useState<Asked>();
  const [notice, setNotice] = useState<string>();
  const changes = changesOf(saved, draft);
  return (
    <>
      <Notice>
        The Node has no roles for people yet, so these grants stay on this page.
        The owner role always holds every permission.
      </Notice>
      {notice === undefined ? null : <Notice live>{notice}</Notice>}
      <RoleList members={MEMBERS} />
      <SaveBar
        count={changes.length}
        onDiscard={() => {
          setDraft(saved);
        }}
        onSave={() => {
          setAsked({ open: true, text: impactText(changes, MEMBERS) });
        }}
      />
      <PermissionList
        grants={draft}
        members={MEMBERS}
        onRole={setRole}
        onToggle={(id) => {
          setDraft(toggleGrant(draft, role, id));
        }}
        role={role}
      />
      <Block title="Custom roles">
        <ActionRow
          detail="Runtime support pending. A custom role will start as a copy of a built-in role."
          title="Add a role"
        >
          <ActionButton disabled>Add role</ActionButton>
        </ActionRow>
      </Block>
      {asked === undefined ? null : (
        <ConfirmDialog
          confirm="Update permissions"
          description={asked.text}
          onConfirm={() => {
            setSaved(draft);
            setNotice(
              `Saved ${countText(changes.length, "permission change", "permission changes")} on this page only.`,
            );
            setAsked({ ...asked, open: false });
          }}
          onOpenChange={(open) => {
            if (!open) setAsked({ ...asked, open: false });
          }}
          open={asked.open}
          title="Update permissions?"
        />
      )}
    </>
  );
};
