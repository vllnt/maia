import type { Route, ShellSource } from "../../../preview-shell";
import type { PickerOffer } from "../../../preview-shell/conversation/picker";
import { archiveCurrent } from "../../../threads";
import {
  attentionOf,
  controlSessionOf,
  executorOf,
  type LiveSnapshot,
  type LiveTranscript,
  shellDataOf,
  targetOf,
  workspacesOf,
} from "../..";
import { controlPortOf, type Fork } from "../../control";
import { type EditorHost, editorPortOf } from "../../editor";

import {
  attachmentPortOf,
  inboxPortOf,
  runTelling,
  sessionEditsOf,
  stopOf,
} from "./ports";
import { queuePortOf, type SendParts, sendWith } from "./send";

/** The Workspace the route names; the Node's first one outside a Workspace (Settings). */
export const workspaceIn = (route: Route | undefined, live: LiveSnapshot) =>
  route !== undefined && "workspaceId" in route
    ? route.workspaceId
    : (workspacesOf(live)[0]?.id ?? "");

/** What the shell's source reads over one snapshot of the Node. */
export type SourceParts = Omit<SendParts, "executor"> & {
  readonly fork: Fork;
  readonly historyFind?: ShellSource["historyFind"];
  readonly host: EditorHost;
  readonly nodeKey: string;
  /** The picker's offer from the Node; absent keeps the snapshot's. */
  readonly offer?: PickerOffer;
  /** Reads the snapshot again alone, without the open transcript. */
  readonly refreshSnapshot: () => void;
  /** The transcript the centre shows, or the one it waits for (`shownTranscripts`); none off a conversation. */
  readonly transcripts: readonly LiveTranscript[];
  /** Whether the Node's last read failed after it had answered (`ShellSource.unreachable`). */
  readonly unreachable: boolean;
};

type Commands = Pick<
  ShellSource,
  | "archive"
  | "attachments"
  | "control"
  | "editor"
  | "inbox"
  | "queue"
  | "send"
  | "sessions"
  | "stop"
>;

/** The shell's commands over one snapshot: each change runs through the page's command, and each read through its own fiber. */
export const commandsOf = (parts: SourceParts): Commands => {
  const { command, fork, host, live, refresh, refreshSnapshot } = parts;
  const runner = { command, refresh };
  const executor = executorOf(live.usage);
  const run = runTelling(runner);
  const editor = editorPortOf(fork, host);
  const sessionOf = (route: Route) => controlSessionOf(targetOf(route, live));
  return {
    archive: (sessionId, onFailed, onDone) => {
      run(archiveCurrent(sessionId), onFailed, onDone);
    },
    attachments: attachmentPortOf(fork, live),
    control: controlPortOf({ fork, refresh, sessionOf }),
    ...(editor === undefined ? {} : { editor }),
    inbox: inboxPortOf(fork, run),
    queue: queuePortOf(runner),
    send: sendWith({
      ...parts,
      ...(executor === undefined ? {} : { executor }),
    }),
    sessions: sessionEditsOf(runner, { fork, refreshSnapshot }, run),
    stop: stopOf(runner, live),
  };
};

/** Each Workspace's data from the Node over one snapshot, with the picker's offer when the Node gave one; the Node's first Workspace when none names one. */
export const dataReaderOf =
  ({
    live,
    offer,
    transcripts,
  }: Pick<
    SourceParts,
    "live" | "offer" | "transcripts"
  >): ShellSource["dataOf"] =>
  (workspaceId) => ({
    ...shellDataOf(
      live,
      workspaceId ?? workspaceIn(undefined, live),
      transcripts,
    ),
    ...(offer === undefined ? {} : { pickerOptions: offer }),
  });

/** The page's last refusal in the Node's words; none while its command did not fail, or failed with no words. */
export const noticeOf = ({ state }: SourceParts["command"]) =>
  state.status === "failed" && state.text !== "" ? { notice: state.text } : {};

/** What the shell shows over one snapshot: each Workspace's data, the page's last refusal, and the last background start. */
export const viewOf = (
  parts: SourceParts,
): Omit<ShellSource, keyof Commands> => {
  const { command, historyFind, live, nodeKey, refresh, started, unreachable } =
    parts;
  const attention = attentionOf(live);
  return {
    ...(attention === undefined ? {} : { attention }),
    dataOf: dataReaderOf(parts),
    historyFind,
    nodeKey,
    now: new Date(live.readAt).toISOString(),
    refresh,
    ...(unreachable ? { unreachable } : {}),
    ...noticeOf(command),
    ...(started.value === undefined
      ? {}
      : { started: { ...started.value, dismiss: started.clear } }),
  };
};

/** The shell's source over one snapshot: what it shows, its commands, and the reader of files a message carries. */
export const sourceOf = (parts: SourceParts): ShellSource => ({
  ...viewOf(parts),
  ...commandsOf(parts),
});
