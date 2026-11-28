import { cn } from "@vllnt/ui";
import { Circle, Diamond, Hexagon, type LucideIcon } from "lucide-react";

import type { ExecutorKind } from "../..";

/** Maia's own mark per executor: plain shapes, never a vendor logo. */
const EXECUTOR_MARKS: Readonly<Record<ExecutorKind, LucideIcon>> = {
  alpha: Hexagon,
  beta: Diamond,
  gamma: Circle,
};

/** The neutral glyph of an executor; the caller sizes it with `className`. */
export const ExecutorMark = ({
  className,
  kind,
}: {
  readonly className?: string;
  readonly kind: ExecutorKind;
}) => {
  const Mark = EXECUTOR_MARKS[kind];
  return (
    <Mark
      aria-hidden="true"
      className={cn(
        "shrink-0 text-[oklch(var(--shell-text-secondary))]",
        className,
      )}
      strokeWidth={1.5}
    />
  );
};
