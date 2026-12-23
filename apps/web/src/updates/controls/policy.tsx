"use client";

import { useId } from "react";

import {
  Alert,
  AlertDescription,
  SegmentedControl,
  SegmentedControlItem,
} from "@vllnt/ui";

import { useCommand } from "../../host";
import {
  changePolicy,
  POLICY_LABELS,
  POLICY_MEANINGS,
  policyChange,
  type PolicyDisplay,
  UPDATE_POLICIES,
} from "../../updater";
import { PlaceUnavailable, Section } from "../facts";

type Ready = Extract<PolicyDisplay, { kind: "ready" }>;

/** The notes under the control: what the policy does, an unreadable file, and a pause that wins over it. */
const Notes = ({
  display,
  id,
}: {
  readonly display: Ready;
  readonly id: string;
}) => (
  <div className="space-y-1" id={id}>
    <p className="text-muted-foreground">{POLICY_MEANINGS[display.value]}</p>
    {display.unreadableNote === undefined ? null : (
      <p data-testid="policy-unreadable">{display.unreadableNote}</p>
    )}
    {display.pauseNote === undefined ? null : (
      <p
        className="whitespace-pre-wrap break-words"
        data-testid="policy-paused"
      >
        {display.pauseNote}
      </p>
    )}
  </div>
);

/**
 * The update policy the Node returns, and the control that sets it. The
 * selected choice is the Node's value alone; a press hands the chosen word to
 * `onChoose`. While a change is in flight (`busy`) the control takes no press.
 * `failure` is the Node's words for a refused change.
 */
export const PolicyControl = ({
  busy,
  display,
  failure,
  onChoose,
}: {
  readonly busy: boolean;
  readonly display: PolicyDisplay;
  readonly failure?: string;
  readonly onChoose: (chosen: string) => void;
}) => {
  const notes = useId();
  if (display.kind === "unavailable")
    return (
      <Section title="Policy">
        <PlaceUnavailable {...display} />
      </Section>
    );
  return (
    <Section title="Policy">
      <SegmentedControl
        aria-busy={busy}
        aria-describedby={notes}
        aria-label="Update policy"
        disabled={busy}
        onValueChange={onChoose}
        size="sm"
        value={display.value}
      >
        {UPDATE_POLICIES.map((policy) => (
          <SegmentedControlItem key={policy} value={policy}>
            {POLICY_LABELS[policy]}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
      <Notes display={display} id={notes} />
      {failure === undefined ? null : (
        <Alert data-testid="policy-error" role="alert" variant="destructive">
          <AlertDescription className="whitespace-pre-wrap break-words">
            {failure}
          </AlertDescription>
        </Alert>
      )}
    </Section>
  );
};

/**
 * The policy control bound to the Node: a press sends
 * `node.update.policy.set` under the revision on screen, the control holds
 * still until the Node answers, and the page then reads the policy again. A
 * refusal, such as a policy that changed since the read, shows in the Node's
 * words while the read brings the newer value.
 */
export const Policy = ({
  display,
  onChanged,
}: {
  readonly display: PolicyDisplay;
  readonly onChanged: () => void;
}) => {
  const command = useCommand<unknown>();
  const busy = command.state.status === "running";
  return (
    <PolicyControl
      busy={busy}
      display={display}
      {...(command.state.status === "failed"
        ? { failure: command.state.text }
        : {})}
      onChoose={(chosen) => {
        const change = policyChange(display, chosen);
        if (change !== undefined && !busy)
          command.run(changePolicy(change, onChanged));
      }}
    />
  );
};
