import { cn } from "@vllnt/ui";

import { FOCUS, TAB } from "..";

export type Segment = { readonly label: string; readonly value: string };

/** Exclusive choices in a row, such as a range or Cost and Activity; the page owns the value. */
export const Segmented = ({
  label,
  onChange,
  options,
  value,
}: {
  readonly label: string;
  readonly onChange: (value: string) => void;
  readonly options: readonly Segment[];
  readonly value: string;
}) => (
  <div
    aria-label={label}
    className="inline-flex gap-0.5 rounded-[var(--shell-rail-row-radius)] border border-[oklch(var(--shell-divider))] p-0.5"
    role="group"
  >
    {options.map((option) => (
      <button
        aria-pressed={option.value === value}
        className={cn(TAB, FOCUS)}
        data-state={option.value === value ? "active" : "inactive"}
        key={option.value}
        onClick={() => {
          onChange(option.value);
        }}
        type="button"
      >
        {option.label}
      </button>
    ))}
  </div>
);
