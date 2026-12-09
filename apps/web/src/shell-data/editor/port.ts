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

/** What the page's host seam reports about whether the Node sits on this machine. */
export type EditorHost = {
  readonly loopback?: true;
  readonly ownNode?: true;
  readonly shell?: { readonly capabilities: { readonly pairing: boolean } };
};

/**
 * Whether the page reaches a Node on its own machine's loopback, where
 * `loopbackOnly` editor operations (`editor.list`, `editor.open`) run: a
 * loopback browser tab, or Desktop's local Node page (never a paired mobile
 * shell or a remote Node).
 */
const canOpenLocalEditor = ({ loopback, ownNode, shell }: EditorHost) =>
  shell === undefined
    ? loopback === true
    : !shell.capabilities.pairing && ownNode === true;

/** The editor port over the page's connection when the Node sits on this machine; none on paired or remote hosts. */
export const editorPortOf = (
  fork: Fork,
  host: EditorHost,
): EditorPort | undefined =>
  canOpenLocalEditor(host)
    ? {
        list: (onList) => {
          fork(readEditors, onList);
        },
        open: (ask, onOutcome) => {
          fork(openInEditor(ask), onOutcome);
        },
      }
    : undefined;
