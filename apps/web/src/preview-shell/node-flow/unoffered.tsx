import { cn } from "@vllnt/ui";

import { META_TEXT, MUTED } from "../settings";

/**
 * A control the browser cannot carry out yet, as plain text: what the
 * Node lacks for it and the CLI line that does it today. Never a control
 * that looks like it worked.
 */
export const CliOnly = ({
  className,
  command,
  missing,
}: {
  readonly className?: string;
  /** The `maia …` line that does it today. */
  readonly command: string;
  /** Why the page cannot: the operation it lacks, in one sentence. */
  readonly missing: string;
}) => (
  <p className={cn(META_TEXT, MUTED, "[overflow-wrap:anywhere]", className)}>
    {missing} Use the CLI: <code className="code-pill">{command}</code>
  </p>
);
