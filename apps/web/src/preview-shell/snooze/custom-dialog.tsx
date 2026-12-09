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

import { useShellNow } from "../frame";
import {
  ActionButton,
  DIALOG,
  DIALOG_TEXT,
  INPUT,
  META_TEXT,
  ROW_TEXT,
  TONE_TEXT,
} from "../settings";

import { customStartOf, customUntilOf } from "./choices";
import { useSessionSnooze } from "./use-snooze";

type CustomSnoozeProps = {
  /** The Node's last read (ISO): the field starts an hour after it and takes no earlier time. */
  readonly now: string;
  readonly onSnooze: (until: string) => void;
  readonly title: string;
};

const CustomForm = ({
  now,
  onCancel,
  onSnooze,
  title,
}: CustomSnoozeProps & { readonly onCancel: () => void }) => {
  const [value, setValue] = useState(() => customStartOf(now));
  const [touched, setTouched] = useState(false);
  const id = useId();
  const until = customUntilOf(value, now);
  const invalid = touched && until === undefined;
  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    setTouched(true);
    if (until !== undefined) onSnooze(until);
  };
  return (
    <form noValidate onSubmit={submit}>
      <DialogHeader>
        <DialogTitle>Snooze until</DialogTitle>
        <DialogDescription className={DIALOG_TEXT}>
          “{title}” leaves your list until then, or until it needs you.
        </DialogDescription>
      </DialogHeader>
      <div className="my-4 space-y-1.5">
        <Label className={ROW_TEXT} htmlFor={id}>
          Time
        </Label>
        <Input
          aria-describedby={invalid ? `${id}-error` : undefined}
          aria-invalid={invalid}
          className={INPUT}
          id={id}
          onChange={(event) => {
            setValue(event.target.value);
          }}
          type="datetime-local"
          value={value}
        />
        {invalid ? (
          <p
            className={cn(META_TEXT, TONE_TEXT.broken)}
            id={`${id}-error`}
            role="alert"
          >
            Pick a time that has not passed.
          </p>
        ) : null}
      </div>
      <DialogFooter>
        <ActionButton onClick={onCancel}>Cancel</ActionButton>
        <ActionButton primary submit>
          Snooze
        </ActionButton>
      </DialogFooter>
    </form>
  );
};

/** The custom snooze time as a dialog: one date and time field; the form resets each time it opens. */
export const CustomSnoozeDialog = ({
  onOpenChange,
  open,
  ...form
}: CustomSnoozeProps & {
  readonly onOpenChange: (open: boolean) => void;
  readonly open: boolean;
}) => (
  <Dialog onOpenChange={onOpenChange} open={open}>
    <DialogContent className={DIALOG}>
      <CustomForm
        {...form}
        onCancel={() => {
          onOpenChange(false);
        }}
      />
    </DialogContent>
  </Dialog>
);

/**
 * A Session's custom snooze: the dialog to render, and the press that opens
 * it. The time it takes snoozes the Session at once; no dialog where the
 * source cannot snooze.
 */
export const useCustomSnooze = (session: {
  readonly id: string;
  readonly title: string;
}) => {
  const snooze = useSessionSnooze();
  const now = useShellNow();
  const [open, setOpen] = useState(false);
  return {
    dialog:
      snooze === undefined ? null : (
        <CustomSnoozeDialog
          now={now}
          onOpenChange={setOpen}
          onSnooze={(until) => {
            setOpen(false);
            snooze.snooze(session, until);
          }}
          open={open}
          title={session.title}
        />
      ),
    open: () => {
      setOpen(true);
    },
  };
};
