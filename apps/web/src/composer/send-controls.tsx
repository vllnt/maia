import { Button, SegmentedControl, SegmentedControlItem } from "@vllnt/ui";

import { SEND_LABELS, type SendMode } from "./send-mode";

/** The two ways a message reaches a running turn, as the quiet toggle offers them. */
const MODES: readonly { readonly label: string; readonly mode: SendMode }[] = [
  { label: "Queue", mode: "queue" },
  { label: "Steer", mode: "steer" },
];

/**
 * The right end of the line under the field: the quiet Queue and Steer
 * toggle, shown while a turn runs, and the bordered Send button.
 */
export const SendControls = ({
  blocked,
  mode,
  onMode,
  onSubmit,
  running,
}: {
  /** True when a press of Send would do nothing. */
  readonly blocked: boolean;
  readonly mode: SendMode;
  readonly onMode: (mode: SendMode) => void;
  readonly onSubmit: () => void;
  readonly running: boolean;
}) => (
  <div className="flex shrink-0 items-center gap-2">
    {running ? (
      <SegmentedControl
        aria-label="How a message reaches the running turn"
        onValueChange={(value) => {
          if (value === "queue" || value === "steer") onMode(value);
        }}
        size="sm"
        value={mode}
      >
        {MODES.map(({ label, mode: value }) => (
          <SegmentedControlItem key={value} value={value}>
            {label}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
    ) : null}
    <Button
      disabled={blocked}
      onClick={onSubmit}
      size="sm"
      type="button"
      variant="outline"
    >
      {SEND_LABELS[mode]}
    </Button>
  </div>
);
