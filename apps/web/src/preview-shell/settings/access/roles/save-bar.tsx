import { cn } from "@vllnt/ui";

import { ActionButton, countText, META_TEXT, SECONDARY } from "../..";

/** What changed and has no save yet, and the two ways to settle it. */
export const SaveBar = ({
  count,
  onDiscard,
  onSave,
}: {
  readonly count: number;
  readonly onDiscard: () => void;
  readonly onSave: () => void;
}) => (
  <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
    <p className={cn(META_TEXT, SECONDARY)}>
      {count === 0
        ? "No unsaved changes."
        : `${countText(count, "change", "changes")} not saved yet.`}
    </p>
    <div className="flex gap-2">
      <ActionButton disabled={count === 0} onClick={onDiscard}>
        Discard
      </ActionButton>
      <ActionButton disabled={count === 0} onClick={onSave} primary>
        Save changes
      </ActionButton>
    </div>
  </div>
);
