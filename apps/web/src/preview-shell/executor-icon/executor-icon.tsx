import { EXECUTOR_IDS } from "@maiaos/protocol/executor";
import { cn } from "@vllnt/ui";
import { SquareTerminal } from "lucide-react";

import { MaiaMark } from "../maia-mark";

import { logoOf, nameOf } from "./logos";

export type ExecutorIconProps = {
  readonly className?: string;
  /** True when text beside the icon names the executor already: the icon is then hidden from screen readers. */
  readonly decorative?: boolean;
  /** The protocol executor id (`EXECUTOR_IDS`). */
  readonly executorId: string;
  /** The side in px; 16 by default. */
  readonly size?: number;
};

const DEFAULT_SIZE = 16;

/**
 * The official mark of a vendor CLI executor, drawn inline: no image file and
 * no dependency. Maia Agent draws the Maia mark. An executor without a mark, or an id the shell does not
 * know, gets a neutral terminal glyph. The icon announces the executor's name
 * unless `decorative` hides it.
 */
export const ExecutorIcon = ({
  className,
  decorative = false,
  executorId,
  size = DEFAULT_SIZE,
}: ExecutorIconProps) => {
  if (executorId === EXECUTOR_IDS.maiaAgent)
    return (
      <MaiaMark
        className={cn(
          "shrink-0 text-[oklch(var(--shell-text-primary))]",
          className,
        )}
        {...(decorative ? {} : { label: nameOf(executorId) })}
        size={size}
      />
    );
  const logo = logoOf(executorId);
  const announce = decorative
    ? { "aria-hidden": true as const }
    : { "aria-label": nameOf(executorId), role: "img" };
  if (logo === undefined)
    return (
      <SquareTerminal
        {...announce}
        className={cn(
          "shrink-0 text-[oklch(var(--shell-text-secondary))]",
          className,
        )}
        size={size}
        strokeWidth={1.5}
      />
    );
  return (
    <svg
      {...announce}
      className={cn(
        "shrink-0 text-[oklch(var(--shell-text-primary))]",
        className,
      )}
      fill={logo.color ?? "currentColor"}
      height={size}
      viewBox="0 0 24 24"
      width={size}
      xmlns="http://www.w3.org/2000/svg"
    >
      <path d={logo.path} fillRule="evenodd" />
    </svg>
  );
};
