import { cn } from "@vllnt/ui";

/** A machine's state as a dot: green online, a hollow grey ring offline. Colour comes from the status tokens. */
export const MachineDot = ({
  className,
  online,
}: {
  readonly className?: string;
  readonly online: boolean;
}) => (
  <span
    aria-hidden="true"
    className={cn(
      "inline-block h-2 w-2 shrink-0 rounded-full",
      online
        ? "bg-[oklch(var(--status-done))]"
        : "border border-[oklch(var(--status-ring))]",
      className,
    )}
  />
);
