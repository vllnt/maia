"use client";

import { useState } from "react";

import { Switch } from "@vllnt/ui";

import { rememberText } from "./remember-view";

import { ActionRow, SWITCH } from "..";

const TITLE = "Keep me signed in on this device";

/**
 * The switch that keeps the sign-in beyond the tab. The page owns the choice
 * for now and reports it; the app's own handler writes it to the browser's
 * storage (`setRemembered` in the connection module).
 */
export const RememberRow = ({
  days,
  initial,
  onChange,
}: {
  readonly days?: number;
  readonly initial: boolean;
  readonly onChange: (on: boolean) => void;
}) => {
  const [on, setOn] = useState(initial);
  return (
    <ActionRow detail={rememberText(on, days)} title={TITLE}>
      <Switch
        aria-label={TITLE}
        checked={on}
        className={SWITCH}
        onCheckedChange={(next) => {
          setOn(next);
          onChange(next);
        }}
      />
    </ActionRow>
  );
};
