"use client";

import { Alert, AlertDescription, Button, Spinner } from "@vllnt/ui";

import {
  type RecordedNode,
  type RollbackFlow,
  useRollback,
} from "../../updater";
import { Section } from "../facts";

import { PauseControls } from "./pause-controls";
import { RollbackDialog } from "./rollback-dialog";

/** What follows a rollback the person asked for: the receipt, or the Node's words for a refusal. */
const RollbackNotice = ({
  flow,
  onDismiss,
}: {
  readonly flow: RollbackFlow;
  readonly onDismiss: () => void;
}) => {
  if (flow.step === "requested") {
    const { from, node, receiptId, replayed } = flow.receipt;
    return (
      <Alert data-testid="rollback-receipt" role="status">
        <AlertDescription className="space-y-2">
          <span className="block">
            Rollback of {node} from {from} requested
            {replayed ? " (the Node had it already)" : ""}. Receipt {receiptId}.
          </span>
          <Button onClick={onDismiss} size="sm" type="button" variant="ghost">
            Dismiss
          </Button>
        </AlertDescription>
      </Alert>
    );
  }
  if (flow.step === "failed")
    return (
      <Alert data-testid="rollback-error" role="alert" variant="destructive">
        <AlertDescription className="space-y-2">
          <span className="block whitespace-pre-wrap break-words">
            {flow.text}
          </span>
          <Button onClick={onDismiss} size="sm" type="button" variant="ghost">
            Dismiss
          </Button>
        </AlertDescription>
      </Alert>
    );
  return null;
};

/** The rollback of one Node: the press that asks for the preview, the confirmation dialog, and its outcome. */
const RollbackControl = ({
  node,
  onChanged,
}: {
  readonly node: string;
  readonly onChanged: () => void;
}) => {
  const { ask, cancel, confirm, flow } = useRollback(node, onChanged);
  return (
    <div className="space-y-2">
      <Button
        disabled={flow.step === "previewing" || flow.step === "confirming"}
        onClick={ask}
        size="sm"
        type="button"
        variant="outline"
      >
        {flow.step === "previewing" ? (
          <>
            <Spinner size="sm" />
            Asking the Node…
          </>
        ) : (
          "Roll back…"
        )}
      </Button>
      <RollbackDialog flow={flow} onCancel={cancel} onConfirm={confirm} />
      <RollbackNotice flow={flow} onDismiss={cancel} />
    </div>
  );
};

/**
 * The commands of one recorded Node: Pause or Resume, which hold or free the
 * updater as a whole, and Rollback, which previews first and waits for a
 * confirmation. `onChanged` reads the updater's state again after the Node
 * took a command.
 */
export const Actions = ({
  node,
  onChanged,
}: {
  readonly node: RecordedNode;
  readonly onChanged: () => void;
}) => (
  <Section title="Actions">
    <div className="space-y-3">
      <PauseControls onChanged={onChanged} paused={node.paused} />
      <RollbackControl node={node.name} onChanged={onChanged} />
    </div>
  </Section>
);

/** The commands when the updater lists no Node: the pause applies, and a rollback has no target. */
export const PauseActions = ({
  onChanged,
  paused,
}: {
  readonly onChanged: () => void;
  readonly paused: boolean;
}) => (
  <Section title="Actions">
    <PauseControls onChanged={onChanged} paused={paused} />
  </Section>
);
