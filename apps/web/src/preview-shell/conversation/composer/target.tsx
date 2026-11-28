import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@vllnt/ui";
import { ChevronDown } from "lucide-react";

export type TargetOption = {
  readonly id: string;
  readonly label: string;
};

export type TargetChipProps = {
  /** Who the message goes to now, such as "Pantry manager". */
  readonly label: string;
  /** Called with the id of the option the person picks. */
  readonly onChange?: (id: string) => void;
  /** Who else the message could go to. Fewer than two options leave the chip as plain text. */
  readonly options?: readonly TargetOption[];
  /** The id of the option that matches `label`. */
  readonly selected?: string;
};

/**
 * The "addressed to" chip of a new chat. It reads as text, and becomes a menu
 * of the other Projects when the caller offers them and can switch.
 */
export const TargetChip = ({
  label,
  onChange,
  options = [],
  selected,
}: TargetChipProps) => {
  if (onChange === undefined || options.length < 2) return label;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          aria-label={`${label}. Change the Project`}
          className="inline-flex items-center gap-x-1 rounded-md px-1 outline-none hover:bg-[oklch(var(--shell-row-hover))] focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))] data-[state=open]:bg-[oklch(var(--shell-row-hover))]"
          type="button"
        >
          {label}
          <ChevronDown
            aria-hidden="true"
            className="h-3 w-3 text-[oklch(var(--shell-text-muted))]"
            strokeWidth={1.5}
          />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56" side="top">
        {options.map((option) => (
          <DropdownMenuCheckboxItem
            checked={option.id === selected}
            key={option.id}
            onSelect={() => {
              onChange(option.id);
            }}
          >
            {option.label}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
