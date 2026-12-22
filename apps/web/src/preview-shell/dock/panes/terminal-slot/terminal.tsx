import { cn } from "@vllnt/ui";
import { Info } from "lucide-react";

import type { TerminalLine, TerminalView } from "../..";
import { DIVIDER, META_TEXT, MONO, PAD_X } from "../styles";

/** The id the focus-terminal shortcut moves focus to: the prompt. */
export const TERMINAL_ID = "dock-terminal";

const LINE_TONE: Readonly<Record<TerminalLine["kind"], string>> = {
  command: "text-[oklch(var(--shell-text-primary))]",
  error: "text-[oklch(var(--status-failed))]",
  output: "text-[oklch(var(--shell-text-secondary))]",
};

const Prompt = ({ cwd }: { readonly cwd: string }) => (
  <span className="shrink-0 select-none text-[oklch(var(--shell-text-muted))]">
    {cwd} ${" "}
  </span>
);

/**
 * A terminal to read, not type into: the view's scrollback and a prompt
 * that takes focus but no input.
 */
export const TerminalPane = ({ view }: { readonly view: TerminalView }) => (
  <div className="flex h-full min-h-0 flex-col">
    <p
      className={cn(
        META_TEXT,
        PAD_X,
        DIVIDER,
        "flex shrink-0 items-center gap-x-2 border-b py-1.5",
      )}
    >
      <Info
        aria-hidden="true"
        className="h-3.5 w-3.5 shrink-0"
        strokeWidth={1.5}
      />
      Read-only.
    </p>
    <div className={cn(MONO, PAD_X, "min-h-0 flex-1 overflow-auto py-2")}>
      <div aria-label="Terminal output" className="whitespace-pre" role="log">
        {view.lines.map((line) => (
          <div className={LINE_TONE[line.kind]} key={line.id}>
            {line.kind === "command" ? <Prompt cwd={view.cwd} /> : null}
            {line.text}
          </div>
        ))}
      </div>
      <label className="flex items-center text-[oklch(var(--shell-text-primary))]">
        <Prompt cwd={view.cwd} />
        <span className="sr-only">Terminal input, read-only</span>
        <input
          className="min-w-0 flex-1 bg-transparent caret-[oklch(var(--shell-text-primary))] outline-none focus-visible:ring-1 focus-visible:ring-[oklch(var(--shell-text-primary))]"
          id={TERMINAL_ID}
          readOnly
          spellCheck={false}
          type="text"
          value=""
        />
      </label>
    </div>
  </div>
);
