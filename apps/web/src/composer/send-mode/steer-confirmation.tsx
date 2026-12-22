import { Button } from "@vllnt/ui";

import { STEER_PATH_WARNING, type SteerPreview } from "../commands";

/** The panel that asks for the second step of a steer: what it does, in the Node's own terms. */
export const SteerConfirmation = ({
  busy,
  onCancel,
  onConfirm,
  path,
}: {
  readonly busy: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
  /** The path the Node's preview chose: what a confirmation does. */
  readonly path: SteerPreview["path"];
}) => (
  <div
    aria-label="Confirm steer"
    className="space-y-2 rounded-md border border-border p-2"
    role="group"
  >
    <p>{STEER_PATH_WARNING[path]}</p>
    <div className="flex gap-2">
      <Button
        disabled={busy}
        onClick={onConfirm}
        size="sm"
        type="button"
        variant="outline"
      >
        Confirm steer
      </Button>
      <Button
        disabled={busy}
        onClick={onCancel}
        size="sm"
        type="button"
        variant="ghost"
      >
        Cancel
      </Button>
    </div>
  </div>
);
