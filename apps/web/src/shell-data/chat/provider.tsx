"use client";

import {
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";

import { Effect } from "effect";

import type { Fault } from "../../connection";
import {
  countedOf,
  HostProvider,
  type LiveSource,
  shownAgain,
  useLiveSource,
  whenShown,
} from "../../host";
import {
  type ChatTools,
  ChatToolsProvider,
  type PlacementRefusal,
} from "../../preview-shell/chat-tools";
import {
  type GoalDraft,
  SessionChipsProvider,
} from "../../preview-shell/conversation";
import { ShellSlot } from "../../slots";
import { makeReadingSessions } from "../review";
import { useSessionCommands } from "../session-commands";

import { useFork } from "./fork";
import { readChangedFiles, readPlacementRefusals } from "./programs";

type Files = ReadonlyMap<string, readonly string[]>;

/** The chips over a Session's composer that read the Node: its goal, opened on a `/goal` draft. */
/** The composer's chips of a Session: the features the `composer.chip` slot holds. */
const chipsOf = (sessionId: string, draft?: GoalDraft) => (
  <ShellSlot
    id="composer.chip"
    props={{ ...(draft === undefined ? {} : { draft }), sessionId }}
  />
);

/** How often a shown Session's changed files read again. */
const EVERY = "10 seconds";
const NO_FILES: Effect.Effect<Files> = Effect.succeed(new Map());

/** The changed files of the Sessions some chat shows, side by side, every ten seconds while any shows. */
const useFiles = () => {
  const [counts, setCounts] = useState<ReadonlyMap<string, number>>(
    () => new Map(),
  );
  const watchFiles = useCallback((sessionId: string) => {
    setCounts((current) => countedOf(current, [sessionId], 1));
    return () => {
      setCounts((current) => countedOf(current, [sessionId], -1));
    };
  }, []);
  const key = [...counts.keys()].toSorted().join("\n");
  const reading = useMemo(() => makeReadingSessions(), []);
  const source = useMemo((): LiveSource<Files, Fault> => {
    const ids = key === "" ? [] : key.split("\n");
    return ids.length === 0
      ? { onDefect: "offline", read: NO_FILES }
      : {
          every: EVERY,
          onDefect: "offline",
          read: readChangedFiles(ids, reading),
        };
  }, [key, reading]);
  const followed = useLiveSource(source);
  const files =
    followed.state.status === "ready" ? followed.state.value : NO_FILE_MAP;
  return { files, watchFiles };
};

const NO_FILE_MAP: Files = new Map();

type Refusals = ReadonlyMap<string, PlacementRefusal>;

/** How often a draft's placement reads again while it shows. */
const PLACEMENT_EVERY = "30 seconds";
const NO_REFUSALS: Refusals = new Map();

/**
 * Whether the Node has room for a new Session of each executor some draft
 * shows: read at once, every 30 seconds while the page shows, at once when
 * it shows again, and on Try again.
 */
const usePlacements = () => {
  const [counts, setCounts] = useState<ReadonlyMap<string, number>>(
    () => new Map(),
  );
  const watchPlacement = useCallback((executors: readonly string[]) => {
    setCounts((current) => countedOf(current, executors, 1));
    return () => {
      setCounts((current) => countedOf(current, executors, -1));
    };
  }, []);
  const key = [...counts.keys()].toSorted().join("\n");
  const source = useMemo((): LiveSource<Refusals, Fault> => {
    const executors = key === "" ? [] : key.split("\n");
    return executors.length === 0
      ? { onDefect: "offline", read: Effect.succeed(NO_REFUSALS) }
      : {
          every: PLACEMENT_EVERY,
          onDefect: "offline",
          read: Effect.andThen(whenShown, readPlacementRefusals(executors)),
          wake: shownAgain,
        };
  }, [key]);
  const followed = useLiveSource(source);
  const refusals =
    followed.state.status === "ready" ? followed.state.value : NO_REFUSALS;
  return { checkPlacementAgain: followed.refresh, refusals, watchPlacement };
};

/** Builds the chat's tools in the page's runtime and hands them up; it renders nothing. */
const ToolsSource = memo(function ToolsSource({
  onTools,
}: {
  readonly onTools: (tools: ChatTools) => void;
}) {
  const { files, watchFiles } = useFiles();
  const commands = useSessionCommands();
  const { checkPlacementAgain, refusals, watchPlacement } = usePlacements();
  const flow = useFork();
  const { askAgain, cancelFork, confirmFork: confirm, fork } = flow;
  const { startFork, startSwitch } = flow;
  const tools = useMemo(
    (): ChatTools => ({
      askAgain,
      cancelFork,
      checkPlacementAgain,
      commands,
      confirmFork: confirm,
      files,
      fork,
      refusals,
      startFork,
      startSwitch,
      watchFiles,
      watchPlacement,
    }),
    [
      askAgain,
      cancelFork,
      checkPlacementAgain,
      commands,
      confirm,
      files,
      fork,
      refusals,
      startFork,
      startSwitch,
      watchFiles,
      watchPlacement,
    ],
  );
  useEffect(() => {
    onTools(tools);
  }, [onTools, tools]);
  return null;
});

/**
 * The chat's Node tools on the signed-in Node: a shown Session's changed
 * files (`session.diff`) for file links, its executor's commands
 * (`session.command.list`, then `.preview` and `.confirm`), and forking at a turn or the
 * newest one (`session.fork.preview`, then `session.fork.confirm` with its receipt).
 * The shell's tree sits beside the page's connection, as with the live
 * shell, so connecting after hydration never mounts the shell again.
 */
export const LiveChatTools = ({
  children,
}: {
  readonly children: ReactNode;
}) => {
  const [tools, setTools] = useState<ChatTools>();
  return (
    <>
      <HostProvider fallback={null}>
        <ToolsSource onTools={setTools} />
      </HostProvider>
      <ChatToolsProvider {...(tools === undefined ? {} : { tools })}>
        <SessionChipsProvider chipsOf={chipsOf}>
          {children}
        </SessionChipsProvider>
      </ChatToolsProvider>
    </>
  );
};
