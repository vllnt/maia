import { useId } from "react";

import { SegmentedControl, SegmentedControlItem } from "@vllnt/ui";

import { Section } from "./section";

/** What the Policy part says until the Node can read and set the policy. */
export const POLICY_NOTE = "Update policy arrives in a later version.";

const CHOICES = ["Automatic", "Notify", "Manual"] as const;

/**
 * The room for `node.update.policy.get` and `.set`. The three choices show
 * as an `aria-disabled` control with none selected: the page never shows a
 * value the Node did not return, and a press changes nothing.
 */
export const Policy = () => {
  const note = useId();
  return (
    <Section title="Policy">
      <SegmentedControl
        aria-describedby={note}
        aria-disabled="true"
        aria-label="Update policy"
        className="cursor-not-allowed"
        size="sm"
        value=""
      >
        {CHOICES.map((choice) => (
          <SegmentedControlItem
            aria-disabled="true"
            className="text-muted-foreground"
            key={choice}
            value={choice.toLowerCase()}
          >
            {choice}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
      <p className="text-muted-foreground" id={note}>
        {POLICY_NOTE}
      </p>
    </Section>
  );
};
