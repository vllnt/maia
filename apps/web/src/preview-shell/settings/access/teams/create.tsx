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

import {
  ActionButton,
  DIALOG,
  DIALOG_TEXT,
  INPUT,
  META_TEXT,
  ROW_TEXT,
  SECONDARY,
} from "../..";

import { teamNameError } from "./view";

import type { Team } from "..";

const CreateForm = ({
  onCancel,
  onCreate,
  teams,
}: {
  readonly onCancel: () => void;
  readonly onCreate: (name: string) => void;
  readonly teams: readonly Team[];
}) => {
  const [name, setName] = useState("");
  const [touched, setTouched] = useState(false);
  const id = useId();
  const error = teamNameError(name, teams);
  const shown = touched ? error : undefined;
  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    setTouched(true);
    if (error === undefined) onCreate(name.trim());
  };
  return (
    <form noValidate onSubmit={submit}>
      <DialogHeader>
        <DialogTitle>Create a team</DialogTitle>
        <DialogDescription className={DIALOG_TEXT}>
          A team groups people and Agents so a Project can name them at once.
        </DialogDescription>
      </DialogHeader>
      <div className="my-4 space-y-1.5">
        <Label className={cn(ROW_TEXT, SECONDARY)} htmlFor={id}>
          Name
        </Label>
        <Input
          aria-describedby={shown === undefined ? undefined : `${id}-error`}
          aria-invalid={shown !== undefined}
          autoComplete="off"
          className={INPUT}
          id={id}
          onChange={(event) => {
            setName(event.target.value);
          }}
          value={name}
        />
        {shown === undefined ? null : (
          <p
            className={cn(META_TEXT, "text-[oklch(var(--status-failed))]")}
            id={`${id}-error`}
            role="alert"
          >
            {shown}
          </p>
        )}
      </div>
      <DialogFooter>
        <ActionButton onClick={onCancel}>Cancel</ActionButton>
        <ActionButton primary submit>
          Create team
        </ActionButton>
      </DialogFooter>
    </form>
  );
};

/** The create-a-team dialog: a name. The form resets each time it opens. */
export const CreateTeamDialog = ({
  onCreate,
  onOpenChange,
  open,
  teams,
}: {
  readonly onCreate: (name: string) => void;
  readonly onOpenChange: (open: boolean) => void;
  readonly open: boolean;
  readonly teams: readonly Team[];
}) => (
  <Dialog onOpenChange={onOpenChange} open={open}>
    <DialogContent className={DIALOG}>
      <CreateForm
        onCancel={() => {
          onOpenChange(false);
        }}
        onCreate={onCreate}
        teams={teams}
      />
    </DialogContent>
  </Dialog>
);
