import { Effect } from "effect";

import { FAULT_MESSAGES, readNode, writeNode } from "../../connection";
import type {
  EditorChoices,
  EditorOpenAsk,
  EditorPort,
} from "../../preview-shell";
import type { WriteOutcome } from "../../preview-shell/conversation";
import type { Fork } from "../control";

/** The editors this machine's Node can open (`editor.list`): the available ones alone. */
export const readEditors = readNode((client, options) =>
  client.call("editor.list", {}, options),
).pipe(
  Effect.match({
    onFailure: (fault): EditorChoices => ({
      status: "failed",
      text: FAULT_MESSAGES[fault],
    }),
    onSuccess: ({ defaultEditorId, editors }): EditorChoices => ({
      ...(defaultEditorId === undefined ? {} : { defaultEditorId }),
      editors: editors
        .filter(({ available }) => available)
        .map(({ id, label }) => ({ id, label })),
      status: "ready",
    }),
  }),
);

/** Opens a Session's worktree, or one file of it, in an editor on the Node's machine (`editor.open`); the outcome carries the Node's words when it refuses. */
export const openInEditor = (ask: EditorOpenAsk) =>
  writeNode((client, call) =>
    client.call(
      "editor.open",
      { ...ask, commandId: call.commandId },
      call.options,
    ),
  ).pipe(
    Effect.match({
      onFailure: ({ text }): WriteOutcome => ({ status: "failed", text }),
      onSuccess: (): WriteOutcome => ({ status: "done" }),
    }),
  );

/** The editor port over the page's connection; each call runs as its own fiber. */
export const editorPortOf = (fork: Fork): EditorPort => ({
  list: (onList) => {
    fork(readEditors, onList);
  },
  open: (ask, onOutcome) => {
    fork(openInEditor(ask), onOutcome);
  },
});
