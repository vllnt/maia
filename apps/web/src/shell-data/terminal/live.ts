"use client";

import { useMemo, useRef } from "react";

import { Effect } from "effect";

import { type Fault, FAULT_MESSAGES } from "../../connection";
import { type LiveSource, useFlow, useLiveSource } from "../../host";
import type { TerminalRead, TerminalWrite } from "../../preview-shell/dock";
import type { ChangeFlow } from "../../preview-shell/node-flow";
import type { Review } from "../../preview-shell/skills";

import {
  confirmWrite,
  makeTerminalCache,
  previewWrite,
  readSessionTerminal,
  type TerminalFound,
  type WritePreview,
  type WriteReceipt,
} from "./programs";

/** How often the shown terminal reads its new output, until the Node pushes it. */
const EVERY = "3 seconds";

/** The pane's words for what the Node holds. */
const readOf = (found: TerminalFound, refresh: () => void): TerminalRead => {
  if (found.kind === "none")
    return { status: "none", workspaceId: found.workspaceId };
  if (found.kind === "unavailable")
    return {
      status: "unavailable",
      terminalId: found.terminalId,
      text: `The Node cannot run terminals on this machine (${found.platform}).`,
    };
  const { id, state, workspaceId } = found.terminal;
  return {
    output: found.output,
    refresh,
    status: "ready",
    terminal: { id, state, workspaceId },
  };
};

/** The Terminal pane's read of the Node: the Session's terminal and its output, read again while it shows. */
export const useLiveTerminalRead = (sessionId: string): TerminalRead => {
  const source = useMemo((): LiveSource<TerminalFound, Fault> => {
    const cache = makeTerminalCache();
    return {
      every: EVERY,
      onDefect: "offline",
      read: readSessionTerminal(cache, sessionId),
    };
  }, [sessionId]);
  const { refresh, state } = useLiveSource(source);
  if (state.status === "ready") return readOf(state.value, refresh);
  if (state.status === "failed")
    return { status: "failed", text: FAULT_MESSAGES[state.fault] };
  return { status: "loading" };
};

/** The confirmation of one line: it names the line and the terminal, and stays off unless the terminal runs. */
export const writeReview = ({ request, terminal }: WritePreview): Review => ({
  ...(terminal.state === "running"
    ? {}
    : { blocked: `The terminal is ${terminal.state}, so it takes no input.` }),
  confirm: "Send",
  description: `Sends “${request.text}” and Enter to terminal ${terminal.id}. It runs in the Session's working copy as you, and cannot be taken back.`,
  title: "Send to the terminal",
});

export const writeReceiptText = ({
  acceptedBytes,
  receiptId,
}: WriteReceipt): string =>
  `The terminal took ${String(acceptedBytes)} bytes. Receipt ${receiptId}.`;

/**
 * One line to a terminal through the Node: a read of the terminal as it
 * stands, the person's confirmation, then the write and its receipt.
 * `onDone` (the pane's) clears the prompt and reads the output again.
 */
export const useLiveTerminalWrite = (): ChangeFlow<TerminalWrite> => {
  const request = useRef<TerminalWrite | undefined>(undefined);
  const flow = useFlow({
    confirm: confirmWrite,
    onDone: () => {
      request.current?.onDone?.();
    },
    preview: () =>
      request.current === undefined
        ? Effect.fail({ text: "Nothing to send yet." })
        : previewWrite(request.current),
    receipt: writeReceiptText,
    review: writeReview,
  });
  return {
    ...flow,
    ask: (next) => {
      request.current = next;
      flow.onAsk();
    },
  };
};
