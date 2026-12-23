import { Badge } from "@vllnt/ui";

import { displayState, type UpdaterRecord } from "../../updater";

import { Section } from "./section";

/**
 * What the updater says about the Node, as the one state `displayState`
 * picks, with the Node's own words under it (an open repair's text, a
 * pause's reason, the reason a state is unknown).
 */
export const State = ({ record }: { readonly record: UpdaterRecord }) => {
  const { detail, kind, label, pauseNote, tone } = displayState(record);
  return (
    <Section title="State">
      <div data-kind={kind} data-testid="update-state">
        <Badge dot size="sm" tone={tone} variant="outline">
          {label}
        </Badge>
      </div>
      {detail === undefined ? null : (
        <p className="whitespace-pre-wrap break-words text-muted-foreground">
          {detail}
        </p>
      )}
      {pauseNote === undefined ? null : (
        <p className="whitespace-pre-wrap break-words text-muted-foreground">
          {pauseNote}
        </p>
      )}
    </Section>
  );
};
