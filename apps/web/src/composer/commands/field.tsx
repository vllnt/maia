import { Textarea } from "@vllnt/ui";
import { Plus } from "lucide-react";
import type { KeyboardEvent } from "react";

import { DisabledIconButton } from "../../rows";

/**
 * The dashed container of the composer: a disabled attach button and the
 * message field. Ctrl or Cmd with Enter sends.
 */
export const Field = ({
  disabled,
  onChange,
  onSubmit,
  placeholder,
  value,
}: {
  readonly disabled: boolean;
  readonly onChange: (text: string) => void;
  readonly onSubmit: () => void;
  readonly placeholder: string;
  readonly value: string;
}) => (
  <div className="flex items-start gap-1 rounded-md border border-dashed border-composer p-1">
    <DisabledIconButton label="Attach">
      <Plus aria-hidden="true" className="size-4" />
    </DisabledIconButton>
    <Textarea
      aria-label="Message"
      className="min-h-12 flex-1 resize-none rounded-none border-0 bg-transparent p-1 font-mono text-xs shadow-none focus-visible:ring-0 focus-visible:ring-offset-0"
      disabled={disabled}
      onChange={(event) => {
        onChange(event.target.value);
      }}
      onKeyDown={(event: KeyboardEvent<HTMLTextAreaElement>) => {
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          onSubmit();
        }
      }}
      placeholder={placeholder}
      value={value}
    />
  </div>
);
