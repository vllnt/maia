"use client";

import { type SyntheticEvent, useId, useState } from "react";

import {
  cn,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
} from "@vllnt/ui";

import type { WorkspaceRole } from "../../../people";
import {
  ActionButton,
  DIALOG,
  DIALOG_TEXT,
  INPUT,
  META_TEXT,
  MUTED,
  ROW_TEXT,
  SECONDARY,
  SELECT,
} from "../..";

import { emailError } from "./view";

import {
  INVITE_ROLES,
  type Member,
  ROLE_LABEL,
  ROLE_SENTENCE,
  roleOf,
} from "..";

const EmailField = ({
  error,
  id,
  onChange,
  value,
}: {
  readonly error?: string;
  readonly id: string;
  readonly onChange: (value: string) => void;
  readonly value: string;
}) => (
  <div className="space-y-1.5">
    <Label className={cn(ROW_TEXT, SECONDARY)} htmlFor={`${id}-email`}>
      Email
    </Label>
    <Input
      aria-describedby={error === undefined ? undefined : `${id}-error`}
      aria-invalid={error !== undefined}
      autoComplete="off"
      className={INPUT}
      id={`${id}-email`}
      onChange={(event) => {
        onChange(event.target.value);
      }}
      placeholder="name@example.test"
      type="email"
      value={value}
    />
    {error === undefined ? null : (
      <p
        className={cn(META_TEXT, "text-[oklch(var(--status-failed))]")}
        id={`${id}-error`}
        role="alert"
      >
        {error}
      </p>
    )}
  </div>
);

const RoleField = ({
  id,
  onChange,
  value,
}: {
  readonly id: string;
  readonly onChange: (value: WorkspaceRole) => void;
  readonly value: WorkspaceRole;
}) => (
  <div className="space-y-1.5">
    <Label className={cn(ROW_TEXT, SECONDARY)} htmlFor={`${id}-role`}>
      Role
    </Label>
    <div>
      <select
        aria-describedby={`${id}-sentence`}
        className={SELECT}
        id={`${id}-role`}
        onChange={(event) => {
          onChange(roleOf(event.target.value) ?? "member");
        }}
        value={value}
      >
        {INVITE_ROLES.map((option) => (
          <option key={option} value={option}>
            {ROLE_LABEL[option]}
          </option>
        ))}
      </select>
    </div>
    <p className={cn(META_TEXT, MUTED)} id={`${id}-sentence`}>
      {ROLE_SENTENCE[value]}
    </p>
  </div>
);

const InviteForm = ({
  members,
  onCancel,
  onInvite,
}: {
  readonly members: readonly Member[];
  readonly onCancel: () => void;
  readonly onInvite: (email: string, role: WorkspaceRole) => void;
}) => {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<WorkspaceRole>("member");
  const [touched, setTouched] = useState(false);
  const id = useId();
  const error = emailError(email, members);
  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    setTouched(true);
    if (error === undefined) onInvite(email.trim(), role);
  };
  return (
    <form noValidate onSubmit={submit}>
      <DialogHeader>
        <DialogTitle>Invite someone</DialogTitle>
        <DialogDescription className={DIALOG_TEXT}>
          They get a link by email and join with the role you pick. You can
          change it later.
        </DialogDescription>
      </DialogHeader>
      <div className="my-4 space-y-4">
        <EmailField
          id={id}
          onChange={setEmail}
          value={email}
          {...(touched && error !== undefined ? { error } : {})}
        />
        <RoleField id={id} onChange={setRole} value={role} />
      </div>
      <DialogFooter>
        <ActionButton onClick={onCancel}>Cancel</ActionButton>
        <ActionButton primary submit>
          Send invite
        </ActionButton>
      </DialogFooter>
    </form>
  );
};

/** The invite as a dialog: an address and a role. The form resets each time it opens. */
export const InviteDialog = ({
  members,
  onInvite,
  onOpenChange,
  open,
}: {
  readonly members: readonly Member[];
  readonly onInvite: (email: string, role: WorkspaceRole) => void;
  readonly onOpenChange: (open: boolean) => void;
  readonly open: boolean;
}) => (
  <Dialog onOpenChange={onOpenChange} open={open}>
    <DialogContent className={DIALOG}>
      <InviteForm
        members={members}
        onCancel={() => {
          onOpenChange(false);
        }}
        onInvite={onInvite}
      />
    </DialogContent>
  </Dialog>
);
