"use client";

import { useState } from "react";

import { Alert, AlertDescription, Button, Input } from "@vllnt/ui";

import { useCommand } from "../../host";
import { pauseUpdates, resumeUpdates } from "../../updater";

/** The longest reason the Node keeps for a pause, in characters. */
const REASON_LIMIT = 256;

/**
 * Pause and Resume, which act on the updater as a whole: a pause stops the
 * next update from starting until a resume, and keeps its reason beside it.
 * While updates run, the form offers a pause with an optional reason; during
 * a pause it offers the resume. `onChanged` runs after the Node took the
 * command, so the page reads the state again at once.
 */
export const PauseControls = ({
  onChanged,
  paused,
}: {
  readonly onChanged: () => void;
  readonly paused: boolean;
}) => {
  const [reason, setReason] = useState("");
  const command = useCommand<unknown>();
  const busy = command.state.status === "running";
  return (
    <div className="space-y-2">
      {paused ? (
        <Button
          disabled={busy}
          onClick={() => {
            command.run(resumeUpdates(), onChanged);
          }}
          size="sm"
          type="button"
          variant="outline"
        >
          Resume updates
        </Button>
      ) : (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            command.run(pauseUpdates(reason), () => {
              setReason("");
              onChanged();
            });
          }}
        >
          <Input
            aria-label="Pause reason"
            className="h-7 min-w-0 flex-1 font-mono text-xs"
            maxLength={REASON_LIMIT}
            onChange={(event) => {
              setReason(event.target.value);
            }}
            placeholder="Reason (optional)"
            value={reason}
          />
          <Button disabled={busy} size="sm" type="submit" variant="outline">
            Pause updates
          </Button>
        </form>
      )}
      {command.state.status === "failed" ? (
        <Alert role="alert" variant="destructive">
          <AlertDescription>{command.state.text}</AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
};
