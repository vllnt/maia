"use client";

import { createContext, type ReactNode, use } from "react";

import { changeSlot } from "../../../node-flow";

/** The terminal of a Session's working copy, as the Node holds it. */
export type TerminalShown = {
  readonly id: string;
  /** The Node's word for it: `running` takes input; in any other state the pane shows its output. */
  readonly state: string;
  /** The working copy (`workspace`) the terminal runs in. */
  readonly workspaceId: string;
};

/** What the Terminal pane shows of one Session. */
export type TerminalRead =
  | {
      /** The terminal's output so far, as plain text. */
      readonly output: string;
      readonly refresh: () => void;
      readonly status: "ready";
      readonly terminal: TerminalShown;
    }
  | { readonly status: "failed"; readonly text: string }
  /** The working copy holds no terminal yet. */
  | { readonly status: "loading" }
  | { readonly status: "none"; readonly workspaceId: string }
  /** The Node cannot run terminals on its platform. */
  | {
      readonly status: "unavailable";
      readonly terminalId: string;
      readonly text: string;
    };

/** One line the person asks to send to a terminal, and what to do once the Node took it. */
export type TerminalWrite = {
  readonly onDone?: () => void;
  readonly terminalId: string;
  readonly text: string;
};

/** A write to a terminal the pane asks for and the live shell carries out (`terminal.input.write`). */
export const terminalWrite = changeSlot<TerminalWrite>(
  "This page is not connected to a Node, so it cannot write to the terminal.",
);

/** Reads one Session's terminal; the live shell passes the one that asks the Node. */
type TerminalReader = (sessionId: string) => TerminalRead;

const ReaderContext = createContext<TerminalReader | undefined>(undefined);

const NO_NODE: TerminalRead = {
  status: "failed",
  text: "This page is not connected to a Node, so it cannot read the terminal.",
};
const useNoReader: TerminalReader = () => NO_NODE;

/** Gives the Terminal pane its read of the Node. */
export const TerminalReaderProvider = ({
  children,
  reader,
}: {
  readonly children: ReactNode;
  readonly reader?: TerminalReader;
}) => <ReaderContext value={reader}>{children}</ReaderContext>;

/** The nearest provider's read of one Session's terminal; outside the live shell, why there is none. */
export const useTerminalRead = (sessionId: string): TerminalRead =>
  (use(ReaderContext) ?? useNoReader)(sessionId);
