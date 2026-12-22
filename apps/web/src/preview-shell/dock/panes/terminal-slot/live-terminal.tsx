"use client";

import { useState } from "react";

import { cn } from "@vllnt/ui";

import { CliOnly, FlowDialog, FlowOutcome } from "../../../node-flow";
import { DIVIDER, META_TEXT, MONO, PAD_X } from "../styles";

import { TERMINAL_ID } from "./terminal";
import {
  type TerminalShown,
  terminalWrite,
  useTerminalRead,
} from "./terminal-slot";

const NOTE = cn(META_TEXT, PAD_X, "pt-3");

/** The CLI line that lists a working copy's terminals, for a pane the browser cannot fill. */
const LIST_LINE = "maia terminal list --workspace <workspace-id>";

const Prompt = () => (
  <span className="shrink-0 select-none text-[oklch(var(--shell-text-muted))]">
    ${" "}
  </span>
);

/**
 * The prompt of a running terminal: Enter asks to send the line, the dialog
 * names the exact line and terminal, and the line goes out once the
 * person confirms (`terminal.input.write`). The Node's receipt or refusal shows
 * under it; a refusal names the CLI line that writes the same input.
 */
const TerminalInput = ({
  refresh,
  terminal,
}: {
  readonly refresh: () => void;
  readonly terminal: TerminalShown;
}) => {
  const flow = terminalWrite.useChange();
  const [text, setText] = useState("");
  const [sent, setSent] = useState("");
  const running = terminal.state === "running";
  const busy =
    flow.state.step === "previewing" || flow.state.step === "confirming";
  return (
    <div className={cn(PAD_X, DIVIDER, "shrink-0 border-t py-1.5")}>
      <form
        className="flex items-center text-[oklch(var(--shell-text-primary))]"
        onSubmit={(event) => {
          event.preventDefault();
          if (text === "" || busy) return;
          setSent(text);
          flow.ask({
            onDone: () => {
              setText("");
              refresh();
            },
            terminalId: terminal.id,
            text,
          });
        }}
      >
        <Prompt />
        <label className="sr-only" htmlFor={TERMINAL_ID}>
          {running
            ? "Terminal input: Enter asks to send the line"
            : "Terminal input, off while the terminal does not run"}
        </label>
        <input
          className={cn(
            MONO,
            "min-w-0 flex-1 bg-transparent caret-[oklch(var(--shell-text-primary))] outline-none focus-visible:ring-1 focus-visible:ring-[oklch(var(--shell-text-primary))]",
          )}
          disabled={!running || busy}
          id={TERMINAL_ID}
          onChange={(event) => {
            setText(event.target.value);
          }}
          spellCheck={false}
          type="text"
          value={text}
        />
      </form>
      {running ? null : (
        <p className={cn(META_TEXT, "pt-1")}>
          The terminal is {terminal.state}, so it takes no input.
        </p>
      )}
      <FlowOutcome className="pt-1" state={flow.state} />
      {flow.state.step === "failed" ? (
        <CliOnly
          className="pt-1"
          command={`maia terminal input write ${terminal.id} --text ${JSON.stringify(sent)}`}
          missing="The browser could not send it."
        />
      ) : null}
      <FlowDialog controls={flow} label="Send to the terminal" />
    </div>
  );
};

/**
 * The Terminal pane on a live page: the output of the terminal in the
 * Session's working copy (`terminal.list`, `terminal.read`) and a prompt
 * that sends a confirmed line to it. Without a terminal it names the CLI
 * line that makes one.
 */
export const LiveTerminalPane = ({
  sessionId,
}: {
  readonly sessionId?: string;
}) =>
  sessionId === undefined ? (
    <p className={NOTE}>Open a Session to use its terminal.</p>
  ) : (
    <SessionTerminal sessionId={sessionId} />
  );

const SessionTerminal = ({ sessionId }: { readonly sessionId: string }) => {
  const read = useTerminalRead(sessionId);
  switch (read.status) {
    case "loading":
      return <p className={NOTE}>Reading the terminal…</p>;

    case "failed":
      return (
        <CliOnly className={NOTE} command={LIST_LINE} missing={read.text} />
      );

    case "none":
      return (
        <CliOnly
          className={NOTE}
          command={`maia terminal create --workspace ${read.workspaceId} --interactive --columns 120 --rows 32`}
          missing="This Session's working copy has no terminal yet."
        />
      );

    case "unavailable":
      return <p className={NOTE}>{read.text}</p>;

    case "ready":
      return (
        <div className="flex h-full min-h-0 flex-col">
          <div className={cn(MONO, PAD_X, "min-h-0 flex-1 overflow-auto py-2")}>
            <pre
              aria-label="Terminal output"
              className="whitespace-pre-wrap text-[oklch(var(--shell-text-secondary))] [overflow-wrap:anywhere]"
              role="log"
            >
              {read.output === "" ? "No output yet." : read.output}
            </pre>
          </div>
          <TerminalInput refresh={read.refresh} terminal={read.terminal} />
        </div>
      );
  }
};
